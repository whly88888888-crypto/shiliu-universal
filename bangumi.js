import {scriptTarget} from './player-pin.js'
import {episodeBase,episodeKey,platform} from './platform.js'

// Runs in the top player document. getManifest reports the player that is
// actually mounted. Server-rendered data can stay on the first episode forever.
export function episodePlayer(key,index){
  const page=new URL(location.href)
  const route=page.pathname.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?bangumi\/play\/((?:ep|ss)[1-9]\d{0,14})\/?$/)
  if(!route||route[1]!==key||!['https://www.bilibili.com','https://m.bilibili.com','https://bilibili.com'].includes(page.origin))return
  const id=x=>/^[1-9]\d{0,14}$/.test(String(x))?Number(x):0
  let live
  try{live=window.player?.getManifest?.()}catch{}
  const ep=window.__INITIAL_STATE__?.epInfo
  const episodeId=id(live?.episodeId||live?.epId||ep?.id)
  const seasonId=id(live?.seasonId||ep?.season_id)
  const cid=id(live?.cid||ep?.cid)
  const season=key.startsWith('ss')
  if(season&&('ss'+seasonId!==key||!episodeId)||!season&&episodeId&&'ep'+episodeId!==key)return {waiting:true}
  const active=document.querySelector('a[class*="activeNumber"][href*="/bangumi/play/ep"]')
  const selected=active?.pathname?.match(/\/bangumi\/play\/ep(\d+)\/?$/)?.[1]
  if(selected&&Number(selected)!==(episodeId||Number(key.slice(2))))return {waiting:true}
  const visible=[...document.querySelectorAll('video')].map(v=>{
    const b=v.getBoundingClientRect()
    const area=Math.max(0,Math.min(innerWidth,b.right)-Math.max(0,b.left))*
      Math.max(0,Math.min(innerHeight,b.bottom)-Math.max(0,b.top))
    return {v,area}
  }).filter(x=>x.area>8000&&getComputedStyle(x.v).visibility!=='hidden')
    .sort((a,b)=>b.area-a.area)
  const v=visible[0]?.v
  if(v&&Number.isInteger(index)&&index>=0&&document.querySelectorAll('video')[index]!==v)return {blocked:'mismatch'}
  if(v?.mediaKeys)return {blocked:'drm'}
  if(!v||visible[1]?.area>=visible[0].area*.8||v.readyState<1||!v.videoWidth||
    !Number.isFinite(v.duration)||v.duration<=0)return {waiting:true}
  return {episodeId:episodeId||Number(key.slice(2)),seasonId,cid,live:!!(live&&episodeId&&cid),
    player:{duration:v.duration,width:v.videoWidth,height:v.videoHeight},
    title:String(document.title||'').replace(/-(?:国创|番剧|动画|电视剧|纪录片|电影|综艺|少儿|其他)-.*$/,'')
      .replace(/[-_ ]+(?:高清.*在线观看|bilibili|哔哩哔哩).*$/i,'').trim().slice(0,105)}
}

// This function is serialized by chrome.scripting, so it has no outside
// dependencies. In MAIN it reads the existing player response. Only if a
// verified live player has moved on do we re-read its own page in ISOLATED.
// No page script is run, no cross-origin redirect or arbitrary URL is accepted.
export async function episodeData(key,expected,refresh,statusOnly=false,source,send=fetch){
  const page=new URL(source||location.href)
  const route=page.pathname.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?bangumi\/play\/((?:ep|ss)[1-9]\d{0,14})\/?$/)
  if(!route||route[1]!==key||!['https://www.bilibili.com','https://m.bilibili.com','https://bilibili.com'].includes(page.origin)||
    !Number.isSafeInteger(expected)||expected<1||key.startsWith('ep')&&key!=='ep'+expected)return
  let response,legacy
  if(refresh){
    const path=page.pathname.replace(/(?:ep|ss)\d+\/?$/,'ep'+expected)
    const res=await send(page.origin+path,{credentials:'same-origin',redirect:'error',
      cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)})
    const max=4*1024*1024
    if(!res.ok||!/^text\/html\b/i.test(res.headers.get('content-type')||'')||Number(res.headers.get('content-length'))>max){
      await res.body?.cancel()
      return {blocked:'refresh'}
    }
    const reader=res.body.getReader(),decoder=new TextDecoder()
    let html='',bytes=0
    try{
      for(;;){
        const {done,value}=await reader.read()
        if(done)break
        if((bytes+=value.length)>max)return {blocked:'refresh'}
        html+=decoder.decode(value,{stream:true})
      }
      html+=decoder.decode()
    }finally{await reader.cancel().catch(()=>{})}
    // Extract precisely the JSON value, not everything up to the next ';'.
    const mark=/\b(?:const|let|var)\s+playurlSSRData\s*=\s*(?=\{)/.exec(html)
    if(!mark)return {blocked:'refresh'}
    const start=mark.index+mark[0].length
    let depth=0,quoted=false
    for(let i=start;i<html.length;i++){
      const c=html[i]
      if(quoted&&c==='\\'){i++;continue}
      if(c==='"'){quoted=!quoted;continue}
      if(quoted)continue
      if(c==='{')depth++
      if(c==='}'&&!--depth){
        const value=JSON.parse(html.slice(start,i+1))
        if(value.status===200)response=value.data
        break
      }
    }
    if(!response)return {blocked:'refresh'}
  }else{
    response=window.__playinfo__||window.__PLAYURL_HYDRATE_DATA__
    legacy=window.__INITIAL_STATE__?.epInfo
  }
  const body=response?.result||response?.data
  const business=body?.play_view_business_info||body?.business
  const episode=business?.episode_info
  const extra=body?.supplement?.ogv_episode_info
  const vi=body?.video_info||body?.videoInfo||body
  const epIds=[episode?.ep_id,episode?.episode_id,extra?.episode_id,body?.ep_id]
    .filter(x=>x!=null).map(Number)
  if(!epIds.length&&legacy?.id)epIds.push(Number(legacy.id))
  if(epIds.some(id=>id!==expected))return {stale:true}
  if(response?.code!=null&&Number(response.code)!==0)return {blocked:'access'}
  if(!body||!epIds.length)return {stale:true}
  const ids=[episode?.cid,body.arc?.cid,body.cid,vi?.cid].filter(x=>x!=null).map(Number)
  if(!ids.length&&Number(legacy?.id)===expected&&legacy.cid)ids.push(Number(legacy.cid))
  const cid=ids[0]
  const flagged=value=>value===true||value===1||value==='1'
  const denied=value=>value===false||value===0||value==='0'
  const drm=t=>t&&[t.is_drm,t.drm_tech_type,t.drm,t.drm_info,t.content_protection].some(x=>!!x&&x!=='0')
  const checks=[body,business,episode,episode?.rights,vi,vi?.rights,extra]
  if(checks.some(drm)||vi?.durl?.some?.(drm))return {blocked:'drm'}
  if(checks.some(t=>t&&(flagged(t.is_preview)||flagged(t.is_trial)||flagged(t.is_preview_video)))||
    body.play_video_type&&body.play_video_type!=='whole')return {blocked:'preview'}
  if(checks.some(t=>t&&(denied(t.can_watch)||denied(t.can_play)||denied(t.allow_download)||denied(t.can_download)||
      flagged(t.is_pay)||flagged(t.need_pay)||flagged(t.area_limit))))return {blocked:'access'}
  if(statusOnly)return
  if(!Number.isSafeInteger(cid)||cid<=0||ids.some(x=>x!==cid))return {blocked:'mismatch'}
  const dash=vi?.dash
  const rows=list=>(Array.isArray(list)?list:[]).slice(0,60).filter(t=>t&&!drm(t)).map(t=>{
    const backup=t.backupUrl||t.backup_url
    return {width:Number(t.width),height:Number(t.height),bandwidth:Number(t.bandwidth),
      codecs:typeof t.codecs==='string'?t.codecs.slice(0,90):'',
      links:[t.baseUrl,t.base_url,...(Array.isArray(backup)?backup.slice(0,5):[])]
        .filter(x=>typeof x==='string'&&x.length<=16384&&x.startsWith('https://'))}
  })
  const video=rows(dash?.video),audio=rows(dash?.audio)
  if(!video.length||!audio.length){
    if(dash?.video?.some?.(drm)||dash?.audio?.some?.(drm))return {blocked:'drm'}
    return {blocked:'tracks'}
  }
  return {episodeId:expected,seasonId:Number(business?.season_info?.season_id||body.supplement?.ogv_season_info?.season_id||0),
    cid,duration:Number(vi.timelength)/1000||Number(dash.duration),video,audio}
}

const explanations={
  drm:'本集受保护（DRM），拾流无法下载。请使用平台提供的离线功能。',
  access:'本集有播放权限或下载限制，请在原网页核对可用范围。',
  preview:'当前只有试看片段，无法下载完整正片。',
  mismatch:'分集与播放器信息不一致，请等正片开始后重新解析。',
  refresh:'未能更新当前集。请刷新番剧网页，待正片开始后再打开拾流。',
  tracks:'本集没有可配对的完整画面和声音，请确认正片能播放后重新解析。'
}
function check(result){
  if(result?.blocked)throw Error(explanations[result.blocked]||explanations.mismatch)
}
async function inject(tab,func,args,world='MAIN'){
  const [row]=await chrome.scripting.executeScript({target:scriptTarget(tab),world,func,args})
  return row?.result
}
export async function seasonPage(tab,page){
  const key=episodeKey(page?.url)
  if(!key.startsWith('ss'))return page
  const live=await inject(tab,episodePlayer,[key,tab.playerIndex??null])
  if(!live?.live||'ss'+live.seasonId!==key||!Number.isSafeInteger(live.episodeId))return page
  return platform(episodeBase+'ep'+live.episodeId)||page
}
export async function episodeMetadata(tab,page,signal){
  const key=episodeKey(platform(tab.url)?.url),target=episodeKey(page.url)
  if(!key||!target.startsWith('ep')||key.startsWith('ep')&&key!==target)return {waiting:true}
  const expected=Number(target.slice(2))
  const live=await inject(tab,episodePlayer,[key,tab.playerIndex??null])
  check(live)
  if(!live?.player||live.episodeId!==expected){
    // Some gated pages never attach a video element. Prefer their actual
    // refusal over a thirty-second spinner, without making a network request.
    const reason=await inject(tab,episodeData,[key,expected,false,true])
    check(reason)
    return {waiting:true}
  }
  signal?.throwIfAborted()
  let meta=await inject(tab,episodeData,[key,expected,false])
  check(meta)
  if(meta?.stale&&live.live){
    signal?.throwIfAborted()
    try{meta=await inject(tab,episodeData,[key,expected,true],'ISOLATED')}
    catch{throw Error(explanations.refresh)}
    check(meta)
    if(!meta||meta.stale)throw Error(explanations.mismatch)
  }
  signal?.throwIfAborted()
  if(!meta||meta.stale)return {waiting:true}
  if(meta.episodeId!==expected||live.cid&&meta.cid!==live.cid||
    live.seasonId&&meta.seasonId&&live.seasonId!==meta.seasonId)throw Error(explanations.mismatch)
  if(!Number.isFinite(meta.duration)||meta.duration<=0||meta.duration>86400)throw Error(explanations.tracks)
  if(Math.abs(live.player.duration-meta.duration)>1.5)return {waiting:true}
  const current=await inject(tab,episodePlayer,[key,tab.playerIndex??null])
  check(current)
  if(!current?.player||current.episodeId!==expected||current.cid!==live.cid||
     current.seasonId!==live.seasonId||Math.abs(current.player.duration-meta.duration)>1.5)return {waiting:true}
  return {...meta,matched:true,player:current.player,title:current.title||'哔哩哔哩 EP'+expected}
}
