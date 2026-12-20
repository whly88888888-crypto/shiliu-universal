import {chooseDirectory,grantDirectory} from './directory.js'
import {recentDirectories,rememberDirectory} from './locations.js'
import {icon} from './icons.js'

let entries=[],allowed=false,busy=false,revision=0,enabled=false,sourceTab=()=>null
const pickers=()=>document.querySelectorAll('.directoryLine')
export const folderSelection=()=>{
  if(busy)throw Error('正在选择文件夹，请先确认位置。')
  if(!enabled||!entries[0])throw Error('请先点「选择文件夹」，选好后再下载。')
  if(!allowed)throw Error('请先点「重新授权」，或更改文件夹。')
  return entries[0].id
}
function draw(box){
  const selected=entries[0],list=box.querySelector('.directoryList')
  list.replaceChildren(...entries.map(entry=>new Option(entry.label,entry.id)))
  list.title=selected?.label||''
  list.hidden=!selected
  list.disabled=busy
  const choose=box.querySelector('.chooseDirectory'),grant=box.querySelector('.grantDirectory')
  choose.textContent=selected?'更改':'选择文件夹'
  choose.disabled=busy
  grant.hidden=!selected||allowed
  grant.disabled=busy
  box.querySelector('.directoryEmpty').hidden=!!selected
}
function render(){
  for(const box of pickers())draw(box)
}
async function granted(handle){
  if(!handle)return false
  try{return await handle.queryPermission({mode:'readwrite'})==='granted'}catch{return false}
}
export async function setupDirectories(privateWindow,source=()=>null){
  enabled=!privateWindow
  sourceTab=source
  if(!enabled)return
  async function refresh(){
    if(busy)return
    const stamp=++revision
    const next=await recentDirectories()
    const ok=await granted(next[0]?.handle)
    if(stamp===revision){entries=next;allowed=ok;render()}
  }
  window.addEventListener('focus',()=>refresh().catch(()=>{}))
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='session'&&changes.lastDirectory)refresh().catch(()=>{})
  })
  await refresh()
}
export function directoryLine(target){
  const box=document.getElementById('directoryTemplate').content.firstElementChild.cloneNode(true)
  const list=box.querySelector('.directoryList'),choose=box.querySelector('.chooseDirectory')
  const grant=box.querySelector('.grantDirectory'),error=box.querySelector('.directoryError')
  box.querySelector('.directoryInput').prepend(icon('folder'))
  // Invoke the picker/permission method in the original click call stack.
  async function select(operation,mayNeedSession){
    if(!enabled||busy)return
    const startSession=mayNeedSession&&!allowed
    busy=true
    revision++
    for(const field of pickers()){
      field.querySelector('.directoryError').hidden=true
      const old=field.parentElement.querySelector('.nameError')
      if(old&&!field.parentElement.querySelector('.fileName[aria-invalid=true]'))old.hidden=true
    }
    document.getElementById('saveAlert').hidden=true
    try{
      const pending=operation()
      render()
      const handle=await pending
      if(!handle)return
      const next=await rememberDirectory(handle)
      entries=next
      allowed=await granted(handle)
      chrome.storage.session.set({lastDirectory:crypto.randomUUID()}).catch(()=>{})
      // Set up a one-time grant only at selection. An already authorized
      // directory can be used directly, without any tab on Download.
      if(allowed&&startSession){
        const result=await chrome.runtime.sendMessage({action:'directory-session',directoryId:next[0].id,tabId:sourceTab()})
        if(!result?.ok)throw Error(result?.error||'下载管理页暂时不可用，请重新打开拾流。')
      }
    }catch(e){
      error.textContent=e.name==='Error'?e.message:'无法使用这个文件夹，请重新选择可写的文件夹。'
      error.hidden=false
    }finally{busy=false;render()}
  }
  choose.onclick=()=>select(()=>chooseDirectory(entries[0]?.handle),true)
  grant.onclick=()=>select(()=>grantDirectory(entries[0]?.handle),true)
  list.onchange=()=>{
    const entry=entries.find(e=>e.id===list.value)
    if(entry)select(()=>entry.handle)
  }
  target.append(box)
  draw(box)
  return box
}
