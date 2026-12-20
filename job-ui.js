import {browserPage} from './browser-page.js'
import {chooseTarget,relay} from './destination.js'
import {readLocations,showLocation,rememberSelection,chosenDirectory} from './locations.js'
import {grantDirectory} from './directory.js'
import {activeStates,orderedJobs,cleanMessage} from './ledger.js'
import {progressFor} from './progress.js'
import {icon} from './icons.js'

export const $=id=>document.getElementById(id)
export function el(tag,style,text){
  const element=document.createElement(tag)
  if(style)element.className=style
  if(text!=null)element.textContent=text
  return element
}
for(const button of document.querySelectorAll('.chromeList')){
  button.onclick=()=>chrome.tabs.create({url:browserPage('downloads/')}).catch(()=>notice('请在 浏览器菜单中打开「下载内容」。'))
}
let timeout
export function notice(text){
  $('toast').textContent=text
  $('toast').hidden=false
  clearTimeout(timeout)
  timeout=setTimeout(()=>$('toast').hidden=true,2400)
}
export async function send(message){
  const res=await chrome.runtime.sendMessage(message)
  if(!res?.ok)throw Error(res?.error||'操作暂时不可用，请重新打开拾流。')
  return res
}

// Keep a ready-to-use handle in every open view. No storage read or network
// request is awaited before the browser receives the user's picker gesture.
let places={files:{}},revision=0,firstId
export async function refreshLocations(){
  const stamp=++revision
  const latest=await readLocations()
  if(revision===stamp)places=latest
}
export function syncLocations(jobs){
  const id=jobs[0]?.id
  if(id===firstId)return
  firstId=id
  refreshLocations()
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='session'&&changes.lastSelection)refreshLocations()
})
export function saveProblem(error){
  $('saveAlertText').textContent=cleanMessage(error)
  $('saveAlert').hidden=false
}
$('dismissAlert').onclick=()=>{$('saveAlert').hidden=true}

async function transferDirect(ticket,request,handle){
  const worker=navigator.serviceWorker.controller||(await navigator.serviceWorker.getRegistration())?.active
  if(!worker)throw Error('下载服务未启动，请重新打开拾流。')
  return relay(worker,{action:'save-selected',ticket,request,handle})
}
export async function selectAndStart(request,filename,privateTab=false){
  $('saveAlert').hidden=true
  const ticket=crypto.randomUUID()
  const picking=chooseTarget(filename,undefined,privateTab?undefined:places.last)
  const prepared=send({action:'prepare-choice',ticket,request}).catch(()=>null)
  let handle
  try{
    handle=await picking
  }catch(e){
    if(request.action!=='launch'||!['SecurityError','NotSupportedError','NotAllowedError'].includes(e.name))throw e
    if(!window.confirm('此窗口无法提前选择文件。要在视频处理完成后再弹出保存框吗？'))return false
    const accepted=await send({...request,promptAtEnd:true})
    notice('已开始下载，完成后请选文件名和保存位置')
    return accepted
  }finally{
    if(!handle)prepared.then(()=>send({action:'drop-choice',ticket})).catch(()=>{})
  }
  if(!handle){notice('未确认保存，没有添加任务');return false}
  let stored=false
  if(!privateTab){
    revision++
    places.last=handle
    try{
      await rememberSelection(ticket,handle)
      stored=true
      chrome.storage.session.set({lastSelection:ticket}).catch(()=>{})
    }catch{
      saveProblem('位置暂时只能在这个窗口内记住，仍会尝试下载。')
    }
  }
  await prepared
  if(stored)return send({action:'accept-choice',ticket,request})
  return transferDirect(ticket,request,handle)
}

export async function doAction(job,command){
  if(command==='save-folder'){
    const handle=(await readLocations()).pendingFolders?.[job.id]||(await chosenDirectory(job.directoryId)).handle
    await grantDirectory(handle)
    await chrome.storage.session.set({lastDirectory:crypto.randomUUID()})
    return send({action:'job',id:job.id,command})
  }
  if(command==='retry'&&job.directoryId)return send({action:'repeat-folder',id:job.id})
  if(command==='retry'&&job.chromeSave&&!job.selected&&!job.privateTab)return send({action:'repeat-chrome',id:job.id})
  if(command==='retry')return selectAndStart({action:'retry',id:job.id},job.filename,job.privateTab)
  if(command==='show'&&!Number.isInteger(job.downloadId)){
    let file=places.files[job.id]
    if(!file)file=(await readLocations()).files[job.id]
    return showLocation(file)
  }
  return send({action:'job',id:job.id,command})
}

function jobButtons(job,container,compact){
  const {state,live,stage}=job
  const controls=[]
  function add(command,label,symbol,style='',iconOnly=false){
    const button=el('button',style)
    button.type='button'
    button.dataset.command=command
    button.title=label
    if(command==='show'&&!Number.isInteger(job.downloadId))button.title='在系统文件选择窗口中查看所在文件夹，取消即可返回'
    if(command==='dismiss')button.title='仅清除记录，保留文件'
    button.setAttribute('aria-label',label)
    if(symbol)button.append(icon(symbol))
    if(!iconOnly)button.append(label)
    button.onclick=async()=>{
      if(button.disabled)return
      button.disabled=true
      try{
        const result=await doAction(job,command)
        if(command==='retry'&&result)notice('已开始重新下载')
      }catch(e){if(command==='retry')saveProblem(e);else notice(cleanMessage(e))}
      finally{button.disabled=false}
    }
    controls.push(button)
  }
  const transfer=['running','paused'].includes(state)&&!['merge','finish'].includes(stage)
  if(state==='saving'&&stage==='grant'&&job.directoryId){
    add('save-folder','授权并保存','folder','primary')
    add('cancel','取消下载','close','cancel',compact)
  }
  if(transfer&&state==='running')add('pause','暂停',compact?null:'pause','soft')
  if(state==='paused')add('resume','继续',compact?null:'play','soft')
  if(transfer&&job.bytes>0&&job.canFinish!==false)add('finish',live?'结束并保存':'保存部分',null,live?'primary':'outline')
  if(['running','paused','queued'].includes(state))add('cancel','取消下载','close','cancel',compact)
  if(state==='done'&&(!job.privateTab||Number.isInteger(job.downloadId)))
    add('show','查看位置','folder','soft')
  if(state==='error'||state==='cancelled'||state==='done'&&!compact)
    add('retry',state==='done'?'再下载':'重试',compact?null:'retry',state==='done'?'':'soft')
  if(!activeStates.has(state))add('dismiss','清除记录','close','dismiss',true)
  container.replaceChildren(...controls)
}

function createRow(id){
  const root=el('article','job')
  root.dataset.jobId=id
  const number=el('span','jobNumber num')
  const title=el('div','jobName ellipsis')
  const stage=el('span','jobStatus')
  const percent=el('strong','jobPercent num')
  const controls=el('div','row jobControls')
  const bar=el('progress')
  bar.max=1
  bar.setAttribute('aria-label','下载进度')
  const detail=el('div','jobDetail num')
  const label=el('div','row jobLabel')
  label.append(stage,percent)
  root.append(number,title,label,bar,detail,controls)
  return {root,number,title,stage,percent,bar,controls,detail}
}
export function createList(container,compact=false){
  const rows=new Map()
  return (jobs,filter='all')=>{
    const ordered=orderedJobs(jobs,filter)
    const ids=new Set(ordered.map(j=>j.id))
    for(const [id,row] of rows)if(!ids.has(id)){
      row.root.remove()
      rows.delete(id)
    }
    for(const [index,job] of ordered.entries()){
      let row=rows.get(job.id)
      if(!row){row=createRow(job.id);rows.set(job.id,row)}
      const {root,number,title,stage,percent,bar,controls,detail}=row
      const target=container.children[index]
      if(target!==root)container.insertBefore(root,target||null)
      const p=progressFor(job)
      const ordinal=String(job.sequence||index+1).padStart(2,'0')
      if(number.textContent!==ordinal)number.textContent=ordinal
      if(root.dataset.pending!==String(p.waiting))root.dataset.pending=String(p.waiting)
      if(root.dataset.state!==job.state)root.dataset.state=job.state
      const folder=job.directoryLabel||job.folder
      const labelName=folder?folder+'/'+job.filename:job.filename
      if(title.title!==labelName){title.title=labelName;title.textContent=job.filename}
      if(stage.textContent!==p.status)stage.textContent=p.status
      if(detail.textContent!==p.detail)detail.textContent=p.detail
      if(percent.textContent!==p.percent)percent.textContent=p.percent
      bar.hidden=!['running','paused','saving'].includes(job.state)
      if(p.ratio===null)bar.removeAttribute('value')
      else bar.value=p.ratio
      const buttons=[job.state,!!job.live,!!job.bytes,job.stage,job.canFinish,job.downloadId].join(':')
      if(row.buttons!==buttons){
        row.buttons=buttons
        jobButtons(job,controls,compact)
      }
    }
    return ordered.length
  }
}
