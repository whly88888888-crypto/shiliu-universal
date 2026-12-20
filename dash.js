// Static, unencrypted, single-period DASH. Parse XML only in an extension
// document, never in the page world. Do not fetch UTCTiming, XLink or licenses.
import {hashValue,mediaRoute,readPrefix,verifyPrefix} from './media-proof.js'
import {mediaUrl} from './hls.js'
import {downloadDirect} from './direct.js'

const fail=()=>{throw Error('这份 DASH 清单没有可核对的完整点播轨道。')}
const MAX_PARTS=30000
const safe=n=>Number.isSafeInteger(n)&&n>=0
export function dashTime(s){
  const m=/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s||'')
  return m?86400*(+m[1]||0)+3600*(+m[2]||0)+60*(+m[3]||0)+(+m[4]||0):0
}
export function segmentPoints(entries,end){
  const points=[]
  let t=0
  for(const [i,row] of entries.entries()){
    const d=Number(row.d),r=Number(row.r??0)
    if(row.t!=null)t=Number(row.t)
    if(!safe(t)||!safe(d)||!d||!Number.isSafeInteger(r)||r< -1||points.length&&t<=points.at(-1))fail()
    const count=r>=0?r+1:Math.ceil((Number(entries[i+1]?.t??end)-t)/d)
    if(!safe(count)||count<1||count+points.length>MAX_PARTS||!safe(t+d*count))fail()
    for(let j=0;j<count;j++,t+=d)points.push(t)
  }
  if(!points.length)fail()
  return points
}
export function expandTemplate(template,{id,rate,number,time}){
  if(!template||template.length>16384||/\$(?!(?:\$|(?:RepresentationID|Number|Time|Bandwidth)(?:%0\d{1,2}d)?\$))/.test(template.replace(/\$\$|\$(?:RepresentationID|Number|Time|Bandwidth)(?:%0\d{1,2}d)?\$/g,'')))fail()
  return template.replace(/\$\$|\$(RepresentationID|Number|Time|Bandwidth)(?:%0(\d{1,2})d)?\$/g,(str,key,n)=>{
    if(str==='$$')return '$'
    const value=({RepresentationID:id,Number:number,Time:time,Bandwidth:rate})[key]
    if(value==null||key==='RepresentationID'&&!/^[\w.-]{1,128}$/.test(value)||key!=='RepresentationID'&&!safe(value))fail()
    return String(value).padStart(Math.min(+n||0,20),'0')
  })
}
const children=(parent,name)=>[...(parent?.children||[])].filter(t=>t.localName===name)
const child=(parent,name)=>children(parent,name)[0]
function address(url,base){
  const value=mediaUrl(url,base)
  if(base.startsWith('https:')&&!value.startsWith('https:'))fail()
  return value
}
const num=(node,key,def=0)=>Number(node?.getAttribute(key)??def)
const under=(path,tag)=>path.map(e=>child(e,tag)).filter(Boolean)
function parseRange(value){
  if(!value)return
  const m=/^(\d+)-(\d+)$/.exec(value)
  if(!m||!safe(+m[1])||!safe(+m[2])||+m[2]<+m[1])fail()
  return {start:+m[1],end:+m[2]}
}
function parts(track,seconds,url){
  const path=track.path
  let base=url
  for(const node of path){
    const relative=child(node,'BaseURL')?.textContent.trim()
    if(relative)base=address(relative,base)
  }
  const template=under(path,'SegmentTemplate'),list=under(path,'SegmentList').at(-1)
  if(list){
    const init=child(list,'Initialization'),entries=children(list,'SegmentURL')
    if(!entries.length||entries.length>MAX_PARTS)fail()
    const row=(link,range)=>({url:address(link||base,base),range:parseRange(range)})
    const start=init?[row(init.getAttribute('sourceURL'),init.getAttribute('range'))]:[]
    return [...start,...entries.map(t=>row(t.getAttribute('media'),t.getAttribute('mediaRange')))]
  }
  if(!template.length){
    if(base===url||base.endsWith('/'))fail()
    return [{url:base,full:true}]
  }
  const attrs=Object.assign({},...template.map(t=>Object.fromEntries([...t.attributes].map(a=>[a.name,a.value]))))
  const scale=+(attrs.timescale||1),first=+(attrs.startNumber||1),offset=+(attrs.presentationTimeOffset||0)
  if(!safe(first)||!safe(scale)||!scale||!safe(offset)||!attrs.media||!attrs.initialization)fail()
  const timeline=under(template,'SegmentTimeline').at(-1)
  const entries=timeline?children(timeline,'S').map(e=>({t:e.getAttribute('t'),r:e.getAttribute('r'),d:e.getAttribute('d')})):
    [{t:offset,d:attrs.duration,r:-1}]
  const times=segmentPoints(entries,offset+Math.ceil(seconds*scale))
  const build=(pattern,i)=>({url:address(expandTemplate(pattern,{...track,number:first+i,time:times[i]}),base)})
  const out=[build(attrs.initialization,0)]
  let length=out[0].url.length
  for(let i=0;i<times.length;i++){
    const part=build(attrs.media,i)
    if((length+=part.url.length)>16*1024*1024||part.url===out.at(-1).url)fail()
    out.push(part)
  }
  return out
}
export async function fingerprint(text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')
}
export async function dashList(url,signal,send=fetch){
  const timeout=AbortSignal.timeout(7500)
  const res=await send(mediaUrl(url),{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',
    signal:signal?AbortSignal.any([signal,timeout]):timeout})
  if(!res.ok||!res.body){await res.body?.cancel();throw Error('无法读取 DASH 清单，请确认网页播放权限。')}
  const reader=res.body.getReader(),decoder=new TextDecoder()
  let text='',size=0
  try{
    for(;;){
      const {value,done}=await reader.read()
      if(done)break
      if((size+=value.length)>3*1024*1024)fail()
      text+=decoder.decode(value,{stream:true})
    }
    text+=decoder.decode()
  }finally{await reader.cancel().catch(()=>{})}
  if(/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text))fail()
  const doc=new DOMParser().parseFromString(text,'application/xml')
  const root=doc.documentElement
  if(root.localName!=='MPD'||doc.querySelector('parsererror'))fail()
  if(doc.getElementsByTagNameNS('*','ContentProtection').length||/<(?:\w+:)?(?:pssh|pro|Laurl)\b/i.test(text))
    throw Error('视频受 DRM 保护，无法下载。')
  if(root.getAttribute('type')==='dynamic')throw Error('这是直播流，暂不能下载为完整点播。')
  const periods=children(root,'Period')
  if(periods.length!==1)throw Error('多时段 DASH 还不能可靠合并，未下载片段。')
  const period=periods[0]
  const duration=dashTime(period.getAttribute('duration'))||dashTime(root.getAttribute('mediaPresentationDuration'))
  if(!(duration>0&&duration<=86400))fail()
  const video=[],audio=[]
  let hasAudio=false
  for(const set of children(period,'AdaptationSet')){
    if(child(set,'Role')?.getAttribute('value')==='trickmode'||[...children(set,'EssentialProperty')].some(e=>/trickmode/i.test(e.getAttribute('schemeIdUri'))))continue
    for(const rep of children(set,'Representation')){
      const mime=rep.getAttribute('mimeType')||set.getAttribute('mimeType')||''
      const kind=rep.getAttribute('contentType')||set.getAttribute('contentType')||mime.split('/')[0]
      const codec=rep.getAttribute('codecs')||set.getAttribute('codecs')||''
      const track={path:[root,period,set,rep],id:rep.getAttribute('id'),rate:num(rep,'bandwidth'),codec}
      if(kind==='audio'){
        hasAudio=true
        if(!codec||/mp4a|opus/i.test(codec))audio.push({...track,main:child(set,'Role')?.getAttribute('value')==='main'})
      }else if(kind==='video'){
        const height=num(rep,'height',num(set,'height')),width=num(rep,'width',num(set,'width'))
        if(!safe(height)||height<1||height>16384||!safe(width)||width>16384)continue
        const name=/avc[13]/i.test(codec)?'H.264':/hvc1|hev1/i.test(codec)?'HEVC':/av01/i.test(codec)?'AV1':
          /vp0?9/i.test(codec)?'VP9':!codec?'DASH':''
        if(name)video.push({...track,height,width,codec:name})
      }
      if(video.length+audio.length>384)fail()
    }
  }
  const sound=audio.sort((a,b)=>Number(b.main)-Number(a.main)||Number(/mp4a/.test(b.codec))-Number(/mp4a/.test(a.codec))||b.rate-a.rate)[0]
  if(hasAudio&&!sound)fail()
  const options=video.sort((a,b)=>b.height-a.height||Number(b.codec==='H.264')-Number(a.codec==='H.264')||b.rate-a.rate)
    .filter((t,i,list)=>!i||list[i-1].height!==t.height).slice(0,32)
  if(!options.length)fail()
  const digest=await fingerprint(text)
  const choices=options.map((t,quality)=>({height:t.height,codec:t.codec,quality,digest,
    size:Math.round((t.rate+(sound?.rate||0))*duration/8)||0,duration}))
  return {duration,digest,choices,resolve(quality){
    const v=options[quality]
    if(!v)fail()
    const tracks=[v,sound].filter(Boolean).map(track=>parts(track,duration,url))
    return {tracks,height:v.height,width:v.width,duration}
  }}
}
export async function dashProof(selection,signal,send,cache=new Map()){
  return Promise.all(selection.tracks.map(async track=>{
    const first=track[Math.min(1,track.length-1)]
    const key=JSON.stringify([first.url,first.range])
    if(!cache.has(key))cache.set(key,readPrefix(first.url,signal,send,first.range))
    const [digest,sample]=await Promise.all([
      hashValue([selection.height,selection.width,selection.duration,track.map(p=>[mediaRoute(p.url),p.range,!!p.full])]),
      cache.get(key)])
    return {digest,first:sample}
  }))
}
async function block(part,ctrl,signal,progress,audio){
  if(part.full){
    return downloadDirect(part.url,{wait:()=>ctrl.wait(),signal,fetch:ctrl.fetch,noRedirect:true,audio,concurrency:1,
      progress:p=>progress(p.bytes||0),recover:async e=>{throw e}})
  }
  const range=part.range
  const headers=range?{Range:'bytes='+range.start+'-'+range.end}:{}
  const res=await ctrl.fetch(part.url,{headers,signal:AbortSignal.any([signal,AbortSignal.timeout(45000)]),
    credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store'})
  if(!res.body||!res.ok||range&&!(res.status===206&&res.headers.get('content-range')?.startsWith('bytes '+range.start+'-'+range.end+'/'))||
    !range&&res.status!==200||/^(?:text|image)\/|json/i.test(res.headers.get('content-type')||'')){
    await res.body?.cancel()
    throw Error('DASH 分片不可用（HTTP '+res.status+'），请重新解析。')
  }
  const blob=await res.blob()
  if(!blob.size||range&&blob.size!==range.end-range.start+1)fail()
  progress(blob.size)
  return blob
}
export async function downloadDash(job,control){
  const {signal}=control
  const list=await dashList(job.url,signal,control.fetch)
  const expected=job.expected
  if(!expected?.manifest&&list.digest!==expected?.digest)throw Error('清单已更新，请重新选择画质。')
  const selection=list.resolve(job.quality)
  const {tracks,height,width,duration}=selection
  let pending,refreshCount=0
  async function check(current){
    const proof=await dashProof(current,signal,control.fetch)
    if(await hashValue(proof)!==await hashValue(expected.manifest))throw Error('DASH 媒体指纹已变化，请重新选择画质。')
  }
  if(expected.manifest)await check(selection)
  async function refresh(){
    if(++refreshCount>3)throw Error('DASH 地址多次失效。')
    const updated=(await dashList(job.url,signal,control.fetch)).resolve(job.quality)
    await check(updated)
    tracks.forEach((track,i)=>track.forEach((part,j)=>{part.url=updated.tracks[i][j].url}))
  }
  if(height!==expected.height||Math.abs(duration-expected.duration)>.25)fail()
  const tasks=tracks.flatMap((stream,i)=>stream.map((part,n)=>({part,i,n})))
  tasks.sort((a,b)=>a.n-b.n)
  const results=tracks.map(()=>[]),stop=new AbortController(),stopSignal=AbortSignal.any([signal,stop.signal])
  let bytes=0,done=0
  try{
    for(let offset=0;offset<tasks.length;){
      await control.wait()
      const batch=tasks.slice(offset,offset+Math.max(1,Math.min(3,control.concurrency||1)))
      const sizes=batch.map(()=>0)
      await Promise.all(batch.map(async({part,i,n},pos)=>{
        const report=size=>{
          sizes[pos]=size
          const received=bytes+sizes.reduce((a,b)=>a+b,0)
          control.progress({bytes:received,canFinish:false,ratio:Math.min(.99,job.total?received/job.total:done/tasks.length),
            message:'正在高速下载'})
        }
        for(let attempt=0;;attempt++){
          stopSignal.throwIfAborted()
          await control.wait()
          const address=part.url
          try{
            const blob=await block(part,control,stopSignal,report,i>0)
            if(expected.manifest&&n===Math.min(1,tracks[i].length-1))
              await verifyPrefix(blob,expected.manifest[i].first)
            results[i][n]=blob
            done++
            break
          }catch(e){
            if(!attempt&&expected.manifest&&/HTTP (401|403|404|410)/.test(e.message)){
              if(address===part.url)await (pending??=refresh().finally(()=>{pending=null}))
              continue
            }
            if(attempt>=2||stopSignal.aborted||/HTTP 4|指纹/.test(e.message))throw e
            report(0)
            await new Promise(resolve=>setTimeout(resolve,400*(attempt+1)))
          }
        }
      }))
      bytes+=sizes.reduce((a,b)=>a+b,0)
      offset+=batch.length
    }
    await control.wait()
    const update=ratio=>{signal.throwIfAborted();control.progress({bytes,total:bytes,canFinish:false,ratio,message:'正在合并画面和声音'})}
    update(0)
    const {remux}=await import('./remux.js')
    const output=await remux(results.map(r=>new Blob(r)),update,{preferAAC:true})
    if(tracks.length>1){
      const {verifyMovie}=await import('./page-stream.js')
      await verifyMovie(output,duration,height,width||undefined)
    }
    return output
  }finally{stop.abort()}
}
