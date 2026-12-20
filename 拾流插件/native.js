const host='cn.shiliu.media'
const unavailable='未连接拾流本机助手，请检查安装目录和本机通信权限。'
export const permission={permissions:['nativeMessaging']}

export function nativeRequest(request,signal,consume,control){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted()
    let port,settled=false,timer,chain=Promise.resolve()
    function end(error,data){
      if(settled)return
      settled=true
      signal.removeEventListener('abort',abort)
      if(control)control.remotePause=null
      clearTimeout(timer)
      port?.disconnect()
      if(error)reject(error)
      else resolve(data)
    }
    function abort(){end(signal.reason)}
    function reset(){
      clearTimeout(timer)
      if(!control?.paused)timer=setTimeout(()=>end(Error('本机助手响应超时，请重试。')),request.cmd==='probe'?65000:210000)
    }
    // A newly created engine may see the grant before a sleeping MV3 worker.
    // Use its own native port where supported, otherwise relay the accepted job ID.
    const relay=request.cmd==='download'&&typeof chrome.runtime.connectNative!=='function'
    try{port=relay?chrome.runtime.connect({name:'platform-file'}):chrome.runtime.connectNative(host)}
    catch{return end(Error(unavailable))}
    signal.addEventListener('abort',abort,{once:true})
    port.onDisconnect.addListener(()=>{
      const error=chrome.runtime.lastError?.message
      chain.then(()=>end(Error(error?unavailable:'本机连接中断，请重新下载。')))
    })
    if(control)control.remotePause=paused=>{
      if(settled)return
      port.postMessage({cmd:paused?'pause':'resume'})
      reset()
    }
    port.onMessage.addListener(message=>{
      chain=chain.then(async()=>{
        if(settled)return
        reset()
        if(message.event==='error'){
          // The standalone helper has no browser session. Its authentication
          // errors say nothing about what the active Douyin player requires.
          if(/^https:\/\/www\.douyin\.com\/video\/\d{10,22}$/.test(request.url)&&
             /登录|验证|cookies?|sign in|authentication/i.test(message.message)&&!/DRM|受保护/i.test(message.message)){
            const error=Error('本机助手未取得这条作品，请在抖音视频页点「重新解析」。')
            error.code='DOUYIN_HELPER_UNAVAILABLE'
            throw error
          }
          throw Error(message.message)
        }
        const result=await consume(message,port)
        if(result!==undefined)end(null,result)
      }).catch(end)
    })
    reset()
    port.postMessage(relay?{cmd:'download',id:request.id}:request)
    if(control?.paused)control.remotePause(true)
  })
}
export function nativeIdentity(value){
  if(!value||typeof value.formats!=='string'||!/^[\w.:-]{1,100}(?:\+[\w.:-]{1,100})?$/.test(value.formats)||
     !/^[a-f0-9]{64}$/.test(value.hash))throw Error('本机助手未核对作品与音轨，请更新助手后重新选择。')
  return {formats:value.formats,hash:value.hash}
}
export function probePlatform(url,signal){
  return nativeRequest({cmd:'probe',url},signal,m=>{
    if(m.event!=='options'||!m.options?.length)throw Error('未找到可用画质。')
    return {...m,options:m.options.map(q=>({...q,nativeProof:nativeIdentity(q.nativeProof)}))}
  })
}
function decode(data){
  if(Uint8Array.fromBase64)return Uint8Array.fromBase64(data)
  return Uint8Array.from(atob(data),c=>c.charCodeAt(0))
}
// Flow control: the helper sends exactly one bounded frame per acknowledged disk write.
export async function downloadPlatform(job,control,target,writing,merging){
  let offset=0,size=0,writer
  const parts=[]
  control.progress({message:'正在连接本机助手',canFinish:false})
  try{
    return await nativeRequest({cmd:'download',id:job.id,url:job.url,height:job.quality,...(job.nativeProof?{nativeProof:nativeIdentity(job.nativeProof)}:{})},control.signal,async(m,port)=>{
      if(m.event==='progress'||m.event==='merge'){
        if(m.event==='merge')merging?.()
        control.progress({bytes:m.received,total:job.total,canFinish:false,
          ratio:job.total?Math.min(.99,m.received/job.total):undefined,
          message:m.event==='merge'?'正在合并画面和声音':'正在下载音视频'})
        return
      }
      if(m.event==='file'&&!size&&Number.isSafeInteger(m.size)&&m.size>0){
        if(job.nativeProof&&m.verified!==job.nativeProof.hash)throw Error('本机助手返回的媒体指纹不一致。')
        size=m.size
        await control.wait()
        if(target){
          const f=await target.handle.getFile()
          if(f.size!==target.size||f.lastModified!==target.lastModified)throw Error('所选文件发生变化，请重新选择位置。')
          writer=await target.handle.createWritable({mode:'exclusive'})
        }
        await writing(size)
      }else if(m.event==='chunk'&&size&&m.offset===offset){
        const bytes=decode(m.data)
        if(!bytes.length||offset+bytes.length>size)throw Error('助手返回的文件大小异常。')
        if(writer)await writer.write(bytes)
        else parts.push(new Blob([bytes]))
        offset+=bytes.length
      }else if(m.event==='complete'&&offset>0&&offset===size&&m.size===size){
        if(!writer)return new Blob(parts,{type:'video/mp4'})
        await writer.close()
        writer=null
        if((await target.handle.getFile()).size!==size)throw Error('文件大小核对失败。')
        return {size,written:true}
      }else throw Error('本机助手返回的数据不完整。')
      await control.wait()
      port.postMessage({cmd:'read',offset})
    },control)
  }finally{
    if(writer)await writer.abort().catch(()=>{})
  }
}
