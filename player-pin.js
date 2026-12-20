import {proofOf,manifestProof} from './media-proof.js'
import {classify,pageAllowed,acceptable} from './media.js'
import {mediaUrl} from './hls.js'
import {platform} from './platform.js'

const replaced='当前播放器或视频已切换，请点对应视频右上角的「拾流下载」。'
const safeInt=value=>Number.isSafeInteger(value)&&value>0
export const videoHeight=value=>safeInt(value)&&value<=16384?value:0
export const sourceTime=value=>Number.isFinite(value)&&value>0&&value<=86400?value:0
export const scriptTarget=tab=>{
  const id=tab.playerDocument||tab.boundDocument
  return {tabId:tab.id,...(id?{documentIds:[id]}:{})}
}
export const validKey=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v)
const validDocument=v=>validKey(v)||typeof v==='string'&&/^[a-f0-9]{32}$/i.test(v)
export function bindPlayer(sender,key){
  if(!sender?.tab?.active||sender.id!==chrome.runtime.id||!validKey(key)||!validDocument(sender.documentId)||
    !Number.isInteger(sender.frameId)||sender.frameId<0||!acceptable(sender.tab.url))return
  const frame=sender.url
  if(!acceptable(frame)&&!/^about:(?:srcdoc|blank)$/.test(frame||''))return
  if(!pageAllowed(sender.tab.url)&&!platform(sender.tab.url)&&!/(^|\.)youtube\.com$/.test(new URL(sender.tab.url).hostname))return
  return {key,frameId:sender.frameId,documentId:sender.documentId}
}
export async function readPlayer(tab,pin){
  if(!Number.isInteger(tab?.id)||!validDocument(pin?.documentId)||!validKey(pin.key))throw Error(replaced)
  const sample=await chrome.tabs.sendMessage(tab.id,{action:'inspect-player',key:pin.key},
    {documentId:pin.documentId}).catch(()=>null)
  if(sample?.preview)throw Error('这是推荐区预览。请先打开这条视频，再从正片下载。')
  if(sample?.protected)throw Error('视频受保护，无法下载。')
  if(!sample||sample.changed||!sample.frameUrl||!acceptable(sample.frameUrl)&&!/^about:(?:blank|srcdoc)$/.test(sample.frameUrl))
    throw Error(replaced)
  if(pin.frameId===0&&new URL(tab.url).origin!==new URL(sample.frameUrl).origin)throw Error(replaced)
  return sample
}
export function bindTab(tab,pin,sample){
  if(!pin?.frameId)return {...tab,...(pin?.documentId?{boundDocument:pin.documentId}:{}),playerIndex:sample.index,selectedWork:sample.work}
  const url=acceptable(sample.frameUrl)?sample.frameUrl:tab.url
  return {...tab,url,topURL:tab.url,title:sample.documentTitle||sample.title||tab.title,playerDocument:pin.documentId,playerIndex:sample.index,selectedWork:sample.work}
}
export async function liveTab(input){
  const tab=await chrome.tabs.get(input.tabId).catch(()=>null)
  if(!tab||!input.playerPin)return tab
  const sample=await readPlayer(tab,input.playerPin)
  if(!sample.primary&&sample.multiple&&!sample.work)throw Error(replaced)
  return bindTab(tab,input.playerPin,sample)
}
export function usesPlatform(tab,pin,sample){
  if(!pin)return true
  if(!pin.frameId&&/^https:\/\/(?:www\.)?douyin\.com\//i.test(tab.url)&&sample.work)return true
  const page=platform(tab.url)
  if(!page)return !pin.frameId&&sample.primary&&/^https:\/\/(?:www\.)?douyin\.com\//.test(tab.url)
  if(pin.frameId&&!acceptable(sample.frameUrl))return false
  if(page.name==='YouTube')return !!sample.focused||sample.waiting===true
  return !!sample.primary||!sample.multiple
}
export function observedIn(item,pin){
  return !!pin&&(item.documentId?item.documentId===pin.documentId:item.frameId===pin.frameId)
}
export function candidates(tab,pin,player,items=[]){
  if(player.protected||player.changed||player.stream)return []
  const rows=new Map(),local=items.filter(i=>observedIn(i,pin))
  const observed=new Map(local.map(i=>[i.url,i]))
  const direct=Array.isArray(player.links)?player.links:[]
  function add(row,declared){
    let url
    try{url=mediaUrl(row.url,tab.url)}catch{return}
    if(!pageAllowed(url)||rows.has(url)||url.length>16384)return
    const file=observed.get(url),mime=row.type||''
    const dash=/^application\/dash\+xml\b/i.test(mime)||/\.mpd$/i.test(new URL(url).pathname)||file?.type==='dash'
    let item=dash?{type:'dash',format:'mp4',url}:file?.type==='hls'?file:classify(url,mime)||file
    // Extensionless endpoints declared by the video element are only
    // candidates; the transfer still has to pass container validation.
    if(!item&&declared&&row.active&&!/\.(?:m4s|ts|m4a|aac|cmfv|cmfa|html?|js)$/i.test(new URL(url).pathname))
      item=classify(url,'video/mp4')
    if(!item||!['direct','hls','dash'].includes(item.type))return
    const ref=file?.hints?.origin===new URL(tab.url).origin?file.hints:undefined
    rows.set(url,{url,type:item.type,format:item.type==='direct'?item.format:'mp4',declared,
      height:videoHeight(row.height),size:safeInt(file?.size)?file.size:0,active:row.active===true,...(ref?{hints:ref}:{})})
  }
  // Browsers ignore inactive <source> children while the element plays a
  // blob: URL. A leftover ad/fallback URL is not an active declaration.
  if(!player.blob)for(const row of direct.slice(0,24))add(row,true)
  // Generic player fallback must never promote a preloaded Douyin neighbour.
  if(!rows.size&&player.blob&&sourceTime(player.duration)&&!/^https:\/\/(?:www\.)?douyin\.com\//i.test(tab.url)){
    const hints=[...(player.hints||[]),...local.map(i=>i.url)]
    const all=[...new Set(hints)]
    // MSE fragments are often tagged video/mp4. They must not evict a
    // previously loaded HLS master, or be mistaken for standalone movies.
    const lists=all.filter(url=>observed.get(url)?.type==='hls'||/\.m3u8?(?:[?#]|$)/i.test(url))
    for(const url of [...lists.slice(0,8),...lists.slice(-8),...all.slice(-32)])add({url},false)
  }
  return [...rows.values()]
}

// Check the clicked element again after the quality picker has been open.
// A popup can select an observed option; it cannot supply arbitrary URLs.
export function verifySelection(tab,pin,sample,items,m){
  const selected=candidates(tab,pin,sample,items).find(i=>i.url===m.url&&i.type===m.kind)
  if(!selected||!Number.isInteger(m.quality)||m.quality<0||m.quality>4095||
     selected.type==='direct'&&m.quality!==0||
     m.height!==0&&!videoHeight(m.height)||m.duration!==0&&!sourceTime(m.duration))throw Error(replaced)
  if(sample.duration&&m.duration&&Math.abs(sample.duration-m.duration)>1.5)throw Error(replaced)
  if(selected.height&&selected.type==='direct'&&m.height&&selected.height!==m.height)throw Error(replaced)
  if(!selected.declared&&(!m.duration||!sample.duration||
      selected.type==='direct'&&(!m.height||sample.height!==m.height)))throw Error(replaced)
  if(m.autoSave&&tab.incognito)throw Error('请在无痕窗口手动选择位置。')
  if(m.digest&&!/^[0-9a-f]{64}$/.test(m.digest))throw Error(replaced)
  if(selected.type==='dash'&&(!m.digest||!m.height))throw Error(replaced)
  const expected={height:m.height,duration:m.duration,...(m.digest?{digest:m.digest}:{})}
  if(selected.type==='direct'&&m.proof)expected.proof=proofOf(m.proof)
  if(['hls','dash'].includes(selected.type)&&m.manifest)expected.manifest=manifestProof(m.manifest)
  if(!selected.declared){
    if(!sample.blob)throw Error(replaced)
    if(selected.type==='hls'){
      if(!validKey(m.streamToken)||!expected.digest||!expected.manifest?.[0]?.witness||
         !expected.manifest.every(t=>t.first)||!expected.height)throw Error(replaced)
    }else if(selected.type!=='direct'||!expected.proof?.sampleHash)throw Error(replaced)
  }
  return {...selected,expected}
}
