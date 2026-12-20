import {sessionFetch} from './session-fetch.js'
import { inspectSizeList, mediaUrl } from './hls.js'

const valid=n=>Number.isSafeInteger(n)&&n>0?n:0
const rangeBytes=range=>range?valid(range.end-range.start+1):0
const deadline=(ms,signal)=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms)

// Read only headers, even if a server ignores Range and replies with a full 200.
// Never interpret the one byte in Content-Length of a 206 as the file size.
async function byteLength(url,signal,send){
  const options={credentials:'omit',referrerPolicy:'no-referrer',redirect:'manual',cache:'no-store'}
  for(const method of ['HEAD','GET']){
    if(signal.aborted)return 0
    const headers=method==='GET'?{Range:'bytes=0-0'}:{}
    let res
    try{
      res=await send(url,{...options,method,headers,signal:deadline(1600,signal)})
      if([405,501].includes(res.status))continue
      if(!res.ok)return 0
      const type=res.headers.get('content-type')||''
      if(/^(?:text\/|application\/(?:json|xml|xhtml|.*mpegurl)|image\/)/i.test(type))return 0
      if(!/^identity$/i.test(res.headers.get('content-encoding')||'identity'))return 0
      if(res.status===206){
        const total=/^bytes\s+0-0\/(\d+)$/i.exec(res.headers.get('content-range')||'')
        return valid(Number(total?.[1]))
      }
      const size=valid(Number(res.headers.get('content-length')))
      if(res.status===200&&size)return size
    }catch{return 0}
    finally{res?.body?.cancel().catch(()=>{})}
  }
  return 0
}

// Sample a bounded set of evenly spaced fragments. Weight bytes by duration
// so a short final segment does not artificially shrink the estimate.
async function trackBytes(segments,limit,signal,send){
  let known=rangeBytes(segments[0].initRange),unknownTime=0
  const unknown=[]
  for(const segment of segments){
    const n=rangeBytes(segment.range)
    if(n)known+=n
    else{
      unknownTime+=segment.duration
      unknown.push(segment)
    }
  }
  if(!unknown.length)return valid(known)
  const count=Math.min(limit,unknown.length)
  const probes=new Map()
  const samples=await Promise.all(Array.from({length:count},async(_,i)=>{
    const index=Math.floor((i+0.5)*unknown.length/count)
    const {url,duration}=unknown[index]
    if(!probes.has(url))probes.set(url,byteLength(url,signal,send))
    return {duration,bytes:await probes.get(url)}
  }))
  let bytes=0,time=0
  for(const sample of samples)if(sample.bytes){bytes+=sample.bytes;time+=sample.duration}
  return time?valid(Math.round(known+unknownTime*bytes/time)):0
}

// The master playlist's bandwidth describes the entire rendition, including
// its external audio. Use it only as a fallback, without adding audio twice.
async function hlsMetadata(url,result,qualityIndex,signal,send){
  const seen=new Set()
  let rate=0,audioUrl
  for(let depth=0;depth<5;depth++){
    if(seen.has(url))return
    seen.add(url)
    const info=await inspectSizeList(url,signal,send)
    if(info.variants.length){
      if(!depth){
        result.variants=info.variants.map(({label,height},index)=>({label,index,height:valid(height)}))
      }
      const selected=(!depth&&info.variants[qualityIndex])||info.variants[0]
      result.height=valid(selected.height)||result.height
      rate=valid(selected.averageRate)||valid(selected.rate)||rate
      audioUrl ||= selected.audioUrl
      url=selected.url
      continue
    }
    if(info.live){result.live=true;return}
    const duration=info.segments.reduce((sum,s)=>sum+s.duration,0)
    if(!Number.isFinite(duration)||duration<=0)return
    result.duration=duration
    const fallback=valid(Math.round(rate*duration/8))
    let tracks=[info]
    if(audioUrl&&audioUrl!==url){
      const audio=await inspectSizeList(audioUrl,signal,send).catch(()=>null)
      if(!audio||audio.variants.length){
        result.size=fallback
        return
      }
      if(audio.live){result.live=true;result.duration=0;return}
      tracks.push(audio)
    }
    const sizes=await Promise.all(tracks.map((t,i)=>trackBytes(t.segments,i===0?3:2,signal,send)))
    result.size=sizes.every(Boolean)?valid(sizes[0]+(sizes[1]||0)):fallback
    return
  }
}

export async function probeMedia(item,signal,qualityIndex=0,send=sessionFetch(item)){
  const result={size:0,estimated:false,live:false,duration:0,height:0}
  if(signal?.aborted)return result
  try{
    const url=mediaUrl(item.url,item.source)
    const budget=deadline(5500,signal)
    if(item.type==='direct')result.size=valid(item.size)||await byteLength(url,budget,send)
    else if(item.type==='hls'){
      await hlsMetadata(url,result,Number.isInteger(qualityIndex)?qualityIndex:0,budget,send)
      // MP4 remuxing changes byte counts even if all input ranges are known.
      result.estimated=!!result.size
    }
  }catch{ /* A missing size must never block a user-initiated download. */ }
  if(signal?.aborted){result.size=0;result.estimated=false}
  return result
}
