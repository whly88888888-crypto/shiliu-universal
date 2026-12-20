import {capture} from './capture.js'
import {drivePlayer,inspectWatch} from './youtube.js'
import {jobById} from './job-store.js'
import {platform} from './platform.js'
import {cleanMessage} from './ledger.js'

const busy=new Set()
chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='youtube-playback'||port.sender?.id!==chrome.runtime.id||
    port.sender.url!==chrome.runtime.getURL('engine.html'))return
  const abort=new AbortController()
  const {signal}=abort
  let accepted=false,ack,paused=false
  port.onDisconnect.addListener(()=>{abort.abort();ack?.()})
  port.onMessage.addListener(m=>{
    if(!accepted&&m.cmd==='begin'){
      accepted=true
      run(m.id).catch(error=>{
        if(!signal.aborted)port.postMessage({event:'error',message:cleanMessage(error)})
      })
    }else if(m.cmd==='ack')ack?.()
    else if(m.cmd==='pause'||m.cmd==='resume')paused=m.cmd==='pause'
  })
  async function run(id){
    if(!/^[0-9a-f-]{36}$/.test(id))throw Error('无效任务。')
    const job=await jobById(id)
    const page=platform(job?.url)
    if(!job?.stream||job.type!=='platform'||page?.name!=='YouTube'||page.url!==job.url||!['running','paused'].includes(job.state))
      throw Error('任务已失效。')
    const {tabId}=job
    if(busy.has(tabId))throw Error('本页已有视频正在保存，请等它完成。')
    busy.add(tabId)
    try{
      const tab=await chrome.tabs.get(tabId)
      if(platform(tab.url)?.url!==job.url||!!tab.incognito!==!!job.privateTab)
        throw Error('原网页已切换，请回到目标视频重试。')
      const before=await inspectWatch(tabId,page.url)
      if(before.error)throw Error(before.error)
      signal.throwIfAborted()
      const expected=new URL(page.url).searchParams.get('v')
      let waitingAd=false,playing=false,wasPaused=false,lastMove=Date.now(),position=0,until=0,startedAt=0
      async function operate(doc,action){
        const [row]=await chrome.scripting.executeScript({target:{tabId,documentIds:[doc]},
          func:drivePlayer,args:[expected,action,before]})
        if(!row?.result)throw Error('请保持原视频网页打开。')
        return row.result
      }
      const control={
        signal,expectedSeconds:before.duration,progress(){},
        async drive(doc){
          if(!playing&&paused){lastMove=Date.now();return {waiting:true,ad:waitingAd}}
          const action=!playing?'start':wasPaused!==paused?paused?'pause':'resume':'read'
          const state=await operate(doc,action)
          if(state.error)throw Error(state.error)
          if(state.waiting){
            if(state.ad)waitingAd=true
            if(Date.now()-lastMove>(waitingAd?360000:35000))throw Error('播放器未就绪，请检查原网页后重试。')
            return state
          }
          if(!playing){playing=true;startedAt=Date.now()}
          wasPaused=action==='start'?false:paused
          if(paused||state.position>position+.05||state.until>until)lastMove=Date.now()
          position=state.position
          until=state.until
          if(!paused&&Date.now()-lastMove>60000)throw Error('播放器长时间未收到数据，请回到原网页重试。')
          if(!paused&&state.paused&&!state.ended&&Date.now()-startedAt>2500)state.needsPlay=true
          return state
        },
        async restore(doc){
          if(playing||waitingAd)await operate(doc,'restore').catch(()=>{})
        },
        async feed(items,state){
          signal.throwIfAborted()
          if(!items.length&&!state)return
          await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>{ack=null;reject(Error('接收超时，请重新下载。'))},25000)
            ack=()=>{clearTimeout(timer);ack=null;resolve()}
            port.postMessage({event:'data',items,state})
          })
        }
      }
      await capture(tabId,'buffer',control,tab.url)
      signal.throwIfAborted()
      port.postMessage({event:'end',duration:before.duration})
    }finally{busy.delete(tabId)}
  }
})
