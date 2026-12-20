import {movieThumbnail} from './covers.js'
import {reserve,writeTarget,holdTarget,abortTarget} from './destination.js'
import {checkDirectory,writeInDirectory,volumeName,FolderAccessError} from './directory.js'
import {chosenDirectory,rememberOutput,selectedFile,pendingFolder} from './locations.js'
import {Control} from './control.js'
import {downloadDirect} from './direct.js'
import {cleanMessage} from './ledger.js'
import {speedMeter} from './progress.js'
import {sampleDigest} from './media-proof.js'
import {fileRecovery,platformRecovery,sameRenewal} from './renewal.js'
import {requestPool} from './request-pool.js'

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const targets=new Map(),folders=new Map(),waitingForFolder=new Map()
navigator.serviceWorker.addEventListener('message',event=>{
  const {cmd,id,handle}=event.data||{}
  const port=event.ports[0]
  if(event.source?.scriptURL!==chrome.runtime.getURL('worker.js')||cmd!=='reserve'||!id||!port)return
  reserve(handle,targets.values()).then(value=>{
    targets.set(id,value)
    port.postMessage({ok:true})
  },e=>port.postMessage({error:cleanMessage(e)})).finally(()=>port.close())
})
const current=new Map()
async function call(id,cmd,data={}){
  const res=await chrome.runtime.sendMessage({target:'supervisor',cmd,id,...data})
  if(!res?.ok)throw Error(res?.error||'无法与后台通信。')
  return res
}
const createRequest=requestPool(job=>call(job.id,'scope'))
async function run(job,plan){
  const timings={}
  const id=job.id
  const folder=job.directoryId?folders.get(id):null
  const held=(job.stream||job.fast)&&job.selected&&!job.directoryId?targets.get(id):null
  let info={},failure,updated=0,final=false,part=0,writing=false,tail=Promise.resolve()
  const meter=speedMeter(performance.now())
  let lastSample=0,receivedAt=performance.now(),stalled=false
  const heartbeat=setInterval(()=>call(id,'beat').catch(()=>{}),15000)
  function report(state,message,values={}){
    const patch={state,message,...values}
    tail=tail.catch(()=>{}).then(()=>call(id,'report',{patch}))
    return tail
  }
  function status(force=false){
    if(final||writing||control.signal.aborted)return
    const {count,segments,live,duration,encrypted,bytes=0}=info
    const now=performance.now()
    if(!force&&now-updated<350)return
    updated=now
    const stage=/合并|转码/.test(info.message)?'merge':control.finish?'finish':'transfer'
    stalled=!!bytes&&!control.paused&&stage==='transfer'&&now-receivedAt>2400
    const speed=meter(bytes,now,control.paused||stalled||stage!=='transfer')
    lastSample=speed
    const ratio=info.ratio??info.segmentRatio??(count?segments/count:info.total?bytes/info.total:undefined)
    const message=control.paused?(failure?cleanMessage(failure):'已暂停'):
      control.finish?'正在整理文件':info.message||(live?'正在录制直播':'正在下载')
    report(control.paused?'paused':'running',message,
      {bytes,speed,stalled,stage,canFinish:info.canFinish,total:info.total||job.total,segments,count,live,duration,encrypted,ratio}).catch(()=>{})
  }
  const control=new Control(p=>{
    const before=info
    if(p.bytes>(before.bytes||0))receivedAt=performance.now()
    info={...info,...p}
    status(stalled||!before.bytes&&!!info.bytes||before.canFinish!==info.canFinish||before.live!==info.live||before.message!==info.message)
  },err=>{failure=err;receivedAt=performance.now();status(true)})
  control.fetch=createRequest(job)
  control.identify=async(slot,digest)=>{
    control.signal.throwIfAborted()
    await call(id,'checkpoint',{slot,digest})
  }
  control.identifyBlob=async(slot,blob)=>control.identify(slot,await sampleDigest(blob))
  if(job.type==='direct'&&!job.expected&&!job.audioUrl)
    control.first=blob=>control.identifyBlob('head0',blob.slice(0,16384))
  control.renew=fileRecovery(job,control)
  let freshPlan
  const renewPlan=()=>freshPlan??=call(id,'renew-media').then(res=>res.plan)
  control.renewTrack=platformRecovery(job,plan,control,renewPlan)
  current.set(id,control)
  // A silent network connection must not leave the last speed/ETA on screen.
  const tick=setInterval(()=>{
    if(!control.paused&&!stalled&&(lastSample||info.bytes)&&performance.now()-updated>=850)status(true)
  },1000)
  // A fresh stream takes one segment, then may expand if it is alone.
  // Check again at every batch. Never reserve three sockets per video when
  // another download shares the site. Existing requests finish normally.
  control.mediaOrigin=new URL(job.url).origin
  control.site=job.source
  Object.defineProperty(control,'concurrency',{get(){
    if(job.type==='hls'&&!info.segments)return 1
    for(const peer of current.values()){
      if(peer!==control&&(control.mediaOrigin===peer.mediaOrigin||control.site===peer.site))return 1
    }
    return job.concurrency
  }})
  // Keep the verified bytes in this same job if the manager was closed and
  // Chrome retired the grant. Only the user can renew it, never a timer.
  async function saveInFolder(name,blob,last){
    for(;;){
      try{return await writeInDirectory(folder,name,blob,control.signal)}
      catch(error){
        if(!(error instanceof FolderAccessError))throw error
        control.signal.throwIfAborted()
        writing=true
        let wake
        const ready=new Promise(resolve=>{wake=resolve})
        waitingForFolder.set(id,wake)
        control.signal.addEventListener('abort',wake,{once:true})
        try{
          await pendingFolder(id,folder).catch(()=>{})
          await report('saving','文件已准备好，请允许写入「'+job.directoryLabel+'」',{stage:'grant',speed:0})
          await ready
          control.signal.throwIfAborted()
        }finally{
          waitingForFolder.delete(id)
          control.signal.removeEventListener('abort',wake)
          await pendingFolder(id,null).catch(()=>{})
        }
        await report('saving','正在写入文件',{stage:'save',speed:0})
        writing=last
      }
    }
  }
  async function save(blob,last,index){
    if(!blob?.size)throw Error('未收到可保存的视频数据。')
    control.signal.throwIfAborted()
    let blobUrl,reselect=false
    try{
      if(last){
        writing=true
        if(job.fast)timings.saveStart=performance.now()
        await report('saving',job.fast&&!job.selected?'等待 浏览器保存文件':'正在写入文件',{stage:'save',speed:0,bytes:blob.size,ratio:1,segments:info.segments,count:info.count,live:info.live,encrypted:info.encrypted})
      }
      if(job.directoryId){
        // No Chrome download ID, secondary prompt or alternate destination,
        // including partial output, live volumes and permission failures.
        const name=volumeName(job,info.extension,index,control.finish&&!info.live)
        const file=await saveInFolder(name,blob,last)
        if(!last&&info.live)status(true)
        if(last){
          timings.filename=file.name
          await rememberOutput(id,file).catch(()=>{})
        }
        return
      }
      // Only the first volume owns the chosen file. Additional volumes
      // of long live recordings each require a separate save dialog.
      if(job.selected&&index<=1){
        const target=targets.get(id)
        if(!target)throw Error('保存位置已失效，请重试。')
        try{
          await writeTarget(target,blob)
          return
        }catch(e){
          if(!(job.stream||job.fast)||!last||index!==0||/已提交|核对失败/.test(e.message))throw e
          await abortTarget(target)
          reselect=true
          await report('saving',cleanMessage(e)+' 请在保存框另存已合并的文件。',{stage:'save',speed:0})
        }
      }
      blobUrl=URL.createObjectURL(blob)
      const partial=control.finish&&!info.live
      const saved=await call(id,'write',{blobUrl,last,part:index,ext:info.extension,partial,reselect})
      // A download ID only means the request was accepted. Keep the Blob
      // until Chrome reports the actual write as complete or interrupted.
      while((await call(id,'disk')).state!=='complete')await sleep(300)
      return saved.downloadId
    }finally{if(blobUrl)URL.revokeObjectURL(blobUrl)}
  }
  control.onPart=async(blob,index)=>{await save(blob,false,index);part=index}
  try{
    let blob
    if(job.type==='platform'&&job.fast){
      if(held)await holdTarget(held)
      if(job.transport){
        const {downloadSite}=await import('./site-file.js')
        try{blob=await downloadSite(job,plan,control,timings)}
        catch(error){
          if(!control.renewTrack||control.signal.aborted||
            !/HTTP (403|404|410)|服务器没有返回视频/.test(error.message))throw error
          await control.wait()
          await report('running','链接已失效，正在核对同一作品的新地址',{speed:0,bytes:0})
          const fresh=await renewPlan()
          await control.wait()
          if(!sameRenewal(job,plan,fresh)||
            JSON.stringify([plan.video,plan.audio])===JSON.stringify([fresh.video,fresh.audio]))throw error
          control.renewTrack=null
          blob=await downloadSite(job,fresh,control,timings)
        }
      }else{
        const {downloadFast}=await import('./fast-file.js')
        blob=await downloadFast(job,plan,control,timings)
      }
      plan=null
    }else if(job.type==='platform'&&job.stream){
      const {savePlayback}=await import('./watch-file.js')
      if(held)await holdTarget(held)
      control.signal.throwIfAborted()
      blob=await savePlayback(job,control)
    }else if(job.type==='platform'&&job.browser){
      const {downloadPage}=await import('./page-stream.js')
      if(!plan?.browser||!plan.choiceKey||plan.choiceKey!==job.choiceKey)throw Error('网页下载方案未核对。')
      blob=await downloadPage(job,control,plan)
    }else if(job.type==='platform'){
      const {downloadPlatform}=await import('./native.js')
      const target=targets.get(id)
      if(job.selected&&!job.directoryId&&!target)throw Error('保存位置已失效，请重新选择。')
      blob=await downloadPlatform(job,control,target,async size=>{
        writing=true
        await report('saving','正在写入文件',{stage:'save',speed:0,bytes:size,total:size,ratio:1})
      })
    }else if(job.type==='dash'){
      const {downloadDash}=await import('./dash.js')
      blob=await downloadDash(job,control)
    }else if(job.type==='direct'&&job.audioUrl){
      const {downloadPair}=await import('./tracks.js')
      blob=await downloadPair(job,control)
    }else if(job.type==='direct'){
      blob=await downloadDirect(job.url,control)
      if(!control.finish)await control.identifyBlob('video',blob)
    }else{
      const {inspectHls,downloadHls}=await import('./hls.js')
      const variants=await inspectHls(job.url,control.signal,control.fetch)
      if(!variants[job.quality])throw Error('所选画质已变化，请刷新视频列表。')
      const variant=variants[job.quality]
      const {variantDigest}=await import('./media-proof.js')
      const digest=await variantDigest(variant)
      if(!job.expected)await control.identify('variant',digest)
      if(job.url!==variant.url){
        // An expired rendition URL may be renewable only from the master.
        // Match the original track selection, even after a list reorder.
        let pending
        control.reloadVariant=()=>pending??=(async()=>{
          const fresh=await inspectHls(job.url,control.signal,control.fetch)
          for(const item of fresh.slice(0,64)){
            if(await variantDigest(item)===digest)return item
          }
          throw Error('重新获取的画质指纹不一致，请重新选择。')
        })().finally(()=>{pending=null})
      }
      if(job.expected){
        if(job.expected.digest&&digest!==job.expected.digest)throw Error('可用画质已更新，请重新选择。')
        control.vodDuration=job.expected.duration
        control.manifest=job.expected.manifest
      }
      blob=await downloadHls(variant,control)
    }
    control.signal.throwIfAborted()
    await control.wait()
    if(job.expected&&!control.finish){
      const {checkVideo}=await import('./web-check.js')
      await checkVideo(blob,job.expected)
      control.signal.throwIfAborted()
    }
    const thumbnail=job.privateTab||blob.written?null:movieThumbnail(blob).catch(()=>'')
    if(!blob.written)await save(blob,true,part?part+1:0)
    final=true
    if(job.fast){
      timings.saveMs=Math.round(performance.now()-timings.saveStart)
      delete timings.saveStart
    }
    const cover=await thumbnail
    await report('done','已保存',{...timings,...(cover?{cover}:{}),completedAt:Date.now(),speed:0,stage:'done',partial:control.finish&&!info.live,bytes:blob.size,total:blob.size,ratio:1})
  }catch(e){
    final=true
    const cancelled=control.signal.aborted
    await report(cancelled?'cancelled':'error',cancelled?'已取消':cleanMessage(e),
      {speed:0,bytes:info.bytes||0,segments:info.segments,count:info.count}).catch(()=>{})
  }finally{
    await abortTarget(held)
    targets.delete(id)
    folders.delete(id)
    clearInterval(heartbeat)
    clearInterval(tick)
    current.delete(id)
  }
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(msg?.target!=='engine'||sender.id!==chrome.runtime.id||sender.tab||
    sender.url&&sender.url!==chrome.runtime.getURL('worker.js'))return
  if(msg.cmd==='reserve-folder'){
    chosenDirectory(msg.directoryId).then(entry=>checkDirectory(entry.handle)).then(folder=>{
      folders.set(msg.id,folder)
      reply({ok:true})
    }).catch(e=>reply({error:cleanMessage(e)}))
    return true
  }
  if(msg.cmd==='reserve'){
    selectedFile(msg.id).then(handle=>reserve(handle,targets.values())).then(value=>{
      targets.set(msg.id,value)
      reply({ok:true})
    }).catch(e=>reply({error:cleanMessage(e)}))
    return true
  }
  if(msg.cmd==='current')reply({ok:true,ids:[...current.keys()],targets:[...targets.keys(),...folders.keys()]})
  else if(msg.cmd==='save-folder'){
    const wake=waitingForFolder.get(msg.id)
    if(!wake){reply({error:'任务状态已变化。'});return}
    checkDirectory(folders.get(msg.id)).then(()=>{
      wake()
      reply({ok:true})
    },e=>reply({error:cleanMessage(e)}))
    return true
  }
  else if(msg.cmd==='release'){targets.delete(msg.id);folders.delete(msg.id);reply({ok:true})}
  else if(msg.cmd==='start'){
    if(msg.job.directoryId?!folders.has(msg.job.id):msg.job.selected&&!targets.has(msg.job.id)){reply({error:'所选位置已失效，请重试。'});return}
    const {job}=msg
    if(!current.has(job.id))run(job,msg.plan).catch(e=>call(job.id,'report',
      {patch:{state:'error',message:cleanMessage(e),speed:0}}).catch(()=>{}))
    if(!current.has(job.id)){reply({error:'后台未能接管该任务。'});return}
    reply({ok:true,accepted:job.id,detached:!job.stream&&(!job.browser||msg.plan?.browser===true)})
  }else if(current.has(msg.id)){
    const c=current.get(msg.id)
    if(msg.cmd==='cancel')c.cancel()
    else if(msg.cmd==='pause')c.pause()
    else if(msg.cmd==='resume')c.resume()
    else if(msg.cmd==='finish')c.stop()
    reply({ok:true})
  }else reply({error:'任务已结束。'})
})
