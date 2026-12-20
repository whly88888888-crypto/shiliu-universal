import './watch-worker.js'
import {nativeIdentity} from './native.js'
import {matchesBlob,checkStreamBinding} from './media-proof.js'
import {localHeights} from './quality-options.js'
import {renewClosedWork} from './douyin-reference.js'
import {isBiliVideo,verifyBili,restoreBiliPlayer,sameBiliPage} from './bili-video.js'
import {downloadFolder,folderHistory} from './save-path.js'
import {makePagePlan} from './page-stream.js'
import {makeFastPlan} from './fast.js'
import {renewBiliPlan,selectedPage} from './site-media.js'
import {platform,platformInput} from './platform.js'
import {resolvePair} from './tracks.js'
import {openPanel,panelKey} from './panel.js'
import {bindPlayer,bindTab,readPlayer,usesPlatform,verifySelection} from './player-pin.js'
import {checkDirectory} from './directory.js'
import {directorySession} from './directory-session.js'
import {chosenDirectory,selectedFile,releaseSelection,pruneSelections} from './locations.js'
import {watchJobs,readJobs} from './job-store.js'
import { enqueue, downloadInput, retryInput, jobCommand, reconcile } from './background.js'
import { activeStates, cleanMessage } from './ledger.js'
import { progressFor } from './progress.js'
import { sourceHints, ruleFor } from './source.js'
import { classify, detect, mergeMedia, pageAllowed, visible } from './media.js'

const session=chrome.storage.session
const prefix=id=>'media:'+id
const queues=new Map()
const urls=['https://*/*','http://*/*']
const minimum=async()=> (await chrome.storage.local.get({minimum:300})).minimum

// Serialise writes per tab. Some players request multiple ranges before the
// previous storage write resolves, and MV3 may unload the worker between visits.
function update(id,operation){
  if(id<0)return
  const key=prefix(id)
  const work=(queues.get(id)||Promise.resolve()).catch(()=>{}).then(async()=>{
    if(operation===null){
      await session.remove(key)
      await badge(id,0)
      return
    }
    const [state,min]=await Promise.all([session.get(key),minimum()])
    const previous=state[key]||[]
    let items=mergeMedia(previous,operation)
    if(JSON.stringify(items)!==JSON.stringify(previous)){
      while(items.length>1 && JSON.stringify(items).length>195000)items.pop()
      await session.set({[key]:items})
    }
    await badge(id,visible(items,min).length)
  }).catch(e=>console.warn('更新视频列表失败',cleanMessage(e)))
  queues.set(id,work)
  work.then(()=>{if(queues.get(id)===work)queues.delete(id)})
  return work
}
// Single transfers show their percentage on the original tab. Restore the
// per-page media counter when the last job leaves the active set.
const activeBadges=new Map()
async function badge(tabId,count){
  const batch=activeBadges.get(tabId)
  await Promise.all([
    chrome.action.setBadgeText({tabId,text:batch?.text??(count?String(count):'')}),
    chrome.action.setTitle({tabId,title:batch?.title||'拾流 · 查看网页视频'})
  ]).catch(()=>{})
}
let badgeQueue=Promise.resolve()
function syncBadges(jobs=[]){
  badgeQueue=badgeQueue.catch(()=>{}).then(async()=>{
    const groups=new Map()
    for(const j of jobs){
      if(!activeStates.has(j.state))continue
      if(!groups.has(j.tabId))groups.set(j.tabId,[])
      groups.get(j.tabId).push(j)
    }
    const changes=[]
    for(const [id,list] of groups){
      const first=progressFor(list[0])
      const text=list.length>1?'↓'+list.length:list[0].state==='paused'?'Ⅱ':first.percent||'↓'
      const title='拾流 · '+(list.length>1?list.length+' 个下载任务':first.status+' '+first.percent)
      const prior=activeBadges.get(id)
      if(prior?.text===text&&prior.title===title)continue
      activeBadges.set(id,{text,title})
      changes.push(badge(id,0))
    }
    for(const id of activeBadges.keys()){
      if(groups.has(id))continue
      activeBadges.delete(id)
      changes.push(Promise.all([session.get(prefix(id)),minimum()]).then(([data,min])=>
        badge(id,visible(data[prefix(id)]||[],min).length)))
    }
    await Promise.all(changes)
  })
}
watchJobs(syncBadges).catch(()=>{})
async function dropExpired(){
  const state=await session.get(null)
  const expired=Object.keys(state).filter(k=>(k.startsWith('job:')&&Date.now()-state[k].created>120000)||(k.startsWith('pick:')&&Date.now()-state[k].created>86400000)||
    ((k.startsWith('douyin-reference:')||k.startsWith('douyin-ready:'))&&Date.now()-state[k].created>300000))
  if(expired.length)await session.remove(expired)
}
dropExpired().catch(()=>{})
pruneSelections()
// A trusted click may open a picker. A content script cannot start a job.
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.action!=='open-player')return
  const pin=bindPlayer(sender,m.key)
  if(!pin)return
  openPanel(sender.tab,pin).then(()=>reply({ok:true}),()=>reply({ok:false}))
  return true
})
chrome.action.onClicked.addListener(tab=>{
  // Reattach to the specific tab the user clicked after an extension update.
  // Reuse the isolated-world guard, never refresh the source or scan other tabs.
  async function select(){
    if(!(tab?.id>=0)||!pageAllowed(tab.url)&&!platform(tab.url))return
    const frames=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},files:['player-button.js']})
    const documentId=frames.find(f=>f.frameId===0)?.documentId
    if(!documentId)return
    const key=crypto.randomUUID()
    const ready=await chrome.tabs.sendMessage(tab.id,{action:'auto-pin',key},{documentId})
    if(ready)return {frameId:0,key,documentId}
  }
  select().catch(()=>null).then(pin=>openPanel(tab,pin)).catch(async()=>{
    await chrome.action.setBadgeText({tabId:tab.id,text:'!'}).catch(()=>{})
    await chrome.action.setTitle({tabId:tab.id,title:'无法打开拾流窗口，请重新点击。'}).catch(()=>{})
  })
})
chrome.action.setBadgeBackgroundColor({color:'#2055EC'})
// Restrict header observation to likely media URLs. Keep no complete header
// values, and only use hints for a response that actually succeeded.
const hints=new Map()
function observe(event){
  const hint=sourceHints(event)
  if(hint){
    if(hints.size>=300)hints.delete(hints.keys().next().value)
    hints.set(event.requestId,hint)
  }else hints.delete(event.requestId)
}
const likelyMedia={urls:['mpd','m3u8','m3u','mp4','webm','flv','mov','m4v','mkv'].map(ext=>'*://*/*.'+ext+'*'),
  types:['xmlhttprequest','other','object']}
const observeMedia={urls,types:['media']}
for(const filter of [likelyMedia,observeMedia]){
  chrome.webRequest.onSendHeaders.addListener(observe,filter,['requestHeaders','extraHeaders'])
  chrome.webRequest.onErrorOccurred.addListener(e=>hints.delete(e.requestId),filter)
  chrome.webRequest.onBeforeRedirect.addListener(e=>hints.delete(e.requestId),filter)
}
chrome.webRequest.onResponseStarted.addListener(event=>{
  let item=detect(event)
  if(!item&&event.tabId>=0&&event.method==='GET'&&[200,206].includes(event.statusCode)&&pageAllowed(event.url)&&
     (!event.initiator||event.initiator==='null'||pageAllowed(event.initiator))&&
     (/\.mpd(?:[?#]|$)/i.test(event.url)||event.responseHeaders?.some(h=>h.name.toLowerCase()==='content-type'&&/^application\/dash\+xml\b/i.test(h.value))))
    item={url:event.url,type:'dash',format:'mp4',size:0,filename:'DASH'}
  const hint=hints.get(event.requestId)
  hints.delete(event.requestId)
  if(item){
    if(event.documentId)item.documentId=event.documentId
    item.frameId=event.frameId
    if(hint)item.hints=hint
    update(event.tabId,[item])
  }
},{urls,types:['media','xmlhttprequest','other','object']},['responseHeaders'])
chrome.webRequest.onBeforeRequest.addListener(e=>{update(e.tabId,null)},{urls,types:['main_frame']})
chrome.tabs.onRemoved.addListener(id=>{
  update(id,null)
  session.remove(['douyin-reference:'+id,'douyin-ready:'+id]).catch(()=>{})
  if(id>0)chrome.declarativeNetRequest?.updateSessionRules({removeRuleIds:[id]}).catch(()=>{})
})
chrome.tabs.onUpdated.addListener((id,change)=>{
  // Includes same-document pushes on single-page video sites.
  if(change.url)update(id,null)
})
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local'||!changes.minimum)return
  session.get(null).then(state=>{
    for(const key of Object.keys(state))if(key.startsWith('media:'))update(Number(key.slice(6)),[])
  })
})
// Scan only when the user opens the selector. A feed can have an already
// playing blob: video when an extension reload clears the in-memory list.
// Recover only the page's own previously requested, explicitly tagged MP4s.
async function scan(tabId){
  const tab=await chrome.tabs.get(tabId)
  if(!pageAllowed(tab.url))return
  const feed=/(^|\.)douyin\.com$/i.test(new URL(tab.url).hostname)
  const recover=feed
  const rows=await chrome.scripting.executeScript({
    target:{tabId,allFrames:true},args:[recover],
    func:recover=>{
      const elements=Array.from(document.querySelectorAll('video, video source')).slice(0,50)
      const videos=elements.filter(v=>!v.mediaKeys&&!v.closest('video')?.mediaKeys)
        .map(v=>[v.currentSrc||v.src,v.type||''])
        .filter(([url])=>url&&url.length<=16384&&/^https?:/i.test(url))
      if(recover&&self===top&&elements.some(v=>v.tagName==='VIDEO')&&!elements.some(v=>v.mediaKeys)){
        const found=new Set()
        for(const e of performance.getEntriesByType('resource')){
          if(!/^https:\/\/[a-z0-9.-]+\.(?:douyinvod|zjcdn)\.com\//i.test(e.name)||e.name.length>16384)continue
          const url=new URL(e.name)
          if(!/^video[_/]mp4$/i.test(url.searchParams.get('mime_type')||'')&&!/\.mp4$/i.test(url.pathname))continue
          found.add(url.href)
        }
        for(const url of [...found].slice(-12))videos.push([url,'video/mp4'])
      }
      return {frame:location.href,videos}
    }
  }).catch(()=>[])
  if((await chrome.tabs.get(tabId)).url!==tab.url)return
  const additions=rows.filter(row=>pageAllowed(row.result?.frame)).flatMap(row=>row.result.videos.map(([u,t])=>{
    const item=classify(u,t)
    return item&&{...item,documentId:row.documentId,frameId:row.frameId}
  })).filter(Boolean)
  if(additions.length)await update(tabId,additions)
}
const popupURL=chrome.runtime.getURL('popup.html')
const managerURL=chrome.runtime.getURL('manager.html')
const trustedPage=url=>url===popupURL||url===managerURL
async function resolveInput(m,page){
  try{return await resolveOnce(m,page)}
  catch(error){
    if(page!==popupURL||m?.action!=='launch'||m.mode!=='platform'||m.transport!=='dash'||!m.selection||
       !Number.isInteger(m.tabId)||!sameBiliPage(m.source,m.url))throw error
    const tab=await chrome.tabs.get(m.tabId)
    const key=panelKey(!!tab.incognito),current=(await session.get(key))[key]
    if(!current?.pin||current.id!==tab.id||current.request!==m.selection)throw error
    const pin=await restoreBiliPlayer(tab,current.pin,m).catch(()=>null)
    if(!pin)throw error
    return resolveOnce({...m,source:tab.url},page,pin)
  }
}
async function resolveOnce(m,page,restored){
  if(m?.action==='retry'&&typeof m.id==='string')return retryInput(m.id)
  if(page===popupURL&&m?.action==='launch'&&['platform','player'].includes(m.mode)&&Number.isInteger(m.tabId)){
    let tab=await chrome.tabs.get(m.tabId)
    if(tab.url!==m.source)throw Error('网页已切换，请在原网页重新打开拾流。')
    let pin
    if(m.selection||m.mode==='player'){
      const key=panelKey(!!tab.incognito),current=(await session.get(key))[key]
      if(!current?.pin||current.id!==tab.id||current.request!==m.selection)throw Error('选中的播放器已变化，请重新选择。')
      pin=restored||current.pin
      const sample=await readPlayer(tab,pin)
      tab=bindTab(tab,pin,sample)
      if(m.mode==='player'){
        const items=(await session.get(prefix(tab.id)))[prefix(tab.id)]||[]
        const media=verifySelection(tab,pin,sample,items,m)
        if(media.type==='direct'&&!media.expected.proof||['hls','dash'].includes(media.type)&&!media.expected.manifest||
           !media.declared&&!(media.type==='hls'?await checkStreamBinding(tab,pin,m):
             await matchesBlob(tab,pin,media.expected.proof)))throw Error('无法核对所选播放器的媒体指纹，请重新解析。')
        const input=downloadInput(tab,media,items,m)
        const mirrors=media.declared&&media.type==='direct'&&Array.isArray(m.mirrors)?m.mirrors.slice(0,3).filter(url=>
          pageAllowed(url)&&sample.links.some(row=>row.url===url)&&new URL(url).origin===new URL(media.url).origin):[]
        return {...input,playerPin:pin,expected:media.expected,canFinish:false,...(mirrors.length?{mirrors}:{})}
      }
      if(!usesPlatform(tab,pin,sample))throw Error('播放器已切换，请重新选择。')
    }
    // A Douyin feed can change the visible video without navigating.
    const actual=await selectedPage(tab,m.videoCid)
    if(!actual||actual.url!==m.url)throw Error('当前作品已切换，请重新打开拾流。')
    const input=platformInput({...tab,url:actual.url},{...m,source:actual.url,autoSave:m.fast===true&&m.autoSave===true})
    if((['file','playlist','dash'].includes(input.transport)||input.fast&&!input.transport)&&!m.choiceKey)
      throw Error('请重新获取已核对的画质。')
    input.entryOrigin=new URL(tab.url).origin
    if(input.transport==='media'){
      if(!/^[a-f0-9]{64}$/.test(m.mediaKey||''))throw Error('请重新解析当前抖音视频。')
      input.mediaKey=m.mediaKey
      if(m.outputHeight!==undefined){
        if(!localHeights.includes(m.outputHeight)||m.outputHeight>=input.quality)throw Error('请选择有效的输出画质。')
        input.outputHeight=m.outputHeight
      }
      if(m.reference===true&&!input.privateTab)input.reference=true
    }
    if(isBiliVideo(actual)){
      const video=verifyBili(actual,m.videoCid)
      if(!input.fast||!['dash','native'].includes(input.transport))throw Error('请在主播放器重新选择画质。')
      input.videoCid=video.cid
      if(video.original&&video.anchor!==m.anchorCid)throw Error('当前播放内容已变化，请重新选择。')
      if(video.original)input.anchorCid=video.anchor
    }
    if((!input.fast||input.transport==='native')&&!input.stream&&!input.browser&&!await chrome.permissions.contains({permissions:['nativeMessaging']}))throw Error('请先连接本机助手。')
    if(input.transport==='native'||!input.fast&&!input.stream&&!input.browser)
      input.nativeProof=nativeIdentity(m.nativeProof)
    if(pin)input.playerPin=pin
    if(m.choiceKey){
      if(!/^[a-f0-9]{64}$/.test(m.choiceKey))throw Error('无效的媒体指纹。')
      input.choiceKey=m.choiceKey
    }
    if(pin?.frameId||pin&&isBiliVideo(actual)){
      if(!input.fast||input.stream||input.browser)throw Error('请在嵌入播放器选择高速下载。')
      input.playerPin=pin
    }
    if(m.autoSave===true&&!tab.incognito)input.autoSave=true
    return input
  }
  if(page!==popupURL||m?.action!=='launch'||!Number.isInteger(m.tabId)||!['direct','hls'].includes(m.mode))
    throw Error('无效的下载请求。')
  const key=prefix(m.tabId)
  const [tab,state]=await Promise.all([chrome.tabs.get(m.tabId),session.get(key)])
  if(!pageAllowed(tab.url)||tab.url!==m.source)throw Error('网页已切换，请在原网页重新打开拾流。')
  const items=state[key]||[]
  const media=items.find(x=>x.url===m.url&&x.type===m.mode)
  if(!media||media.type==='dash')throw Error('本页视频已更新，请重新选择视频。')
  return downloadInput(tab,await resolvePair(media,items,m),items,m)
}

// Validate the chosen URL when the user clicks. A feed may change the
// current tab URL, title or media list while the system dialog has focus.
// The snapshot stays in session memory. It is never a runnable download
// until the corresponding save dialog returns a confirmed file.
const validTicket=id=>typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
// A media address is only a transient in-memory handoff. The session record
// retains just the canonical video ID and the user's requested height.
const fastChoices=new Map()
async function preparePlan(input,allowPrepare=true){
  if(input.browser)return makePagePlan(input)
  if(input.fast){
    if(input.transport==='dash'&&input.verifiedCid&&!(await chrome.tabs.get(input.tabId).catch(()=>null)))
      return renewBiliPlan(input)
    if(input.transport==='media'&&input.verifiedDuration&&!(await chrome.tabs.get(input.tabId).catch(()=>null))){
      return renewClosedWork(input,AbortSignal.timeout(18000))
    }
    try{return await makeFastPlan(input,allowPrepare)}
    catch(error){
      if(!input.playerPin||!input.videoCid||input.transport!=='dash')throw error
      const tab=await chrome.tabs.get(input.tabId).catch(()=>null)
      const pin=await restoreBiliPlayer(tab,input.playerPin,input).catch(()=>null)
      if(!pin)throw error
      input.playerPin=pin
      return makeFastPlan(input,allowPrepare)
    }
  }
}
async function stageChoice({ticket,request},page){
  const input=await resolveInput(request,page)
  if(input.fast||input.browser){
    const plan=await preparePlan(input,false)
    if(plan){
      fastChoices.set(ticket,plan)
      setTimeout(()=>fastChoices.delete(ticket),120000)
    }
  }
  await session.set({['pick:'+ticket]:{page,input,created:Date.now()}})
}
async function acceptChoice({ticket,request},page,handle){
  const key='pick:'+ticket
  const stored=!handle
  try{
    const cached=(await session.get(key))[key]
    if(cached&&cached.page!==page)throw Error('保存请求来自其他窗口。')
    const input=cached?.input||await resolveInput(request,page)
    if(stored){
      if(input.privateTab)throw Error('请在原无痕窗口重新选择。')
      handle=await selectedFile(ticket).catch(()=>null)
    }
    if(cached&&request.action==='launch'&&(input.playerPin||input.type==='platform')){
      const latest=await resolveInput(request,page)
      if(latest.url!==input.url||latest.quality!==input.quality||latest.choiceKey!==input.choiceKey||
        latest.mediaKey!==input.mediaKey)throw Error('选片后播放器已变化，请重新选择。')
      if(latest.playerPin?.documentId!==input.playerPin?.documentId){
        input.playerPin=latest.playerPin
        fastChoices.delete(ticket)
      }
    }
    const plan=fastChoices.get(ticket)||await preparePlan(input)
    return await enqueue(input,handle,ticket,stored,plan)
  }finally{
    fastChoices.delete(ticket)
    await session.remove(key).catch(()=>{})
    if(stored)await releaseSelection(ticket)
  }
}
let savingFolder=Promise.resolve()
function rememberFolder(folder){
  savingFolder=savingFolder.catch(()=>{}).then(async()=>{
    const {recentFolders}=await chrome.storage.local.get('recentFolders')
    await chrome.storage.local.set({chromeFolder:folder,recentFolders:folderHistory(folder,recentFolders)})
  })
  return savingFolder
}
async function prepareFolder(id){
  if(!validTicket(id))throw Error('请重新选择指定文件夹。')
  const entry=await chosenDirectory(id)
  await checkDirectory(entry.handle)
  return entry
}
async function folderJob(input,id,started){
  if(input.privateTab||input.autoSave||input.chromeSave)throw Error('请重新选择指定文件夹。')
  const [entry,plan]=await Promise.all([prepareFolder(id),preparePlan(input)])
  input.directoryId=entry.id
  input.directoryLabel=entry.label
  if(started)input.prepareMs=Math.round(performance.now()-started)
  return enqueue(input,null,crypto.randomUUID(),false,plan)
}
async function launch(m){
  const {tabId,mode,source}=m
  if(mode!=='buffer'&&mode!=='record'){
    if(m.directoryId!==undefined){
      if(m.promptAtEnd||m.autoSave||m.askChrome)throw Error('保存方式冲突，请重新选择。')
      const started=performance.now()
      return folderJob(await resolveInput(m,popupURL),m.directoryId,started)
    }
    if(m.promptAtEnd!==true)throw Error('请先选择保存位置。')
    const input=await resolveInput(m,popupURL)
    if(!input.privateTab)input.chromeSave=true
    if(input.autoSave)input.folder=downloadFolder(m.folder)
    const plan=await preparePlan(input)
    const accepted=await enqueue(input,null,crypto.randomUUID(),false,plan)
    if(input.autoSave)await rememberFolder(input.folder).catch(()=>{})
    return accepted
  }
  const tab=await chrome.tabs.get(tabId)
  if((!pageAllowed(tab.url)&&!platform(tab.url))||tab.url!==source)throw Error('网页已切换，请重新打开拾流。')
  const id=crypto.randomUUID()
  const task={tabId,source:tab.url,title:(tab.title||'网页视频').slice(0,180),mode,media:null,created:Date.now()}
  await session.set({['job:'+id]:task})
  // A task usually consumes its handoff within one frame. Drop abandoned
  // handoffs even if the tab was closed before its module could initialise.
  setTimeout(()=>session.remove('job:'+id),20000)
  try{
    await chrome.tabs.create({url:chrome.runtime.getURL('task.html#'+id),index:tab.index+1,windowId:tab.windowId,active:true})
  }catch(err){await session.remove('job:'+id);throw err}
}
// Private windows and disabled IndexedDB use a structured clone instead.
// File handles must never be passed to JSON-only runtime messages.
self.addEventListener('message',event=>{
  const {action,ticket,handle}=event.data||{}
  const port=event.ports[0]
  if(!trustedPage(event.source?.url)||!port||action!=='save-selected'||!validTicket(ticket)||handle?.kind!=='file')return
  const work=acceptChoice(event.data,event.source.url,handle)
  event.waitUntil(work.then(result=>port.postMessage({ok:true,...result}),
    err=>port.postMessage({error:cleanMessage(err)})).finally(()=>port.close()))
})
async function repeatFolder(id){
  const old=(await readJobs()).find(j=>j.id===id)
  if(!old?.directoryId||old.privateTab||!old.selected||old.chromeSave)throw Error('请重新选择保存位置。')
  const input=await retryInput(id)
  if(old.playerPin)input.playerPin=old.playerPin
  if(old.requestedName)input.filename=old.requestedName
  return folderJob(input,old.directoryId)
}
async function repeatChrome(id){
  const old=(await readJobs()).find(j=>j.id===id)
  if(!old?.chromeSave||old.privateTab||old.selected)throw Error('请重新选择保存位置。')
  const input=await retryInput(id)
  if(old.playerPin)input.playerPin=old.playerPin
  input.chromeSave=true
  if(old.autoSave){
    input.autoSave=true
    input.folder=downloadFolder(old.folder)
    if(old.requestedName)input.filename=old.requestedName
  }
  const plan=await preparePlan(input)
  return enqueue(input,null,crypto.randomUUID(),false,plan)
}
let openingManager
async function focusManager(){
  const [view]=await chrome.runtime.getContexts({documentUrls:[managerURL]})
  if(view&&view.windowId>=0){
    try{
      await chrome.windows.update(view.windowId,{focused:true})
      if(view.tabId>=0)await chrome.tabs.update(view.tabId,{active:true})
      return
    }catch{ /* Closed between lookup and focus. */ }
  }
  await chrome.windows.create({url:managerURL,type:'popup',width:690,height:724,focused:true})
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(!m||sender.id!==chrome.runtime.id||!trustedPage(sender.url))return
  let operation
  if(m.action==='job')operation=jobCommand(m)
  else if(m.action==='directory-session'&&sender.url===popupURL&&!sender.tab?.incognito)
    operation=prepareFolder(m.directoryId).then(()=>directorySession(m.tabId))
  else if(m.action==='repeat-folder'&&validTicket(m.id))operation=repeatFolder(m.id)
  else if(m.action==='repeat-chrome'&&validTicket(m.id))operation=repeatChrome(m.id)
  else if(m.action==='prepare-choice'&&validTicket(m.ticket))operation=stageChoice(m,sender.url)
  else if(m.action==='accept-choice'&&validTicket(m.ticket))operation=acceptChoice(m,sender.url)
  else if(m.action==='drop-choice'&&validTicket(m.ticket)){
    fastChoices.delete(m.ticket)
    operation=session.remove('pick:'+m.ticket)
  }
  else if(sender.url===popupURL&&m.action==='manager')
    operation=openingManager??=focusManager().finally(()=>{openingManager=null})
  else if(sender.url===popupURL&&Number.isInteger(m.tabId))
    operation=m.action==='scan'?scan(m.tabId):m.action==='launch'?launch(m):null
  if(!operation)return
  operation.then(result=>reply({ok:true,...(result?.id&&typeof result.detached==='boolean'?result:{})}),err=>reply({error:cleanMessage(err)}))
  return true
})

// Keep the preview rule scoped to the selector tab and origin only
// while its preview port is alive, never use a wildcard for tab IDs.
const popupRule=2147483646
let currentPreview, previewQueue=Promise.resolve()
const command=fn=>previewQueue=previewQueue.then(fn,fn).catch(()=>{})
const removePreview=()=>chrome.declarativeNetRequest?.updateSessionRules({removeRuleIds:[popupRule]})
command(removePreview)
chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='preview'||port.sender?.id!==chrome.runtime.id||
    port.sender.url!==chrome.runtime.getURL('popup.html'))return
  let ended=false,armed=false
  port.onDisconnect.addListener(()=>{
    ended=true
    command(async()=>{
      if(currentPreview===port){currentPreview=null;await removePreview()}
    })
  })
  port.onMessage.addListener(m=>{
    if(m?.ping||armed||ended)return
    armed=true
    command(async()=>{
      try{
        if(!chrome.declarativeNetRequest||ended)return
        const tab=await chrome.tabs.get(m.tabId)
        if(ended||tab.url!==m.source)return
        const key=prefix(tab.id)
        const item=(await session.get(key))[key]?.find(row=>row.url===m.url)
        const rule=ruleFor(item,tab.url,popupRule,chrome.runtime.id)
        if(!rule||ended)return
        rule.condition.tabIds=[port.sender.tab?.id??chrome.tabs.TAB_ID_NONE]
        rule.condition.requestMethods=['get','head']
        // Offscreen requests have no tab ID, just like an actual toolbar popup.
        // The engine must be able to switch its header policy between fetches.
        const live=await readJobs()
        if(rule.condition.tabIds[0]===chrome.tabs.TAB_ID_NONE &&
           live.some(x=>activeStates.has(x.state)))return
        currentPreview=port
        await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[popupRule],addRules:[rule]})
      }finally{if(!ended)port.postMessage({ready:true})}
    })
  })
})

reconcile().catch(()=>console.warn('后台任务未能恢复，请重新打开拾流。'))

// Chrome can leave an existing service worker without the newly granted API
// until the next idle restart. Never reload the extension and interrupt jobs.
const pendingBridges=new Map()
chrome.runtime.onConnect.addListener(port=>{
  if(!port.name.startsWith('first-grant:'))return
  const nonce=port.name.slice('first-grant:'.length)
  const waiting=pendingBridges.get(nonce)
  if(!waiting||port.sender.id!==chrome.runtime.id||port.sender.url!==chrome.runtime.getURL('bridge.html#'+nonce)){
    port.disconnect()
    return
  }
  waiting(port)
})
async function nativePort(){
  if(typeof chrome.runtime.connectNative==='function')return chrome.runtime.connectNative('cn.shiliu.media')
  if(!await chrome.permissions.contains({permissions:['nativeMessaging']}))throw Error('尚未授权')
  const nonce=crypto.randomUUID()
  let timer
  try{
    return await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('连接超时')),10000)
      pendingBridges.set(nonce,resolve)
      chrome.tabs.create({url:chrome.runtime.getURL('bridge.html#'+nonce),active:false}).catch(reject)
    })
  }finally{clearTimeout(timer);pendingBridges.delete(nonce)}
}

// Offscreen contexts have a restricted API. Bind one native port to the engine only.
// The download URL and height must belong to an already accepted running job.
chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='platform-file'||port.sender?.id!==chrome.runtime.id||
     port.sender.url!==chrome.runtime.getURL('engine.html'))return
  let native,ended=false,started=false,ready=Promise.resolve()
  const stop=()=>{ended=true;native?.disconnect();port.disconnect()}
  port.onDisconnect.addListener(()=>{ended=true;native?.disconnect()})
  port.onMessage.addListener(msg=>{
    ready=ready.then(async()=>{
      if(ended)return
      if(!started){
        started=true
        if(msg?.cmd!=='download'||!validTicket(msg.id))return stop()
        const job=(await readJobs()).find(j=>j.id===msg.id&&j.type==='platform'&&j.state==='running')
        if(ended)return
        if(!job||job.url!==platform(job.url)?.url)return stop()
        native=await nativePort()
        if(ended){native.disconnect();return}
        native.onMessage.addListener(m=>{if(!ended)port.postMessage(m)})
        native.onDisconnect.addListener(()=>{
          const error=chrome.runtime.lastError?.message
          if(!ended&&error)port.postMessage({event:'error',message:'本机助手中断，请检查连接后重试。'})
          if(!ended)port.disconnect()
        })
        native.postMessage({cmd:'download',url:job.url,height:job.quality,nativeProof:nativeIdentity(job.nativeProof)})
      }else if(['pause','resume','read'].includes(msg?.cmd))native.postMessage(msg)
      else stop()
    }).catch(stop)
  })
})
