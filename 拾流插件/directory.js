// A user-selected directory is an opaque capability. Don't synthesize absolute
// paths, ask for permission in a background context or fall back to Chrome.
import {namedVideo} from './save-path.js'
import {finalName,withSuffix} from './naming.js'
import {reserve,writeTarget,abortTarget} from './destination.js'

const rw={mode:'readwrite'}
const unavailable='文件夹不可用，请点击「更改」重新选择。'
const expired='文件夹尚未授权，请先点「重新授权」或更改文件夹。'
export class FolderAccessError extends Error{
  constructor(){super(expired)}
}
export async function chooseDirectory(last,picker=globalThis.showDirectoryPicker?.bind(globalThis)){
  if(!picker)throw Error('当前窗口不支持选择文件夹，可在普通 浏览器窗口打开拾流。')
  try{
    const handle=await picker({id:'shiliu-directory',mode:'readwrite',startIn:last?.kind==='directory'?last:'downloads'})
    if(!handle)return null
    return await checkDirectory(handle)
  }catch(e){
    if(e.name==='AbortError')return null
    if(e.name==='NotAllowedError'||e.name==='SecurityError')throw Error('没有获得写入权限，请选择可写的普通文件夹。')
    throw e
  }
}
export async function checkDirectory(handle){
  if(handle?.kind!=='directory'||typeof handle.getFileHandle!=='function')throw Error(unavailable)
  if(await handle.queryPermission(rw)!=='granted')throw new FolderAccessError()
  return handle
}
// Only a dedicated, user-initiated button may invoke this function.
export async function grantDirectory(handle){
  if(handle?.kind!=='directory')throw Error(unavailable)
  if(await handle.requestPermission(rw)!=='granted')throw Error(expired)
  return handle
}
export async function nextDirectories(previous,handle){
  const list=previous.slice(0,5)
  const same=await Promise.all(list.map(entry=>handle.isSameEntry(entry.handle).catch(()=>false)))
  const prior=list[same.indexOf(true)]
  const remaining=list.filter((entry,i)=>!same[i]).slice(0,4)
  const labels=new Set(remaining.map(e=>e.label))
  let label=prior?.handle.name===handle.name?prior.label:handle.name
  for(let i=2;labels.has(label);i++)label=handle.name+'（'+i+'）'
  return [{id:prior?.id||crypto.randomUUID(),label,handle},...remaining]
}
export function volumeName(job,ext,index,partial){
  const filename=finalName(job.filename,job.type==='hls'?'mp4':ext||job.format)
  if(index>0)return withSuffix(filename,'—第'+Number(index)+'卷')
  return partial?withSuffix(filename,'—部分'):filename
}
function candidate(name,i){
  const dot=name.lastIndexOf('.'),ext=name.slice(dot+1)
  if(dot<=0||namedVideo(name.slice(0,dot),ext)!==name)throw Error('文件名或后缀不符合要求，请重新输入。')
  return i?name.slice(0,dot)+' ('+i+').'+ext:name
}
// A browser directory handle has no O_EXCL create. Serialize just allocation
// across concurrent jobs, probe before creating, and never reuse an existing
// entry (including an empty file). Recheck before committing the writer.
let pending=Promise.resolve()
async function allocate(directory,name,signal){
  await checkDirectory(directory)
  for(let i=0;i<10000;i++){
    signal?.throwIfAborted()
    const path=candidate(name,i)
    try{
      await directory.getFileHandle(path,{create:false})
      continue
    }catch(e){
      if(e.name==='TypeMismatchError')continue
      if(e.name!=='NotFoundError')throw e
    }
    signal?.throwIfAborted()
    const handle=await directory.getFileHandle(path,{create:true})
    const target=await reserve(handle,[])
    if(target.size!==0)continue
    target.newEntry=true
    return target
  }
  throw Error('同名文件过多，请换一个名称。')
}
async function discardPlaceholder(directory,target){
  if(!target?.newEntry||target.committed||target.size!==0)return
  const current=await directory.getFileHandle(target.handle.name,{create:false})
  if(!await current.isSameEntry(target.handle))return
  const file=await current.getFile()
  if(file.size===0&&file.lastModified===target.lastModified)
    await directory.removeEntry(current.name)
}
export async function writeInDirectory(directory,filename,blob,signal){
  if(!blob?.size)throw Error('没有可保存的视频数据。')
  const task=pending.then(()=>allocate(directory,filename,signal))
  pending=task.catch(()=>{})
  let target
  try{
    target=await task
    signal?.throwIfAborted()
    await writeTarget(target,blob,signal)
    return target.handle
  }catch(error){
    await abortTarget(target)
    await discardPlaceholder(directory,target).catch(()=>{})
    signal?.throwIfAborted()
    if(error.name==='NotAllowedError'||error.name==='SecurityError')throw new FolderAccessError()
    if(target?.handle&&/写入权限|读取权限/.test(error.message))throw new FolderAccessError()
    if(error.name==='NotFoundError')throw Error(unavailable)
    if(error.name==='NoModificationAllowedError')throw Error('文件正在使用或目录只读，请更改保存位置。')
    if(error.name==='QuotaExceededError')throw Error('可用空间不足，请更改保存位置。')
    throw error
  }
}
