import {platform} from './platform.js'
import {scriptTarget,readPlayer} from './player-pin.js'

export const isBiliVideo=page=>page?.name==='哔哩哔哩'&&page.url.startsWith('https://www.bilibili.com/video/')
export const changedBili='主播放器与视频信息不一致，请等当前视频加载完成后重新解析。'

// Serialized into the main world. Read only the primary player, never a
// recommendation card's title, href, thumbnail or hover-preview duration.
export function inspectBili(withTracks=false,requestedCid=0,playerIndex){
  const loc=new URL(location.href)
  const route=loc.pathname.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?video\/(BV[A-Za-z0-9]{10}|av\d{1,16})\/?$/)?.[1]
  if(!route||!['https://www.bilibili.com','https://m.bilibili.com','https://bilibili.com'].includes(loc.origin))return
  const positive=x=>Number.isSafeInteger(+x)&&+x>0?+x:0
  const bvid=x=>typeof x==='string'&&/^BV[A-Za-z0-9]{10}$/.test(x)?x:''
  const text=x=>typeof x==='string'?x.trim().replace(/\s+/g,' ').slice(0,180):''
  const norm=x=>text(x).normalize('NFKC').replace(/\s/g,'')
  const heading=text(document.querySelector('h1.video-title, .video-info-title h1, h1')?.textContent)
  const root=document.querySelector('#bilibili-player')||document.querySelector('#bofqi')||document
  const visible=[...root.querySelectorAll('video')].filter(el=>!el.closest('.video-page-card,.recommend-list-v1,.video-page-special-card,.rec-list,.video-card-ad-small,.bili-video-card')&&
    (!el.checkVisibility||el.checkVisibility({visibilityProperty:true,opacityProperty:true})))
    .map(v=>({v,area:v.clientWidth*v.clientHeight})).filter(x=>x.area>=8000).sort((a,b)=>b.area-a.area)
  const v=visible[0]?.v
  if(v&&Number.isInteger(playerIndex)&&playerIndex>=0&&document.querySelectorAll('video')[playerIndex]!==v)
    return {conflict:true}
  if(v?.mediaKeys)return {protected:true}
  if(!v||visible[1]?.area>=visible[0].area*.8||!v.videoWidth||v.readyState<1||!Number.isFinite(v.duration)||v.duration<=0)return {waiting:true}
  const player={width:v.videoWidth,height:v.videoHeight,duration:v.duration}
  let live
  try{live=window.player?.getManifest?.()}catch{}
  const data=window.__INITIAL_STATE__?.videoData
  const meta=window.__playinfo__?.data
  const parts=Array.isArray(data?.pages)?data.pages:[]
  const bv=bvid(live?.bvid),aid=positive(live?.aid),cid=positive(live?.cid),p=positive(live?.p)
  const stateBV=bvid(data?.bvid),stateAid=positive(data?.aid)
  const sameState=!!data&&(!bv||bv===stateBV)&&(!aid||aid===stateAid)
  const routePart=positive(loc.searchParams.get('p')||1)
  const id=bv||(sameState&&stateBV)||(aid?'av'+aid:'')
  const part=p||(sameState&&parts.find(e=>+e.cid===cid)?.page)||routePart
  const which=sameState&&parts.find(e=>+e.page===part)
  const stateCid=positive(which?.cid||(part===1&&data?.cid))
  const activeCid=cid||stateCid
  const title=heading||(sameState?text(data.title):'')
  const routeMatches=(id===route||'av'+(aid||stateAid)===route)&&part===routePart
  const info={route,live:bv,initial:stateBV,cid:activeCid,part,title,player}
  if(!id||!activeCid||!part||part>9999||!title||!Number.isInteger(part))return {...info,waiting:true}
  const titleMatches=!!heading&&!!data?.title&&norm(heading)===norm(data.title)
  // During a recommendation transition the address may update first. Only
  // prefer the mounted video if the heading, page record and live CID agree.
  if((id===route||'av'+(aid||stateAid)===route)&&part!==routePart)return {...info,conflict:true}
  if(!routeMatches&&!(sameState&&titleMatches&&cid&&cid===stateCid&&(bv||aid)))return {...info,conflict:true}
  if(sameState&&((stateCid&&cid&&stateCid!==cid)||(heading&&data?.title&&!titleMatches)))return {...info,conflict:true}
  if(!sameState&&(!bv||!cid||!heading))return {...info,conflict:true}
  const seconds=Number(which?.duration||(parts.length<=1&&sameState&&data?.duration))
  if(seconds>0&&Math.abs(seconds-v.duration)>2)return {...info,conflict:true}
  // A heading can still describe the previous video, even after both the
  // URL and the playing media have changed. Offer that source only if the
  // original single-part record still identifies the heading precisely.
  const priorCid=positive(parts[0]?.cid||data?.cid)
  const priorSeconds=Number(parts[0]?.duration||data?.duration)
  const previous=!sameState&&titleMatches&&Number.isFinite(priorSeconds)&&priorSeconds<=86400&&stateBV&&stateBV!==id&&parts.length<=1&&priorCid&&priorCid!==activeCid&&priorSeconds>0?
    {id:stateBV,cid:priorCid,part:1,title:heading,player:{duration:priorSeconds},original:true,anchor:activeCid,matched:true}:null
  const matched=!!(sameState&&stateCid===activeCid)
  if((matched||previous&&previous.cid===requestedCid)&&(meta?.is_drm||meta?.drm_tech_type>0||meta?.is_preview||meta?.is_pay||meta?.durl?.some?.(t=>t.drm)||data?.rights?.is_drm))return {protected:true}
  const result=previous&&previous.cid===requestedCid?{...previous,route,live:bv,initial:stateBV,duration:meta?.timelength/1000||meta?.dash?.duration||priorSeconds}:
    {...info,id,matched,routeMatches,previous,partTitle:text(which?.part),duration:meta?.timelength/1000||meta?.dash?.duration||v.duration}
  if(!withTracks||!result.matched)return result
  const list=rows=>(Array.isArray(rows)?rows:[]).filter(x=>x&&!x.drm&&!x.drm_info&&!x.is_drm).slice(0,48).map(x=>{
    const backup=x.backupUrl||x.backup_url
    return {width:x.width,height:x.height,codecs:x.codecs,bandwidth:x.bandwidth,id:x.id,
      links:[x.baseUrl,x.base_url,...(Array.isArray(backup)?backup.slice(0,5):[])].filter(s=>typeof s==='string'&&s.length<16384&&s.startsWith('https://'))}
  })
  return {...result,video:list(meta?.dash?.video),audio:list(meta?.dash?.audio)}
}

export function videoPage(route,m){
  if(!m||m.waiting||m.conflict||m.protected)return {...route,bili:m||{waiting:true}}
  if(!/^(?:BV[A-Za-z0-9]{10}|av\d{1,16})$/.test(m.id||'')||!Number.isSafeInteger(m.cid)||m.cid<=0||
     !Number.isInteger(m.part)||m.part<1||m.part>9999||!m.title||!(m.player?.duration>0))
    return {...route,bili:{conflict:true}}
  const url='https://www.bilibili.com/video/'+m.id+'/'+(m.part>1?'?p='+m.part:'')
  return {...platform(url),bili:m}
}
export async function biliSnapshot(tab,tracks=false,requestedCid=0,signal){
  // The mounted player can briefly lose its decoded dimensions during
  // initialisation. A conflict, a different part or a new document stops us.
  const target=scriptTarget(tab)
  let value
  for(const delay of (tracks||requestedCid?[0,160,320,480,720,900]:[0])){
    if(delay)await new Promise(done=>setTimeout(done,delay))
    signal?.throwIfAborted()
    const [row]=await chrome.scripting.executeScript({target,world:'MAIN',func:inspectBili,args:[tracks,requestedCid,tab.playerIndex??null]})
    value=row?.result
    if(!value?.waiting||value.conflict||value.protected||requestedCid&&value.cid&&value.cid!==requestedCid)break
  }
  return value
}
export function verifyBili(page,cid){
  const m=page?.bili
  if(m?.protected)throw Error('视频受保护，无法下载。')
  if(!m||m.conflict||m.waiting||!m.id||!m.cid||m.cid!==cid)throw Error(changedBili)
  return m
}
export function checkNativeTitle(page,data){
  const current=verifyBili(page,page.bili?.cid)
  const clean=s=>String(s||'').normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'').toLowerCase()
  const name=clean(data?.title),main=clean(current.title),part=clean(current.partTitle)
  // A stale heading belongs to a separately verified source. When the user
  // explicitly picks the live player, its canonical ID, CID and duration
  // are the binding. The old heading must not be compared to the new title.
  const explicitlyLive=current.previous&&!current.title&&current.live===current.id&&current.routeMatches&&
    current.cid!==current.previous.cid&&name!==clean(current.previous.title)
  if(!name||!explicitlyLive&&(!main||!(name===main||part&&(name===part||name===main+part||name===main+'p'+current.part+part)))||
     !Number.isFinite(data.duration)||Math.abs(data.duration-current.player.duration)>2)throw Error('本机助手返回了不同的视频，已停止。请在主播放器重新解析。')
}

// Re-read one canonical page on the current Bilibili origin after an SPA
// navigation. Parse bounded JSON only. No scripts, headers or account fields
// from the response are returned to the extension.
export async function refreshBili(id,part,cid,source,send=fetch){
  const origin=source?new URL(source):location
  if(!['https://www.bilibili.com','https://m.bilibili.com','https://bilibili.com'].includes(origin.origin)||
    !/^(?:BV[A-Za-z0-9]{10}|av\d{1,16})$/.test(id)||!Number.isInteger(part)||part<1||part>9999||
    !Number.isSafeInteger(cid)||cid<1)return
  const prefix=origin.pathname.match(/^\/([a-z]{2}(?:-[A-Za-z]{2,4})?)\/video\//)?.[1]
  const path=(prefix?'/'+prefix:'')+'/video/'+id+'/'+(part>1?'?p='+part:'')
  const opts={redirect:'manual',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)}
  let res=await send(origin.origin+path,opts)
  if(!prefix&&res.type==='opaqueredirect')res=await send(origin.origin+'/zh-Hans'+path,opts)
  const max=4*1024*1024
  if(!res.ok||!/^text\/html\b/i.test(res.headers.get('content-type')||'')||Number(res.headers.get('content-length'))>max){
    await res.body?.cancel()
    return
  }
  const reader=res.body.getReader(),decoder=new TextDecoder()
  let html='',bytes=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if((bytes+=value.length)>max)return
      html+=decoder.decode(value,{stream:true})
    }
    html+=decoder.decode()
  }finally{await reader.cancel().catch(()=>{})}
  function json(re){
    const match=re.exec(html)
    if(!match)return
    const first=match.index+match[0].length
    let quoted=false,depth=0
    for(let i=first;i<html.length;i++){
      const c=html[i]
      if(quoted&&c==='\\'){i++;continue}
      if(c==='"'){quoted=!quoted;continue}
      if(quoted)continue
      if(c==='{')depth++
      if(c==='}'&&!--depth)return JSON.parse(html.slice(first,i+1))
    }
  }
  const data=json(/\bwindow\.__INITIAL_STATE__\s*=\s*(?=\{)/)?.videoData
  const play=json(/\bwindow\.__playinfo__\s*=\s*(?=\{)/)
  const which=Array.isArray(data?.pages)&&data.pages.find(e=>+e.page===part)
  if(!data||!(data.bvid===id||'av'+data.aid===id)||+(which?.cid||(part===1&&data.cid))!==cid)return {conflict:true}
  const meta=play?.data
  if((play?.code!=null&&+play.code!==0)||data.rights?.is_drm||meta?.is_drm||meta?.drm_tech_type>0||
      meta?.is_preview||meta?.is_pay||meta?.durl?.some?.(t=>t.drm))return {protected:true}
  const tracks=rows=>(Array.isArray(rows)?rows:[]).filter(x=>x&&!x.drm&&!x.is_drm&&!x.drm_info).slice(0,48).map(t=>{
    const backup=t.backupUrl||t.backup_url
    return {width:t.width,height:t.height,codecs:t.codecs,bandwidth:t.bandwidth,
      links:[t.baseUrl,t.base_url,...(Array.isArray(backup)?backup.slice(0,5):[])]
        .filter(u=>typeof u==='string'&&u.length<16384&&u.startsWith('https://'))}
  })
  return {id,part,cid,matched:true,title:String(data.title||'').trim().slice(0,180),partTitle:String(which?.part||'').slice(0,180),
    duration:meta?.timelength/1000||meta?.dash?.duration||Number(which?.duration||data.duration),
    video:tracks(meta?.dash?.video),audio:tracks(meta?.dash?.audio)}
}

export async function verifiedPageData(tab,m,signal){
  signal?.throwIfAborted()
  const [row]=await chrome.scripting.executeScript({target:scriptTarget(tab),world:'ISOLATED',func:refreshBili,args:[m.id,m.part,m.cid]}).catch(()=>[])
  signal?.throwIfAborted()
  const fresh=row?.result
  if(fresh?.protected)throw Error('视频受保护或当前无法获取完整正片。')
  if(fresh?.conflict)throw Error(changedBili)
  if(!fresh?.title)return
  if(fresh.cid!==m.cid||fresh.id!==m.id||fresh.part!==m.part||!Number.isFinite(fresh.duration)||Math.abs(fresh.duration-m.player.duration)>2)throw Error(changedBili)
  return {...fresh,player:m.player}
}

// Some Bilibili pages replace the entire document while the selector is
// open. A stale element in the same document must never be retargeted.
// The caller must still reconstruct the plan and compare both track IDs.
export function sameBiliPage(value,canonical){
  const page=platform(value)
  return isBiliVideo(page)&&page.url.replace(/\?p=1$/,'')===canonical
}
export async function restoreBiliPlayer(tab,pin,input){
  if(!pin||pin.frameId!==0||!tab||tab.id!==input.tabId||!input.fast||input.transport!=='dash'||
     input.anchorCid||!Number.isSafeInteger(input.videoCid)||input.videoCid<=0||
     !/^[0-9a-f]{64}$/.test(input.choiceKey||'')||!sameBiliPage(tab.url,input.url))throw Error(changedBili)
  for(const delay of [0,200,350,500,700,850,1000,1200,1400]){
    if(delay)await new Promise(done=>setTimeout(done,delay))
    const current=await chrome.tabs.get(tab.id)
    if(!sameBiliPage(current.url,input.url)||!!current.incognito!==!!tab.incognito)throw Error(changedBili)
    const [row]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:inspectBili,args:[false,0,null]}).catch(()=>[])
    if(!row)continue
    if(row.frameId!==0||!row.documentId||row.documentId===pin.documentId)throw Error(changedBili)
    const m=row.result
    if(m?.protected||m?.conflict||m?.cid&&m.cid!==input.videoCid)throw Error(changedBili)
    if(!m||m.waiting)continue
    const page=videoPage(platform(current.url),m)
    if(page.url!==input.url||m.original||m.previous||!m.matched||verifyBili(page,input.videoCid).cid!==input.videoCid)throw Error(changedBili)
    const next={...pin,documentId:row.documentId}
    const ready=await chrome.tabs.sendMessage(tab.id,{action:'auto-pin',key:next.key,restoreBili:true},
      {documentId:next.documentId}).catch(()=>false)
    if(!ready)continue
    const sample=await readPlayer(current,next)
    if(!sample.focused||!sample.primary)throw Error(changedBili)
    return next
  }
  throw Error(changedBili)
}
