// The picker can start at a previously chosen file's parent. Chrome serializes
// handles through IndexedDB, never through JSON or an absolute path string.
// Keep the last individual file and up to five explicitly chosen directories.
// Other file references are pruned alongside their session rows.
function openDatabase(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('shiliu-locations',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('targets')
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>resolve(req.result)
  })
}
async function transact(update){
  const db=await openDatabase()
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('targets',update?'readwrite':'readonly')
      const store=tx.objectStore('targets')
      const req=store.get('choices')
      let data
      req.onsuccess=()=>{
        data=req.result||{files:{}}
        if(update&&update(data,store))store.put(data,'choices')
      }
      tx.onabort=()=>reject(tx.error||Error('保存位置记录失败'))
      tx.oncomplete=()=>resolve(data)
    })
  }finally{db.close()}
}
export function readLocations(){
  return transact().catch(()=>({files:{}}))
}
export function keepLocations(rows,job,handle){
  const ids=new Set(rows.filter(j=>j.selected&&!j.privateTab).map(j=>j.id))
  return transact(data=>{
    let changed=false
    for(const id of Object.keys(data.pendingFolders||{})){
      if(!ids.has(id)){delete data.pendingFolders[id];changed=true}
    }
    for(const id of Object.keys(data.files)){
      if(!ids.has(id)){delete data.files[id];changed=true}
    }
    if(handle&&job&&ids.has(job.id)){
      data.files[job.id]=handle
      changed=true
    }
    return changed
  }).then(()=>true,()=>false)
}

// Commit the location at the point of confirmation, independently of network
// success, background startup, collisions or the order downloads finish in.
// A per-selection key lets the worker receive a file handle via IndexedDB,
// without passing it through Chrome's JSON message serialization.
const selectionKey=id=>'selection:'+id
export async function rememberSelection(id,handle){
  await transact((data,store)=>{
    data.last=handle
    store.put({handle,created:Date.now()},selectionKey(id))
    return true
  })
}
export async function selectedFile(id){
  const db=await openDatabase()
  try{
    return await new Promise((resolve,reject)=>{
      const req=db.transaction('targets').objectStore('targets').get(selectionKey(id))
      req.onsuccess=()=>resolve(req.result?.handle)
      req.onerror=()=>reject(req.error)
    })
  }finally{db.close()}
}
export async function releaseSelection(id){
  await transact((_,store)=>{store.delete(selectionKey(id));return false}).catch(()=>{})
}
export async function pruneSelections(){
  await transact((_,store)=>{
    const cursor=store.openCursor(IDBKeyRange.bound('selection:','selection:~'))
    cursor.onsuccess=()=>{
      const item=cursor.result
      if(!item)return
      if(Date.now()-item.value.created>3600000)item.delete()
      item.continue()
    }
    return false
  }).catch(()=>{})
}

// A File System Access write has no chrome.downloads ID. The native file
// browser can open at the requested folder without granting directory access.
export async function showLocation(file,picker=globalThis.showOpenFilePicker?.bind(globalThis)){
  if(!file||!picker)throw Error('无法定位文件，请在系统中搜索文件名。')
  try{
    await picker({id:'shiliu-locate',startIn:file,multiple:false})
  }catch(e){
    if(e.name!=='AbortError')throw Error('无法打开原文件夹，请检查文件是否移动。')
  }
}

// Records are keyed by opaque IDs, not by basename. No directory enumeration,
// absolute paths or website-controlled inputs are needed to resolve a folder.
export async function recentDirectories(){
  return (await readLocations()).directories||[]
}
export async function rememberDirectory(handle){
  const {nextDirectories}=await import('./directory.js')
  return navigator.locks.request('shiliu-directory-history',async()=>{
    const next=await nextDirectories(await recentDirectories(),handle)
    await transact(data=>{data.directories=next;return true})
    return next
  })
}
export async function chosenDirectory(id){
  if(typeof id!=='string'||!id)throw Error('请先选择保存文件夹。')
  const entry=(await recentDirectories()).find(v=>v.id===id)
  if(!entry)throw Error('原文件夹已不在最近列表中，请返回视频页重新选择。')
  return entry
}
export async function rememberOutput(id,file){
  return transact(data=>{data.files[id]=file;return true})
}
// A waiting download can outlive the five most recent choices. Remember its
// own folder only while the user can reauthorize that specific job.
export function pendingFolder(id,folder){
  return transact(data=>{
    if(folder)(data.pendingFolders??={})[id]=folder
    else if(data.pendingFolders)delete data.pendingFolders[id]
    return true
  })
}
