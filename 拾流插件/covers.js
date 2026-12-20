import {sessionFetch} from './session-fetch.js'
import {mediaUrl} from './hls.js'
import {scriptTarget} from './player-pin.js'
import {hashBytes,mp4Proof} from './media-proof.js'
import {readWindow} from './mp4-inspect.js'

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
export const safeThumbnail=value=>typeof value==='string'&&value.length<125000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value)
function resize(source,w,h,limit){
  if(!w||!h)return ''
  const canvas=document.createElement('canvas')
  const factor=Math.min(limit/w,limit/h,1)
  canvas.width=Math.max(1,Math.round(w*factor))
  canvas.height=Math.max(1,Math.round(h*factor))
  canvas.getContext('2d',{alpha:false}).drawImage(source,0,0,canvas.width,canvas.height)
  const value=canvas.toDataURL('image/jpeg',.82)
  return safeThumbnail(value)?value:''
}
async function posterThumbnail(blob,signal){
  if(signal.aborted)return ''
  const bitmap=await createImageBitmap(blob)
  try{
    // Never replace a usable video frame with a tracking pixel or spacer.
    if(signal.aborted||bitmap.width<=1||bitmap.height<=1)return ''
    return resize(bitmap,bitmap.width,bitmap.height,480)
  }finally{bitmap.close()}
}
async function posterImage(poster,source,privateTab,signal){
  if(!poster||signal.aborted)return ''
  // Inline raster posters are already in memory. Do not fetch data: URLs.
  if(/^data:/i.test(poster)){
    if(poster.length>=800000)return ''
    const header=/^data:(image\/(?:jpeg|png|webp|avif));base64,/i.exec(poster)
    if(!header)return ''
    const binary=atob(poster.slice(header[0].length))
    if(!binary.length)return ''
    const bytes=new Uint8Array(binary.length)
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)
    return posterThumbnail(new Blob([bytes],{type:header[1]}),signal)
  }
  const send=sessionFetch({source,url:poster,privateTab})
  const response=await send(mediaUrl(poster,source),{
    credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(2500)]),redirect:'error',cache:'no-store'})
  const reader=response.body?.getReader()
  const type=response.headers.get('content-type')||''
  if(!reader||!response.ok||!/^image\/(?:jpeg|png|webp|avif|gif)\b/i.test(type)){
    await reader?.cancel()
    return ''
  }
  const chunks=[]
  let size=0
  try{
    for(;;){
      const {value,done}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>4*1024*1024)return ''
      chunks.push(value)
    }
    return await posterThumbnail(new Blob(chunks,{type}),signal)
  }finally{await reader.cancel().catch(()=>{})}
}
// Executed only in the isolated world. Do not capture page content outside
// the chosen video. When a canvas is tainted, try the actual video poster.
export async function readCover(index,work){
  const all=[...document.querySelectorAll('video')]
  const visible=v=>{
    const b=v.getBoundingClientRect()
    return !v.mediaKeys&&Math.min(innerWidth,b.right)>Math.max(0,b.left)&&
      Math.min(innerHeight,b.bottom)>Math.max(0,b.top)&&getComputedStyle(v).visibility!=='hidden'
  }
  const candidates=all.filter(v=>visible(v)&&(!work||v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')===work))
  const v=Number.isInteger(index)&&index>=0?all[index]:candidates.length===1?candidates[0]:null
  if(!v||!candidates.includes(v))return
  const singleWork=/^(?:www\.|m\.)?(?:bilibili\.com|youtube\.com|xiaohongshu\.com|vimeo\.com)$/i.test(location.hostname)
  const link=v.poster||(!work&&singleWork&&candidates.length===1?document.querySelector('meta[property="og:image"]')?.content:'')||''
  const poster=link.length<16384&&/^https?:\/\//i.test(link)||link.length<800000&&/^data:image\//.test(link)?link:''
  const src=v.currentSrc||v.src
  const same=()=>v.isConnected&&visible(v)&&src===(v.currentSrc||v.src)&&
    (!work||v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')===work)
  function frameFor(video){
    if(video.readyState<2||!video.videoHeight||!video.videoWidth)return ''
    try{
      const c=document.createElement('canvas')
      const scale=Math.min(1,480/Math.max(video.videoWidth,video.videoHeight))
      c.width=Math.max(1,Math.round(scale*video.videoWidth))
      c.height=Math.max(1,Math.round(scale*video.videoHeight))
      const ctx=c.getContext('2d',{alpha:false,willReadFrequently:true})
      ctx.drawImage(video,0,0,c.width,c.height)
      const px=ctx.getImageData(0,0,c.width,c.height).data
      let light=0
      for(let i=0;i<px.length;i+=116)if(px[i]+px[i+1]+px[i+2]>84)light++
      if(light*116*100<px.length)return ''
      const data=c.toDataURL('image/jpeg',.82)
      return data.length<125000?data:''
    }catch{return ''}
  }
  let frame=frameFor(v)
  // Only seek a detached copy of a real Blob, never the user's player or
  // a MediaSource object. A failed range read leaves the live source alone.
  if(!poster&&!frame&&src.startsWith('blob:'+location.origin+'/')&&location.origin!=='null'){
    const copy=document.createElement('video')
    const end=performance.now()+1850
    const ready=(event,act)=>new Promise(resolve=>{
      const timer=setTimeout(()=>finish(false),Math.max(1,end-performance.now()))
      function finish(ok){
        clearTimeout(timer)
        copy[event]=copy.onerror=null
        resolve(ok)
      }
      copy[event]=()=>finish(true)
      copy.onerror=()=>finish(false)
      try{act()}catch{finish(false)}
    })
    try{
      const probe=await fetch(src,{headers:{Range:'bytes=0-7'},credentials:'omit',signal:AbortSignal.timeout(450)})
      await probe.body?.cancel()
      if(probe.status===206&&same()){
        copy.muted=true
        copy.preload='auto'
        if(await ready('onloadedmetadata',()=>{copy.src=src})&&Number.isFinite(copy.duration)&&copy.duration>0){
          for(const pos of [2.8,6]){
            if(!same()||performance.now()>=end||!await ready('onseeked',()=>{copy.currentTime=Math.min(pos,copy.duration*pos/24)}))break
            frame=frameFor(copy)
            if(frame)break
          }
        }
      }
    }catch{}finally{
      copy.removeAttribute('src')
      copy.load()
    }
  }
  if(same())return {poster,explicit:!!v.poster,frame,duration:Number.isFinite(v.duration)?v.duration:0}
}
// A source with preload=none can be fully identified without being played.
// Retrieve just the necessary ranges for a small preview after identity
// checks. No remote <video> is attached to the UI, and no seek is sent to
// the page. The 1 MiB cap also applies to sparse or oversized MP4 indexes.
async function fileFrame(tab,choice,signal){
  const proof=mp4Proof(choice.proof)
  const {size,ftypSize,offset,moovSize,fingerprint,sampleHash,sampleOffset}=proof
  const send=sessionFetch({source:tab.url,url:choice.url,privateTab:tab.incognito})
  const chunkSize=65536,blocks=new Map(),maxBlocks=16
  const stop=AbortSignal.any([signal,AbortSignal.timeout(7000)])
  async function read(start,end){
    stop.throwIfAborted()
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>size||end-start>maxBlocks*chunkSize)
      throw Error('缩略图范围无效。')
    const bytes=new Uint8Array(end-start)
    for(let from=start;from<end;){
      const base=from-from%chunkSize
      if(!blocks.has(base)){
        if(blocks.size>=maxBlocks)throw Error('缩略图已达到取样上限。')
        blocks.set(base,readWindow(choice.url,base,chunkSize,stop,size,send))
      }
      const segment=(await blocks.get(base))?.data
      if(!segment||segment.length<=from-base)throw Error('无法读取缩略图。')
      const until=Math.min(end,base+segment.length)
      bytes.set(segment.subarray(from-base,until-base),from-start)
      from=until
    }
    return bytes
  }
  const [head,index,sample]=await Promise.all([read(0,ftypSize),read(offset,offset+moovSize),
    sampleHash?read(sampleOffset,sampleOffset+4096):null])
  const prefix=new Uint8Array(ftypSize+moovSize)
  prefix.set(head)
  prefix.set(index,ftypSize)
  if(await hashBytes(prefix)!==fingerprint||sampleHash&&await hashBytes(sample)!==sampleHash)return ''
  const {Input,MP4,CustomSource,CanvasSink}=await import('./vendor/mediabunny.mjs')
  const source=new CustomSource({getSize:()=>size,read,prefetchProfile:'none',maxCacheSize:1048576})
  const input=new Input({formats:[MP4],source})
  try{
    const video=await input.getPrimaryVideoTrack()
    if(!video||!await video.canDecode()||stop.aborted)return ''
    const frame=await new CanvasSink(video,{width:400}).getCanvas(Math.min(.8,(choice.duration||6)*.12))
    if(!frame||stop.aborted)return ''
    return resize(frame.canvas,frame.canvas.width,frame.canvas.height,480)
  }finally{input.dispose()}
}
export async function showFileCover(tab,choice,signal){
  const image=document.getElementById('movieImage')
  await wait(320)
  if(signal.aborted||!image.hidden)return
  const data=await fileFrame(tab,choice,signal)
  if(signal.aborted||!image.hidden||!safeThumbnail(data))return
  image.src=data
  image.hidden=false
  document.getElementById('coverFallback').hidden=true
}
export async function showCover(tab,sample,signal){
  const image=document.getElementById('movieImage')
  const fallback=document.getElementById('coverFallback')
  const put=src=>{
    if(signal.aborted||!safeThumbnail(src))return false
    image.src=src
    image.hidden=false
    fallback.hidden=true
    return true
  }
  for(const delay of [0,300,1100]){
    if(delay)await wait(delay)
    if(signal.aborted)return
    const [row]=await chrome.scripting.executeScript({target:scriptTarget(tab),world:'ISOLATED',func:readCover,
      args:[sample?.index??null,sample?.work||'']}).catch(()=>[])
    const data=row?.result
    if(signal.aborted)return
    if(!data)break
    const shown=put(data.frame)
    if(data.poster&&(!shown||data.explicit)&&put(await posterImage(data.poster,tab.url,tab.incognito,signal).catch(()=>'')))return
    if(shown)return
  }
  if(!signal.aborted&&image.hidden)fallback.textContent='暂无封面'
}
// Recent history uses the file that actually passed verification, not a
// URL or poster from a page which may since have changed.
export async function movieThumbnail(blob){
  if(!(blob instanceof Blob)||!blob.size)return ''
  const video=document.createElement('video')
  const url=URL.createObjectURL(blob)
  try{
    video.muted=true
    video.preload='auto'
    const loaded=new Promise(resolve=>{
      video.onloadeddata=()=>resolve(true)
      video.onerror=()=>resolve(false)
    })
    video.src=url
    if(!await Promise.race([loaded,wait(1200)]))return ''
    if(Number.isFinite(video.duration)&&video.duration>.3){
      const moved=new Promise(resolve=>{video.onseeked=resolve})
      video.currentTime=Math.min(1,video.duration*.2)
      await Promise.race([moved,wait(380)])
    }
    return resize(video,video.videoWidth,video.videoHeight,176)
  }catch{return ''}
  finally{
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
