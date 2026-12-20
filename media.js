const extensions = new Set('mp4 webm flv f4v mov m4v mkv avi 3gp 3g2 wmv ogv mpg mpeg m3u m3u8'.split(' '))
const mimes = new Map(Object.entries({
  'application/vnd.apple.mpegurl':'m3u8','application/x-mpegurl':'m3u8','audio/mpegurl':'m3u8','audio/x-mpegurl':'m3u8',
  'video/mp4':'mp4','application/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/x-flv':'flv',
  'video/x-m4v':'m4v','video/x-matroska':'mkv','video/ogg':'ogv','video/3gpp':'3gp','video/3gpp2':'3g2',
  'video/x-msvideo':'avi','video/x-ms-wmv':'wmv','video/mpeg':'mpeg'
}))
export function acceptable(value){
  if(typeof value!=='string'||value.length>16384)return false
  try{
    const u = new URL(value)
    return /^https?:$/.test(u.protocol) && !u.username && !u.password
  }catch{return false}
}
export function pageAllowed(value){
  return acceptable(value) && !/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com|globo\.com|chromewebstore\.google\.com|microsoftedge\.microsoft\.com)\.?$/i.test(new URL(value).hostname)
}
export function classify(value,mime='',size=0){
  if(!pageAllowed(value))return null
  const u = new URL(value)
  u.hash=''
  mime = mime.split(';')[0].trim().toLowerCase()
  if(/^(?:image\/|text\/(?:html|css|javascript)|application\/(?:json|javascript|pdf|xml|dash\+xml)|video\/(?:mp2t|iso\.segment))/.test(mime)) return null
  let filename=u.pathname.split('/').pop()
  try{filename=decodeURIComponent(filename)}catch{}
  const suffix=/\.([a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase()
  if(['ts','m4s','m4a','aac','cmfv','cmfa','vtt'].includes(suffix))return null
  let format=mimes.get(mime) || suffix
  if(['m3u8','m3u'].includes(suffix))format=suffix
  if(!extensions.has(format))return null
  const type = format.startsWith('m3u') ? 'hls' : 'direct'
  return {url:u.href,type,format,filename:filename.slice(0,160)||u.hostname,size:type==='hls'?0:size}
}
export function detect({tabId,url,statusCode,method,responseHeaders=[],initiator}){
  if(tabId<0 || method!=='GET'||![200,206].includes(statusCode)||
    (initiator && initiator!=='null' && !pageAllowed(initiator)))return null
  const header=name=>responseHeaders.find(h=>h.name.toLowerCase()===name)?.value||''
  const size=Number(/\/(\d+)$/.exec(header('content-range'))?.[1] || (statusCode===200?header('content-length'):0))
  return classify(url,header('content-type'),Number.isSafeInteger(size)&&size>0?size:0)
}
export function mergeMedia(current,addition){
  const items=new Map(current.map(x=>[x.url,x]))
  for(const item of addition){
    if(!item)continue
    const previous=items.get(item.url)
    if(!previous||item.size||item.type==='hls'||item.hints){
      items.set(item.url,previous?{...previous,...item,size:item.size||previous.size}:item)
    }
  }
  const out=[...items.values()]
  // Keep master playlists even if many video fragments were requested afterwards.
  return [...out.filter(x=>x.type==='hls').slice(-60),...out.filter(x=>x.type==='dash').slice(-10),...out.filter(x=>x.type==='direct').reverse()].slice(0,80)
    .sort((x,y)=> (x.type===y.type?out.indexOf(x)-out.indexOf(y):x.type==='hls'?-1:1))
}
export function visible(items,minKB){
  return items.filter(x=>x.type!=='dash'&&(x.type==='hls'||!x.size||x.size>=minKB*1024))
}
export function cleanName(name,extension){
  const ext=extensions.has(extension)?extension:'mp4'
  const base=String(name||'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]+/g,' ')
    .trim().replace(/^\.+|\.+$/g,'').replace(new RegExp('\\.'+ext+'$','i'),'').trim()
  return (Array.from(base).slice(0,58).join('').trim()||'视频')+'.'+ext
}
export function bytes(n){
  if(!Number.isFinite(n)||n<=0)return '0 B'
  const i=Math.min(4,Math.floor(Math.log(n)/Math.log(1024)))
  return Number((n/1024**i).toFixed(i===0?0:1))+' '+['B','KB','MB','GB','TB'][i]
}
export function seconds(n){
  const s=Math.max(0,Math.floor(n||0)),h=Math.floor(s/3600)
  const pad=x=>String(x).padStart(2,'0')
  return (h?h+':':'')+pad(Math.floor(s/60)%60)+':'+pad(s%60)
}
