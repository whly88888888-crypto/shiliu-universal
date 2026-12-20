import {bytes,seconds} from './media.js'
import {working,waiting} from './ledger.js'

const names={queued:'等待中',running:'下载中',paused:'已暂停',saving:'保存中',done:'已完成',error:'下载失败',cancelled:'已取消'}
const positive=n=>Number.isFinite(n)&&n>0?n:0
const clamp=n=>Number.isFinite(n)?Math.min(1,Math.max(0,n)):null
function timeLeft(n){
  const t=Math.ceil(n)
  if(t<60)return t+' 秒'
  if(t<3600)return Math.floor(t/60)+' 分'+(t%60?' '+t%60+' 秒':'')
  return Math.floor(t/3600)+' 小时 '+Math.floor(t%3600/60)+' 分'
}
export function speedMeter(start){
  let last=start,position=0,speed=0
  return (bytes,now,reset=false)=>{
    const elapsed=now-last
    if(reset||bytes<position||elapsed<0){speed=0;last=now;position=bytes}
    else if(elapsed>=800){
      speed=Math.round((bytes-position)*1000/elapsed)
      position=bytes
      last=now
    }
    return speed
  }
}
const inTransfer=j=>j.state==='running'&&!waiting(j)&&j.stage!=='merge'&&j.stage!=='finish'
export function progressFor(job){
  const {state,live,stage,message,count,segments=0}=job
  const n=positive(job.bytes),total=positive(job.total)
  const merging=stage==='merge'&&['running','paused'].includes(state)
  const running=state==='running'
  const speed=inTransfer(job)?positive(job.speed):0
  const details=[]
  let status=names[state]||'处理中',ratio=null
  if(state==='done'){
    ratio=1
    if(job.partial)status='已保存部分'
    if(n)details.push(bytes(n))
    if(job.directoryLabel)details.push('已保存到 '+job.directoryLabel)
    if(job.chromeSave&&Number.isInteger(job.downloadId))details.push('浏览器已保存')
    if(job.fast&&Number.isFinite(job.downloadMs)){
      const sec=ms=>(ms/1000).toFixed(1)+'s'
      if(Number.isFinite(job.prepareMs))details.push('准备 '+job.prepareMs+'ms')
      details.push('下载 '+sec(job.downloadMs),'合并 '+sec(job.mergeMs))
      if(job.convertMs)details.push('转码 '+sec(job.convertMs))
      details.push('保存 '+sec(job.saveMs))
    }
  }else if(state==='error'){
    details.push(message||'请刷新原网页后重试')
  }else if(state==='queued'){
    if(total)details.push((job.type==='hls'?'约 ':'')+bytes(total))
    if(job.queueMessage)details.push(job.queueMessage)
  }else if(state==='saving'||state==='cancelled'){
    if(state==='saving'&&stage==='grant')status='等待授权'
    if(n)details.push(bytes(n))
    if(state==='saving'&&message)details.push(message)
  }else if(merging){
    status=message?.includes('转码')?'转码中':'合并中'
    if(job.outputHeight&&status==='转码中')details.push(job.outputHeight+'p')
    ratio=clamp(job.ratio)
    if(n)details.push(bytes(n))
  }else if(stage==='finish'){
    status='整理中'
    if(n)details.push(bytes(n))
  }else if(working(job)){
    if(live){
      if(running)status='录制中'
      if(job.duration)details.push(seconds(job.duration))
    }else{
      ratio=clamp(job.ratio??(count?segments/count:total?n/total:null))
    }
    if(waiting(job))status=job.stalled?'等待数据':'连接中'
    if(!live&&total)details.push(bytes(n)+' / '+(job.type==='hls'?'约 ':'')+bytes(total))
    else if(n)details.push(bytes(n))
    if(!live&&count)details.push(segments+'/'+count+' 段')
    if(speed)details.push(bytes(speed)+'/s')
    if(!live&&speed>0&&ratio!==null&&ratio<1){
      const left=count&&ratio>0?n*(1-ratio)/ratio:total-n
      if(Number.isFinite(left)&&left>0)details.push('剩余约 '+timeLeft(left/speed))
    }
    if(job.detached&&!job.stream&&running&&n)details.push('可关闭视频页')
    if(state==='paused'&&message&&message!=='已暂停')details.push(message)
    if(running&&(!n||message?.includes('重试')||job.stream&&message?.includes('点击播放'))&&message&&message!=='正在下载片段')details.push(message)
  }
  const percent=ratio===null?'':Math.floor(100*ratio)+'%'
  return {status,percent,ratio,speed,waiting:waiting(job),detail:details.join(' · ')}
}
export function summaryFor(rows){
  const count=state=>rows.filter(j=>j.state===state).length
  const active=rows.filter(j=>working(j)&&!waiting(j)).length,queued=rows.filter(waiting).length
  const speed=rows.reduce((sum,j)=>sum+(inTransfer(j)?positive(j.speed):0),0)
  return {speed,active,queued,unfinished:active+queued,done:count('done'),error:count('error'),
    cancelled:count('cancelled'),paused:count('paused')}
}
