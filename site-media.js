import {hashValue,mp4Proof,mediaRoute} from './media-proof.js'
import {boundAddress,samePlayerBytes,conflictingWork,checkVisibleBytes,confirmWork} from './feed-identity.js'
import {sessionFetch} from './session-fetch.js'
import {refreshBili,verifiedPageData,isBiliVideo,biliSnapshot,verifyBili,videoPage,changedBili} from './bili-video.js'
import {liveTab,scriptTarget} from './player-pin.js'
import {episodeKey,platform} from './platform.js'
import {episodeData,episodeMetadata,seasonPage} from './bangumi.js'
import {redOptions,fitsRedPlayer,noteMedia} from './rednote.js'
import {playlistAddress,playlistOptions,playlistProof} from './site-playlist.js'
import {douyinPlayback,douyinAddress,matchDouyin,declaredChoices,linkedChoices} from './douyin.js'
export {douyinAddress,matchDouyin} from './douyin.js'
import {inspectMp4} from './mp4-inspect.js'

// Executed only when a user opens the selector. Read media metadata for
// the visible player. Ignore hidden and adjacent preloaded clips.
export function selectedPlayer(site,expected,part,index){
  const area=v=>{
    const b=v.getBoundingClientRect()
    return Math.max(0,Math.min(b.right,innerWidth)-Math.max(b.left,0))*
      Math.max(0,Math.min(b.bottom,innerHeight)-Math.max(b.top,0))
  }
  // Only a visible, blocking notice on the real page establishes a gate.
  // A normal sign-in option such as “验证码登录” is not a challenge.
  if(site==='抖音'&&expected){
    const verify='抖音网页要求验证，请在网页完成后点「重新解析」。'
    if(/^(?:抖音[- ]*)?(?:安全验证|访问验证)(?:$|[ -])/.test(document.title?.trim()))return {gate:verify}
    for(const el of document.querySelectorAll('[role="dialog"],#captcha_container,[id^="verify-bar"],[data-e2e="login-mask"]')){
      if(!area(el)||el.getAttribute?.('aria-hidden')==='true')continue
      const style=getComputedStyle(el)
      if(style.visibility==='hidden'||style.opacity==='0')continue
      const text=(el.innerText||'').replace(/\s/g,'')
      if(el.id==='captcha_container'||el.id?.startsWith('verify-bar')||
         /安全验证|请完成验证|验证后(?:才能|才可|继续)?(?:观看|播放|访问)|拖动滑块完成/.test(text))return {gate:verify}
      if(/登录后(?:方可|才能|才可|可|即可|继续)?(?:观看|播放|访问)|请先登录以继续|请登录后继续/.test(text))
        return {gate:'抖音网页要求登录，请在网页登录后点「重新解析」。'}
    }
  }
  const pinned=Number.isInteger(index)&&index>=0
  const players=[...document.querySelectorAll('video')].filter((v,i)=>(!pinned||i===index)&&area(v)>8000&&v.videoWidth&&
    v.readyState>=1&&(Number.isFinite(v.duration)&&v.duration>0||site==='小红书'&&v.closest('.player-container'))&&
    getComputedStyle(v).visibility!=='hidden')
    .sort((a,b)=>area(b)-area(a))
  const v=players[0]
  if(players[1]&&area(players[1])>=area(v)*.8)return
  if(v?.mediaKeys)return {protected:true}
  const page=new URL(location.href)
  const useUrl=s=>typeof s==='string'&&s.length<16384&&s.startsWith('https://')?s:''
  const player=v?{height:v.videoHeight,width:v.videoWidth,duration:v.duration,current:useUrl(v.currentSrc),
    links:[v.currentSrc,v.src,...[...v.querySelectorAll('source')].map(n=>n.src)].map(useUrl).filter(Boolean)}:null
  if(!player){
    if(site==='小红书'&&document.querySelector('.player-container'))return {waiting:true}
    return
  }
  if(site==='小红书'){
    const id=page.pathname.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?$/)?.[1]
    if(!id||id!==expected)return
    const root=v.closest('.player-container')
    if(!Number.isFinite(player.duration)||player.duration<=0){
      const clock=root?.querySelector('.xgplayer-time')
      const labels=clock?[...clock.querySelectorAll('span')].filter(n=>!n.classList.contains('xgplayer-time-current')):[]
      const total=labels.at(-1)?.textContent?.trim().replace(/^\/\s*/,'')
      if(!total||!/^(?:\d{1,2}:)?\d{1,2}:[0-5]\d$/.test(total))return {waiting:true}
      const seconds=total.split(':').reduce((n,value)=>n*60+Number(value),0)
      if(seconds<1)return {waiting:true}
      if(seconds>86400)return
      player.duration=seconds
      player.rounded=true
    }
    const title=(root?.closest('.note-detail-mask')?.querySelector('#detail-title, .note-content .title, h1')?.innerText||
      document.title?.replace(/\s*[-|]\s*(?:小红书|rednote).*$/i,'')||'小红书视频').trim().slice(0,100)
    const resources=performance.getEntriesByType('resource').slice(-1000).map(e=>e.name)
      .filter(l=>/^https:\/\/[a-z0-9-]+\.xhscdn\.com\//i.test(l)&&l.length<=16384).slice(-60)
    return {noteId:id,player,title,resources,cdn:resources.filter(l=>/\.m3u8(?:\?|$)/i.test(l))}
  }
  if(site==='X'){
    const post=v.closest('article')
    const links=post?[...post.querySelectorAll('a[href*="/status/"]')]:[]
    if(links.length&&!links.some(a=>a.pathname?.split('/')[3]===expected))return
  }
  if(site!=='抖音'){
    const cdn=performance.getEntriesByType('resource').slice(-1200).map(e=>e.name)
      .filter(l=>/^https:\/\/[^/]+\/[^?#]*\.m3u8(?:\?|$)/i.test(l)&&l.length<=16384).slice(-24)
    return {player,cdn}
  }
  const card=v.closest('[data-e2e-vid]')
  const active=card?.getAttribute('data-e2e-vid')
  const address=page.searchParams.get('modal_id')||page.pathname.match(/^\/video\/(\d+)\/?$/)?.[1]
  const id=active||address
  if(!/^\d{10,22}$/.test(id||'')||active&&address&&active!==address||expected&&expected!==id)return
  if(!expected)return {id}
  const title=card?.querySelector('[data-e2e="video-desc"], [data-e2e="feed-video-desc"], [data-e2e="video-title"], [data-e2e="feed-video-title"]')
    ?.innerText?.split(/[#\n]/).map(s=>s.trim()).find(Boolean)?.slice(0,80)
  const cdn=performance.getEntriesByType('resource').slice(-900).map(e=>e.name)
    .filter(l=>/^https:\/\/[a-z0-9.-]+\.(?:douyinvod|zjcdn)\.com\//i.test(l)&&l.length<=16384).slice(-60)
  if(v.currentSrc?.startsWith('blob:'))player.blob=true
  return {id,player,cdn,title}
}

export async function selectedPage(tab,requestedCid=0){
  const direct=platform(tab?.url)
  if(isBiliVideo(direct)){
    const m=await biliSnapshot(tab,false,requestedCid).catch(()=>null)
    return videoPage(direct,m)
  }
  if(direct)return seasonPage(tab,direct)
  if(!tab||!/^https:\/\/(?:www\.)?douyin\.com\//i.test(tab.url))return direct
  const [row]=await chrome.scripting.executeScript({target:scriptTarget(tab),world:'ISOLATED',
    func:selectedPlayer,args:['抖音','',1,tab.playerIndex??null]})
  const id=row?.result?.id
  return /^\d{10,22}$/.test(id||'')?platform('https://www.douyin.com/video/'+id):null
}
export async function siteMetadata(tab,page,signal){
  if(episodeKey(page.url))return episodeMetadata(tab,page,signal)
  if(isBiliVideo(page)){
    const m=await biliSnapshot(tab,true,page.bili?.cid||page.requestedCid||0,signal)
    if(m?.protected)return m
    if(m?.waiting||m?.conflict||!m)throw Error(changedBili)
    if(m.id){
      const now=videoPage(page,m)
      if(now.url!==page.url)throw Error(changedBili)
      const identity=verifyBili(now,page.bili?.cid||page.requestedCid||m.cid)
      if(identity.anchor!==(page.bili?.anchor||page.anchorCid))throw Error(changedBili)
      if(!m.matched||!dashOptions(m).length){
        const fresh=page.verified||await verifiedPageData(tab,m,signal)
        if(fresh){
          const latest=await selectedPage(tab,m.cid)
          if(latest?.url!==page.url)throw Error(changedBili)
          verifyBili(latest,m.cid)
          return fresh
        }
      }
    }
    return m
  }
  const u=new URL(page.url)
  const expected=u.pathname.split('/').filter(Boolean).at(-1)
  const part=Number(u.searchParams.get('p')||1)
  const target=scriptTarget(tab)
  const [[row],[details]]=await Promise.all([
    chrome.scripting.executeScript({target,world:'ISOLATED',
      func:selectedPlayer,args:[page.name,expected,part,tab.playerIndex??null]}),
    page.name==='小红书'||page.name==='抖音'?chrome.scripting.executeScript({target,world:'MAIN',
      func:page.name==='抖音'?douyinPlayback:noteMedia,args:[expected,0,tab.playerIndex??null]}).catch(()=>[]):[]
  ])
  if(details?.result?.protected)return {protected:true}
  if(page.name==='抖音'&&row?.result?.id===expected&&details?.result?.id===expected&&Array.isArray(details.result.urls)){
    const declared=unique(details.result.urls.slice(0,24).filter(douyinAddress))
    const title=typeof details.result.title==='string'?details.result.title.trim().slice(0,80):''
    const mediaIds=(Array.isArray(details.result.mediaIds)?details.result.mediaIds:[])
      .filter(id=>typeof id==='string'&&/^[A-Za-z0-9_-]{32}$/.test(id)).slice(0,8)
    return {...row.result,declared,mediaIds,title:row.result.title||title}
  }
  if(row?.result?.noteId&&details?.result?.id===row.result.noteId)
    return {...row.result,renditions:details.result.renditions}
  return row?.result
}

const dimension=h=>Number.isInteger(h)&&h>0&&h<=16384
const duration=d=>Number.isFinite(d)&&d>0&&d<=86400
const unique=rows=>[...new Set(rows)]
export function biliAddress(value,cid){
  if(typeof value!=='string'||value.length>16384||!Number.isSafeInteger(cid)||cid<=0)return false
  try{
    const u=new URL(value)
    if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return false
    if(!/^[a-z0-9.-]+\.bilivideo\.(com|cn)$/.test(u.hostname)&&
       !/^upos-(sz|hz)-mirrorakam\.akamaized\.net$/.test(u.hostname))return false
    const parts=u.pathname.split('/')
    const file=parts.at(-1),visibleId=/^(\d+)[-_]/.exec(file)?.[1]
    return /\.m4s$/i.test(file)&&(visibleId?visibleId===String(cid):parts.at(-2)===String(cid))
  }catch{return false}
}
export function dashOptions(m){
  if(!m?.matched||m.protected||!duration(m.duration)||!Array.isArray(m.audio)||!Array.isArray(m.video)||
    m.player&&Math.abs(m.player.duration-m.duration)>1.5)return []
  const links=t=>unique((Array.isArray(t.links)?t.links:[]).filter(l=>biliAddress(l,m.cid))).slice(0,4)
  const byRate=(a,b)=>b.bandwidth-a.bandwidth
  const sound=m.audio.filter(t=>/^mp4a\b/i.test(t?.codecs)&&!t.drm&&links(t).length).sort(byRate)[0]
  if(!sound)return []
  const list=new Map()
  const codec=t=>/^avc[13]\b/i.test(t?.codecs)?'H.264':
    m.episodeId&&/^(?:hvc1|hev1)\b/i.test(t?.codecs)?'HEVC':
    m.episodeId&&/^av01\b/i.test(t?.codecs)?'AV1':''
  const rank=t=>['H.264','HEVC','AV1'].indexOf(codec(t))
  for(const v of m.video.filter(t=>codec(t)&&!t.drm&&dimension(t.height)&&dimension(t.width))
    .sort((a,b)=>rank(a)-rank(b)||byRate(a,b))){
    const video=links(v),audio=links(sound)
    if(!video.length||list.has(v.height)||video.some(l=>audio.includes(l)))continue
    const n=Math.round((Number(v.bandwidth)+Number(sound.bandwidth))*m.duration/8)
    list.set(v.height,{transport:'dash',width:v.width,height:v.height,codec:codec(v),duration:m.duration,cid:m.cid,video,audio,
      ...(m.title?{title:m.title}:{}),...(m.episodeId?{episodeId:m.episodeId,displayDuration:m.player?.duration}:{}),
      size:Number.isSafeInteger(n)&&n>0?n:0})
  }
  return [...list.values()].sort((a,b)=>b.height-a.height)
}
async function siteOptions(tab,page,signal,onTracks,probeCache){
  if(!page||page.name==='YouTube')return []
  const m=await siteMetadata(tab,page,signal)
  if(!m)return []
  if(m.gate)throw Error(m.gate)
  if(m.waiting)return null
  if(m.protected)throw Error('视频受保护，无法下载。')
  if(tab.selectedWork&&m.id!==tab.selectedWork)throw Error('当前抖音作品已切换。')
  if(page.name==='哔哩哔哩'){
    const choices=dashOptions(m)
    if(m.episodeId&&!choices.length)throw Error('本集没有可安全合并的音视频轨道，请重新解析。')
    return choices
  }
  if(!m.player)return []
  const key='media:'+tab.id
  const items=(await chrome.storage.session.get(key))[key]||[]
  if(page.name==='小红书'){
    if(!m.noteId)return []
    const files=await redOptions(page,m,items,signal)
    if(files.length)return files
    return playlistOptions(page,m,items,signal)
  }
  if(page.name!=='抖音'){
    // Use only the selected HTML player's actual src. A file merely seen
    // in the tab may be an advertisement, a thumbnail or a different post.
    const {current,height,duration:seconds}=m.player
    if(dimension(height)&&duration(seconds)&&playlistAddress(page.name,current)&&
       (/\.mp4$/i.test(new URL(current).pathname)||
        items.some(x=>x.url===current&&x.type==='direct'&&x.format==='mp4'))){
      const item=items.find(x=>x.url===current)
      return [{height,codec:'MP4',size:item?.size||0,duration:seconds,transport:'file',video:[current],audio:[]}]
    }
    return playlistOptions(page,m,items,signal)
  }
  return douyinOptions(tab,page,m,items,signal,onTracks,probeCache)
}
export async function douyinOptions(tab,page,m,items,signal,onTracks,probeCache){
  if(!m?.player||m.protected||page.url!=='https://www.douyin.com/video/'+m.id)return []
  if(m.player.current&&conflictingWork(m.player.current,m))return []
  const declared=m.declared||[]
  const detail=new URL(tab.url).pathname==='/video/'+m.id||new URL(tab.url).pathname==='/video/'+m.id+'/'
  const used=unique([...[...m.cdn].reverse(),...items.map(i=>i.url).reverse()].filter(douyinAddress))
  const urls=unique([m.player.current,...m.player.links,...declared.slice(0,4),...used.slice(0,4),...declared.slice(4,8),
    ...declared.slice(8),...used.slice(4)].filter(douyinAddress)).slice(0,32)
  // One slow preloaded movie must not stall the next three requests.
  // Keep stable source order even if metadata arrives out of order.
  const inspected=new Array(urls.length)
  const readyStop=new AbortController()
  const budget=AbortSignal.timeout(detail||!onTracks?12000:6500)
  const stop=AbortSignal.any([budget,readyStop.signal,...(signal?[signal]:[])])
  let cursor=0,done=false
  const priority=new Set([m.player.current,...m.player.links,...declared].filter(douyinAddress))
  const belongs=r=>{
    if(!r.track||conflictingWork(r.url,m))return false
    if(m.mediaIds?.length&&r.track.id&&!m.mediaIds.includes(r.track.id))return false
    return boundAddress(r.url,m)||!!m.mediaIds?.includes(r.track.id)
  }
  let timer
  async function scan(){
    while(!done&&!stop.aborted&&cursor<urls.length){
      const index=cursor++,url=urls[index]
      let row=probeCache?.get(url)
      if(row&&(!row.checkedAt||Date.now()-row.checkedAt>=(row.track?180000:8000)||Date.now()<row.checkedAt)){
        probeCache.delete(url)
        row=null
      }
      if(!row){
        const result={}
        const track=await inspectMp4(url,stop,fetch,true,result).catch(()=>null)
        row={url,track,checkedAt:Date.now(),duration:track?.duration,size:track?.size||0,reason:track?'':result.reason}
        // Only reuse within this panel's scan of one work. The worker
        // independently verifies the player's identity and bytes on save.
        if(track||/保护|HTTP (403|404|410|429)/.test(row.reason))probeCache?.set(url,row)
      }
      inspected[index]=row
      if(/HTTP 429/.test(row.reason)){done=true;return}
      if(!row.track)continue
      const available=inspected.filter(Boolean)
      const anchored=available.filter(belongs)
      const anchors=declaredChoices({...m,declared:anchored.map(r=>r.url)},available)
      if(!timer&&anchors.length){
        // A delayed neighbour should not hold a complete selection hostage.
        timer=setTimeout(()=>readyStop.abort(),350)
      }
      // Do not stop on the first working quality. Check all addresses
      // supplied by this work before skipping unrelated preloads.
      if(available.length>=Math.min(urls.length,8)&&[...priority].every(u=>available.some(r=>r.url===u))&&
        (douyinAddress(m.player.current)&&matchDouyin(m,available).length||declared.length&&declaredChoices(m,available).length))done=true
    }
  }
  try{await Promise.all(Array.from({length:Math.min(4,urls.length)},scan))}
  finally{clearTimeout(timer)}
  signal?.throwIfAborted()
  const rows=inspected.filter(Boolean)
  const found=rows.filter(r=>r.track&&!conflictingWork(r.url,m))
  const issues=new Map()
  for(const {reason} of rows)if(reason)issues.set(reason,(issues.get(reason)||0)+1)
  const title=m.title||(/^https:\/\/(?:www\.)?douyin\.com\/video\/\d+/.test(tab.url)?
    (tab.title||'').replace(/\s*[-|]\s*抖音.*$/,'').split('#')[0].trim().slice(0,80):'')
  // Feed cards and the player can use different renditions. A stale
  // address on a card is not evidence that the whole player is blocked.
  const restricted=rows.some(r=>/HTTP 429/.test(r.reason))||
    !found.length&&rows.length>0&&rows.every(r=>/保护|HTTP (401|403)/.test(r.reason))
  const diag={height:m.player.height,width:m.player.width,duration:m.player.duration,declared:declared.length,
    title,checked:rows.length,available:urls.length,linked:m.player.links.filter(douyinAddress).length,
    restricted,waitingForPlayer:restricted&&rows.every(r=>/HTTP 403/.test(r.reason)),
    canRefresh:!detail&&!m.protected&&(!restricted||rows.every(r=>/HTTP 403/.test(r.reason))),
    issues:[...issues].map(([text,n])=>n+' 个地址'+text)}
  onTracks?.(found,diag)
  // Size, time and a valid audio/video pair are never proof of ownership.
  // Establish a link to the selected card before allowing any rendition.
  const anchored=found.filter(belongs)
  const candidates=declaredChoices({...m,declared:anchored.map(r=>r.url)},found)
  const picks=candidates.map(q=>{
    if(declared.includes(q.video[0]))return q
    const {declared:unused,...other}=q
    return {...other,anchored:true}
  })
  if(!picks.length&&!m.onlyDeclared&&!m.player.current){
    const possible=found.filter(r=>(!m.mediaIds?.length||!r.track.id||m.mediaIds.includes(r.track.id))&&r.track.kind==='both'&&r.track.sampleHash&&r.track.width===m.player.width&&
      r.track.height===m.player.height&&Math.abs(r.track.duration-m.player.duration)<=.25)
    for(const r of possible.slice(0,4)){
      const [q]=matchDouyin(m,[r])
      if(!q?.trackProofs)continue
      const [same]=await chrome.scripting.executeScript({target:scriptTarget(tab),func:samePlayerBytes,
        args:[m.id,q.trackProofs[0],tab.playerIndex??null]}).catch(()=>[])
      if(same?.result===true){picks.push({...q,blobVerified:true});break}
    }
  }
  for(const q of linkedChoices(m,found,picks)){
    if(!picks.some(o=>o.height===q.height))picks.push(q)
  }
  picks.sort((a,b)=>b.height-a.height)
  return Promise.all(picks.map(async q=>({...q,
    checkedAt:Math.min(...found.filter(r=>q.video.includes(r.url)||q.audio.includes(r.url)).map(r=>r.checkedAt)),
    title:title||'抖音视频—'+m.id.slice(-6),
    mediaKey:await hashValue([m.id,q.trackProofs.map(mp4Proof)])})))
}

// Fingerprint selected media for every independent browser engine. Bilibili
// returns CID-scoped paired track identifiers; file and HLS use response bytes.
export async function sealChoice(page,option,signal){
  if(option.transport==='media')return option
  const q={...option}
  let proof
  if(q.transport==='file'){
    const head=q.fingerprint?q:await inspectMp4(q.video[0],signal,fetch,true)
    if(!head||head.height!==q.height||head.kind!=='both'&&!q.sound||
       head.duration&&Math.abs(head.duration-q.duration)>1.5)throw Error('无法核对视频文件指纹。')
    q.trackProofs=[mp4Proof(head),...(q.sound?[mp4Proof(q.sound)]:[])]
    q.size=head.size
    proof=q.trackProofs
  }else if(q.transport==='playlist'){
    q.manifest=await playlistProof(page,q,signal)
    proof=q.manifest
  }else if(q.transport==='dash'){
    proof=[q.cid,q.episodeId,q.codec,q.width,...[q.video,q.audio].map(list=>new URL(mediaRoute(list[0])).pathname.split('/').at(-1))]
  }else throw Error('未核对所选下载方式。')
  q.choiceKey=await hashValue([page.url,q.transport,q.height,proof])
  return q
}
export async function siteChoices(tab,page,signal,onTracks,probeCache){
  let options=await siteOptions(tab,page,signal,onTracks,probeCache)
  if(options?.length&&page.name==='抖音'){
    const active=await siteMetadata(tab,page,signal)
    if(active?.gate)throw Error(active.gate)
    if(!active?.player||active.id!==page.url.split('/').at(-1)||active.protected)throw Error('当前抖音作品已切换，请重新选择。')
    await checkVisibleBytes(tab,active,options)
  }
  if(options?.length&&page.name!=='抖音'){
    const verified=[]
    for(let i=0;i<options.length;i+=4){
      const batch=await Promise.all(options.slice(i,i+4).map(q=>sealChoice(page,q,signal).catch(()=>null)))
      signal?.throwIfAborted()
      verified.push(...batch.filter(Boolean))
    }
    options=verified
  }
  // Only extension pages can write session storage. Store the verified
  // routes for this tab, not arbitrary URLs in a launch message or history.
  if(page?.name==='抖音'&&options?.length&&!tab.incognito&&!tab.playerDocument&&
     chrome.storage.session.set&&!signal?.aborted){
    const id=page.url.split('/').at(-1)
    const key='douyin-ready:'+tab.id
    const previous=(await chrome.storage.session.get(key).catch(()=>({})))[key]
    const recent=previous?.url===page.url&&previous.id===id&&Date.now()-previous.created<180000
      ?previous.options.filter(o=>o.mediaId&&options.some(q=>q.mediaId===o.mediaId)&&
        !options.some(q=>q.height===o.height)&&Math.abs(o.duration-options[0].duration)<=.25):[]
    const now=Date.now()
    const ready={id,url:page.url,created:now,options:[...options,
      ...recent.filter(o=>now-o.checkedAt<180000)].slice(0,16)}
    if(JSON.stringify(ready).length<=350000){
      try{await chrome.storage.session.set({['douyin-ready:'+tab.id]:ready})}catch{}
    }
  }
  return choiceSummary(options)
}
export function choiceSummary(options){
  if(options===null)return {waiting:true}
  if(!options.length)return
  const choices=options.map(({height,width,codec,size,sound,transport,mediaKey,choiceKey})=>({height,...(choiceKey?{choiceKey}:{}),...(transport==='media'&&width?{width}:{}),codec,size:sound?size+sound.size:size,transport,...(mediaKey?{mediaKey}:{})}))
  return {choices,duration:options[0].duration,title:options[0].title,observed:true,
    ...(options[0].displayDuration?{displayDuration:options[0].displayDuration}:{})}
}

export async function makeSitePlan(input){
  const page=platform(input.url)
  if(!input.fast||!page||page.url!==input.url||page.name==='YouTube'||!dimension(input.quality))
    throw Error('所选视频已变化，请重新选择。')
  const episode=episodeKey(input.url)
  if(episode&&(!episode.startsWith('ep')||input.transport!=='dash'))throw Error('请在当前分集选择高速下载。')
  if(input.transport==='native'){
    if(!isBiliVideo(page)&&page.name!=='抖音'){
      const tab=await liveTab(input)
      if(!tab||!!tab.incognito!==!!input.privateTab||platform(tab.url)?.url!==input.url)
        throw Error('当前作品已切换，无法使用本机助手。')
    }
    if(page.name==='抖音'){
      // A retry can arrive from the manager, after the active post changed.
      const tab=await liveTab(input)
      const changed='当前抖音作品已切换，请重新解析。'
      if(!tab||!!tab.incognito!==!!input.privateTab||!/^https:\/\/(?:www\.)?douyin\.com\//.test(tab.url))throw Error(changed)
      const active=await siteMetadata(tab,page)
      if(active?.gate)throw Error(active.gate)
      if(active?.protected)throw Error('视频受保护，无法下载。')
      if(!active?.player||active.id!==page.url.split('/').at(-1))throw Error(changed)
    }
    if(isBiliVideo(page)){
      const tab=await liveTab(input)
      if(!tab||!!tab.incognito!==!!input.privateTab)throw Error(changedBili)
      const now=await selectedPage(tab,input.videoCid)
      if(now?.url!==input.url)throw Error(changedBili)
      if(verifyBili(now,input.videoCid).anchor!==input.anchorCid)throw Error(changedBili)
    }
    if(!await chrome.permissions.contains({permissions:['nativeMessaging']}))throw Error('请先连接本机助手。')
    return {transport:'native',url:input.url,height:input.quality}
  }
  const check=async()=>{
    const tab=await liveTab(input)
    const actual=tab&&await selectedPage(tab,input.videoCid)
    if(!tab||!!tab.incognito!==!!input.privateTab||actual?.url!==input.url)
      throw Error('视频已切换，请重新选择。')
    if(isBiliVideo(page)&&input.videoCid&&verifyBili(actual,input.videoCid).anchor!==input.anchorCid)throw Error(changedBili)
    return tab
  }
  const tab=await check()
  if(input.transport==='media'&&!input.refreshMedia&&!input.reference&&input.mediaKey&&!tab.incognito&&!tab.playerDocument){
    const key='douyin-ready:'+tab.id
    const snapshot=(await chrome.storage.session.get(key).catch(()=>({})))[key]
    if(snapshot?.url===input.url&&snapshot.id===page.url.split('/').at(-1)&&
      Date.now()-snapshot.created>=0&&Date.now()-snapshot.created<180000){
      const selected=snapshot.options?.find(q=>q.height===input.quality&&q.mediaKey===input.mediaKey)
      if(selected?.trackProofs?.length&&selected.transport==='media'&&Date.now()>=selected.checkedAt&&Date.now()-selected.checkedAt<180000){
        const active=await siteMetadata(tab,page)
        await confirmWork(tab,active,selected,snapshot.options,snapshot.id)
        // No second CDN scan. siteTracks checks the MP4 index, samples
        // and audio/video ID on the actual downloaded bytes before saving.
        return {...selected,url:input.url}
      }
    }
  }
  if(input.reference&&!input.refreshMedia&&input.transport==='media'){
    const key='douyin-reference:'+tab.id
    const snapshot=(await chrome.storage.session.get(key))[key]
    const selected=snapshot?.options?.find(o=>o.height===input.quality&&o.mediaKey===input.mediaKey)
    if(!selected||snapshot.url!==input.url||snapshot.id!==page.url.split('/').at(-1)||
      !Number.isFinite(snapshot.created)||snapshot.created>Date.now()||Date.now()-snapshot.created>300000)
      throw Error('作品页信息已过期，请重新解析。')
    const active=await siteMetadata(tab,page)
    await confirmWork(tab,active,selected,snapshot.options,snapshot.id,true)
    return {...selected,url:input.url}
  }
  const options=await siteOptions(tab,{...page,requestedCid:input.videoCid,anchorCid:input.anchorCid})
  let option=options?.find(q=>q.height===input.quality&&q.transport===input.transport)
  if(episode&&(!option||'ep'+option.episodeId!==episode))throw Error('分集或画质已切换，请待正片开始后重新选择。')
  if(input.videoCid&&option?.cid!==input.videoCid)throw Error(changedBili)
  if(!option)throw Error('画质已变化或未找到完整音画，请播放正片后重新选择。')
  if(input.choiceKey){
    option=await sealChoice(page,option)
    if(option.choiceKey!==input.choiceKey)throw Error('所选视频或音轨指纹已变化，请重新选择。')
  }
  if(input.mediaKey&&option.mediaKey!==input.mediaKey)throw Error('作品或音轨已切换，请重新解析。')
  if(['media','playlist','file'].includes(input.transport)){
    const verified=await check()
    const latest=await siteMetadata(verified,page)
    if(input.transport==='media'){
      await confirmWork(verified,latest,option,options,page.url.split('/').at(-1))
    }else if(option.noteId){
      if(latest?.noteId!==option.noteId||!fitsRedPlayer(latest,{...option,url:option.video[0]}))
        throw Error('当前笔记已切换，请重新选择。')
    }else if(latest?.protected||!latest?.player||input.transport!=='playlist'&&latest.player.height!==option.height||
      input.transport==='file'&&latest.player.current!==option.video[0]||
      Math.abs(latest.player.duration-option.duration)>.25)throw Error('作品已切换，请重新选择。')
  }else await check()
  return {...option,url:input.url}
}

// A closed source cannot be queried. Re-read only the accepted canonical
// work on its own origin. Never use a newly selected tab or an extractor.
export async function renewBiliPlan(job,send=fetch){
  const page=platform(job.url)
  const episode=episodeKey(job.url)
  const stale='作品或音画指纹已变化，请重新打开视频。'
  if(job.type!=='platform'||!job.fast||job.transport!=='dash'||job.privateTab||page?.url!==job.url||
     page.name!=='哔哩哔哩'||!Number.isSafeInteger(job.verifiedCid)||job.verifiedCid<=0||!job.choiceKey||
     !duration(job.verifiedDuration)||job.source!==new URL(job.url).origin||
     !episode&&job.verifiedCid!==job.videoCid||episode&&!episode.startsWith('ep'))throw Error(stale)
  const request=sessionFetch({...job,source:job.entryOrigin||job.source},send)
  const path=new URL(job.url)
  const part=Number(path.searchParams.get('p')||1)
  const data=episode?await episodeData(episode,Number(episode.slice(2)),true,false,job.url,request):
    await refreshBili(path.pathname.split('/')[2],part,job.verifiedCid,job.url,request)
  if(!data||data.blocked||data.protected||data.conflict||data.cid!==job.verifiedCid||
     episode&&'ep'+data.episodeId!==episode||!duration(data.duration)||Math.abs(data.duration-job.verifiedDuration)>1.5)
    throw Error(stale)
  const option=dashOptions({...data,matched:true}).find(q=>q.height===job.quality)
  if(!option)throw Error(stale)
  const fresh=await sealChoice(page,option)
  if(fresh.choiceKey!==job.choiceKey)throw Error(stale)
  return {...fresh,url:job.url}
}
