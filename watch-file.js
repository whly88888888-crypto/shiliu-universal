import {verifyMovie} from './page-stream.js'
import {remux} from './remux.js'

export function collectBatch(tracks,items){
  if(!Array.isArray(items)||items.length>100)throw Error('播放器返回的分片异常。')
  let size=0,total=0
  for(const {id,type,data} of items){
    if(![0,1].includes(id)||!['audio/mp4','audio/webm','video/mp4','video/webm'].includes(type)||
       typeof data!=='string'||(size+=data.length)>4*1024*1024+300)throw Error('播放分片无效。')
    if(!tracks.has(id))tracks.set(id,{type,parts:[]})
    const track=tracks.get(id)
    if(track.type!==type)throw Error('音视频轨道已改变，请固定画质后重试。')
    const part=Uint8Array.fromBase64?Uint8Array.fromBase64(data):Uint8Array.from(atob(data),c=>c.charCodeAt(0))
    if(part.byteLength){track.parts.push(new Blob([part]));total+=part.byteLength}
  }
  return total
}

export async function savePlayback(job,control){
  const tracks=new Map()
  let bytes=0
  const {signal}=control
  signal.throwIfAborted()
  control.progress({message:'正在从头加载 YouTube 正片',canFinish:false})
  const duration=await new Promise((resolve,reject)=>{
    const port=chrome.runtime.connect({name:'youtube-playback'})
    let finished=false,timer
    const end=(error,seconds)=>{
      if(finished)return
      finished=true
      clearTimeout(timer)
      control.remotePause=null
      signal.removeEventListener('abort',stop)
      port.disconnect()
      if(error)reject(error)
      else resolve(seconds)
    }
    const stop=()=>end(signal.reason)
    const reset=()=>{
      clearTimeout(timer)
      timer=setTimeout(()=>end(Error('播放器连接超时，请重试。')),65000)
    }
    signal.addEventListener('abort',stop,{once:true})
    port.onDisconnect.addListener(()=>{
      void chrome.runtime.lastError
      end(Error('网页连接已断开，请重新选择视频。'))
    })
    control.remotePause=p=>{if(!finished)port.postMessage({cmd:p?'pause':'resume'})}
    port.onMessage.addListener(m=>{
      if(finished)return
      reset()
      try{
        if(m.event==='error')throw Error(m.message)
        if(m.event==='end')return end(null,m.duration)
        if(m.event!=='data')throw Error('无效的播放流。')
        bytes+=collectBatch(tracks,m.items)
        const {duration,until,needsPlay}=m.state||{}
        const ratio=duration&&until?Math.min(.99,until/duration):undefined
        control.progress({bytes,ratio,canFinish:false,
          message:m.state?.ad?'正在等待片头广告结束':needsPlay?'请在原网页点击播放':bytes?'正在保存网页音视频':'正在等待 YouTube 播放器'})
        port.postMessage({cmd:'ack'})
      }catch(e){end(e)}
    })
    reset()
    port.postMessage({cmd:'begin',id:job.id})
    if(control.paused)control.remotePause(true)
  })
  await control.wait()
  if(!bytes||!(duration>0))throw Error('未收到完整正片，请重新播放。')
  const parts=[...tracks.values()].map(t=>new Blob(t.parts,{type:t.type}))
  tracks.clear()
  const update=ratio=>{
    signal.throwIfAborted()
    control.progress({message:'正在合并画面和声音',bytes,ratio,canFinish:false})
  }
  update(0)
  try{
    const file=await remux(parts,update,{preferAAC:true})
    await verifyMovie(file,duration)
    return file
  }catch(error){
    signal.throwIfAborted()
    // Unsupported encoder or a failed platform codec must not lose the original streams.
    if(/缺少画面|播放流不完整/.test(error.message))throw error
    const original=await remux(parts,update)
    await verifyMovie(original,duration)
    return original
  }
}
