import {watchJobs} from './job-store.js'
import {$,createList,notice,refreshLocations,send,syncLocations} from './job-ui.js'
import {summaryFor} from './progress.js'
import {bytes} from './media.js'
import {recentDirectories} from './locations.js'

async function showSession(){
  if(chrome.extension.inIncognitoContext)return
  if((await recentDirectories()).length)
    $('sessionTip').textContent='临时授权时请保留此页。若已选择「每次访问时都允许」，可直接关闭。'
}
showSession().catch(()=>{})
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='session'&&changes.lastDirectory)showSession().catch(()=>{})
})

const draw=createList($('jobs'))
const filters=[...document.querySelectorAll('[data-filter]')]
let jobs=[],filter='all'
const speedText=document.createTextNode('')
$('speed').append(speedText)
function render(){
  const totals=summaryFor(jobs)
  const {speed,active,paused,queued,done,unfinished}=totals
  const downloading=active-paused
  const summary=[downloading?downloading+' 项进行中':'',paused?paused+' 项暂停':'',queued?queued+' 项等待':'']
    .filter(Boolean).join(' · ')
  $('summary').textContent=summary||(jobs.length?'共 '+jobs.length+' 项 · 已完成 '+done+' 项':'暂无下载任务')
  $('speed').hidden=!speed
  speedText.textContent=bytes(speed)+'/s'
  $('clearEnded').disabled=unfinished===jobs.length
  document.title=(unfinished?'('+unfinished+') ':'')+'下载管理 · 拾流'
  for(const button of filters){
    const key=button.dataset.filter
    button.setAttribute('aria-pressed',String(filter===key))
    button.querySelector('b').textContent=key==='all'?jobs.length:totals[key]
  }
  const count=draw(jobs,filter)
  $('empty').hidden=count>0
  $('emptyTitle').textContent=jobs.length?'此分类暂无任务':'还没有下载任务'
  $('emptyHelp').textContent=jobs.length?'选择「全部」查看其他下载。':'在网页播放视频，点工具栏的「拾流」开始下载。'
}
function update(rows){
  jobs=Array.isArray(rows)?rows:[]
  syncLocations(jobs)
  if(!jobs.length)filter='all'
  render()
}
for(const button of filters)button.onclick=()=>{
  filter=button.dataset.filter
  render()
  document.querySelector('main').scrollTop=0
}
$('clearEnded').onclick=async()=>{
  try{
    await send({action:'job',command:'clear'})
    filter='all'
    render()
    notice('已清除结束记录，文件已保留')
  }catch(e){notice(e.message)}
}
Promise.all([watchJobs(update),refreshLocations()]).catch(()=>notice('无法读取任务，请重新打开下载管理。'))
