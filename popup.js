import {setupDirectories,directoryLine} from './folder-picker.js'
import {loadFolders,saveFields,location as showLocation,readLocation} from './save-fields.js'
import {platform} from './platform.js'
import {sitePanel} from './site-panel.js'
import {trackCandidate,inspectTrack,groupTracks} from './tracks.js'
import {panelKey} from './panel.js'
import {watchJobs} from './job-store.js'
import { bytes, pageAllowed, visible, seconds } from './media.js'
import { icon } from './icons.js'

import {safeThumbnail} from './covers.js'
import {$,el,doAction,notice,saveProblem,createList,selectAndStart,syncLocations,refreshLocations,send as sendMessage} from './job-ui.js'
import {activeStates} from './ledger.js'
import {summaryFor,progressFor} from './progress.js'
import { fileFor,withSuffix } from './naming.js'
import {sessionOptions} from './session-fetch.js'
import { probeMedia } from './metadata.js'

const player=$('player')
let binding,tab,items=[],min=300,hls,previewId=0,opening=false
function empty(title,tip){
  $('empty').hidden=false
  $('emptyTitle').textContent=title
  $('help').textContent=tip
}
function action(label,style,fn,symbol){
  const el=document.createElement('button')
  el.type='button'
  el.className=style
  el.title=label
  el.setAttribute('aria-label',label)
  el.append(symbol?icon(symbol):label)
  el.onclick=fn
  return el
}
let jobs=[],activePreview,closed=false
const choices=new Map(),rows=new Map(),pending=new Set(),probes=new Map(),details=new Map()
const quality=item=>choices.get(item.url)?.quality??0
const filenameFor=item=>fileFor(item.audioUrl?{...item,filename:'抖音视频.mp4'}:item,tab,items,quality(item))
const keyFor=(item,index=quality(item))=>index+'|'+item.url
const send=message=>sendMessage({...message,tabId:tab.id})
// Share the single preview context with size probes. User preview takes precedence.
function withOrigin(item,signal){
  if(!item.hints||signal.aborted)return Promise.resolve()
  return new Promise(resolve=>{
    const port=chrome.runtime.connect({name:'preview'})
    const timer=setTimeout(resolve,1800)
    const ready=()=>{clearTimeout(timer);resolve()}
    const pulse=setInterval(()=>port.postMessage({ping:true}),15000)
    const end=()=>{clearInterval(pulse);ready()}
    signal.addEventListener('abort',()=>{port.disconnect();end()},{once:true})
    port.onMessage.addListener(ready)
    port.onDisconnect.addListener(end)
    port.postMessage({url:item.url,source:tab.url,tabId:tab.id})
  })
}
function stopProbes(){
  for(const {controller} of probes.values())controller.abort()
}
async function measure(item,index){
  const key=keyFor(item,index),controller=new AbortController()
  const {signal}=controller
  probes.set(key,{controller,origin:!!item.hints})
  let result
  try{
    await withOrigin(item,signal)
    if(!signal.aborted&&trackCandidate(item,tab.url))result=await inspectTrack(item,tab.url,signal)
    if(!signal.aborted&&!result)result=await probeMedia({...item,source:tab.url,privateTab:tab.incognito},signal,index)
  }catch{ /* A missing estimate must never block a download. */ }
  finally{
    if(!signal.aborted){
      details.set(key,result||{size:0})
      const choice=choices.get(item.url)
      if(result?.variants?.length&&choice)choice.variants=result.variants
      const row=rows.get(item.url)
      if(result?.track)render()
      else if(row&&quality(item)===index){updateMeta(row);updateButton(row)}
    }
    controller.abort()
    probes.delete(key)
    schedule()
  }
}
function schedule(){
  if(closed||activePreview||probes.size>=2)return
  const list=$('items')
  let i=0
  for(const {item,root} of rows.values()){
    if(probes.size>=2)return
    if(++i>4&&(root.offsetTop>list.scrollTop+list.clientHeight+110||root.offsetTop+root.offsetHeight<list.scrollTop))continue
    if(item.type==='direct'&&item.size&&!trackCandidate(item,tab.url))continue
    const key=keyFor(item)
    if(details.has(key)||probes.has(key))continue
    if(item.hints&&[...probes.values()].some(p=>p.origin))continue
    measure(item,quality(item))
  }
}
$('items').addEventListener('scroll',schedule,{passive:true})
function setName(title,filename){
  title.title=filename
  const name=Array.from(filename)
  const weight=s=>s.codePointAt(0)>255?1:.6
  // Preserve the distinguishing suffix as well as the episode title.
  if(name.reduce((sum,ch)=>sum+weight(ch),0)>34){
    let front='',n=0
    for(const ch of name){
      n+=weight(ch)
      if(n>21)break
      front+=ch
    }
    title.replaceChildren(front+'…',el('span','tail',name.slice(-11).join('')))
  }else title.textContent=filename
}
function updateMeta({item,title,detail,editor}){
  if(editor)editor.suggest(filenameFor(item),item.url,$('saveMode').value)
  const result=details.get(keyFor(item))
  const choice=choices.get(item.url)
  const total=item.type==='direct'&&item.size||result?.size
  const estimate=total&&(result?.estimated||item.type==='hls'||item.audioUrl)
  const size=el('span','size',result?.live?'直播':total?(estimate?'约 ':'')+bytes(total):result?'大小未知':'估算中…')
  if(!result&&!total)size.dataset.wait=''
  if(item.audioUrl)size.title='下载画面和声音后合为一个 MP4，实际大小以保存后的文件为准'
  else if(estimate)size.title='根据播放列表和片段估算，实际大小以保存后的文件为准'
  if(result?.live)size.title='直播没有固定大小，可在下载管理中结束并保存'
  if(result&&!total&&!result.live)size.title='视频源未提供足够的大小信息，仍可尝试下载'
  setName(title,filenameFor(item))
  detail.replaceChildren(el('span','format',item.type==='hls'?'HLS':item.format.toUpperCase()),size)
  if(item.audioUrl||item.track?.kind==='both')detail.append(el('span','format','音画合一'))
  else if(item.track)detail.append(el('span','format',item.track.kind==='vide'?'仅画面':'仅声音'))
  if(result?.duration)detail.append(el('span','duration',seconds(result.duration)))
  if(choice.variants?.length>1){
    const picker=el('select','quality')
    picker.setAttribute('aria-label','选择画质')
    const heights=choice.variants.map(v=>v.height)
    for(const v of choice.variants){
      const short=v.height&&heights.indexOf(v.height)===heights.lastIndexOf(v.height)
      const option=new Option(short?v.height+'p':v.label,String(v.index))
      option.title=v.label
      picker.add(option)
    }
    picker.value=String(choice.quality)
    picker.onchange=()=>{
      probes.get(keyFor(item))?.controller.abort()
      choice.quality=Number(picker.value)
      const row=rows.get(item.url)
      if(row){updateMeta(row);updateButton(row)}
      schedule()
    }
    detail.append(picker)
  }else if(result?.height)detail.append(el('span','resolution',result.height+'p'))
}
function jobFor(item){
  const matches=j=>j.url===item.url&&(j.quality??0)===quality(item)
  return jobs.find(j=>activeStates.has(j.state)&&matches(j))||jobs.find(matches)
}
function updateButton({item,title,download,inline}){
  const job=jobFor(item)
  const active=activeStates.has(job?.state),done=job?.state==='done'
  const related=active?jobs.filter(j=>j.url===item.url&&(j.quality??0)===quality(item)&&activeStates.has(j.state)):[]
  const shown=related.length>1?filenameFor(item):active||done?job.filename:filenameFor(item)
  if(title.title!==shown)setName(title,shown)
  const selecting=pending.has(keyFor(item))
  const label=selecting?'选择中':active?'另存一份':done?'再下载':job?.state==='error'?'重试':'下载'
  download.disabled=title.disabled=selecting
  download.className='download '+(active||done?'soft':'primary')
  download.textContent=label
  download.title=active?'再保存一份，已有文件会保留':label
  download.setAttribute('aria-label',label)
  title.setAttribute('aria-label',label+' '+title.title)
  inline.hidden=!active
  if(active){
    const p=progressFor(job)
    inline.textContent=related.length>1?related.length+' 个任务，进度见上方列表':
      [p.status,p.percent,p.speed?bytes(p.speed)+'/s':''].filter(Boolean).join(' · ')
  }
}
async function launch(item){
  const index=quality(item),key=keyFor(item),existing=jobFor(item)
  if(pending.has(key))return
  const row=rows.get(item.url)
  if(!row)return
  const mode=tab.incognito?'picker':$('saveMode').value
  const custom=row.editor?row.editor.read(filenameFor(item),mode):readLocation(mode)
  if(!custom&&!row.editor)return
  if(!custom&&!row.editorBox.querySelector('[aria-invalid=true]'))return
  if(row.editor&&!custom){
    row.editorBox.hidden=false
    row.edit.textContent='收起改名'
    row.edit.setAttribute('aria-expanded','true')
    return
  }
  let filename=custom?.filename||existing?.requestedName||existing?.filename||filenameFor(item)
  if(mode!=='chrome'&&mode!=='directory'&&jobs.some(j=>activeStates.has(j.state)&&j.filename===filename)){
    const base=filename.replace(/—副本(?:\d+)?(?=\.[^.]+$)/,'')
    const names=new Set(jobs.map(j=>j.filename))
    let copy=1
    do{filename=withSuffix(base,'—副本'+(copy>1?copy:''));copy++}while(names.has(filename))
  }
  const message={action:'launch',tabId:tab.id,source:tab.url,url:item.url,mode:item.type,quality:index,
    filename,folder:custom.folder,hintSize:item.size||details.get(key)?.size||0,concurrency:Number($('concurrency').value)}
  if(item.audioUrl)Object.assign(message,{audioUrl:item.audioUrl,videoSize:item.videoSize,audioSize:item.audioSize})
  else if(trackCandidate(item,tab.url))message.inspected=items.filter(i=>trackCandidate(i,tab.url)).every(i=>details.has(keyFor(i)))
  pending.add(key)
  row.editor?.lock(true)
  row.edit.disabled=true
  updateButton(row)
  try{
    if(mode==='directory'){
      await sendMessage({...message,directoryId:custom.directoryId})
      notice('已开始后台下载，完成后直接写入所选文件夹')
    }else if(mode!=='picker'){
      await sendMessage({...message,promptAtEnd:true,autoSave:mode==='chrome'})
      notice('已开始后台下载，完成后由 浏览器保存')
    }else if(await selectAndStart(message,filename,tab.incognito)){
      if(!existing||!activeStates.has(existing.state))notice('已开始下载，可以继续选择其他视频')
    }
  }catch(e){saveProblem(e)}
  finally{
    pending.delete(key)
    row.editor?.lock(false)
    row.edit.disabled=false
    if(rows.has(item.url))updateButton(rows.get(item.url))
    if(!pending.size&&deferred!==undefined)loadTab(deferred)
  }
}
function render(){
  const presented=items.map(item=>{
    const info=details.get(keyFor(item))
    return info?.track?{...item,track:info.track,size:info.size||item.size}:{...item}
  })
  const list=binding?.pin?[]:visible(groupTracks(presented),min)
  const hasPlatform=!!binding?.pin||!!platform(tab?.url)||!$('platform').hidden
  $('count').textContent=list.length+Number(hasPlatform)
  $('empty').hidden=!!list.length||hasPlatform
  if(!list.length&&!hasPlatform){
    if(items.length)empty('视频已被筛选隐藏','调低大小限制，或填 0 显示全部视频。')
    else empty('暂未发现视频','请先播放视频，或刷新网页后再打开拾流。')
  }
  const old=new Map(rows)
  rows.clear()
  for(const item of list){
    const prior=old.get(item.url)
    if(prior){
      for(const key of Object.keys(prior.item))if(!(key in item))delete prior.item[key]
      Object.assign(prior.item,item)
      rows.set(item.url,prior)
      old.delete(item.url)
      updateMeta(prior)
      updateButton(prior)
      continue
    }
    if(!choices.has(item.url))choices.set(item.url,{quality:0})
    const root=el('article','item')
    root.dataset.filename=item.filename
    const info=el('div','info'),title=el('button','title'),detail=el('div','detail num')
    title.type='button'
    info.onclick=e=>{if(e.detail<=1&&!e.target.closest('select,.editLocation'))launch(item)}
    const inline=el('div','inlineStatus num')
    info.append(title,detail,inline)
    const copy=async()=>{
      try{await navigator.clipboard.writeText(item.url);notice('已复制视频地址')}
      catch{notice('复制失败，请保持弹窗在前台后重试。')}
    }
    const download=action('下载','primary download',event=>{if(event.detail<=1)launch(item)})
    const row={item,root,title,detail,download,inline}
    const editorBox=el('div','itemEditor')
    editorBox.hidden=true
    const edit=action('修改文件名','editLocation',()=>{
      if(!row.editor){
        editorBox.hidden=false
        row.editor=saveFields(editorBox)
        row.editor.suggest(filenameFor(item),item.url,$('saveMode').value)
      }else editorBox.hidden=!editorBox.hidden
      edit.textContent=editorBox.hidden?'修改文件名':'收起改名'
      edit.setAttribute('aria-expanded',String(!editorBox.hidden))
      if(!editorBox.hidden)row.editor.focus()
    })

    edit.setAttribute('aria-expanded','false')
    Object.assign(row,{editorBox,edit})
    info.append(edit)
    rows.set(item.url,row)
    root.append(action('预览','play',()=>preview(item),'play'),info,action('复制地址','copy',copy,'copy'),download,editorBox)
    updateMeta(row)
    updateButton(row)
  }
  for(const row of old.values())row.root.remove()
  const box=$('items')
  let index=0
  for(const row of rows.values()){
    const at=box.children[index++]
    if(at!==row.root)box.insertBefore(row.root,at||null)
  }
  schedule()
}
const draws=$('jobs')
const drawJobs=createList(draws,true)
function updateJobNav(){
  document.body.style.setProperty('--list-height',draws.clientHeight+'px')
  const nav=$('jobNav')
  const overflow=!draws.hidden&&draws.scrollHeight>draws.clientHeight+1
  nav.hidden=!overflow
  if(!overflow)return
  const min=draws.scrollTop,max=min+draws.clientHeight
  const rows=[...draws.children]
  const first=rows.findIndex(r=>r.offsetTop+r.offsetHeight>min+2)
  const last=rows.findLastIndex(r=>r.offsetTop+Math.min(21,r.offsetHeight)<max+1)
  $('jobsRange').textContent=(first+1)+'–'+(Math.max(first,last)+1)+' / '+rows.length
  $('jobsPrev').disabled=min<=1
  $('jobsNext').disabled=max>=draws.scrollHeight-1
}
function setTasksOpen(open){
  draws.hidden=!open
  $('foldJobs').textContent=open?'收起':'展开'
  $('foldJobs').setAttribute('aria-expanded',String(open))
  updateJobNav()
}
$('foldJobs').onclick=()=>setTasksOpen(draws.hidden)
$('jobsNext').onclick=()=>draws.scrollBy({top:Math.max(45,draws.clientHeight-46)})
$('jobsPrev').onclick=()=>draws.scrollBy({top:-Math.max(45,draws.clientHeight-46)})
draws.addEventListener('scroll',updateJobNav,{passive:true})
new ResizeObserver(updateJobNav).observe(draws)
let recentSignature=''
function drawRecent(){
  const recent=jobs.filter(j=>j.state==='done'&&!j.partial&&!j.privateTab&&!chrome.extension.inIncognitoContext)
    .sort((a,b)=>(b.completedAt||b.created)-(a.completedAt||a.created)).slice(0,2)
  $('recent').hidden=!recent.length
  const signature=recent.map(j=>[j.id,j.filename,j.bytes,!!j.cover].join(':')).join('|')
  if(recentSignature===signature)return
  recentSignature=signature
  $('recentItems').replaceChildren(...recent.map(job=>{
    const row=el('div','recentItem')
    const cover=el('div','recentCover')
    if(safeThumbnail(job.cover)){
      const img=el('img')
      img.alt=''
      img.src=job.cover
      cover.append(img)
    }else cover.append(icon('video'))
    const file=el('span','ellipsis',job.filename)
    file.title=job.filename
    const folder=el('button','recentFolder')
    folder.type='button'
    folder.append(icon('folder'))
    folder.title=Number.isInteger(job.downloadId)?'查看文件位置':'在系统文件窗口中查看所在文件夹'
    folder.setAttribute('aria-label','查看位置 '+job.filename)
    folder.onclick=()=>doAction(job,'show').catch(e=>notice(cleanMessage(e)))
    row.append(cover,file,el('span','recentSize num',bytes(job.bytes)),folder)
    return row
  }))
}
function renderJobs(next){
  jobs=Array.isArray(next)?next:[]
  syncLocations(jobs)
  drawRecent()
  const shown=binding?.pin?jobs.filter(j=>activeStates.has(j.state)||j.state==='error'):jobs
  $('jobSection').hidden=!shown.length
  const {active,queued,unfinished,speed,paused}=summaryFor(jobs)
  $('jobSection').dataset.active=String(!!unfinished)
  $('managerCount').hidden=!unfinished
  $('managerCount').textContent=unfinished
  $('jobTitle').textContent=unfinished?'下载进度':'最近下载'
  $('jobSummary').textContent=unfinished?
    [active-paused?(active-paused)+' 项进行中':'',paused?paused+' 项暂停':'',queued?queued+' 项等待':'',speed?bytes(speed)+'/s':''].filter(Boolean).join(' · '):
    '共 '+jobs.length+' 项'
  drawJobs(shown)
  updateJobNav()
  for(const row of rows.values())updateButton(row)
}
$('seeAll').onclick=()=>$('manager').click()
$('manualChange').onclick=()=>{
  if($('settings').hidden)$('filter').click()
  $('saveMode').focus()
}
$('moreOptions').onclick=()=>{
  const open=$('fastControls').hidden
  $('moreOptions').setAttribute('aria-expanded',String(open))
  $('fastControls').hidden=!open
  document.body.classList.toggle('expanded',open)
  if(open)$('fastControls').scrollIntoView({block:'nearest'})
}
$('manager').onclick=()=>sendMessage({action:'manager'}).catch(e=>notice(cleanMessage(e)))
function closePreview(){
  activePreview?.abort()
  activePreview=null
  previewId++
  hls?.destroy()
  hls=null
  player.pause()
  player.removeAttribute('src')
  player.load()
  document.body.classList.remove('playing')
  $('preview').hidden=true
  queueMicrotask(schedule)
}
async function preview(item){
  closePreview()
  stopProbes()
  activePreview=new AbortController()
  const id=previewId
  document.body.classList.add('playing')
  $('preview').hidden=false
  $('now').textContent=filenameFor(item)
  $('previewText').textContent=''
  const fail=()=>{if(id===previewId)$('previewText').textContent='此视频暂时无法预览，请检查格式和网站访问限制。'}
  player.onerror=fail
  try{
    await withOrigin(item,activePreview.signal)
    if(id!==previewId)return
    if(item.type==='hls'){
      const [{default:Hls,FetchLoader},{mediaUrl}]=await Promise.all([import('./vendor/hls.mjs'),import('./hls.js')])
      if(id!==previewId)return
      class PreviewLoader extends FetchLoader {
        load(context,config,callbacks){
          try{
            if(context.keyInfo){
              const k=context.keyInfo.decryptdata
              if(k?.method!=='AES-128'||k.keyFormat!=='identity'||(item.url.startsWith('https:')&&!context.url.startsWith('https:'))){
                throw Error('不支持受保护的媒体')
              }
            }
            mediaUrl(context.url,item.url)
          }catch{
            callbacks.onError({code:403,text:'不支持此播放列表'},context,null,this.stats)
            return
          }
          return super.load(context,config,callbacks)
        }
      }
      hls=new Hls({loader:PreviewLoader,enableWorker:false,emeEnabled:false,maxBufferLength:12,
        fetchSetup:(context,options)=>new Request(context.url,sessionOptions(
          {source:tab.url,url:item.url,privateTab:tab.incognito},context.url,{...options,redirect:'error'}))
      })
      hls.on(Hls.Events.ERROR,(_,data)=>{if(data.fatal)fail()})
      hls.loadSource(item.url)
      hls.attachMedia(player)
    }else{
      player.crossOrigin='anonymous'
      player.src=item.url
    }
    player.play().catch(()=>{})
  }catch{fail()}
}
async function record(mode){
  if(opening)return
  opening=true
  try{
    await send({action:'launch',mode,source:tab.url})
    window.close()
  }catch(e){notice(cleanMessage(e));opening=false}
}
function toggle(button,panel){
  $(button).onclick=()=>{
    const open=$(panel).hidden
    $(panel).hidden=!open
    $(button).setAttribute('aria-expanded',String(open))
    if(open)$(panel).scrollIntoView({block:'nearest'})
  }
}
toggle('filter','settings')
toggle('recordMode','recording')
$('filterForm').onsubmit=async e=>{
  e.preventDefault()
  min=Number($('minimum').value)
  await chrome.storage.local.set({minimum:min,concurrency:Number($('concurrency').value)})
  $('filter').click()
  render()
}
$('buffer').onclick=()=>record('buffer')
$('record').onclick=()=>record('record')
$('close').onclick=closePreview
window.addEventListener('pagehide',()=>{
  closed=true
  stopProbes()
  closePreview()
},{once:true})
const platformView=sitePanel({
  withOrigin,
  onPage:source=>{if(source===tab)render()},
  onTracks:(source,tracks)=>{
    if(source!==tab||!tracks.length)return
    // Include matching sound even below the user’s minimum video size.
    for(const {url,track,size,duration} of tracks)details.set(keyFor({url}),{track,size,duration})
    render()
  },
  onSelect:async(message,filename)=>{
    const key='platform:'+message.url
    if(pending.has(key))return
    pending.add(key)
    try{
      $('saveAlert').hidden=true
      const accepted=message.directoryId&&!tab.incognito?await sendMessage(message):
        (message.autoSave||message.askChrome)&&!tab.incognito?await sendMessage({...message,promptAtEnd:true}):
        await selectAndStart(message,filename,tab.incognito)
      if(!accepted)return false
      notice(accepted.detached?'后台已接管，可关闭视频页和选片窗':'下载已开始，请保留视频页')
      return true
    }catch(e){saveProblem(e)}
    finally{
      pending.delete(key)
      if(!pending.size&&deferred!==undefined)loadTab(deferred)
    }
  },
  record
})
$('playerButton').onchange=()=>chrome.storage.local.set({playerButton:$('playerButton').checked})
$('allMedia').onclick=()=>{if(tab)loadTab(tab.id).catch(saveProblem)}
$('saveMode').onchange=()=>{
  const mode=$('saveMode').value
  $('fastTarget').value=mode
  $('fastTarget').onchange?.()
  showLocation(mode)
  chrome.storage.local.set({saveStrategy:mode})
}
let sourceKey,version=0,requested,observed,deferred,changeCount=0
function showUnavailable(title,tip){
  $('filter').hidden=$('recordSection').hidden=true
  $('domain').textContent=''
  $('count').textContent='0'
  empty(title,tip)
}
async function loadTab(target){
  const id=typeof target==='object'&&target?target.id:target
  // A new source selection must not unload the calling page while the
  // operating system is returning a confirmed FileSystemFileHandle.
  if(pending.size){deferred=target;return}
  deferred=undefined
  binding=target?.pin?target:null
  $('allMedia').hidden=!binding
  $('pageLabel').textContent=binding?'当前视频':'本页视频'
  document.body.classList.toggle('focused',!!binding)
  renderJobs(jobs)
  $('saveAlert').hidden=true
  requested=id
  const stamp=++version
  observed=null
  platformView(null)
  stopProbes()
  if(activePreview)closePreview()
  rows.clear()
  details.clear()
  choices.clear()
  $('items').replaceChildren()
  $('settings').hidden=$('recording').hidden=true
  $('filter').setAttribute('aria-expanded','false')
  $('recordMode').setAttribute('aria-expanded','false')
  items=[]
  tab=null
  let next
  try{if(Number.isInteger(id)&&id>=0)next=await chrome.tabs.get(id)}catch{}
  if(stamp!==version)return
  if(!next)return showUnavailable('原网页已关闭','在视频网页上再次点击工具栏的「拾流」。')
  tab=next
  if(!pageAllowed(next.url)&&!platform(next.url))return showUnavailable('当前页面不支持','在视频网页上点击工具栏的「拾流」。')
  $('filter').hidden=$('recordSection').hidden=false
  $('domain').textContent=new URL(next.url).hostname
  $('saveMode').disabled=!!next.incognito
  if(next.incognito)$('saveMode').value='picker'
  platformView(next,binding).catch(saveProblem)
  observed='media:'+next.id
  const since=changeCount
  const data=await chrome.storage.session.get(observed)
  if(stamp!==version)return
  if(since===changeCount){items=data[observed]||[];render()}
  await send({action:'scan'}).catch(()=>{if(stamp===version&&!items.length)notice('请播放视频后再打开拾流。')})
}
async function start(){
  document.querySelector('.brand span').textContent=chrome.runtime.getManifest().version
  const [win,prefs]=await Promise.all([chrome.windows.getCurrent(),
    chrome.storage.local.get({minimum:300,concurrency:3,playerButton:true,saveStrategy:'directory',chromeFolder:'',recentFolders:[]}),refreshLocations(),watchJobs(renderJobs)])
  loadFolders(prefs)

  $('playerButton').checked=prefs.playerButton
  $('saveMode').value=win.incognito?'picker':['picker','ask','chrome'].includes(prefs.saveStrategy)?prefs.saveStrategy:'directory'
  showLocation($('saveMode').value)
  if(!win.incognito)directoryLine($('directoryPrefs'))
  await setupDirectories(win.incognito,()=>tab?.id)
  min=prefs.minimum
  $('minimum').value=min
  $('concurrency').value=String(prefs.concurrency)
  const panel=win.type==='popup'
  if(panel){
    document.body.classList.add('panel')
    sourceKey=panelKey(win.incognito)
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&(changes.chromeFolder||changes.recentFolders)){
      chrome.storage.local.get(['chromeFolder','recentFolders']).then(next=>{

        loadFolders(next)
      })
    }
    if(area!=='session')return
    if(sourceKey&&changes[sourceKey]?.newValue){
      loadTab(changes[sourceKey].newValue).catch(saveProblem)
      return
    }
    if(observed&&changes[observed]){
      changeCount++
      items=changes[observed].newValue||[]
      render()
    }
  })
  chrome.tabs.onUpdated.addListener((id,change)=>{
    if(id!==requested||!change.url||change.url===tab?.url)return
    const current=platform(tab?.url)
    if(current&&current.url===platform(change.url)?.url){
      tab.url=change.url
      return
    }
    loadTab(id).catch(saveProblem)
  })
  chrome.tabs.onRemoved.addListener(id=>{
    if(id===requested)loadTab(-1).catch(saveProblem)
  })
  const target=panel?(await chrome.storage.session.get(sourceKey))[sourceKey]:
    (await chrome.tabs.query({active:true,currentWindow:true}))[0]
  if(version===0)await loadTab(target??-1)
}
start().catch(()=>saveProblem('无法读取本页，请点击视频网页上的拾流图标重试。'))
