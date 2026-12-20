// Automatic checks stay muted and inactive. Only explicit requests may take focus.
// Never navigate, refresh, or change playback on the user's feed.
import {platform} from './platform.js'
import {checkVisibleBytes} from './feed-identity.js'
import {choiceSummary,douyinOptions,siteMetadata} from './site-media.js'
import {douyinPlayback,douyinAddress} from './douyin.js'
import {cleanMessage} from './ledger.js'

const changed='当前抖音作品已切换，请重新解析。'
const missing='作品页尚未提供完整音画，请稍后重新解析。'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

async function current(tabId,page,signal){
  signal.throwIfAborted()
  const tab=await chrome.tabs.get(tabId)
  if(tab.incognito||!/^https:\/\/(?:www\.)?douyin\.com\//.test(tab.url)||
    /^\/video\//.test(new URL(tab.url).pathname))throw Error(changed)
  const m=await siteMetadata(tab,page,signal)
  if(m?.gate)throw Error(m.gate)
  if(!m?.player||!m.id||m.protected||!Number.isFinite(m.player.duration)||m.player.duration<=0||
     page.url!=='https://www.douyin.com/video/'+m.id)throw Error(changed)
  return {tab,m}
}

function referenceStatus(expected){
  const videos=[...document.querySelectorAll('video')].filter(v=>{
    const own=v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')
    return !own||own===expected
  })
  if(videos.some(v=>v.mediaKeys))return {protected:true}
  const v=videos.length===1?videos[0]:null
  const links=v?[v.currentSrc,v.src,...Array.from(v.querySelectorAll('source'),s=>s.src)]
    .filter(u=>/^https:\/\//.test(u)&&u.length<=16384).slice(0,12):[]
  return {count:videos.length,links,ready:!!v?.videoWidth,hidden:document.hidden,
    media:performance.getEntriesByType('resource').filter(e=>/^https:\/\/[a-z0-9.-]+\.(?:douyinvod|zjcdn)\.com\//i.test(e.name)).length}
}

async function canonicalSnapshot(origin,page,signal,panelWindow,background){
  if(!origin.tab.active&&!origin.detached)throw Error('请先切回原视频标签页，再获取画质。')
  const position=origin.detached?{}:{openerTabId:origin.tab.id,index:origin.tab.index+1}
  const tab=await chrome.tabs.create({windowId:origin.tab.windowId,...position,url:'about:blank',active:false})
  let taken=!!tab.active,requested=false,seenActive=false
  const activated=info=>{
    if(info.tabId===tab.id){
      if(background||!requested||seenActive)taken=true
      seenActive=true
    }
  }
  chrome.tabs.onActivated.addListener(activated)
  const matches=t=>platform(t?.url)?.url===page.url
  try{
    signal.throwIfAborted()
    if(taken)throw Error(missing)
    const muted=await chrome.tabs.update(tab.id,{muted:true})
    if(!muted?.mutedInfo?.muted)throw Error('未能静音打开作品页，请稍后再试。')
    if(taken)throw Error(missing)
    requested=true
    await chrome.tabs.update(tab.id,{url:page.url,active:!background})
    if(!background&&Number.isInteger(panelWindow)&&panelWindow!==tab.windowId)
      await chrome.windows.update(tab.windowId,{focused:true})
    const end=Date.now()+(background?11000:60000)
    let latest,successAt,seen=false,info
    while(Date.now()<end&&!taken){
      signal.throwIfAborted()
      const t=await chrome.tabs.get(tab.id)
      if(t.incognito||t.windowId!==origin.tab.windowId)throw Error(missing)
      if(matches(t)){
        const [probe]=await chrome.scripting.executeScript({target:{tabId:t.id},func:referenceStatus,args:[origin.m.id]}).catch(()=>[])
        if(probe?.result)info=probe.result
        if(probe?.result?.count)seen=true
        let m=await siteMetadata(t,page,signal).catch(()=>null)
        if(m?.gate)throw Error(m.gate)
        if(probe?.result?.protected||m?.protected)throw Error('视频受保护，无法下载。')
        if(!m?.player&&probe?.result){
          // A background tab may defer decoding. Require a same-ID rendition
          // or the single player's own source, then verify its MP4 independently.
          const [meta]=await chrome.scripting.executeScript({target:{tabId:t.id},world:'MAIN',func:douyinPlayback,
            args:[origin.m.id,origin.m.player.duration]}).catch(()=>[])
          if(meta?.result?.protected)throw Error('视频受保护，无法下载。')
          const supplied=meta?.result?.id===origin.m.id?meta.result.urls:[]
          const declared=[...new Set([...(supplied||[]),...probe.result.links].filter(douyinAddress))].slice(0,18)
          if(declared.length)m={id:origin.m.id,declared,cdn:[],mediaIds:meta?.result?.mediaIds||[],title:origin.m.title,
            player:{...origin.m.player,current:'',links:[]},onlyDeclared:true}
        }
        if(m?.player&&m.id===origin.m.id){
          if(Math.abs(m.player.duration-origin.m.player.duration)>.25)throw Error(changed)
          const key='media:'+t.id
          const items=(await chrome.storage.session.get(key))[key]||[]
          latest={tab:t,m,items}
          if(items.length||m.player.links.length||m.cdn.length||m.declared?.length){
            successAt??=Date.now()
            if(m.onlyDeclared!==true&&Date.now()-successAt>=950||Date.now()-successAt>=3800)break
          }
        }
      }else if(t.status==='complete'&&t.url&&t.url!=='about:blank')throw Error(missing)
      await pause(Date.now()<end-47000?300:650)
    }
    if(!latest||taken)throw Error(seen?'作品页'+(info?.hidden?'在后台':'已打开')+'，播放器尚未就绪，已收到 '+(info?.media||0)+' 条媒体记录。':'作品页还没有载入播放器，请打开这条作品后重试。')
    return latest
  }finally{
    // Never close a tab the user adopted or navigated elsewhere.
    const left=await chrome.tabs.get(tab.id).catch(()=>null)
    if(left&&!taken&&left.windowId===origin.tab.windowId&&(matches(left)||left.url==='about:blank'||!left.url&&!requested)&&
       (!left.pendingUrl||matches({url:left.pendingUrl}))){
      const old=origin.detached?null:await chrome.tabs.get(origin.tab.id).catch(()=>null)
      const back=!background&&left.active&&old?.windowId===origin.tab.windowId&&old.url===origin.tab.url
      if(back)
        await chrome.tabs.update(old.id,{active:true}).catch(()=>{})
      if(!taken)await chrome.tabs.remove(tab.id).catch(()=>{})
      if(back&&!taken&&Number.isInteger(panelWindow)&&panelWindow!==tab.windowId&&!signal.aborted){
        const sourceWindow=await chrome.windows.get(tab.windowId).catch(()=>null)
        if(sourceWindow?.focused)await chrome.windows.update(panelWindow,{focused:true}).catch(()=>{})
      }
    }
    chrome.tabs.onActivated.removeListener(activated)
  }
}

// After the source tab is gone, only the canonical ID of the accepted job
// may be reopened. No browsing history, credentials or copied profile.
export async function renewClosedWork(job,signal){
  const page=platform(job.url)
  if(job.privateTab||page?.name!=='抖音'||page.url!==job.url||!job.mediaKey||!job.verifiedDuration)throw Error(changed)
  const win=(await chrome.windows.getAll({windowTypes:['normal']})).find(w=>!w.incognito)
  if(!win)throw Error(missing)
  const origin={detached:true,tab:{windowId:win.id},m:{id:page.url.split('/').at(-1),
    player:{width:job.verifiedWidth,height:job.quality,duration:job.verifiedDuration,links:[],current:''}}}
  const fresh=await canonicalSnapshot(origin,page,signal,null,true)
  signal.throwIfAborted()
  const choices=await douyinOptions(fresh.tab,page,fresh.m,fresh.items,signal)
  const selected=choices.find(q=>q.height===job.quality&&q.mediaKey===job.mediaKey)
  if(!selected)throw Error(changed)
  return {...selected,url:job.url}
}
async function refresh(request,signal,panelWindow){
  const {tabId,url}=request||{}
  const page=platform(url)
  if(!Number.isInteger(tabId)||tabId<0||page?.name!=='抖音'||page.url!==url)throw Error(changed)
  const origin=await current(tabId,page,signal)
  const key='douyin-reference:'+tabId
  const previous=(await chrome.storage.session.get(key))[key]
  if(previous?.url===url&&previous.id===origin.m.id&&Date.now()-previous.created<60000&&
     Math.abs(previous.options[0].duration-origin.m.player.duration)<=.25){
    await checkVisibleBytes(origin.tab,origin.m,previous.options)
    return choiceSummary(previous.options)
  }
  const background=request.open==="background"
  if(!background&&request.open!==true)return null
  const data=await canonicalSnapshot(origin,page,signal,panelWindow,background)
  signal.throwIfAborted()
  let info
  const options=await douyinOptions(data.tab,page,data.m,data.items,signal,(_,summary)=>{info=summary})
  if(!options.length)throw Error('作品页已核对 '+(info?.checked||0)+' 个地址，未取得完整音画。'+(info?.issues.join('，')||''))
  const again=await current(tabId,page,signal)
  if(options.some(q=>q.mediaId&&again.m.mediaIds?.length&&!again.m.mediaIds.includes(q.mediaId)))throw Error(changed)
  if(again.m.id!==origin.m.id||Math.abs(again.m.player.duration-options[0].duration)>.25)throw Error(changed)
  await checkVisibleBytes(again.tab,again.m,options)
  signal.throwIfAborted()
  // Media addresses stay in session memory only. The view receives choices,
  // lengths and digests, never the URLs of these refreshed streams.
  await chrome.storage.session.set({[key]:{id:origin.m.id,url,created:Date.now(),options}})
  return choiceSummary(options)
}

chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='douyin-reference'||port.sender?.id!==chrome.runtime.id||
    port.sender.url!==chrome.runtime.getURL('popup.html')||port.sender.tab?.incognito)return
  const abort=new AbortController()
  port.onDisconnect.addListener(()=>abort.abort())
  let once=false
  port.onMessage.addListener(request=>{
    if(once)return
    once=true
    refresh(request,abort.signal,port.sender.tab?.windowId).then(result=>{
      if(!abort.signal.aborted)port.postMessage({ok:true,result})
    },e=>{
      if(!abort.signal.aborted)port.postMessage({ok:false,error:cleanMessage(e)})
    }).catch(()=>{})
  })
})
