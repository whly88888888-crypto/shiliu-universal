import {platformInput} from './platform.js'
import {pageAllowed} from './media.js'

export const activeStates=new Set(['queued','running','paused','saving'])
export function acceptJob(rows,job){
  // A URL can be saved more than once, even while another copy is being
  // downloaded. reserve() rejects only a real destination collision.
  return [job,...rows]
}
export function changeJob(rows,id,patch){
  return rows.map(r=>r.id===id&&activeStates.has(r.state)?{...r,...patch}:r)
}
export function cleanMessage(error){
  const s=String(error?.message||error||'视频源暂时无法访问。')
  const sensitive=/(?:https?|blob|data|file|chrome-extension):|%[0-9a-f]{2}|[?&][\w.-]+=|[\r\n]|\{\s*["']|[a-f0-9]{32,}/i
  const field=/(?:cookie|authorization|bearer|api[-_]?key|session(?:[-_]?id)?|auth(?:[-_]?token)?|\bsid|\bsig(?:nature)?|token|password|secret|key)["']?\s*[:= ]/i
  if(sensitive.test(s)||field.test(s)){
    const code=s.match(/\bHTTP(?: Error)?\s*[:=]?\s*([45]\d\d)\b/i)?.[1]
    return code?'服务器返回 HTTP '+code+'，请检查链接和访问条件。':'视频源返回异常，请刷新原网页后重试。'
  }
  if(/failed to fetch|networkerror|timeout|fetch failed/i.test(s))return '无法连接视频源，请检查网络和链接有效期。'
  return s.slice(0,180)
}

export const working=job=>activeStates.has(job.state)&&job.state!=='queued'
export const nextJob=rows=>rows.findLast(r=>r.state==='queued')
export const waiting=j=>j.state==='queued'||(j.state==='running'&&
  !['merge','finish'].includes(j.stage)&&(!j.bytes||j.stalled===true))
export function orderedJobs(rows,filter='all'){
  return rows.filter(j=>filter==='all'||(filter==='active'?working(j)&&!waiting(j):
    filter==='queued'?waiting(j):j.state===filter)).sort((a,b)=>{
    const aLive=activeStates.has(a.state),bLive=activeStates.has(b.state)
    if(aLive!==bLive)return aLive?-1:1
    const delta=(a.sequence||a.created)-(b.sequence||b.created)
    return aLive?delta:-delta
  })
}
// The manager supplies only a session job ID. Do not accept a replacement URL
// or reuse any previous destination, partial buffers, or browser download IDs.
export function retrySource(job){
  if(job?.type==='platform'&&['cancelled','error','done'].includes(job.state)){
    const input=platformInput({id:job.tabId,url:job.url,incognito:job.privateTab},
      {mode:job.type,source:job.url,url:job.url,tabId:job.tabId,quality:job.quality,browser:job.browser,fast:job.fast,transport:job.transport,concurrency:job.concurrency,stream:job.stream,filename:job.filename,hintSize:job.total})
    if(job.checkpoints)input.checkpoints=job.checkpoints
    if(job.playerPin)input.playerPin=job.playerPin
    if(job.choiceKey)input.choiceKey=job.choiceKey
    if(job.nativeProof)input.nativeProof=job.nativeProof
    if(job.entryOrigin)input.entryOrigin=job.entryOrigin
    if(job.videoCid)input.videoCid=job.videoCid
    if(job.transport==='dash'&&job.verifiedCid&&job.choiceKey)
      Object.assign(input,{verifiedCid:job.verifiedCid,verifiedDuration:job.verifiedDuration})
    if(job.anchorCid)input.anchorCid=job.anchorCid
    if(job.mediaKey&&job.transport==='media'){
      input.mediaKey=job.mediaKey
      if(job.verifiedDuration)Object.assign(input,{verifiedDuration:job.verifiedDuration,verifiedWidth:job.verifiedWidth})
    }
    if(job.state==='error'&&input.mediaKey)input.refreshMedia=true
    if(job.outputHeight&&input.mediaKey)input.outputHeight=job.outputHeight
    if(job.reference&&input.mediaKey)input.reference=true
    return input
  }
  if(!job||!['cancelled','error','done'].includes(job.state)||!pageAllowed(job.url)||!pageAllowed(job.source)||
    !['direct','hls','dash'].includes(job.type))throw Error('原任务已失效，请重新打开视频。')
  const {tabId,source,hints,type,url,format,filename,quality,concurrency,total,privateTab}=job
  const input={tabId,source,hints,type,url,format,filename,quality,concurrency,total,privateTab}
  if(job.checkpoints)input.checkpoints=job.checkpoints
  if(type==='dash'&&!job.expected?.digest)throw Error('请在原网页重新选择视频。')
  if(job.playerPin)input.playerPin=job.playerPin
  if(job.mirrors&&job.expected?.proof)input.mirrors=job.mirrors
  if(job.expected)Object.assign(input,{expected:job.expected,canFinish:false})
  if(job.audioUrl&&type==='direct'&&pageAllowed(job.audioUrl)){
    Object.assign(input,{audioUrl:job.audioUrl,videoSize:job.videoSize,audioSize:job.audioSize,canFinish:false})
  }
  return input
}
