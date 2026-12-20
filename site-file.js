import {checkWorkProof} from './feed-identity.js'
import {episodeKey,platform} from './platform.js'
import {redAddress,validateRedFile} from './rednote.js'
import {validateMp4} from './mp4-inspect.js'
import {transferPlaylist,playlistAddress} from './site-playlist.js'
import {biliAddress,douyinAddress,sealChoice} from './site-media.js'
import {downloadDirect} from './direct.js'
import {trackHeader,matches} from './tracks.js'
import {verifyMovie} from './page-stream.js'
import {remux} from './remux.js'
import {downloadPlatform} from './native.js'

const stale='播放信息已失效，请重新打开视频。'
function validate(job,plan){
  const page=platform(job.url)
  if(!job.fast||!page||page.name==='YouTube'||job.type!=='platform'||page.url!==job.url||
    plan?.url!==job.url||plan.height!==job.quality||!Number.isInteger(job.quality)||job.quality<1||
    job.quality>16384||job.transport!==plan.transport)throw Error(stale)
  if(job.choiceKey&&(plan.choiceKey!==job.choiceKey||
    plan.transport==='file'&&plan.trackProofs?.length!==(plan.audio?.length?2:1)||
    plan.transport==='playlist'&&!plan.manifest?.length))throw Error(stale)
  const key=episodeKey(page.url)
  if(key&&(plan.transport!=='dash'||!Number.isSafeInteger(plan.episodeId)||'ep'+plan.episodeId!==key))throw Error(stale)
  if(plan.transport==='native')return
  if(plan.transport==='playlist'){
    if(!Number.isFinite(plan.duration)||plan.duration<=0||plan.duration>86400||!playlistAddress(page.name,plan.variant?.url)||
      plan.variant.height!==job.quality||plan.variant.audioUrl&&!playlistAddress(page.name,plan.variant.audioUrl))throw Error(stale)
    return
  }
  if(plan.transport==='file'){
    if(!Number.isFinite(plan.duration)||plan.duration<=0||plan.duration>86400||
      !Array.isArray(plan.video)||plan.video.length!==1||!Array.isArray(plan.audio)||
      !playlistAddress(page.name,plan.video[0]))throw Error(stale)
    if(page.name==='小红书'){
      if(page.url!=='https://www.xiaohongshu.com/explore/'+plan.noteId||
         !redAddress(plan.video[0])||!/^[a-f0-9]{64}$/.test(plan.fingerprint||''))throw Error(stale)
      if(plan.kind==='vide'){
        if(!plan.declared||plan.audio.length!==1||!redAddress(plan.audio[0])||plan.sound?.kind!=='both'||
           !plan.sound.declared||plan.sound.url!==plan.audio[0]||plan.sound.url===plan.video[0]||
           Math.abs(plan.sound.duration-plan.duration)>=.35)throw Error(stale)
      }else if(plan.kind!=='both'||plan.audio.length)throw Error(stale)
    }else if(plan.audio.length||plan.noteId)throw Error(stale)
    return
  }
  const dash=plan.transport==='dash'
  if(dash?page.name!=='哔哩哔哩':plan.transport!=='media'||page.name!=='抖音')throw Error(stale)
  const valid=url=>dash?biliAddress(url,plan.cid):douyinAddress(url)
  if(!Number.isFinite(plan.duration)||plan.duration<=0||plan.duration>86400||
     ![plan.video,plan.audio].every(urls=>Array.isArray(urls)&&urls.length<=4&&urls.every(valid))||
     !plan.video.length||dash&&(!plan.audio.length||!Number.isInteger(plan.width)||plan.width<=0||plan.width>16384)||plan.audio.some(u=>plan.video.includes(u)))throw Error(stale)
}

async function checkTracks(parts,plan){
  if(plan.transport!=='media')return
  const headers=await Promise.all(parts.map(async (part,i)=>plan.trackProofs?.[i]?
    validateMp4(part,plan.trackProofs[i]):
    trackHeader(new Uint8Array(await part.slice(0,16384).arrayBuffer()),true)))
  if((headers.length===1?headers[0]?.kind!=='both':!matches(...headers)||headers[0].id!==plan.mediaId)||
     headers[0]?.height!==plan.height||plan.width&&headers[0]?.width!==plan.width||
     headers.some(h=>Math.abs(h.duration-plan.duration)>.25))
    throw Error('作品标识或时长不一致，请重新选择当前视频。')
}

// One byte counter and one connection budget across both tracks. A failed
// mirror is discarded in full, never joined to bytes from a different one.
export async function siteTracks(job,plan,control){
  validate(job,plan)
  if(job.choiceKey&&plan.transport==='dash'){
    if(job.videoCid&&job.videoCid!==plan.cid||job.verifiedCid&&job.verifiedCid!==plan.cid||
       (await sealChoice(platform(job.url),plan)).choiceKey!==job.choiceKey)throw Error(stale)
  }
  if(job.mediaKey)await checkWorkProof(job.url.split('/').at(-1),plan,job.mediaKey)
  if(!['dash','media','file'].includes(plan.transport))throw Error(stale)
  const stop=new AbortController(),signal=AbortSignal.any([control.signal,stop.signal])
  const streams=plan.audio.length?[plan.video,plan.audio]:[plan.video]
  const counts=streams.map(()=>0),sizes=streams.map(()=>0)
  let active=streams.length
  const lanes=()=>Math.max(1,Math.min(3,control.concurrency||job.concurrency||1))
  const sum=values=>values.reduce((a,b)=>a+b,0)
  const progress=(i,p)=>{
    if(signal.aborted)return
    counts[i]=p.bytes||0
    if(p.total)sizes[i]=p.total
    const bytes=sum(counts),total=sizes.every(Boolean)?sum(sizes):plan.size?plan.size+(plan.sound?.size||0):job.total
    control.progress({bytes,total,ratio:total?Math.min(.99,bytes/total):undefined,canFinish:false,
      message:p.message||'正在高速下载'})
  }
  async function read(urls,i){
    const trackControl={signal,fetch:control.fetch,
      first:control.identifyBlob?blob=>control.identifyBlob('head'+i,blob.slice(0,16384)):undefined,
      ...(control.renewTrack?{renew:async(previous,error)=>{
        progress(i,{message:'正在核对同一作品的新地址'})
        try{return await control.renewTrack(previous,i)}catch{signal.throwIfAborted();throw error}
      }}:{}),wait:()=>control.wait(),noRedirect:true,audio:i===1,
      get concurrency(){return active===1?lanes():i?1:Math.max(1,lanes()-1)},
      recover:async error=>{throw error},progress:p=>progress(i,p)}
    for(const [index,url] of urls.entries()){
      signal.throwIfAborted()
      try{
        const blob=await downloadDirect(url,trackControl)
        await control.identifyBlob?.(i?'audio':'video',blob)
        sizes[i]=blob.size
        active--
        return blob
      }catch(e){
        signal.throwIfAborted()
        if(index+1===urls.length||/HTTP 429|指纹/.test(e.message))throw e
        sizes[i]=0
        progress(i,{message:'正在切换备用视频源'})
      }
    }
  }
  try{
    progress(0,{})
    const parts=[]
    if(lanes()===1){
      for(const [i,urls] of streams.entries())parts.push(await read(urls,i))
    }else parts.push(...await Promise.all(streams.map(read)))
    if(plan.transport==='file'&&plan.trackProofs)
      await Promise.all(parts.map((blob,i)=>validateMp4(blob,plan.trackProofs[i])))
    else if(plan.noteId)await Promise.all(parts.map((blob,i)=>validateRedFile(blob,i?plan.sound:plan)))
    await checkTracks(parts,plan)
    return parts
  }finally{stop.abort()}
}
export async function downloadSite(job,plan,control,timings={}){
  validate(job,plan)
  const start=performance.now()
  if(plan.transport==='native'){
    let merge,received
    const blob=await downloadPlatform(job,control,null,async()=>{received=performance.now()},()=>{merge??=performance.now()})
    timings.downloadMs=Math.round((merge??received)-start)
    timings.mergeMs=merge?Math.round(received-merge):0
    return blob
  }
  if(plan.transport==='playlist'){
    const output=await transferPlaylist(platform(job.url),plan,control,timings,start)
    await verifyMovie(output,plan.duration,job.quality)
    timings.mergeMs=Math.max(0,Math.round(performance.now()-start)-timings.downloadMs)
    return output
  }
  const parts=await siteTracks(job,plan,control)
  await control.wait()
  const received=performance.now(),bytes=parts.reduce((n,p)=>n+p.size,0)
  timings.downloadMs=Math.round(received-start)
  const update=ratio=>{
    control.signal.throwIfAborted()
    control.progress({bytes,total:bytes,canFinish:false,ratio,message:parts.length>1?'正在合并画面和声音':'正在核对音画'})
  }
  update(0)
  const output=parts.length>1?await remux(parts,update,{preferAAC:true,audioTimeline:plan.transport==='media'?plan.audioTimeline:0}):parts[0]
  await verifyMovie(output,plan.duration,job.quality,plan.transport==='dash'?plan.width:undefined)
  timings.mergeMs=Math.round(performance.now()-received)
  if(job.outputHeight){
    const startResize=performance.now()
    const {resizeVideo}=await import('./resize-video.js')
    const resized=await resizeVideo(output,job,plan,control)
    timings.convertMs=Math.round(performance.now()-startResize)
    return resized
  }
  return output
}
