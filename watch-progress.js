// A top-level extension document keeps the picker session alive while the
// offscreen engine validates the movie. This page never receives a file handle.
import {activeStates} from './ledger.js'
import {bytes} from './media.js'
const id=location.hash.slice(1)
const key='download:'+id
let changed=false
function render(job){
  if(job?.id!==id||!job.stream||!job.selected||job.privateTab||!activeStates.has(job.state)){
    chrome.storage.onChanged.removeListener(listener)
    window.close()
    return
  }
  const progress=document.querySelector('progress')
  const ratio=Number.isFinite(job.ratio)?Math.max(0,Math.min(1,job.ratio)):null
  if(ratio===null)progress.removeAttribute('value')
  else progress.value=ratio
  const percent=ratio===null?'':Math.floor(ratio*100)+'%'
  const status=job.state==='paused'?'已暂停':job.message||'正在保存'
  document.title='拾流 · '+(percent||'保存进度')
  document.querySelector('#file').textContent=job.filename
  document.querySelector('#phase').textContent=status
  document.querySelector('#amount').textContent=[job.bytes?bytes(job.bytes):'',percent].filter(Boolean).join(' · ')
}
function listener(changes,area){
  if(area!=='session'||!Object.hasOwn(changes,key))return
  changed=true
  render(changes[key].newValue)
}
if(/^[a-f0-9-]{36}$/.test(id)){
  chrome.storage.onChanged.addListener(listener)
  chrome.storage.session.get(key).then(values=>{if(!changed)render(values[key])}).catch(()=>window.close())
}else window.close()
