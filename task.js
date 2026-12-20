import { beginSource } from './source.js'
import { icon } from './icons.js'
import { Control } from './control.js'
import {platform} from './platform.js'
import { bytes, seconds, cleanName, pageAllowed } from './media.js'
import { downloadDirect } from './direct.js'
import { capture } from './capture.js'

const $=id=>document.getElementById(id)
const labels={direct:'视频下载',hls:'HLS 下载',buffer:'缓冲录制',record:'实时录制'}
let job,control,variants,quality=0,busy=false,elapsed=0,started=Date.now(),info={},state,reason,outputURL,ext
let pieces=[],unsaved=false,merging=false
const recording=()=>['buffer','record'].includes(job?.mode)
const hide=(id,hidden)=>$(id).hidden=hidden
const text=(id,value)=>$(id).textContent=value
function safeMessage(error){
  const message=String(error?.message||'请刷新原网页后重试。')
  if(/(?:https?|blob|data|file|chrome-extension):|[?&]\w+=|(?:cookie|authorization|bearer|token|secret|key)\s*[:= ]\S|[a-f0-9]{32,}/i.test(message)){
    return '视频源返回了异常信息，请回到原网页刷新后重试。'
  }
  return message.slice(0,210)
}
function ask(title,warning,action){
  const d=$('confirm')
  text('question',title)
  text('warning',warning)
  text('yes',action)
  d.returnValue='no'
  d.showModal()
  return new Promise(resolve=>d.addEventListener('close',()=>resolve(d.returnValue==='yes'),{once:true}))
}
function phase(name,title,message){
  state=name
  document.body.dataset.phase=name
  text('state',title)
  text('message',message)
  document.title=title+' · 拾流'
}
function showTime(){
  elapsed=Date.now()-started
  text('elapsed',!busy&&elapsed<1000?'用时不足 1 秒':'用时 '+seconds(elapsed/1000))
}
// Count newly received bytes, not the output of the MP4 writer. Sampling
// over several ticks smooths the bursty updates from complete HLS segments.
let samples=[]
function resetSpeed(){
  samples=[{at:performance.now(),n:info.bytes||0}]
  text('speed','0 B/s')
}
function showSpeed(){
  if(control.paused||control.finish||control.signal.aborted||merging)return resetSpeed()
  const now=performance.now(),n=info.bytes||0
  if(n<samples.at(-1).n)return resetSpeed()
  samples.push({at:now,n})
  if(samples.length>4)samples.shift()
  const first=samples[0]
  text('speed',bytes(Math.round((n-first.n)*1000/Math.max(1,now-first.at)))+'/s')
}
setInterval(()=>{if(busy){showTime();showSpeed()}},1000)
function refresh(error){
  if(!busy||control.signal.aborted)return
  reason=error
  resetSpeed()
  render()
}
function render(){
  const {paused,finish}=control
  const collecting=recording()||info.live
  const canFinish=!!info.bytes && !merging
  hide('speed',!!finish||merging)
  hide('pause',job.mode==='buffer'||finish||merging)
  hide('finish',finish||merging)
  hide('cancel',false)
  hide('parallelBox',recording()||!!info.live||merging||finish)
  hide('speedBox',job.mode!=='buffer'||finish||merging)
  hide('qualityBox',!variants?.length||variants.length===1||merging||finish)
  hide('options',['parallelBox','qualityBox','speedBox'].every(k=>$(k).hidden))
  $('finish').disabled=!canFinish
  $('finish').className=collecting?'primary':'outline'
  $('pause').className=collecting?'outline':'primary'
  text('finish',collecting?'结束并保存':'保存已下载部分')
  $('pause').replaceChildren(icon(paused?'play':'pause'),paused?'继续':'暂停')
  if(paused)phase('paused',reason?'等待重试':'已暂停',reason?safeMessage(reason):'点击继续即可恢复。请保持任务页打开。')
  else if(merging||finish)phase('saving','正在整理文件',merging?'正在合并音视频，请稍候。':'正在处理已接收的数据，请稍候。')
  else if(recording())phase('active',info.bytes?'录制中':'等待视频',info.message||'请保持原网页和任务页打开。')
  else if(info.live)phase('active','正在录制直播','需要结束时点击「结束并保存」。请保持任务页打开。')
  else phase('active',info.message?.includes('重试')?'正在重试':'正在下载',
    info.message?.includes('重试')?info.message:'请保持本页打开。网络不稳定时，可将并发请求调为 1 路。')
}
let frame=0
function segmentText(){
  return info.segments!=null?info.segments+(info.count?' / '+info.count:'')+' 段':''
}
function showMetrics(ended=''){
  const {bytes:n=0,total,segments,count,duration}=info
  const ratio=info.ratio??(count?segments/count:total?n/total:null)
  const detail=[]
  if(ended)detail.push(ended)
  else if(ratio!=null)detail.push((merging?'合并 ':'')+Math.min(100,Math.max(0,Math.floor(ratio*100)))+'%')
  if(segments!=null)detail.push(segmentText())
  if(duration)detail.push((recording()?'已录制 ':'视频时长 ')+seconds(duration))
  if(!detail.length)detail.push(recording()?'等待播放器发送数据':'正在连接视频源')
  text('amount',bytes(n)+(total?' / '+bytes(total):''))
  text('detail',detail.join('　·　'))
  if(ratio==null&&!ended)$('progress').removeAttribute('value')
  else $('progress').value=Math.min(1,Math.max(0,ratio??0))
}
function draw(){
  frame=0
  if(!busy||control.signal.aborted)return
  showMetrics()
  render()
}
function progress(p){
  info={...info,...p}
  if(p.encrypted===true&&job.mode==='hls')hide('encryption',false)
  if(job.mode==='hls' || job.mode==='buffer')merging=merging||p.ratio!=null
  if(!frame)frame=requestAnimationFrame(draw)
}
function clearResult(){
  if(outputURL)URL.revokeObjectURL(outputURL)
  outputURL=null
  $('preview').pause()
  $('preview').removeAttribute('src')
  $('preview').load()
  $('check').open=false
  $('save').removeAttribute('href')
  for(const part of pieces)if(part.url)URL.revokeObjectURL(part.url)
  pieces=[]
  $('parts').replaceChildren()
  hide('parts',true)
  unsaved=false
  hide('result',true)
  hide('playError',true)
}
function addPart(blob,index){
  const url=URL.createObjectURL(blob)
  const a=document.createElement('a')
  const piece={url,saved:false}
  pieces.push(piece)
  a.href=url
  a.download=cleanName(job.title.slice(0,45)+'—第'+index+'卷','mp4')
  a.textContent='保存第 '+index+' 卷　'+bytes(blob.size)
  const row=document.createElement('div')
  row.className='row between'
  const release=document.createElement('button')
  release.className='outline'
  release.textContent='释放缓存'
  release.hidden=true
  a.onclick=()=>{release.hidden=false;piece.saved=true}
  release.onclick=async()=>{
    if(!await ask('确认第 '+index+' 卷已保存？','请先检查浏览器的下载列表。释放缓存后无法再次保存这一卷。','已保存，释放缓存'))return
    URL.revokeObjectURL(piece.url)
    piece.url=null
    row.textContent='第 '+index+' 卷缓存已释放'
  }
  row.append(a,release)
  $('parts').append(row)
  hide('parts',false)
}
function finishUI(){
  busy=false
  cancelAnimationFrame(frame)
  frame=0
  for(const k of ['pause','finish','cancel','options','speed'])hide(k,true)
  hide('retry',!job||recording())
  hide('qualityBox',!variants||variants.length<2)
  if(!$('qualityBox').hidden){
    hide('parallelBox',true);hide('speedBox',true);hide('options',false)
  }
  showTime()
}
function setFilename(){ $('save').download=cleanName($('filename').value,ext) }
function result(blob){
  if(!blob?.size)throw Error('还没有可保存的视频数据。')
  finishUI()
  const partial=control.finish && !info.live && !recording()
  ext=job.mode==='direct'?(info.extension||job.media.format):blob.type.startsWith('video/webm')?'webm':'mp4'
  const suffix=pieces.length?'—第'+(pieces.length+1)+'卷':partial?'—部分':''
  $('filename').value=cleanName(job.title.slice(0,48)+suffix,ext).slice(0,-1-ext.length)
  text('suffix','.'+ext)
  setFilename()
  outputURL=URL.createObjectURL(blob)
  $('save').href=outputURL
  text('amount',bytes(blob.size))
  $('progress').value=1
  const details=[ext.toUpperCase(),segmentText(),info.duration?seconds(info.duration):null,pieces.length?'末卷':null]
  text('detail',details.filter(Boolean).join('　·　'))
  hide('result',false)
  hide('retry',true)
  unsaved=true
  phase('done',partial?'已整理下载部分':'可以保存了',partial&&job.mode==='direct'?
    '这是部分文件。若原视频的索引在末尾，文件可能无法播放。':'确认文件名后点击「保存视频」，即可下载到电脑。')
}
function fail(error){
  const stopped=error?.name==='AbortError'
  finishUI()
  const message=error instanceof TypeError||error?.name==='TimeoutError'?
    '无法连接视频源。请检查网络或回原网页刷新链接。':safeMessage(error)
  const hint=variants?.length>1?' 可选择其他画质重新下载。':''
  phase(stopped?'paused':'failed',stopped?'任务已取消':merging?'合并失败':'无法完成任务',
    stopped?'本次任务已停止。':message+hint)
  showMetrics(stopped?'已停止':pieces.length?'末卷未生成':'未生成文件')
}
async function run(){
  control?.cancel()
  cancelAnimationFrame(frame)
  frame=0
  clearResult()
  info={};reason=null;busy=true;merging=false;started=Date.now()
  const active=()=>busy&&current===control&&!current.signal.aborted
  const current=control=new Control(p=>{if(active())progress(p)},err=>{if(active())refresh(err)})
  current.concurrency=Number($('parallel').value)
  current.rate=Number($('rate').value)
  current.onPart=(blob,i)=>{if(active())addPart(blob,i)}
  hide('retry',true)
  hide('encryption',true)
  resetSpeed()
  showTime()
  draw()
  let release
  try{
    release=await beginSource(job)
    current.signal.throwIfAborted()
    let blob
    if(job.mode==='hls'){
      const {inspectHls,downloadHls}=await import('./hls.js')
      current.signal.throwIfAborted()
      if(!variants){
        const list=await inspectHls(job.media.url,current.signal)
        current.signal.throwIfAborted()
        variants=list
        if(quality>=list.length)quality=0
        $('quality').replaceChildren(...list.map((v,i)=>new Option(v.label,String(i))))
        $('quality').value=String(quality)
        render()
      }
      blob=await downloadHls(variants[quality],current)
    }else if(job.mode==='direct')blob=await downloadDirect(job.media.url,current)
    else blob=await capture(job.tabId,job.mode,current,job.source)
    current.signal.throwIfAborted()
    if(control===current)result(blob)
  }catch(e){if(current===control)fail(current.signal.aborted?current.signal.reason:e)}
  finally{release?.()}
}
$('pause').onclick=()=>control.paused?control.resume():control.pause()
$('finish').onclick=()=>control.stop()
$('cancel').onclick=async()=>{
  if(!busy)return
  const original=control
  if(!info.bytes||await ask('取消本次任务？','尚未生成文件的内容会丢失。你也可以返回，保存已接收的部分。','取消任务')){
    if(busy&&original===control)control.cancel()
  }
}
$('parallel').onchange=()=>control.concurrency=Number($('parallel').value)
$('rate').onchange=()=>control.rate=Number($('rate').value)
$('quality').onchange=async()=>{
  const to=Number($('quality').value)
  if(quality===to)return
  const original=control
  if(((busy&&info.bytes)||unsaved||pieces.some(x=>!x.saved))&&!await ask('切换画质并重新下载？','当前任务会从头开始。未保存的文件将丢失。','切换画质')){
    $('quality').value=String(quality)
    return
  }
  if(control!==original)return
  quality=to
  run()
}
$('retry').onclick=async()=>{
  if(pieces.some(x=>!x.saved)&&!await ask('重新开始？','未保存的分卷将丢失。','重新开始'))return
  if(state==='failed')variants=null
  run()
}
$('source').onclick=async()=>{
  try{
    const tab=await chrome.tabs.get(job.tabId)
    if(tab.url!==job.source)throw Error()
    await chrome.tabs.update(job.tabId,{active:true})
    await chrome.windows.update(tab.windowId,{focused:true})
  }catch{text('source','原网页已关闭或改变');$('source').disabled=true}
}
$('filename').oninput=setFilename
$('save').onclick=()=>{
  setFilename()
  unsaved=false
  text('message','已向浏览器请求保存。请在浏览器的下载列表里确认文件已保存。')
}
$('check').ontoggle=()=>{
  if($('check').open&&outputURL)$('preview').src=outputURL
  else $('preview').pause()
}
$('preview').onerror=()=>{if($('preview').hasAttribute('src'))hide('playError',false)}
window.addEventListener('beforeunload',e=>{
  if(busy||unsaved||pieces.some(x=>!x.saved)){e.preventDefault();e.returnValue=true}
})
window.addEventListener('pagehide',()=>{
  busy=false
  control?.cancel()
  control=null
  cancelAnimationFrame(frame)
  clearResult()
})
async function start(){
  const key='job:'+location.hash.slice(1)
  const entry=(await chrome.storage.session.get(key))[key]
  if(entry)await chrome.storage.session.remove(key)
  history.replaceState(null,'',location.pathname)
  if(!entry||(!pageAllowed(entry.source)&&!platform(entry.source))||Date.now()-entry.created>120000||!Object.hasOwn(labels,entry.mode)){
    started=Date.now()
    text('title','任务已失效')
    throw Error('请回到视频网页，重新从拾流弹窗创建任务。')
  }
  job=entry
  hide('source',false)
  text('title',job.title)
  text('host',new URL(job.source).hostname)
  text('kind',labels[job.mode])
  text('file',job.media?.filename||'请让原网页保持播放，结束后回到这里保存。')
  if(recording())text('note','请保持原网页和任务页打开。录制结束后，请先保存文件再关闭页面。')
  await run()
}
start().catch(fail)
