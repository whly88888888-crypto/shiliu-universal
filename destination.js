// A saved handle is only a starting location for the native picker. A write
// always requires a fresh choice, and the engine owns the active destination.
const mime={mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',m4v:'video/x-m4v',
  mkv:'video/x-matroska',avi:'video/x-msvideo',flv:'video/x-flv',ogv:'video/ogg',
  wmv:'video/x-ms-wmv','3gp':'video/3gpp','3g2':'video/3gpp2',mpg:'video/mpeg',mpeg:'video/mpeg',f4v:'video/mp4'}
export async function chooseTarget(filename, picker=globalThis.showSaveFilePicker?.bind(globalThis),lastFile){
  const ext=filename.split('.').at(-1).toLowerCase()
  if(!Object.hasOwn(mime,ext))throw Error('无法识别视频文件类型。')
  if(!picker)throw new DOMException('当前窗口不支持选文件。','NotSupportedError')
  try{
    // No asynchronous work before this call. It needs the original click.
    const handle=await picker({id:'shiliu-video',suggestedName:filename,
      ...(lastFile?.kind==='file'?{startIn:lastFile}:{}),
      types:[{description:ext.toUpperCase()+' 视频',accept:{[mime[ext]]:['.'+ext]}}],
      excludeAcceptAllOption:true})
    if(!handle)return null
    if(handle.kind!=='file'||!handle.name.toLowerCase().endsWith('.'+ext))
      throw Error('请保留 .'+ext+' 文件后缀后重新选择。')
    return handle
  }catch(e){
    if(e.name==='AbortError')return null
    throw e
  }
}

// Unlike runtime.sendMessage on older versions of Chrome, this uses the
// structured clone algorithm. A reply is sent only once the receiver is ready.
export function relay(client,data){
  return new Promise((resolve,reject)=>{
    const {port1,port2}=new MessageChannel()
    const finish=(value)=>{
      clearTimeout(timer)
      port1.close()
      if(value?.ok)resolve(value)
      else reject(Error(value?.error||'无法交接保存位置，请重新选择。'))
    }
    const timer=setTimeout(()=>finish(),15000)
    port1.onmessage=event=>finish(event.data)
    port1.onmessageerror=()=>finish()
    try{client.postMessage(data,[port2])}
    catch{port2.close();finish()}
  })
}
export async function reserve(handle,others){
  if(handle?.kind!=='file'||typeof handle.createWritable!=='function')throw Error('没有选中视频文件。')
  if(await handle.queryPermission({mode:'readwrite'})!=='granted')throw Error('没有写入权限，请重新选择保存位置。')
  const conflicts=await Promise.all(Array.from(others,other=>handle.isSameEntry(other.handle)))
  if(conflicts.includes(true))throw Error('另一个任务已选择这个文件，请改名或换一个文件夹。')
  const {size,lastModified}=await handle.getFile()
  return {handle,size,lastModified}
}
async function checkTarget({handle,size,lastModified}){
  let file
  try{file=await handle.getFile()}
  catch(err){
    if(err.name==='NotAllowedError')throw Error('保存位置读取权限已失效，请重新选择位置。')
    if(err.name==='NotFoundError')throw Error('所选文件已移动，请重新选择位置。')
    throw Error('暂时无法读回保存位置，请重新选择位置。')
  }
  if(file.size!==size||file.lastModified!==lastModified)
    throw Error('所选文件已修改，请重新选择位置。')
}

// Keep the initial user-authorized writer for long player streams. Changes are
// committed only after both tracks pass verification and the target is unchanged.
export async function holdTarget(target){
  await checkTarget(target)
  try{target.writer=await target.handle.createWritable({mode:'exclusive'})}
  catch(err){
    if(err.name==='NotAllowedError')throw Error('写入权限已失效，请重新选择位置。')
    throw Error('无法准备写入文件，请检查占用和磁盘空间。')
  }
}
export async function abortTarget(target){
  const writer=target?.writer
  if(writer){
    target.writer=null
    await writer.abort().catch(()=>{})
  }
}
export async function writeTarget(target,blob,signal){
  if(!blob?.size)throw Error('没有可保存的视频数据。')
  if(target.writer)await checkTarget(target)
  else await holdTarget(target)
  try{
    signal?.throwIfAborted()
    await target.writer.write(blob)
    if(target.newEntry)await checkTarget(target)
    signal?.throwIfAborted()
    await target.writer.close()
    target.committed=true
    target.writer=null
  }catch(err){
    await abortTarget(target)
    signal?.throwIfAborted()
    if(/已修改|已移动/.test(err?.message))throw err
    throw Error(err?.name==='NotAllowedError'?'写入权限已失效，请重新选择位置。':'文件写入失败，请检查磁盘空间和文件权限。')
  }
  let saved
  try{saved=await target.handle.getFile()}
  catch{throw Error('文件已提交但无法核对，请检查保存目录。')}
  if(saved.size!==blob.size)throw Error('文件大小核对失败，请检查保存结果。')
}
