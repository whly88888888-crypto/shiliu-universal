import {finalName} from './naming.js'

// A season is a navigation target, never a download identity.
export const episodeBase='https://www.bilibili.com/bangumi/play/'
export const episodeKey=url=>typeof url==='string'&&url.startsWith(episodeBase)&&
  /^(?:ep|ss)[1-9]\d{0,14}$/.test(url.slice(episodeBase.length))?url.slice(episodeBase.length):''

// Only canonical public video identifiers cross the native boundary.
export function platform(value){
  if(typeof value!=='string'||value.length>16384)return null
  let u
  try{u=new URL(value)}catch{return null}
  if(u.protocol!=='https:'||u.username||u.password||u.port)return null
  const host=u.hostname,path=u.pathname,q=u.searchParams
  const site=(name,url)=>({name,url})
  if(['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com','youtu.be'].includes(host)){
    const v=host==='youtu.be'?path.slice(1):path==='/watch'?q.get('v'):path.match(/^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/)?.[1]
    if(v&&/^[\w-]{11}$/.test(v))return site('YouTube','https://www.youtube.com/watch?v='+v)
  }
  if(['www.bilibili.com','bilibili.com','m.bilibili.com'].includes(host)){
    const key=path.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?bangumi\/play\/((?:ep|ss)[1-9]\d{0,14})\/?$/)?.[1]
    if(key)return site('哔哩哔哩',episodeBase+key)
    const v=path.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?video\/(BV[A-Za-z0-9]{10}|av\d{1,16})\/?$/)?.[1],p=q.get('p')
    if(v&&(!p||/^[1-9]\d{0,3}$/.test(p)))return site('哔哩哔哩','https://www.bilibili.com/video/'+v+'/'+(p?'?p='+p:''))
  }
  if(['www.douyin.com','douyin.com'].includes(host)){
    const id=q.get('modal_id')||path.match(/^\/video\/(\d+)\/?$/)?.[1]
    if(/^\d{10,22}$/.test(id||''))return site('抖音','https://www.douyin.com/video/'+id)
  }
  if(['x.com','twitter.com','www.twitter.com'].includes(host)){
    const v=path.match(/^\/(\w{1,15}\/status\/\d{1,22})(?:\/video\/1)?\/?$/)?.[1]
    if(v)return site('X','https://x.com/'+v)
  }
  if(['www.instagram.com','instagram.com'].includes(host)){
    const post=path.match(/^\/(?:[A-Za-z0-9_.]{1,30}\/)?((?:p|reel)\/[\w-]{3,40})\/?$/)?.[1]
    if(post)return site('Instagram','https://www.instagram.com/'+post+'/')
  }
  if(['www.tiktok.com','tiktok.com'].includes(host)&&/^\/@[\w.]{1,40}\/video\/\d{10,22}\/?$/.test(path))
    return site('TikTok','https://www.tiktok.com'+path.replace(/\/$/,''))
  if(['www.xiaohongshu.com','xiaohongshu.com','www.rednote.com','rednote.com'].includes(host)){
    const note=path.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?$/)?.[1]
    if(note)return site('小红书','https://www.xiaohongshu.com/explore/'+note)
  }
  if(host==='player.vimeo.com'&&/^\/video\/\d{1,15}\/?$/.test(path))
    return site('Vimeo','https://vimeo.com/'+path.split('/')[2])
  if(['vimeo.com','www.vimeo.com'].includes(host)&&/^\/\d{1,15}\/?$/.test(path))
    return site('Vimeo','https://vimeo.com'+path.replace(/\/$/,''))
  return null
}
export function platformInput(tab,m){
  const page=platform(tab.url)
  if(!page||m.tabId!==tab.id||m.source!==tab.url||page.url!==m.url||m.mode!=='platform'||
     !Number.isInteger(m.quality)||m.quality<0||m.quality>16384)
    throw Error('视频或画质已改变，请重新打开拾流。')
  const transport=m.transport,episode=episodeKey(page.url)
  if(episode&&(!episode.startsWith('ep')||m.fast!==true||transport!=='dash'))
    throw Error('请在当前分集的正片页选择高速下载。')
  if(transport!==undefined&&m.fast!==true)throw Error('下载方式已改变，请重新选择。')
  if(m.fast===true){
    const allowed=page.name==='YouTube'?transport===undefined:
      transport==='native'||['playlist','file'].includes(transport)&&['Vimeo','X','TikTok','Instagram','小红书'].includes(page.name)||
      transport==='dash'&&page.name==='哔哩哔哩'||transport==='media'&&page.name==='抖音'
    if(!allowed||m.browser||m.stream||m.quality<1)throw Error('请重新选择当前视频的高速下载画质。')
  }
  if(m.autoSave===true&&(m.fast!==true||tab.incognito))throw Error('请手动选择保存位置。')
  if(m.stream===true&&(page.name!=='YouTube'||m.browser||m.quality!==0))throw Error('播放流仅适用于当前 YouTube 视频。')
  return {tabId:tab.id,privateTab:!!tab.incognito,source:new URL(page.url).origin,type:'platform',url:page.url,
    quality:m.quality,...(transport?{transport,concurrency:[1,2,3].includes(m.concurrency)?m.concurrency:3}:{}),
    ...(m.fast===true?{fast:true,...(m.autoSave===true?{autoSave:true}:{})}:{}),...(m.stream===true?{stream:true}:{}),...(m.browser===true&&page.name==='YouTube'?{browser:true}:{}),filename:finalName(m.filename||tab.title+'.mp4','mp4'),format:'mp4',canFinish:false,
    total:Number.isSafeInteger(m.hintSize)&&m.hintSize>0?m.hintSize:0}
}
