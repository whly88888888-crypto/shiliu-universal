import {fastOptions,streamAddress} from './fast.js'
import {verifyMovie} from './page-stream.js'
import {remux} from './remux.js'
import {SabrStream,buildSabrFormat,Logger} from './vendor/googlevideo.mjs'

Logger.getInstance().setLogLevels()
const unavailable='当前视频无法独立下载，请重新打开正片，改用「下载当前视频」。'
const refused='网站没有允许本次独立传输，请返回正片使用「下载当前视频」。'

export function completeSegments(seen,last){
  if(!Number.isSafeInteger(last)||last<1||seen.size!==last)return false
  for(const n of seen)if(!Number.isSafeInteger(n)||n<1||n>last)return false
  return true
}

// Only the service worker can supply a media plan. A server-initiated CDN
// change must pass the same allowlist as the initial signed playback URL.
export async function readFast(job,plan,control,Stream=SabrStream){
  const q=fastOptions(plan).find(o=>o.height===job.quality)
  if(!q||!job.fast||job.url!=='https://www.youtube.com/watch?v='+plan.id)throw Error('播放信息已失效，请重新打开正片。')
  const {signal}=control
  signal.throwIfAborted()
  let stream,reason,bytes=0,ended=false,requests=0,latest=performance.now()
  const cancel=()=>{if(stream&&!stream.isAborted)stream.abort().catch(()=>{})}
  const fail=message=>{reason=message;cancel()}
  const timeout=setInterval(()=>{
    if(control.paused)latest=performance.now()
    else if(performance.now()-latest>65000)fail('网站长时间没有返回数据，请重新打开正片后重试。')
  },5000)
  const fetchFunction=async(url,opts)=>{
    await control.wait()
    const address=url.href
    if(!streamAddress(address)||opts.method!=='POST'||!(opts.body instanceof Uint8Array)||opts.body.length>4*1024*1024)
      throw Error('invalid request')
    requests++
    const response=await control.fetch(address,{
      method:'POST',body:opts.body,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      headers:{'Content-Type':'application/x-protobuf',accept:'application/vnd.yt-ump'},
      signal:AbortSignal.any([signal,opts.signal])
    })
    if([401,403,429].includes(response.status)){
      await response.body?.cancel().catch(()=>{})
      fail(response.status===429?'网站暂时限制请求，请稍后再试。':refused)
      throw Error('not available')
    }
    return response
  }
  const receive=async(input,type)=>{
    const reader=input.getReader(),parts=[]
    try{
      for(;;){
        await control.wait()
        const {value,done}=await reader.read()
        if(done)break
        if(!value?.byteLength)continue
        parts.push(new Blob([value]))
        bytes+=value.byteLength
        latest=performance.now()
        control.progress({bytes,total:q.size,ratio:q.size?Math.min(.99,bytes/q.size):undefined,
          canFinish:false,message:'正在高速下载'})
      }
      return new Blob(parts,{type:type.split(';')[0]})
    }finally{reader.releaseLock()}
  }
  try{
    const videoFormat=buildSabrFormat(q.video),audioFormat=buildSabrFormat(q.audio)
    stream=new Stream({videoId:plan.id,serverAbrStreamingUrl:plan.address,
      formats:[videoFormat,audioFormat],clientInfo:{clientName:1,clientVersion:plan.version},
      videoPlaybackUstreamerConfig:plan.config,fetchFunction})
    if(stream.isLive)throw Error('live')
    signal.addEventListener('abort',cancel,{once:true})
    stream.on('streamProtectionStatusUpdate',s=>{if(s.status===3||s.status===2)fail(refused)})
    // Track segment numbers independently. The library retains a rolling
    // window of recent segments, so the last timestamp alone cannot prove
    // that the middle of a long video arrived.
    const seen={video:new Set(),audio:new Set()},last={}
    stream.on('trackStateUpdate',tracks=>{
      for(const kind of ['video','audio']){
        for(const item of tracks[kind].trackedSegments.values()){
          if(!item.mediaHeader.isInitializationSegment)seen[kind].add(item.segmentNumber)
        }
      }
    })
    stream.on('formatInitialization',track=>{
      last[track.type]=track.endSegmentNum
      const expected=track.type==='audio'?audioFormat:videoFormat
      if(track.formatId?.itag!==expected.itag)fail('实际音视频轨道与所选画质不符，请重新解析。')
    })
    stream.on('error',()=>{reason??=unavailable})
    stream.on('finish',()=>{ended=true})
    control.progress({message:'正在连接高速下载',canFinish:false,total:q.size})
    const {videoStream,audioStream}=stream.start({videoFormat,audioFormat,
      isPostLiveDvr:false,maxRetries:2,stallDetectionMs:18000})
    const tracks=await Promise.all([receive(videoStream,videoFormat.mimeType),receive(audioStream,audioFormat.mimeType)])
    if(!ended||reason||!tracks.every(b=>b.size>0))throw Error('incomplete')
    if(!['video','audio'].every(kind=>completeSegments(seen[kind],last[kind]))){
      reason='收到的片段不连续，未写入残缺视频。请重新打开视频再试。'
      throw Error('segments')
    }
    return {tracks,bytes,requests}
  }catch{
    signal.throwIfAborted()
    throw Error(reason||unavailable)
  }finally{
    clearInterval(timeout)
    signal.removeEventListener('abort',cancel)
    if(!ended&&!stream?.isErrored)cancel()
  }
}
export async function downloadFast(job,plan,control,timings={}){
  const start=performance.now()
  const {tracks,bytes}=await readFast(job,plan,control)
  await control.wait()
  const received=performance.now()
  timings.downloadMs=Math.round(received-start)
  const update=ratio=>{
    control.signal.throwIfAborted()
    control.progress({bytes,ratio,canFinish:false,message:'正在合并画面和声音'})
  }
  update(0)
  const output=await remux(tracks,update,{preferAAC:true})
  await verifyMovie(output,plan.duration,job.quality)
  timings.mergeMs=Math.round(performance.now()-received)
  return output
}
