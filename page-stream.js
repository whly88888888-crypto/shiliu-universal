import {hashValue,readPrefix,verifyPrefix} from './media-proof.js'
import {liveTab,scriptTarget} from './player-pin.js'
import {platform} from './platform.js'

// Only accept ready-to-play HTTPS MP4s from the selected, unprotected player.
// Neither player scripts, authentication headers nor cookies leave the webpage.
export function mediaAddress(raw){
  if(typeof raw!=='string'||raw.length>16384)return false
  try{
    const u=new URL(raw)
    return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&/^[a-z0-9.-]+\.googlevideo\.com$/.test(u.hostname)&&
      u.pathname==='/videoplayback'&&!u.searchParams.has('range')&&!u.searchParams.has('drm')
  }catch{return false}
}
export async function pageStreams(tab){
  const page=platform(tab?.url)
  if(page?.name!=='YouTube')return null
  const id=new URL(page.url).searchParams.get('v')
  const [result]=await chrome.scripting.executeScript({
    target:scriptTarget(tab),world:'MAIN',args:[id],
    func:expected=>{
      const player=document.querySelector('#movie_player')
      const current=player?.getPlayerResponse?.()||window.ytInitialPlayerResponse
      const stream=current?.streamingData
      if(!player||player.classList.contains('ad-showing')||current?.videoDetails?.videoId!==expected||
        current.playabilityStatus?.status!=='OK'||current.videoDetails.isLiveContent||!stream)return null
      if(player.querySelector('video')?.mediaKeys||stream.licenseInfos?.length)return {protected:true}
      function clear(list){
        return (list||[]).filter(f=>f.url&&!f.drmFamilies&&!f.signatureCipher&&!f.cipher&&
          /^(video|audio)\/mp4\b/.test(f.mimeType)).slice(0,48)
          .map(f=>({url:f.url,height:Number(f.height||0),size:Number(f.contentLength||0),mime:f.mimeType.slice(0,120)}))
      }
      return {duration:Number(current.videoDetails.lengthSeconds),combined:clear(stream.formats),separate:clear(stream.adaptiveFormats)}
    }
  })
  const data=result?.result
  if(!data||data.protected)return data
  const rows=new Map()
  const add=(v,a)=>{
    if(!mediaAddress(v.url)||!v.mime.startsWith('video/mp4')||!Number.isInteger(v.height)||v.height<1||v.height>16384)return
    const size=v.size&&(!a||a.size)?v.size+(a?.size||0):0
    rows.set(v.height,{height:v.height,size,url:v.url,audio:a?.url})
  }
  const a=data.separate?.find(f=>mediaAddress(f.url)&&f.mime.startsWith('audio/mp4')&&f.mime.includes('mp4a'))
  if(a)for(const v of data.separate)if(v.mime.includes('avc1'))add(v,a)
  for(const v of data.combined)if(v.mime.includes('mp4a'))add(v)
  return {duration:data.duration,options:[...rows.values()].sort((a,b)=>b.height-a.height)}
}

export async function accessStream(tab,signal){
  const result=await pageStreams(tab)
  if(result?.protected)throw Error('视频受保护。')
  if(!result?.options?.length)return
  const checked=new Map()
  const available=await Promise.all(result.options.slice(0,10).map(async q=>{
    try{
      const {choiceKey}=await pageProof(platform(tab.url).url,q,signal,checked)
      return {height:q.height,size:q.size,choiceKey}
    }catch{}
  }))
  const options=available.filter(Boolean)
  if(options.length)return {options,title:tab.title.replace(/ - YouTube$/,''),duration:result.duration,browser:true}
}

async function pageProof(url,q,signal,checked=new Map()){
  const proofs=await Promise.all([q.url,q.audio].filter(Boolean).map(link=>{
    if(!mediaAddress(link))throw Error('播放地址发生变化。')
    if(!checked.has(link))checked.set(link,readPrefix(link,signal,fetch))
    return checked.get(link)
  }))
  return {proofs,choiceKey:await hashValue([url,q.height,proofs])}
}
// This compatibility route also completes its last page read before the
// acknowledgement. The user may then close the player as well as the panel.
export async function makePagePlan(input){
  const tab=await liveTab(input)
  if(!input.browser||!tab||!!tab.incognito!==!!input.privateTab||platform(tab.url)?.url!==input.url)
    throw Error('当前播放器已切换，无法恢复传输。')
  const data=await pageStreams(tab)
  const streams=data?.options?.find(q=>q.height===input.quality)
  if(!streams||data.protected)throw Error('没有核对到完整音画。')
  const proof=await pageProof(input.url,streams,AbortSignal.timeout(6500))
  if(proof.choiceKey!==input.choiceKey)throw Error('网页音画指纹已变化，请重新选择。')
  return {...streams,...proof,duration:data.duration,browser:true}
}

export async function downloadPage(job,control,streams){
  const {url,audio,duration}=streams
  const blobs=[]
  let bytes=0
  for(const address of [url,audio].filter(Boolean)){
    if(!mediaAddress(address))throw Error('播放器地址已变化。')
    const res=await control.fetch(address,{signal:control.signal,referrerPolicy:'no-referrer',credentials:'omit',cache:'no-store',redirect:'error'})
    if(res.status!==200||!/^(video|audio)\/mp4/i.test(res.headers.get('content-type')||'')){
      await res.body?.cancel()
      throw Error('播放器未提供完整文件，请使用播放缓冲。')
    }
    const parts=[],reader=res.body.getReader(),expected=Number(res.headers.get('content-length'))
    let n=0
    for(;;){
      await control.wait()
      const {value,done}=await reader.read()
      if(done)break
      n+=value.length
      bytes+=value.length
      parts.push(new Blob([value]))
      control.progress({bytes,total:job.total,message:blobs.length?'正在下载声音':'正在下载网页视频',canFinish:false})
    }
    if(!n||expected&&expected!==n)throw Error('播放器文件不完整，请重试。')
    const blob=new Blob(parts)
    if(streams.proofs)await verifyPrefix(blob,streams.proofs[blobs.length])
    blobs.push(blob)
  }
  if(!blobs.length)throw Error('请重新打开视频页面。')
  const {remux}=await import('./remux.js')
  const output=await remux(blobs,ratio=>{
    control.signal.throwIfAborted()
    control.progress({bytes,ratio,message:'正在合并音视频'})
  })
  await verifyMovie(output,duration)
  return output
}

export async function verifyMovie(blob,duration,expectedHeight,encodedWidth){
  const {Input,BlobSource,MP4}=await import('./vendor/mediabunny.mjs')
  const input=new Input({formats:[MP4],source:new BlobSource(blob)})
  try{
    const tracks=await Promise.all([input.getPrimaryVideoTrack(),input.getPrimaryAudioTrack()])
    if(tracks.some(t=>!t))throw Error('缺少画面或声音，请从头播放后重试。')
    if(expectedHeight){
      // DASH representation dimensions are coded pixels. A non-square
      // sample aspect ratio can change the display size by one or more pixels.
      const [height,width,startV,startA]=await Promise.all([
        encodedWidth?tracks[0].getCodedHeight():tracks[0].getDisplayHeight(),
        encodedWidth?tracks[0].getCodedWidth():undefined,...tracks.map(t=>t.getFirstTimestamp())])
      if(height!==expectedHeight||encodedWidth&&width!==encodedWidth){
        const actual=encodedWidth?width+'×'+height:height+'p'
        throw Error('实际分辨率 '+actual+' 与所选画质不符，请重新解析。')
      }
      if(![startV,startA].every(n=>Number.isFinite(n)&&Math.abs(n)<.5))throw Error('没有取得片头，请重新打开视频。')
    }
    const lengths=await Promise.all(tracks.map(t=>t.computeDuration()))
    if(lengths.some(n=>!(n>0)||duration&&Math.abs(n-duration)>(expectedHeight?1.5:Math.max(2,duration*.01))))
      throw Error('播放流不完整，请从头播放并保持画质不变。')
  }finally{input.dispose()}
}
