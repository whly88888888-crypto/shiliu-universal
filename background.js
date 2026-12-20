// Only the worker accesses chrome.downloads, storage and DNR. Long video work
// lives in one non-focusable offscreen document, not in a browser tab.
import {rememberDigest} from './media-proof.js'
import {chromePath} from './save-path.js'
import {platform} from './platform.js'
import {renewClosedWork} from './douyin-reference.js'
import {makeSitePlan,renewBiliPlan} from './site-media.js'
import {relay} from './destination.js'
import {ruleFor} from './source.js'
import {fileFor,finalName,withSuffix} from './naming.js'
import {activeStates,acceptJob,changeJob,cleanMessage,working,nextJob,retrySource} from './ledger.js'
import {keepLocations} from './locations.js'

import {readJobs as states,saveJob,removeJobs,jobById} from './job-store.js'
const engineURL=chrome.runtime.getURL('engine.html')
const engineRule=2147483645
const popupRule=2147483646
const contexts=()=>chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[engineURL]})
const present=async()=>!!(await contexts()).length
let lock=Promise.resolve()
function serial(fn){
  const result=lock.then(fn,fn)
  lock=result.catch(()=>{})
  return result
}
async function send(m){
  const result=await chrome.runtime.sendMessage({target:'engine',...m})
  if(!result?.ok)throw Error(result?.error||'后台任务已结束，请重试。')
  return result
}
async function prepare(){
  if(await present())return
  await chrome.offscreen.createDocument({url:'engine.html',reasons:['BLOBS'],
    justification:'在弹窗关闭后接收视频分片、封装 MP4 并为浏览器生成临时保存地址。'})
}
let lastScope
const scopeKey=rule=>rule?JSON.stringify([rule.condition.urlFilter,rule.action.requestHeaders]):''
async function scope(job){
  const dnr=chrome.declarativeNetRequest
  if(!dnr)return
  const rule=job&&ruleFor(job,job.source,engineRule,chrome.runtime.id)
  const signature=scopeKey(rule)
  if(job&&signature===lastScope)return
  const removeRuleIds=[engineRule]
  if(job){
    // Toolbar popup and offscreen requests may both have TAB_ID_NONE.
    // Never inherit a preview's rule for the download.
    const preview=(await dnr.getSessionRules()).find(r=>r.id===popupRule)
    if(preview?.condition.tabIds?.includes(-1))removeRuleIds.push(popupRule)
  }
  if(rule){
    rule.priority=10
    rule.condition.tabIds=[chrome.tabs.TAB_ID_NONE]
  }
  await dnr.updateSessionRules({removeRuleIds,addRules:rule?[rule]:[]})
  lastScope=job?signature:undefined
}
// One offscreen document, separate controllers and files. Only state changes
// are serialized. Neither the media requests nor a save dialog holds this lock.
async function startNext(handoff){
  let rows=await states()
  let job
  while((job=nextJob(rows))){
    try{
      await prepare()
      rows=changeJob(rows,job.id,{state:'running',message:'正在连接视频源'})
      await saveJob(rows.find(r=>r.id===job.id))
      if((job.fast||job.browser)&&(!handoff?.plan||handoff.id!==job.id))throw Error('高速任务已中断，请重新打开视频。')
      const ack=await send({cmd:'start',job,...(job.fast||job.browser?{plan:handoff.plan}:{})})
      if(ack.accepted!==job.id)throw Error('后台尚未确认接管，请重试。')
      const detached=ack.detached===true&&!job.stream
      rows=changeJob(rows,job.id,{detached,acceptedAt:Date.now()})
      await saveJob(rows.find(r=>r.id===job.id))
    }catch(e){
      await release(job)
      rows=changeJob(rows,job.id,{state:'error',message:cleanMessage(e)})
      await saveJob(rows.find(r=>r.id===job.id))
    }
  }
  if(rows.some(working)){
    // A paused transfer on another site must not keep a finished job's
    // header rule alive. The next request restores its own policy.
    if(lastScope&&!rows.some(j=>working(j)&&scopeKey(ruleFor(j,j.source,engineRule,chrome.runtime.id))===lastScope))
      await scope(null)
    return
  }
  await scope(null)
  // Wait until the final message has returned before tearing down Blob storage.
  setTimeout(()=>serial(async()=>{
    if(!(await states()).some(r=>activeStates.has(r.state))&&await present())
      await chrome.offscreen.closeDocument()
  }).catch(()=>{}),1000)
}
async function attachTarget(job,handle,stored){
  await prepare()
  if(stored){
    await send({cmd:'reserve',id:job.id})
    return
  }
  const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true})
  const engine=clients.find(c=>c.url===engineURL)
  if(!engine)throw Error('保存服务尚未就绪，请重试。')
  await relay(engine,{cmd:'reserve',id:job.id,handle})
}
async function release(job){
  if(job?.selected)await send({cmd:'release',id:job.id}).catch(()=>{})
}
// A queue entry is visible as soon as the user has confirmed a file. Only
// the short setup work holds the lock. A failed reservation leaves a row that
// explains the failure and allows a fresh choice, even after the picker closes.
export function enqueue(input,handle,id=crypto.randomUUID(),stored=false,plan){
  return serial(async()=>{
    const rows=await states()
    if(rows.some(row=>row.id===id))return
    if(input.stream&&rows.some(j=>j.stream&&j.tabId===input.tabId&&activeStates.has(j.state)))
      throw Error('本页已有播放流任务，请先等它完成。')
    if(input.directoryId&&(handle||stored||input.chromeSave||input.autoSave||input.privateTab))
      throw Error('保存方式冲突，请重新选择。')
    const filename=handle?.name||input.filename
    const sequence=rows.reduce((n,r)=>Math.max(n,r.sequence||0),0)+1
    const job={...input,id,sequence,filename,
      ...(plan?.transport==='dash'&&plan.choiceKey?{verifiedCid:plan.cid,verifiedDuration:plan.duration}:{}),
      ...(plan?.mediaKey?{verifiedDuration:plan.duration,verifiedWidth:plan.width}:{}),selected:!!handle||stored||!!input.directoryId,
      ...(input.autoSave||input.directoryId?{requestedName:filename}:{}),
      state:'queued',bytes:0,created:Date.now(),message:'等待下载',queueMessage:'正在准备文件'}
    const next=acceptJob(rows,job)
    await saveJob(job)
    try{
      if(!filename?.toLowerCase().endsWith('.'+input.format))throw Error('视频格式发生变化，请重新选择。')
      if(job.directoryId){
        await prepare()
        await send({cmd:'reserve-folder',id:job.id,directoryId:job.directoryId})
      }else if(job.selected){
        if(!handle)throw Error('保存位置未能交给后台，请重新选择。')
        await attachTarget(job,handle,stored)
        await keepLocations(next,job,handle)
        // Chrome can retire a one-time picker grant after the last top-level
        // extension page closes. Keep a visible progress tab for this job only.
        // The user can still close it. A separate save prompt remains available.
        if(job.stream&&!job.privateTab){
          const source=await chrome.tabs.get(job.tabId)
          if(source.incognito||platform(source.url)?.url!==job.url)throw Error('视频已切换，请重新选择。')
          await chrome.tabs.create({windowId:source.windowId,active:false,
            url:chrome.runtime.getURL('watch-progress.html#'+id)}).catch(()=>{})
        }
      }
    }catch(e){
      await release(job)
      await saveJob({...job,state:'error',message:cleanMessage(e)})
      setTimeout(()=>serial(startNext).catch(()=>{}),0)
      throw e
    }
    await startNext({id,plan})
    const result=await jobById(id)
    if(result?.state==='error')throw Error(result.message)
    if(!result?.acceptedAt)throw Error('后台接管未完成，请查看下载管理。')
    return {id,detached:result.detached}
  })
}
export function downloadInput(tab,media,items,m){
  const quality=['hls','dash'].includes(media.type)&&Number.isSafeInteger(m.quality)&&m.quality>=0?m.quality:0
  const format=media.type==='hls'?'mp4':media.format
  const base=typeof m.filename==='string'&&m.filename.trim()?m.filename:fileFor(media,tab,items,quality)
  return {
    tabId:tab.id,source:new URL(tab.url).origin,privateTab:!!tab.incognito,
    ...(m.autoSave===true&&!tab.incognito?{autoSave:true}:{}),
    hints:media.hints,type:media.type,url:media.url,format,filename:finalName(base,format),quality,
    ...(media.audioUrl?{audioUrl:media.audioUrl,videoSize:media.videoSize,audioSize:media.audioSize,canFinish:false}:{}),
    concurrency:[1,2,3].includes(m.concurrency)?m.concurrency:3,
    total:media.size||Math.max(0,Number(m.hintSize)||0)
  }
}
export async function retryInput(id){
  return retrySource(await jobById(id))
}
export function jobCommand({id,command}){
  return serial(async()=>{
    const rows=await states(),job=rows.find(x=>x.id===id)
    if(command==='clear'||command==='dismiss'&&job&&!activeStates.has(job.state)){
      const keep=rows.filter(x=>activeStates.has(x.state)||command==='dismiss'&&x.id!==id)
      const removed=rows.filter(x=>!activeStates.has(x.state)&&(command==='clear'||x.id===id))
      if(removed.length)await removeJobs(removed.map(r=>r.id))
      await keepLocations(keep)
      return
    }
    if(!job)throw Error('该任务已结束。')
    if(job.directoryId&&job.state==='saving'&&job.stage==='grant'&&['save-folder','cancel'].includes(command)){
      await send({cmd:command,id})
      return
    }
    if(command==='show'&&job.state==='done'&&Number.isInteger(job.downloadId)){
      await diskStatus(job)
      chrome.downloads.show(job.downloadId)
      return
    }
    if(command==='cancel'&&job.state==='queued'){
      await saveJob({...job,state:'cancelled',message:'已取消'})
      await release(job)
      return
    }
    if(!['running','paused'].includes(job.state)||!['pause','resume','cancel','finish'].includes(command)
      ||command==='pause'&&job.state!=='running'||command==='resume'&&job.state!=='paused'
      ||command==='finish'&&(!job.bytes||job.canFinish===false||job.stage==='merge'))
      throw Error('任务状态已变化。')
    await send({cmd:command,id})
  })
}

// Return only the name Chrome ultimately used, never any other downloads.
async function diskStatus(job){
  if(!Number.isInteger(job.downloadId))throw Error('没有匹配的保存任务。')
  const [info]=await chrome.downloads.search({id:job.downloadId})
  if(!info||info.byExtensionId!==chrome.runtime.id)
    throw Error('未找到浏览器保存记录，请检查下载列表。')
  if(info.state==='interrupted')throw Error('浏览器未能保存文件。请检查下载权限和可用空间。')
  return {state:info.state,filename:info.filename?.split(/[/\\]/).pop()}
}
async function receive(m){
  const job=await jobById(m.id)
  if(!job||!activeStates.has(job.state))throw Error('任务已关闭。')
  if(m.cmd==='beat')return {}
  if(m.cmd==='checkpoint'){
    const checkpoints=rememberDigest(job.checkpoints,m.slot,m.digest)
    if(!job.checkpoints?.[m.slot])await saveJob({...job,checkpoints})
    return {}
  }
  if(m.cmd==='scope'){
    await scope(job)
    return {}
  }
  if(m.cmd==='disk')return diskStatus(job)
  if(m.cmd!=='report')throw Error('未知后台命令。')
  const patch=m.patch
  if(!['running','paused','saving','done','cancelled','error'].includes(patch?.state))throw Error('任务状态无效。')
  if(patch.state==='done'&&(!job.selected||Number.isInteger(job.downloadId))){
    const disk=await diskStatus(job)
    if(disk.state!=='complete')throw Error('浏览器仍在写入文件。')
    patch.filename=disk.filename||job.filename
  }
  if(patch.state==='done'){
    if(job.privateTab||!/^data:image\/jpeg;base64,/.test(patch.cover)||patch.cover.length>125000)delete patch.cover
    // Keep thumbnail memory bounded, even with many completed downloads.
    const previous=(await states()).filter(j=>j.state==='done'&&j.cover).sort((a,b)=>b.completedAt-a.completedAt)
    for(const old of previous.slice(1)){delete old.cover;await saveJob(old)}
  }
  await saveJob({...job,...patch,id:job.id,sequence:job.sequence})
  if(!activeStates.has(patch.state)){
    await release(job)
    // Report completion to the engine before sending it the next job.
    setTimeout(()=>serial(startNext).catch(()=>{}),0)
  }
  return {}
}
// Chrome can spend minutes waiting for a save-as decision on additional
// live volumes. Re-read state under the lock before updating just this row.
async function writeVolume(m){
  const job=await jobById(m.id)
  const reselect=(job?.stream===true||job?.fast===true)&&job.type==='platform'&&job.state==='saving'&&
    m.reselect===true&&m.last===true&&m.part===0&&!Number.isInteger(job.downloadId)
  if(!job||job.directoryId||!working(job)||job.selected&&!(m.part>1)&&!reselect||!m.blobUrl?.startsWith('blob:'+chrome.runtime.getURL('')))
    throw Error('无效的临时文件。')
  const ext=job.type==='hls'?'mp4':m.ext||job.format
  let filename=finalName(job.filename,ext)
  if(reselect)filename=withSuffix(filename,'—另存')
  else if(m.part>0)filename=withSuffix(filename,'—第'+Number(m.part)+'卷')
  else if(m.partial)filename=withSuffix(filename,'—部分')
  const auto=job.autoSave===true&&!job.selected&&!job.privateTab&&!reselect
  const path=auto?chromePath(job.folder,filename):filename
  const downloadId=await chrome.downloads.download({url:m.blobUrl,filename:path,saveAs:!auto,conflictAction:'uniquify'})
  if(!Number.isInteger(downloadId))throw Error('浏览器未接收文件。')
  return serial(async()=>{
    const current=await jobById(job.id)
    if(!current||!working(current))throw Error('任务已结束。')
    await saveJob({...current,downloadId,filename:m.last?filename:current.filename})
    return {downloadId,filename}
  })
}
// Refresh outside the job lock. Only the active engine can request this and
// only a plan with the same selected work, dimensions and MP4 proof is valid.
async function renewMedia(id){
  const job=await jobById(id)
  if(['running','paused'].includes(job?.state)&&job.transport==='dash'&&job.choiceKey)
    return {plan:await renewBiliPlan(job)}
  if(!['running','paused'].includes(job?.state)||job.transport!=='media'||!job.mediaKey||job.type!=='platform')
    throw Error('任务已结束或原视频不可用。')
  const original=await chrome.tabs.get(job.tabId).catch(()=>null)
  let plan
  if(original)plan=await makeSitePlan({...job,refreshMedia:true})
  else{
    plan=await renewClosedWork(job,AbortSignal.timeout(18000))
  }
  if(plan.mediaKey!==job.mediaKey||plan.height!==job.quality||plan.url!==job.url)
    throw Error('当前作品或画质已变化。')
  return {plan}
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.target!=='supervisor'||sender.id!==chrome.runtime.id||sender.url!==engineURL)return
  const request=m.cmd==='renew-media'?renewMedia(m.id):m.cmd==='write'?writeVolume(m):serial(()=>receive(m))
  request.then(data=>reply({ok:true,...data}),e=>reply({error:cleanMessage(e)}))
  return true
})

// On a worker restart, check every running controller and every reserved file.
// Never replay an interrupted job automatically or write the same file twice.
export function reconcile(){
  return serial(async()=>{
    let rows=await states()
    const live=rows.filter(r=>activeStates.has(r.state))
    await keepLocations(rows)
    if(live.length){
      const engine=await present()?await send({cmd:'current'}):null
      for(const job of live){
        if(job.state==='queued'&&(!job.selected||engine?.targets.includes(job.id)))continue
        if(engine?.ids.includes(job.id))continue
        const disk=job.state==='saving'?await diskStatus(job).catch(()=>null):null
        rows=changeJob(rows,job.id,disk?.state==='complete'?
          {state:'done',filename:disk.filename,message:'已保存',speed:0}:
          {state:'error',message:'后台处理已中断，请重新选择位置后重试。',speed:0})
        await saveJob(rows.find(r=>r.id===job.id))
        if(engine?.targets.includes(job.id))await release(job)
      }
    }
    await startNext()
  })
}
