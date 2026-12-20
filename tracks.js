// Douyin can serve a picture-only and a sound-only fragmented MP4 under
// different URLs with identical MIME labels. Never pair on order or size.
const prefixSize=16384
export function trackCandidate(item,source){
  if(item?.type!=='direct'||item.format!=='mp4')return false
  try{
    const site=new URL(source),file=new URL(item.url)
    return site.protocol==='https:'&&/(^|\.)douyin\.com$/i.test(site.hostname)&&
      file.protocol==='https:'&&!file.port&&(/(^|\.)douyinvod\.com$/i.test(file.hostname)||/^v[0-9a-z-]+\.zjcdn\.com$/i.test(file.hostname))&&!file.username&&!file.password
  }catch{return false}
}
const ascii=new TextDecoder('latin1')
export function trackHeader(bytes,allowCombined=false,allowSeparate=false,allowSilent=false){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const tag=at=>ascii.decode(bytes.subarray(at,at+4))
  function boxes(begin,end){
    const list=[]
    for(let p=begin;p+8<=end;){
      const n=view.getUint32(p)
      if(n<8||p+n>end)break
      list.push({name:tag(p+4),start:p+8,end:p+n})
      p+=n
    }
    return list
  }
  const children=box=>box?boxes(box.start,box.end):[]
  const root=boxes(0,bytes.length)
  if(!root.some(b=>b.name==='ftyp')||root.some(b=>b.name==='pssh'))return
  const movie=children(root.find(b=>b.name==='moov'))
  const tracks=movie.filter(b=>b.name==='trak')
  if(!tracks.length||tracks.length>4||movie.some(b=>b.name==='pssh')||
    /(?:pssh|encv|enca|sinf|tenc)/.test(ascii.decode(bytes.subarray(0,root.find(b=>b.name==='moov')?.end))))return
  const handlerFor=track=>{
    const media=children(children(track).find(b=>b.name==='mdia'))
    const handler=media.find(b=>b.name==='hdlr')
    if(handler&&handler.start+12<=handler.end)return tag(handler.start+8)
  }
  const types=tracks.map(handlerFor)
  const combined=allowCombined&&types.filter(t=>t==='vide').length===1&&types.includes('soun')
  const silent=allowSilent&&tracks.length===1&&types[0]==='vide'&&!movie.some(b=>b.name==='mvex')
  if(!combined&&!silent&&(tracks.length!==1||!movie.some(b=>b.name==='mvex')))return
  const kind=combined?'both':types[0]
  if(!['vide','soun','both'].includes(kind))return
  const box=movie.find(b=>b.name==='mvhd')
  if(!box||box.start+20>box.end||view.getUint8(box.start)>1)return
  const extended=!!view.getUint8(box.start)
  if(extended&&box.start+32>box.end)return
  const scale=view.getUint32(box.start+(extended?20:12))
  const duration=(extended?Number(view.getBigUint64(box.start+24)):view.getUint32(box.start+16))/scale
  if(!Number.isFinite(duration)||duration<0||!duration&&(combined||!allowSeparate))return
  const picture=tracks[types.indexOf('vide')]
  const tkhd=children(picture).find(b=>b.name==='tkhd')
  const dimensions={}
  if(tkhd&&tkhd.end-tkhd.start>=84){
    dimensions.width=Math.round(view.getUint32(tkhd.end-8)/65536)
    dimensions.height=Math.round(view.getUint32(tkhd.end-4)/65536)
    const text=ascii.decode(bytes.subarray(picture.start,picture.end))
    dimensions.codec=/avc[13]/.test(text)?'H.264':/hvc1|hev1/.test(text)?'HEVC':/av01/.test(text)?'AV1':'MP4'
  }
  const info=movie.find(b=>b.name==='udta')
  const meta=info?ascii.decode(bytes.subarray(info.start,info.end)):''
  const id=meta.includes('comment')&&/vid:([a-zA-Z0-9_-]{32})(?![a-zA-Z0-9_-])/.exec(meta)?.[1]
  if(!combined&&!allowSeparate&&!id)return
  return {kind,duration,...(silent?{silent:true}:{}),...dimensions,...(id?{id}:{})}
}
export function matches(picture,sound){
  return picture?.kind==='vide'&&sound?.kind==='soun'&&!!picture.id&&picture.id===sound.id&&
    Math.abs(picture.duration-sound.duration)<=0.25
}
export async function inspectTrack(item,source,signal,allowCombined=false){
  if(!trackCandidate(item,source))return
  const timeout=AbortSignal.timeout(3200)
  let reader
  try{
    const res=await fetch(item.url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
      headers:{Range:'bytes=0-'+(prefixSize-1)},redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout})
    reader=res.body?.getReader()
    if(!reader||![200,206].includes(res.status))return
    const size=Number(res.status===206?/^bytes 0-\d+\/(\d+)$/i.exec(res.headers.get('content-range'))?.[1]:
      res.headers.get('content-length'))
    const data=new Uint8Array(prefixSize)
    let n=0
    while(n<prefixSize){
      const {done,value}=await reader.read()
      if(done)break
      const len=Math.min(value.length,prefixSize-n)
      data.set(value.subarray(0,len),n)
      n+=len
    }
    const track=trackHeader(data.subarray(0,n),allowCombined)
    if(track)return {track,size:Number.isSafeInteger(size)&&size>0?size:item.size||0,duration:track.duration}
  }catch{ /* Normal combined MP4s and servers without header support keep the usual path. */ }
  finally{reader?.cancel().catch(()=>{})}
}
export function groupTracks(items){
  const sounds=items.filter(x=>x.track?.kind==='soun')
  if(!sounds.length)return items
  const used=new Set()
  const paired=items.map(item=>{
    if(item.track?.kind!=='vide')return item
    const sound=sounds.find(other=>other.url!==item.url&&matches(item.track,other.track))
    if(!sound)return item
    used.add(sound.url)
    return {...item,audioUrl:sound.url,videoSize:item.size,audioSize:sound.size,
      size:item.size&&sound.size?item.size+sound.size:0}
  })
  return paired.filter(item=>!used.has(item.url))
}

// Handle a click that reached the system picker before the small header
// probes completed. The worker only considers URLs from the captured tab.
export async function resolvePair(item,items,request){
  if(!trackCandidate(item,request.source))return item
  if(request.audioUrl){
    const audio=items.find(x=>x.url===request.audioUrl&&trackCandidate(x,request.source))
    if(!audio||audio.url===item.url)throw Error('配套声音已更新，请从本页重新选择。')
    return {...item,audioUrl:audio.url,videoSize:item.size||request.videoSize||0,
      audioSize:audio.size||request.audioSize||0,size:(item.size||request.videoSize||0)+(audio.size||request.audioSize||0)}
  }
  if(request.inspected)return item
  const info=await inspectTrack(item,request.source)
  if(!info)return item
  const others=items.filter(x=>x.url!==item.url&&trackCandidate(x,request.source))
  for(let i=0;i<others.length;i+=3){
    const group=others.slice(i,i+3)
    const tracks=await Promise.all(group.map(x=>inspectTrack(x,request.source)))
    const grouped=groupTracks([{...item,...info},...group.map((x,n)=>({...x,...tracks[n]}))])
    const pair=grouped.find(x=>x.audioUrl&&(x.url===item.url||x.audioUrl===item.url))
    if(pair)return pair
  }
  return item
}

export async function downloadPair(job,control){
  const {downloadDirect}=await import('./direct.js')
  const {remux}=await import('./remux.js')
  const sizes=[job.videoSize||0,job.audioSize||0]
  const received=[0,0],parts=[]
  // Both tracks belong to the same task. Use the existing network controls,
  // with one combined progress counter, and never save half a pair as complete.
  for(const [i,url] of [job.url,job.audioUrl].entries()){
    const trackControl={
      first:control.identifyBlob?blob=>control.identifyBlob('head'+i,blob.slice(0,16384)):undefined,
      audio:i===1,signal:control.signal,fetch:control.fetch,wait:()=>control.wait(),recover:e=>control.recover(e),
      get concurrency(){return control.concurrency},get finish(){return control.finish},
      progress(value){
        received[i]=value.bytes
        if(value.total)sizes[i]=value.total
        const bytes=received[0]+received[1],total=sizes.every(Boolean)?sizes[0]+sizes[1]:job.total
        control.progress({bytes,total,ratio:total?Math.min(1,bytes/total):undefined,canFinish:false,
          message:value.message||(i?'正在下载声音':'正在下载画面')})
      }
    }
    const part=await downloadDirect(url,trackControl)
    await control.identifyBlob?.(i?'audio':'video',part)
    parts.push(part)
  }
  await control.wait()
  const headers=await Promise.all(parts.map(async part=>trackHeader(new Uint8Array(await part.slice(0,prefixSize).arrayBuffer()))))
  if(!matches(...headers))throw Error('画面和声音的标识或时长不一致，请重新播放后再下载。')
  const update=ratio=>{
    control.signal.throwIfAborted()
    control.progress({message:'正在合并画面和声音',ratio,canFinish:false})
  }
  update(0)
  return remux(parts,update,{audioTimeline:headers[1].duration})
}
