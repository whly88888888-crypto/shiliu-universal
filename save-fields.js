import {browserPage} from './browser-page.js'
import {downloadFolder,namedVideo,folderHistory} from './save-path.js'
import {folderSelection} from './folder-picker.js'
import {icon} from './icons.js'
import {notice} from './job-ui.js'

const shared=document.getElementById('sharedSave')
const find=cls=>shared.querySelector('.'+cls)
const folder=find('subfolder'),clear=find('resetFolder'),error=find('nameError')
let folderEdited=false
const root=find('folderRoot')
root.prepend(icon('folder'))
root.onclick=()=>chrome.tabs.create({url:browserPage('settings/downloads')}).catch(()=>notice('请在 浏览器设置中更改下载目录。'))
folder.oninput=()=>{folderEdited=true;error.hidden=true;folder.removeAttribute('aria-invalid');clear.hidden=!folder.value}
clear.onclick=()=>{folder.value='';folder.oninput();folder.focus()}
export function location(mode){
  shared.hidden=false
  document.getElementById('manualLocation').hidden=['directory','chrome'].includes(mode)
  document.getElementById('manualLabel').textContent=mode==='picker'?'开始前选择文件':'下载后选择文件'
  document.getElementById('manualChange').hidden=!!document.getElementById('saveMode').disabled
  document.getElementById('directoryPrefs').hidden=mode!=='directory'
  find('folderLine').hidden=mode!=='chrome'
  error.hidden=true
}
export function readLocation(mode){
  try{
    error.hidden=true
    if(mode==='directory')return {directoryId:folderSelection(),folder:''}
    return {folder:mode==='chrome'?downloadFolder(folder.value):''}
  }catch(e){
    const direct=mode==='directory'
    const msg=direct?find('directoryError'):error
    msg.textContent=e.message
    msg.hidden=false
    if(!direct)folder.setAttribute('aria-invalid','true')
    const control=direct?find('chooseDirectory'):folder
    control.focus()
    shared.scrollIntoView({block:'nearest'})
    return null
  }
}
export function loadFolders(prefs){
  const recent=folderHistory(prefs.chromeFolder,prefs.recentFolders)
  if(!folderEdited)folder.value=recent.includes(prefs.chromeFolder)?prefs.chromeFolder:''
  clear.hidden=!folder.value
  const list=document.getElementById('folderHints')
  list.replaceChildren(...[...new Set([...recent,'拾流','视频','课程'])].map(name=>new Option(name,name)))
}
export function saveFields(container,main=false){
  const block=document.getElementById('saveTemplate').content.firstElementChild.cloneNode(true)
  const field=cls=>block.querySelector('.'+cls)
  const name=field('fileName'),ext=field('fileType'),restore=field('restoreName')
  const error=field('nameError')
  if(main)name.id='fileName'
  let edited=false,suggestion='',identity
  const resetError=()=>{error.hidden=true;name.removeAttribute('aria-invalid')}
  name.oninput=()=>{edited=true;resetError()}
  restore.onclick=()=>{edited=false;name.value=suggestion;resetError();name.select()}
  container.replaceChildren(block)
  function suggest(filename,key,mode){
    const end=filename.lastIndexOf('.')
    const format=filename.slice(end+1)
    ext.textContent='.'+format
    suggestion=filename.slice(0,end)
    if(identity!==key){
      identity=key
      resetError()
      edited=false
    }
    if(!edited)name.value=suggestion
    if(main)location(mode)
    if(main)container.hidden=false
  }
  function read(filename,mode){
    const type=filename.slice(filename.lastIndexOf('.')+1)

    try{
      resetError()
      const output=edited?namedVideo(name.value,type):filename
      const dest=readLocation(mode)
      if(!dest)return null
      if(edited)name.value=output.slice(0,-type.length-1)
      return {filename:output,...dest}
    }catch(e){
      error.textContent=e.message
      error.hidden=false
      name.setAttribute('aria-invalid','true')
      name.focus()
      return null
    }
  }
  return {suggest,read,location,focus:()=>name.select(),lock:value=>{block.disabled=value}}
}
