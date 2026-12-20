// Independent records per download. A late progress update can modify only
// its own UUID. Private media URLs remain in session memory, never on disk.
const prefix='download:'
const key=id=>prefix+id
const newest=(a,b)=>(b.sequence||b.created)-(a.sequence||a.created)
const rowsIn=values=>Object.entries(values).filter(([k,v])=>k.startsWith(prefix)&&v?.id&&k===key(v.id)).map(([,v])=>v)

export async function readJobs(area=chrome.storage.session){
  const keys=area.getKeys?(await area.getKeys()).filter(k=>k.startsWith(prefix)):null
  if(keys?.length===0)return []
  return rowsIn(await area.get(keys)).sort(newest)
}
export async function jobById(id,area=chrome.storage.session){
  return (await area.get(key(id)))[key(id)]
}
export const saveJob=(job,area=chrome.storage.session)=>area.set({[key(job.id)]:job})
export const removeJobs=(ids,area=chrome.storage.session)=>area.remove(ids.map(key))

export async function watchJobs(draw,storage=chrome.storage){
  const jobs=new Map()
  let loading=true
  const touched=new Set()
  const emit=()=>draw([...jobs.values()].sort(newest))
  const listener=(changes,area)=>{
    if(area!=='session')return
    let dirty=false
    for(const [k,delta] of Object.entries(changes)){
      if(!k.startsWith(prefix))continue
      const id=k.slice(prefix.length)
      if(loading)touched.add(id)
      if(delta.newValue?.id===id)jobs.set(id,delta.newValue)
      else if(delta.newValue===undefined)jobs.delete(id)
      else continue
      dirty=true
    }
    if(dirty&&!loading)emit()
  }
  // Attach before the first read. Do not overwrite a newer update with the
  // initial snapshot even if a picker or a page switch races initialization.
  storage.onChanged.addListener(listener)
  try{
    for(const job of await readJobs(storage.session)){
      if(!touched.has(job.id))jobs.set(job.id,job)
    }
    touched.clear()
    loading=false
    emit()
  }catch(e){storage.onChanged.removeListener(listener);throw e}
  return ()=>storage.onChanged.removeListener(listener)
}
