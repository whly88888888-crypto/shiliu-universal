import {inspectMp4} from './mp4-inspect.js'
export {inspectMp4,validateMp4 as validateRedFile} from './mp4-inspect.js'
import {playlistAddress} from './site-playlist.js'

// Some Xiaohongshu players use a MediaStream. Its duration is Infinity
// even for a short note. Confirm the UI clock against the MP4 movie header.
export function redAddress(url){
  if(!playlistAddress('小红书',url))return false
  const u=new URL(url)
  return /^(?:sns-video|video|sns-vod|vod)(?:-[a-z0-9-]+)?\.xhscdn\.com$/i.test(u.hostname)&&
    !/\.(?:jpe?g|webp|png|gif|m3u8?|ts|mpd)$/i.test(u.pathname)
}

export async function inspectRedFile(url,signal,send=fetch){
  if(!redAddress(url))return
  return inspectMp4(url,signal,send,true)
}
function declared(m){
  if(!Array.isArray(m?.renditions))return []
  return m.renditions.filter(d=>d&&[d.width,d.height].every(v=>Number.isInteger(v)&&v>0&&v<=16384)&&
    Number.isFinite(d.duration)&&d.duration>0&&Math.abs(d.duration-m.player.duration)<=(m.player.rounded?1.01:.35)&&
    Array.isArray(d.urls)&&d.urls.some(redAddress)).slice(0,12)
}
function listed(m,asset){
  return declared(m).some(d=>d.width===asset.width&&d.height===asset.height&&d.urls.includes(asset.url)&&
    (!d.size||d.size===asset.size)&&Math.abs(d.duration-asset.duration)<.4)
}
export function fitsRedPlayer(m,asset){
  const p=m?.player
  if(!p||m.protected||!asset||!Number.isFinite(p.duration)||p.duration<=0||
    Math.abs(p.duration-asset.duration)>(p.rounded?1.01:.35))return false
  if(asset.declared)return listed(m,asset)&&(!asset.sound||listed(m,asset.sound))
  return p.width===asset.width&&p.height===asset.height&&(!redAddress(p.current)||p.current===asset.url)
}

export async function redOptions(page,m,items,signal,send=fetch){
  if(page.name!=='小红书'||!m?.player||m.protected||!m.noteId||
     page.url!=='https://www.xiaohongshu.com/explore/'+m.noteId)return []
  // Prefer actual renditions bound to this note. Validate both the header
  // and the length, rather than relying on a codec or an advertised label.
  const files=declared(m).sort((a,b)=>b.height-a.height)
  const cache=new Map()
  const probe=url=>{
    if(!cache.has(url))cache.set(url,inspectRedFile(url,signal,send))
    return cache.get(url)
  }
  const variants=[]
  for(let i=0;i<files.length;i+=3){
    signal?.throwIfAborted()
    const group=await Promise.all(files.slice(i,i+3).map(async d=>{
      for(const url of new Set(d.urls.filter(redAddress).slice(0,3))){
        const file=await probe(url)
        if(!file||!['both','vide'].includes(file.kind))continue
        const asset={...file,duration:file.duration||d.duration,declared:true}
        if(fitsRedPlayer(m,asset))return asset
      }
    }))
    variants.push(...group.filter(Boolean))
  }
  const result=new Map()
  for(const file of variants.sort((a,b)=>b.height-a.height||Number(b.kind==='both')-Number(a.kind==='both'))){
    if(result.has(file.height))continue
    const {url,...track}=file
    // A separate audio request elsewhere in this tab need not belong to
    // this video. Use the AAC track from the same note's verified full MP4.
    const sound=file.kind==='vide'?variants.filter(t=>t.kind==='both'&&Math.abs(t.duration-file.duration)<.35)
      .sort((a,b)=>a.size-b.size)[0]:undefined
    if(file.kind==='vide'&&!sound)continue
    result.set(file.height,{...track,noteId:m.noteId,title:m.title,video:[url],
      audio:sound?[sound.url]:[],sound,transport:'file'})
  }
  if(result.size)return [...result.values()]
  // If the current note explicitly names files, do not silently substitute
  // an unrelated cached request of the same duration from another note.
  if(files.length||m.renditions?.length)return []
  // Timing entries can be adjacent notes, even when only one is readable.
  const urls=[m.player.current].filter(redAddress)
  const matches=[]
  for(let i=0;i<urls.length;i+=3){
    signal?.throwIfAborted()
    const group=await Promise.all(urls.slice(i,i+3).map(probe))
    matches.push(...group.filter(t=>t?.kind==='both'&&fitsRedPlayer(m,t)))
  }
  if(new Set(matches.map(t=>t.fingerprint)).size!==1)return []
  const {url,...file}=matches[0]
  return [{...file,noteId:m.noteId,title:m.title,video:[url],audio:[],transport:'file'}]
}

// Execute in the page only to retrieve the playback descriptors for *this*
// public note ID. Do not return the note object, user, cookies or headers.
export function noteMedia(id){
  const url=new URL(location.href)
  if(!/^[a-f0-9]{24}$/.test(id)||!url.pathname.match(/^\/(?:explore|discovery\/item|search_result)\/([a-f0-9]{24})\/?$/)||
     url.pathname.split('/').filter(Boolean).at(-1)!==id)return
  const data=window.__INITIAL_STATE__?.note?.noteDetailMap
  const note=(data?.[id]||data?.value?.[id]||data?._value?.[id])?.note
  if(note?.noteId!==id)return
  const media=note.video?.media
  if(!media)return
  const drm=media.video?.drmType
  if(drm!=null&&!['0','none','false',''].includes(String(drm).toLowerCase()))return {protected:true}
  const stream=Object.values(media.stream||{}).slice(0,16).flat().filter(Boolean)
  const clean=stream.filter(t=>!t.drm&&(t.drmType==null||['0','none','false',''].includes(String(t.drmType).toLowerCase())))
  if(stream.length&&!clean.length)return {protected:true}
  const rows=clean.filter(t=>['mp4','fmp4'].includes(t.format)&&t.width>0&&t.height>0).slice(0,18)
  const address=raw=>{
    if(typeof raw!=='string'||raw.length>16384||!/^(?:https?:)?\/\//i.test(raw))return ''
    try{
      const u=new URL(raw,location.href)
      if(u.username||u.password||u.port||u.hash||!/^[a-z0-9-]+\.xhscdn\.com$/i.test(u.hostname))return ''
      // Use the HTTPS equivalent of the supplied CDN URL, never plaintext.
      u.protocol='https:'
      return u.href
    }catch{return ''}
  }
  return {id,renditions:rows.map(t=>({
    width:t.width,height:t.height,duration:(t.videoDuration||t.duration)/1000,size:t.size,
    urls:[t.masterUrl,...(Array.isArray(t.backupUrls)?t.backupUrls.slice(0,12):[])].map(address).filter(Boolean).slice(0,3)
  }))}
}
