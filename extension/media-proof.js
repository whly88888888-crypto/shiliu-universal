// A proof contains only sizes, offsets and SHA-256 digests. Signed addresses,
// response headers and bytes never become part of a fingerprint record.
const validHash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const natural=n=>Number.isSafeInteger(n)&&n>=0
const changed='媒体指纹已变化，请重新选择当前作品。'
export async function hashBytes(data){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('')
}
// Session storage may return object fields in another order. Keys are
// canonicalised recursively, while the order of tracks and segments matters.
export function canonical(value){
  return JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v)
}
export const hashValue=value=>hashBytes(new TextEncoder().encode(canonical(value)))
export function mp4Proof(file){
  const {size,offset,moovSize,ftypSize,fingerprint,sampleOffset,sampleHash}=file||{}
  if(!natural(size)||!size||!natural(offset)||!natural(moovSize)||moovSize<8||moovSize>2097152||
    !natural(ftypSize)||ftypSize<8||ftypSize>4096||offset<ftypSize||offset+moovSize>size||
    !validHash(fingerprint)||sampleHash&&(!validHash(sampleHash)||!natural(sampleOffset)||sampleOffset+4096>size))
    throw Error(changed)
  return {size,offset,moovSize,ftypSize,fingerprint,...(sampleHash?{sampleOffset,sampleHash}:{})}
}
export function prefixProof(value){
  if(!validHash(value?.hash)||!natural(value.length)||!value.length||value.length>16384||
     !natural(value.size)||value.size&&value.size<value.length)throw Error(changed)
  return {hash:value.hash,length:value.length,size:value.size}
}
export function proofOf(value){
  if(value?.hash)return prefixProof(value)
  return mp4Proof(value)
}
export function manifestProof(data){
  if(!Array.isArray(data)||!data.length||data.length>2)throw Error(changed)
  return data.map(({digest,first,witness})=>{
    if(!validHash(digest))throw Error(changed)
    const entry={digest,...(first?{first:prefixProof(first)}:{})}
    if(witness!==undefined){
      if(!witness||!first||!natural(witness.index)||witness.index>=1000000||!validHash(witness.hash)||
        witness.initHash!==undefined&&!validHash(witness.initHash))throw Error(changed)
      const {index,hash,initHash}=witness
      entry.witness={index,hash,...(initHash?{initHash}:{})}
    }
    return entry
  })
}
// A rendition approved against the clicked player's frame belongs to one
// document and one temporary selection. No pixels enter job storage.
export function streamChoiceHash(q){
  return hashValue([q.url,q.kind,q.quality,q.height,q.duration,q.digest,manifestProof(q.manifest)])
}
export async function checkStreamBinding(tab,pin,q){
  if(!pin?.documentId||!pin.key||!q.streamToken||q.kind!=='hls')return false
  try{
    return await chrome.tabs.sendMessage(tab.id,{action:'mse-check',key:pin.key,
      token:q.streamToken,hash:await streamChoiceHash(q)},{documentId:pin.documentId})===true
  }catch{return false}
}
export async function readPrefix(url,signal,send,range,timeout=4500){
  const start=range?.start||0,end=Math.min(start+16383,range?.end??Infinity)
  const options={cache:'no-store',referrerPolicy:'no-referrer',credentials:'omit',redirect:'error',
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout)}
  let res=await send(url,{...options,headers:{Range:'bytes='+start+'-'+end}})
  // Some full segments reject a Range probe. Keep the same timeout, origin
  // and 16 KiB reader cap. Never reinterpret a manifest byte range.
  if(!range&&[405,416].includes(res.status)){
    await res.body?.cancel().catch(()=>{})
    res=await send(url,options)
  }
  const reader=res.body?.getReader()
  try{
    if(![200,206].includes(res.status)||!reader)throw Error('媒体预检失败（HTTP '+res.status+'）。')
    if(/^(?:text\/|image\/|application\/(?:json|xml|xhtml))/i.test(res.headers.get('content-type')||''))
      throw Error('媒体预检收到非视频响应。')
    const match=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range')||'')
    if(res.status===206&&(!match||+match[1]!==start||+match[2]>end||+match[2]!==Math.min(end,+match[3]-1))||
      res.status===200&&start)throw Error('预检分段不匹配。')
    const total=res.status===206?+match[3]:Number(res.headers.get('content-length'))||0
    const size=range?range.end-range.start+1:total
    const limit=Math.min(16384,size||16384)
    const data=new Uint8Array(limit)
    let n=0
    while(n<limit){
      const {value,done}=await reader.read()
      if(done)break
      const count=Math.min(value.length,limit-n)
      data.set(value.subarray(0,count),n)
      n+=count
    }
    if(!n||size&&n!==limit||/^\s*(?:<(!doctype|html|head|body)|\{\s*"|\[\s*["{]|#EXTM3U)/i.test(new TextDecoder().decode(data.subarray(0,40))))
      throw Error('媒体预检收到无效内容。')
    return prefixProof({size,length:n,hash:await hashBytes(data.subarray(0,n))})
  }finally{await reader?.cancel().catch(()=>{})}
}
export async function verifyPrefix(blob,expected){
  const p=prefixProof(expected)
  if(blob.size<p.length||p.size&&p.size!==blob.size||
    await hashBytes(await blob.slice(0,p.length).arrayBuffer())!==p.hash)throw Error(changed)
}
export async function matchesBlob(tab,pin,proof){
  if(!proof?.sampleHash||!globalThis.chrome?.tabs?.sendMessage)return false
  try{
    return await chrome.tabs.sendMessage(tab.id,{action:'match-blob',key:pin.key,proof:mp4Proof(proof)},
      {documentId:pin.documentId})===true
  }catch{return false}
}
// Signed query values can rotate. Keep all non-signature fields that may
// select another video, track, segment number or part of a multi-part work.
export function mediaRoute(value){
  const u=new URL(value)
  for(const key of [...u.searchParams.keys()]){
    if(/^(?:expires?|exp|sign(?:ature)?|sig|token|auth_key|deadline|wsTime|wsSecret|x-amz-[\w-]+|policy|key-pair-id|hdnts|hdnea)$/i.test(key))u.searchParams.delete(key)
  }
  u.hash=''
  return u.href
}
export const variantDigest=v=>hashValue([mediaRoute(v.url),v.audioUrl?mediaRoute(v.audioUrl):'',v.height||0])
export function segmentIdentity(segments){
  return hashValue(segments.map(item=>[mediaRoute(item.url),item.duration,item.range,
    item.map&&[mediaRoute(item.map.url),item.map.range],String(item.sequence),!!item.key,item.key?.iv]))
}

// Download-manager retries must retain the identity of items selected from
// the full resource list as well. Sample raw tracks, never remux timestamps.
export async function sampleDigest(blob){
  if(!natural(blob?.size)||!blob.size)throw Error(changed)
  const length=Math.min(blob.size,16384)
  const points=new Set([0,Math.floor((blob.size-length)/2),blob.size-length])
  const data=new Blob([String(blob.size)+'/',...[...points].map(start=>blob.slice(start,start+length))])
  return hashBytes(await data.arrayBuffer())
}
export function rememberDigest(current,slot,digest){
  if(!/^(?:head[01]|audio|video|variant|playlist[01]|sample[01])$/.test(slot)||!validHash(digest)||
     current?.[slot]&&current[slot]!==digest)throw Error('重试时媒体指纹已变化，已停止保存。')
  return {...current,[slot]:digest}
}
