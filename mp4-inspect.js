import {trackHeader} from './tracks.js'

const prefix=64*1024
const maxMoov=2*1024*1024
const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('')

export async function readWindow(url,offset,amount,signal,size,send){
  const end=offset+amount-1
  const res=await send(url,{headers:{Range:'bytes='+offset+'-'+end},
    cache:'no-store',referrerPolicy:'no-referrer',credentials:'omit',redirect:'error',signal})
  const reader=res.body?.getReader()
  if(!reader)return
  try{
    if(![200,206].includes(res.status)||res.status===200&&offset||
      /^(?:text\/|image\/|application\/(?:json|xml|xhtml))/i.test(res.headers.get('content-type')||'')||
      (res.headers.get('content-encoding')||'identity')!=='identity')return
    const range=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(res.headers.get('content-range')||'')
    const total=Number(res.status===206?range?.[3]:res.headers.get('content-length'))
    if(!Number.isSafeInteger(total)||total<=offset||size&&total!==size)return
    if(res.status===206&&(+range[1]!==offset||+range[2]!==Math.min(total-1,end)))return
    const data=new Uint8Array(Math.min(amount,total-offset))
    let n=0
    while(n<data.length){
      const {value,done}=await reader.read()
      if(done)return
      const count=Math.min(value.length,data.length-n)
      data.set(value.subarray(0,count),n)
      n+=count
    }
    return {data,total}
  }finally{await reader.cancel().catch(()=>{})}
}

function headerAt(data,offset){
  if(offset<0||offset+8>data.length)return
  const view=new DataView(data.buffer,data.byteOffset+offset)
  const length=view.getUint32(0)
  const extended=length===1
  if(extended&&offset+16>data.length)return
  const size=extended?Number(view.getBigUint64(8)):length
  if(!Number.isSafeInteger(size)||size<(extended?16:8))return
  return {size,kind:String.fromCharCode(...data.subarray(offset+4,offset+8))}
}

// Inspect only bounded metadata. Seek over mdat when moov is at the end
// instead of reading the media body before the user starts a transfer.
export async function inspectMp4(url,signal,send=fetch,verifyMirrors=false,report,allowSilent=false){
  const budget=AbortSignal.timeout(verifyMirrors?20000:4300)
  const firstRead=verifyMirrors?8192:prefix
  const stop=signal?AbortSignal.any([signal,budget]):budget
  let stage='连接超时'
  const note=reason=>{if(report)report.reason=reason}
  const read=report?async(...args)=>{
    stage='连接超时'
    note('连接失败或地址发生跳转')
    const res=await send(...args)
    stage=args[1].headers.Range.startsWith('bytes=0-')?'读取文件头超时':'读取视频索引超时'
    note([200,206].includes(res.status)?'未取得完整分段':'服务器返回 HTTP '+res.status)
    return res
  }:send
  try{
    const initial=await readWindow(url,0,firstRead,stop,0,read)
    if(!initial)return
    const {data,total}=initial
    note('未识别出 MP4 文件头')
    const ftyp=headerAt(data,0)
    if(ftyp?.kind!=='ftyp'||ftyp.size>4096||ftyp.size>data.length)return
    note('未找到 MP4 索引')
    let offset=ftyp.size,reads=1,base=0,window=data
    for(let i=0;i<10&&offset+8<=total;i++){
      if(offset-base+16>window.length){
        if(++reads>4)return
        window=(await readWindow(url,offset,firstRead,stop,total,read))?.data
        if(!window)return
        base=offset
      }
      const box=headerAt(window,offset-base)
      if(box?.kind==='pssh'){note('存在受保护的轨道');return}
      if(!box||offset+box.size>total)return
      if(box.kind==='moov'){
        if(box.size>maxMoov){note('视频索引过大');return}
        let moov=window.subarray(offset-base,offset-base+box.size)
        if(moov.length<box.size){
          moov=(await readWindow(url,offset,box.size,stop,total,read))?.data
          if(!moov||moov.length!==box.size)return
        }
        const header=new Uint8Array(ftyp.size+box.size)
        header.set(data.subarray(0,ftyp.size))
        header.set(moov,ftyp.size)
        note('未取得可核对的音视频轨道')
        const track=trackHeader(header,true,true,allowSilent)
        if(!track||track.duration>86400||track.kind!=='soun'&&(!track.width||!track.height))return
        const proof={fingerprint:await digest(header)}
        // On feeds the same movie can have multiple URLs. Also compare a
        // small sample outside the index before treating them as mirrors.
        if(verifyMirrors){
          const after=offset+box.size
          const [begin,end]=offset-ftyp.size>total-after?[ftyp.size,offset]:[after,total]
          if(end-begin>=4096){
            const pos=begin+Math.floor((end-begin-4096)/2)
            const sample=pos+4096<=data.length?data.subarray(pos,pos+4096):
              (await readWindow(url,pos,4096,AbortSignal.any([stop,AbortSignal.timeout(3200)]),total,send).catch(()=>null))?.data
            if(sample){proof.sampleOffset=pos;proof.sampleHash=await digest(sample)}
          }
        }
        return {url,size:total,kind:track.kind,width:track.width,height:track.height,duration:track.duration,
          codec:track.codec,...(track.silent?{silent:true}:{}),offset,moovSize:box.size,ftypSize:ftyp.size,
          ...(track.id?{id:track.id}:{}),...proof}
      }
      offset+=box.size
    }
  }catch{
    if(stop.aborted)note(stage)
    signal?.throwIfAborted()
  }
}

export async function validateMp4(blob,plan){
  const {offset,moovSize,ftypSize}=plan
  if(blob.size!==plan.size||!Number.isSafeInteger(offset)||!Number.isSafeInteger(moovSize)||
     !Number.isInteger(ftypSize)||ftypSize<8||ftypSize>4096||offset<ftypSize||
     moovSize<8||moovSize>maxMoov||offset+moovSize>blob.size)throw Error('视频文件信息已变化，请重新选择。')
  const head=new Blob([blob.slice(0,ftypSize),blob.slice(offset,offset+moovSize)])
  if(await digest(await head.arrayBuffer())!==plan.fingerprint)
    throw Error('当前作品与下载的音画信息不同，请重新选择。')
  if(plan.sampleHash){
    const pos=plan.sampleOffset
    if(!Number.isSafeInteger(pos)||pos<0||pos+4096>blob.size||
      await digest(await blob.slice(pos,pos+4096).arrayBuffer())!==plan.sampleHash)
      throw Error('下载的视频内容已变化，请重新选择。')
  }
  return trackHeader(new Uint8Array(await head.arrayBuffer()),true,true)
}
