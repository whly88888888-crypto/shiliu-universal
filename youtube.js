// Executed only on an explicitly selected YouTube video in the isolated world.
// No cookies, account data or arbitrary page messages are used.
export function watchInfo(expected){
  const u=new URL(location.href)
  const id=u.pathname==='/watch'?u.searchParams.get('v'):u.pathname.split('/')[2]
  if(id!==expected)return {error:'视频已切换，请重新选择。'}
  const player=document.querySelector('#movie_player')
  const v=player?.querySelector('video')
  if(player?.classList.contains('ad-showing')||player?.classList.contains('ad-interrupting'))
    return {error:'请在广告结束、正片开始后重试。',waiting:true,ad:true}
  if(v?.mediaKeys)return {error:'视频受保护，无法保存。'}
  if(!v?.videoWidth||v.readyState<1||!Number.isFinite(v.duration)||v.duration<=0)
    return {error:'请等正片可以播放后再试。',waiting:true}
  return {duration:v.duration,width:v.videoWidth,height:v.videoHeight,paused:v.paused||v.ended,
    position:v.ended?0:v.currentTime,muted:v.muted,rate:v.playbackRate||1}
}
export function drivePlayer(expected,action,before){
  const u=new URL(location.href)
  const id=u.pathname==='/watch'?u.searchParams.get('v'):u.pathname.split('/')[2]
  if(id!==expected)return {error:'原网页已切换视频，任务已停止。'}
  const player=document.querySelector('#movie_player')
  const v=player?.querySelector('video')
  if(player?.classList.contains('ad-showing')||player?.classList.contains('ad-interrupting')){
    if(action==='restore'){
      if(v){v.muted=before.muted;if(before.paused)v.pause()}
      return {restored:false}
    }
    if(action!=='start')return {error:'播放中断，请重新选择正片。'}
    if(v&&!v.mediaKeys){
      v.muted=true
      if(v.paused&&!v.ended)v.play().catch(()=>{})
    }
    return {waiting:true,ad:true}
  }
  if(v?.mediaKeys)return {error:'视频受保护，无法保存。'}
  if(!v||v.readyState<1||!Number.isFinite(v.duration)||!v.duration)return {waiting:true}
  if(Math.abs(v.duration-before.duration)>Math.max(.6,before.duration*.001))
    return {error:'播放器内容发生变化，未保存。'}
  if(action==='restore'){
    v.pause()
    v.currentTime=Math.max(0,Math.min(v.duration,before.position))
    v.playbackRate=before.rate
    v.muted=before.muted
    if(!before.paused)v.play().catch(()=>{})
    return {restored:true}
  }
  if(action==='start'){
    if(v.currentTime>0.25)v.currentTime=0
    v.muted=true
    v.play().catch(()=>{})
  }
  if(action==='pause'&&!v.paused)v.pause()
  if(action==='resume'&&v.paused&&!v.ended)v.play().catch(()=>{})
  let until=0
  for(let i=0;i<v.buffered.length;i++){
    if(v.buffered.start(i)<=v.currentTime+.5)until=Math.max(until,v.buffered.end(i))
  }
  return {paused:v.paused,ended:v.ended,position:v.currentTime,until,duration:v.duration}
}
export const cleanTitle=title=>String(title||'').replace(/^\s*[（(]\d+[）)]\s*/,'').replace(/\s*[-–—]\s*YouTube\s*$/i,'').trim()||'YouTube 视频'

export async function inspectWatch(tabId,canonical,documentId){
  const id=new URL(canonical).searchParams.get('v')
  const [row]=await chrome.scripting.executeScript({target:{tabId,...(documentId?{documentIds:[documentId]}:{})},func:watchInfo,args:[id]})
  return row?.result||{error:'请先在网页中播放正片。'}
}
