import {hashValue} from './media-proof.js'
import {liveTab,scriptTarget} from './player-pin.js'
import {mediaAddress} from './page-stream.js'
import {platform} from './platform.js'
import {makeSitePlan} from './site-media.js'

// This runs only inside the user-selected player's current document. Limit
// the result to media descriptors. No account state, request bodies or headers.
export function playerMedia(expected){
  const u=new URL(location.href)
  if((u.pathname==='/watch'?u.searchParams.get('v'):u.pathname.split('/')[2])!==expected)return
  const player=document.querySelector('#movie_player'),v=player?.querySelector('video')
  const r=[player?.getPlayerResponse?.(),window.ytInitialPlayerResponse].find(p=>p?.videoDetails?.videoId===expected)
  const data=r?.streamingData
  if(!v||!data||r.playabilityStatus?.status!=='OK'||r.videoDetails.isLiveContent||r.videoDetails.isLive||
     !Number.isFinite(Number(r.videoDetails.lengthSeconds))||
     !Number.isFinite(v.duration)||v.duration<=0||Math.abs(v.duration-Number(r.videoDetails.lengthSeconds))>2||
     player.classList.contains('ad-showing')||player.classList.contains('ad-interrupting'))return
  if(v.mediaKeys||data.licenseInfos?.length)return {protected:true}
  const media=list=>(list||[]).filter(f=>!f.drmFamilies&&!f.drmTrackType&&Number.isSafeInteger(f.itag)&&typeof f.mimeType==='string'&&
    /^(video|audio)\/(mp4|webm)\b/.test(f.mimeType)).slice(0,90).map(f=>({
      itag:f.itag,width:f.width,height:f.height,bitrate:f.bitrate,quality:f.quality,qualityLabel:f.qualityLabel,
      lastModified:f.lastModified,approxDurationMs:f.approxDurationMs,contentLength:f.contentLength,
      xtags:f.xtags,mimeType:f.mimeType,audioChannels:f.audioChannels,fps:f.fps,
      audioQuality:f.audioQuality,isDrc:f.isDrc,defaultAudio:f.audioTrack?.audioIsDefault}))
  const stream=data.serverAbrStreamingUrl
  let address=stream,observed=false
  if(stream){
    const raw=new URL(stream),key=raw.searchParams.get('id')
    for(const e of performance.getEntriesByType('resource').slice(-500).reverse()){
      if(!/^https:\/\/[a-z0-9.-]+\.googlevideo\.com\/videoplayback\?/i.test(e.name))continue
      const current=new URL(e.name)
      if(!key||current.searchParams.get('id')!==key||current.searchParams.get('sabr')!=='1')continue
      address=e.name
      observed=true
      break
    }
  }
  return {observed,address,duration:v.duration,formats:media(data.adaptiveFormats),
    config:r.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig?.videoPlaybackUstreamerConfig,
    version:window.ytcfg?.get?.('INNERTUBE_CLIENT_VERSION')}
}
export async function activeMedia(tab,canonical){
  if(platform(tab.url)?.url!==canonical||platform(tab.url)?.name!=='YouTube')return
  const id=new URL(canonical).searchParams.get('v')
  const [row]=await chrome.scripting.executeScript({target:scriptTarget(tab),world:'MAIN',func:playerMedia,args:[id]})
  if(!row?.result||row.result.protected||JSON.stringify(row.result).length>350000)return
  return {...row.result,id}
}

export function streamProof(m,q){
  const id=new URL(m.address).searchParams.get('id')
  return hashValue([m.id,id,q.height,...[q.video,q.audio].map(f=>[f.itag,f.lastModified,f.contentLength,f.mimeType,f.xtags])])
}
export function streamAddress(address){
  if(!mediaAddress(address))return false
  const url=new URL(address)
  return url.searchParams.get('sabr')==='1'&&!!url.searchParams.get('id')&&
    !['yt_live_broadcast','yt_premiere_broadcast'].includes(url.searchParams.get('source'))
}
const sizeOf=f=>Number.isSafeInteger(+f.contentLength)&&+f.contentLength>0?+f.contentLength:0
const avc=f=>/avc[13]\./.test(f.mimeType)
const aac=f=>/mp4a/.test(f.mimeType)
const preference=f=>Number(f.defaultAudio===true)*4+Number(!f.isDrc)*2+Number(aac(f))
export function fastOptions(m){
  if(!m||m.protected||!streamAddress(m.address)||!Number.isFinite(m.duration)||m.duration<=0||
     typeof m.config!=='string'||!m.config||m.config.length>200000||!Array.isArray(m.formats))return []
  const valid=m.formats.filter(f=>Number.isSafeInteger(f?.itag)&&f.itag>0&&
    typeof f.mimeType==='string'&&f.mimeType.length<200&&/^\d{1,22}$/.test(f.lastModified)&&
    !f.drmFamilies&&!f.drmTrackType&&(!f.approxDurationMs||Math.abs(f.approxDurationMs/1000-m.duration)<Math.max(2,m.duration*.005)))
  const audio=valid.filter(f=>/^audio\/(mp4|webm)\b/.test(f.mimeType)&&/mp4a|opus/.test(f.mimeType))
    .sort((x,y)=>preference(y)-preference(x)||y.bitrate-x.bitrate)[0]
  if(!audio)return []
  const videos=valid.filter(f=>/^video\/(mp4|webm)\b/.test(f.mimeType)&&/avc[13]|vp09|vp9|av01/.test(f.mimeType)&&
     Number.isInteger(f.height)&&f.height>0&&f.height<=16384)
    .sort((x,y)=>y.height-x.height||Number(avc(y))-Number(avc(x))||y.bitrate-x.bitrate)
  const seen=new Set(),result=[]
  for(const v of videos){
    if(seen.has(v.height))continue
    seen.add(v.height)
    const size=sizeOf(v)&&sizeOf(audio)?sizeOf(v)+sizeOf(audio):0
    result.push({height:v.height,size,video:v,audio,codec:avc(v)?'H.264':/av01/.test(v.mimeType)?'AV1':'VP9'})
  }
  return result
}
// Cold pages can advertise video formats before the first CDN response.
// Run in the isolated world and only on a direct download request. A paused
// player is muted briefly and restored, without changing speed or reloading.
export async function preparePlayer(expected,seconds,mediaId){
  const player=document.querySelector('#movie_player')
  const video=player?.querySelector('video')
  function sameMovie(){
    const loc=new URL(location.href)
    if(!['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com'].includes(loc.hostname))return false
    const id=loc.pathname==='/watch'?loc.searchParams.get('v'):loc.pathname.split('/')[2]
    return id===expected&&video&&player.querySelector('video')===video&&!video.mediaKeys&&
      Math.abs(video.duration-seconds)<.65&&!player.classList.contains('ad-showing')&&!player.classList.contains('ad-interrupting')
  }
  if(!sameMovie()||video.ended||!mediaId)return
  const key=Symbol.for('shiliu.prepare.media')
  if(globalThis[key])return
  let address,observer
  function scan(entries){
    for(const {name} of entries){
      if(!/^https:\/\/[a-z0-9.-]+\.googlevideo\.com\/videoplayback\?/i.test(name))continue
      const params=new URL(name).searchParams
      if(params.get('id')===mediaId&&params.get('sabr')==='1')address=name
    }
  }
  scan(performance.getEntriesByType('resource').slice(-500))
  if(address)return address
  const before=video.currentTime,paused=video.paused,muted=video.muted
  const source=video.currentSrc
  const limit=Date.now()+7800
  globalThis[key]=true
  let started=false
  try{
    if(typeof PerformanceObserver==='function'){
      observer=new PerformanceObserver(list=>scan(list.getEntries()))
      observer.observe({type:'resource',buffered:true})
    }
    if(paused){
      video.muted=true
      started=true
      video.play().catch(()=>{})
    }
    while(Date.now()<limit&&sameMovie()){
      if(address)return address
      if(paused&&(video.currentTime-before>3.5||video.currentTime+.5>=seconds))break
      await new Promise(resolve=>setTimeout(resolve,120))
      if(!observer)scan(performance.getEntriesByType('resource').slice(-80))
    }
    if(sameMovie())return address
  }finally{
    observer?.disconnect()
    delete globalThis[key]
    if(started){
      if(sameMovie()&&video.currentSrc===source&&Math.abs(video.currentTime-before)<5){
        video.pause()
        if(Math.abs(video.currentTime-before)>.01)video.currentTime=before
      }
      if(video.muted)video.muted=muted
    }
  }
}

const preparing=new Set()
async function prepareTransport(tab,input,m){
  if(preparing.has(tab.id))throw Error('该页已有任务正在准备，请稍后再试。')
  preparing.add(tab.id)
  try{
    const mediaId=new URL(m.address).searchParams.get('id')
    const [result]=await chrome.scripting.executeScript({target:scriptTarget(tab),world:'ISOLATED',
      func:preparePlayer,args:[m.id,m.duration,mediaId]})
    const current=await activeMedia(tab,input.url)
    if(!current||!streamAddress(current.address)||new URL(current.address).searchParams.get('id')!==mediaId)return
    if(current.observed)return current
    const link=result?.result
    if(streamAddress(link)&&new URL(link).searchParams.get('id')===mediaId)return {...current,address:link,observed:true}
  }finally{preparing.delete(tab.id)}
}
// The selector only sees format choices. Re-read the actual tab at click
// time, and pass a short-lived plan to the engine, outside of the job history.
export async function makeFastPlan(input,allowPrepare=true){
  if(input.transport)return makeSitePlan(input)
  const tab=await liveTab(input)
  if(!tab||!!tab.incognito!==!!input.privateTab||platform(tab.url)?.url!==input.url)
    throw Error('请在当前 YouTube 正片上重新打开拾流。')
  let m=await activeMedia(tab,input.url).catch(()=>null)
  if(m&&!m.observed&&fastOptions(m).some(o=>o.height===input.quality)){
    if(!allowPrepare)return null
    m=await prepareTransport(tab,input,m).catch(()=>null)
    if(!m?.observed)throw Error('还没有收到正片，请在原网页点播放，再试高速下载。')
  }
  const q=fastOptions(m).find(o=>o.height===input.quality)
  if(q&&input.choiceKey&&await streamProof(m,q)!==input.choiceKey)throw Error('播放音画指纹已变化，请重新选择。')
  if(!q)throw Error('所选画质暂不可用，请回到正片重新解析。')
  return {id:m.id,duration:m.duration,version:typeof m.version==='string'?m.version.slice(0,70):undefined,
    address:m.address,config:m.config,formats:[q.video,q.audio],size:q.size}
}

