// RFC 8216, sections 4.3.2.4, 4.3.2.5 and 5.2. Only full-segment
// AES-128 with an ordinary identity resource provided by the playlist.
// No key extraction, credential handling, EME sessions or license requests.
export class Unsupported extends Error {}
const pending=new WeakMap()

export function keySpec(fields,base,resolve){
  if(!fields.METHOD)throw new Unsupported('播放列表的加密声明缺少 METHOD，请检查源文件。')
  if(fields.METHOD==='NONE')return null
  if(fields.KEYFORMAT && fields.KEYFORMAT!=='identity')
    throw new Unsupported('此视频使用 DRM 或不支持的受保护密钥格式，无法保存。')
  if(fields.METHOD!=='AES-128'){
    const method=fields.METHOD.startsWith('SAMPLE-AES')?'SAMPLE-AES':'未知类型'
    throw new Unsupported('暂不支持 '+method+' 加密，无法保存这条视频。')
  }
  if(!fields.URI)throw new Unsupported('AES-128 密钥声明缺少 URI，无法下载。')
  const url=resolve(fields.URI,base)
  if(new URL(base).protocol==='https:' && new URL(url).protocol!=='https:'){
    throw new Unsupported('密钥地址不是 HTTPS，已停止请求。')
  }
  let iv=null
  if(fields.IV!==undefined){
    if(!/^0x[0-9a-f]{1,32}$/i.test(fields.IV))throw new Unsupported('AES-128 的 IV 格式无效。')
    iv=fields.IV.slice(2).padStart(32,'0')
  }
  return {url,iv}
}

async function obtain(spec,signal,send) {
  const options={
    signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
    credentials:'omit',cache:'no-store',redirect:'manual',referrerPolicy:'no-referrer',
    headers:{Accept:'application/octet-stream, */*;q=0.5'}
  }
  let response
  try {response=await send(spec.url,options)}
  catch{signal.throwIfAborted();throw new Error('无法连接 AES-128 密钥服务器。')}
  const refuse=message=>{
    response.body?.cancel().catch(()=>{})
    throw new Unsupported(message)
  }
  if(response.type==='opaqueredirect'||(response.status>=300&&response.status<400))
    refuse('AES-128 密钥地址发生重定向，请重新打开原网页。')
  if(response.status===401||response.status===403)
    refuse('服务器未授权读取 AES-128 密钥（HTTP '+response.status+'）。请确认你有访问权限。')
  if(response.status!==200||!response.body){
    if(response.status>=500||response.status===429){
      response.body?.cancel().catch(()=>{})
      throw new Error('密钥服务暂时不可用（HTTP '+response.status+'）。')
    }
    refuse('无法读取 AES-128 密钥（HTTP '+response.status+'），请确认播放链接有效。')
  }
  if(/^\s*(?:text\/html|application\/(?:json|xml))/i.test(response.headers.get('Content-Type')||'')){
    refuse('AES-128 密钥请求返回网页或错误信息，无法保存。')
  }
  const reader=response.body.getReader()
  const data=new Uint8Array(16)
  let written=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(written+value.byteLength>16)throw new Unsupported('AES-128 密钥长度无效，应为 16 字节。')
      data.set(value,written)
      written+=value.byteLength
    }
    if(written!==16)throw new Unsupported('AES-128 密钥长度无效，应为 16 字节。')
    signal.throwIfAborted()
    return await crypto.subtle.importKey('raw',data,'AES-CBC',false,['decrypt'])
  }catch(err){
    signal.throwIfAborted()
    if(err instanceof Unsupported)throw err
    throw new Error('AES-128 密钥读取中断，请重试。')
  }finally{
    data.fill(0)
    reader.cancel().catch(()=>{})
    reader.releaseLock()
  }
}

export async function decodeSegment(blob,item,signal,send=fetch){
  const spec=item.key
  if(!spec)return blob
  signal.throwIfAborted()
  if(!blob.size||blob.size%16!==0)throw new Unsupported('AES-128 分片长度无效，可能已过期或下载不完整。')
  // A declaration belongs to exactly one parsed playlist. Concurrent segments
  // share one non-extractable CryptoKey. Rotations can even reuse a URL.
  let shared=pending.get(spec)
  if(!shared){
    shared=obtain(spec,signal,send).catch(err=>{pending.delete(spec);throw err})
    pending.set(spec,shared)
  }
  const key=await shared
  signal.throwIfAborted()
  const hex=spec.iv ?? item.sequence.toString(16).padStart(32,'0')
  const iv=Uint8Array.from(hex.match(/../g),n=>parseInt(n,16))
  try{
    const content=await crypto.subtle.decrypt({name:'AES-CBC',iv},key,await blob.arrayBuffer())
    signal.throwIfAborted()
    if(!content.byteLength)throw Error()
    return new Blob([content])
  }catch{
    signal.throwIfAborted()
    pending.delete(spec)
    throw new Unsupported('AES-128 分片解密失败，请检查密钥、IV 或视频源是否更新。')
  }
}
