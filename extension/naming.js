import {namedVideo} from './save-path.js'
import {cleanName} from './media.js'
function parts(name){
  const match=/^(.*)\.([a-z0-9]{2,5})$/i.exec(name||'')
  return match?[match[1],match[2].toLowerCase()]:[name||'视频','mp4']
}
function make(base,suffix,ext){
  const cleaned=cleanName(base,ext)
  const [safe,format]=parts(cleaned)
  const title=Array.from(safe).slice(0,Math.max(1,58-Array.from(suffix).length)).join('').trim()
  const out=cleanName(title+suffix,format)
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\./i.test(out)?'视频-'+out:out
}
export function finalName(filename,format){
  const base=parts(filename)[0]
  try{return namedVideo(base,format)}catch{return make(base,'',format)}
}
export function withSuffix(filename,suffix){
  const [base,ext]=parts(filename)
  return make(base,suffix,ext)
}
export function fileFor(item,tab,items,qualityIndex=0){
  const ext=item.type==='hls'?'mp4':item.format
  const raw=String(item.filename||'').replace(/\.(?:mp4|webm|flv|m4v|mov|avi|wmv|3gp|mkv|mpeg|ogv|m3u8?)$/i,'')
  const generic=/^(?:(?:index|playlist|master|clip|video|play|stream|main|file|chunklist|manifest|media|download|output|high|low|original)(?:[-_.]?\d{0,6}p?)?|\d+|[a-z0-9_-]{19,})$/i
  const meaningful=raw&&!generic.test(raw)&&!/[a-f0-9]{16,}|[?=&]/i.test(raw)&&!raw.includes('://')
  const base=(item.type!=='hls'&&meaningful?raw:null)||tab?.title?.trim()||(meaningful?raw:'网页视频')
  const index=items.findIndex(entry=>entry.url===item.url)
  const suffix=(items.length>1&&index>=0?'—'+String(index+1).padStart(2,'0'):'')+
    (qualityIndex>0?'—画质'+(qualityIndex+1):'')
  return make(base,suffix,ext)
}
