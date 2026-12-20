// Verify an HLS presentation without patching the site's player or intercepting
// its buffers. This runs only in the selector opened by a genuine player click.
import {inspectHlsFrame} from './hls.js'
import {mediaRoute,streamChoiceHash,variantDigest} from './media-proof.js'
import {sessionFetch} from './session-fetch.js'

const unresolved='已发现分片，但无法核对当前画面。请播放几秒再解析，或点「本页全部」预览。'
const ambiguous='多份分片都可能对应当前画面，请点「本页全部」预览确认。'
const validKey=value=>typeof value==='string'&&/^[0-9a-f-]{36}$/i.test(value)
const sameTime=(a,b)=>a>0&&b>0&&Math.abs(a-b)<=Math.max(.25,Math.min(1.5,a*.003))
const bounded=(n,max)=>Number.isInteger(n)&&n>0&&n<=max
const budget=16*1024*1024

// The color grid represents one transient frame. Reject low-information
// frames such as fades, single-color title cards, and decoding placeholders.
export function frameScore(a,b){
  const n=24*14*3
  if(a?.length!==n||b?.length!==n)return Infinity
  let error=0,outliers=0,variance=0,other=0
  const sums=[0,0,0],totals=[0,0,0]
  for(let i=0;i<n;i++){
    const x=a[i],y=b[i]
    if(!Number.isInteger(x)||x<0||x>255||!Number.isInteger(y)||y<0||y>255)return Infinity
    sums[i%3]+=x
    totals[i%3]+=y
    variance+=x*x
    other+=y*y
    const d=Math.abs(x-y)
    error+=d
    if(d>44)outliers++
  }
  const spread=(s,q)=>Math.sqrt(Math.max(0,q/n-s.reduce((t,v)=>t+3*(v/n)**2,0)))
  const contrast=Math.min(spread(sums,variance),spread(totals,other))
  if(contrast<6)return Infinity
  return (error+outliers*32)/n*Math.max(1,32/contrast)
}
function grid(canvas){
  const c=document.createElement('canvas')
  c.width=24;c.height=14
  const ctx=c.getContext('2d',{alpha:false,willReadFrequently:true})
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(canvas,0,0,24,14)
  return ctx.getImageData(0,0,24,14).data.filter((_,i)=>i%4!==3)
}
async function compare(blob,point,frame,signal){
  const {Input,BlobSource,MP4,MPEG_TS,CanvasSink}=await import('./vendor/mediabunny.mjs')
  signal.throwIfAborted()
  const input=new Input({formats:[MP4,MPEG_TS],source:new BlobSource(blob)})
  try{
    const track=await input.getPrimaryVideoTrack()
    if(!track||!await track.canDecode())return
    const [width,height,first,audio]=await Promise.all([track.getDisplayWidth(),track.getDisplayHeight(),
      track.getFirstTimestamp(),input.getPrimaryAudioTrack()])
    if(!bounded(width,16384)||!bounded(height,16384)||width*height>36e6||!Number.isFinite(first)||
       Math.abs(width/height/(frame.width/frame.height)-1)>.035)return
    // Browser presentation time and the first PTS in TS/fMP4 differ.
    // Inspect a narrow window around the clicked frame without seeking the page.
    const offsets=[-.14,-.08,-.04,0,.04,.08,.14]
    const moments=[...new Set(offsets.map(t=>first+Math.max(0,Math.min(point.length-.001,point.offset+t))))]
    const sink=new CanvasSink(track,{poolSize:1,width:192,height:112,fit:'fill'})
    let score=Infinity
    for await(const picture of sink.canvasesAtTimestamps(moments)){
      signal.throwIfAborted()
      if(!picture)continue
      score=Math.min(score,frameScore(frame.pixels,grid(picture.canvas)))
      if(score<1.4)break
    }
    if(score<=14)return {width,height,score,audio:!!audio}
  }finally{input.dispose()}
}
async function batches(items,limit,signal,visit){
  const result=[]
  let next=0
  async function drain(){
    while(next<items.length&&!signal.aborted){
      const i=next++
      result[i]=await visit(items[i])
    }
  }
  await Promise.all(Array.from({length:Math.min(limit,items.length)},drain))
  return result.filter(Boolean)
}
export async function matchHlsPlayer(tab,pin,sample,sources,signal,send,onReady){
  const talk=(action,extra={})=>chrome.tabs.sendMessage(tab.id,{action,key:pin.key,...extra},{documentId:pin.documentId})
  if(!globalThis.chrome?.tabs?.sendMessage||!pin?.documentId)throw Error(unresolved)
  const frame=await talk('mse-frame').catch(()=>null)
  if(frame?.file)return null
  if(frame?.loading)return {waiting:true}
  if(!frame||!validKey(frame.token)||!sameTime(frame.duration,sample.duration)||!Number.isFinite(frame.position)||
     frame.position<0||frame.position>frame.duration+.5||!bounded(frame.height,16384)||!bounded(frame.width,16384))throw Error(unresolved)
  if(!Number.isFinite(frameScore(frame.pixels,frame.pixels))){
    if(frame.moving)return {waiting:true}
    throw Error(unresolved)
  }
  const token=frame.token
  const lists=new Map(),samples=new Map(),failures=[]
  const reject=e=>{if(e?.message)failures.push(e.message);return null}
  const fetchList=(url,root=url)=>{
    // A playlist on a third-party origin cannot upgrade its child to a
    // credentialed request, including one pointing back to the top page.
    const key=new URL(root).origin+'|'+url
    if(!lists.has(key)){
      const current=sessionFetch({source:tab.url,url:root,privateTab:tab.incognito},(u,options)=>{
        const deadline=AbortSignal.timeout(options.headers?.Accept?.includes('mpegurl')?6000:14000)
        return send(u,{...options,signal:AbortSignal.any([options.signal,deadline])})
      })
      lists.set(key,inspectHlsFrame(url,signal,current).catch(reject))
    }
    return lists.get(key)
  }
  const roots=await batches(sources.slice(0,16),4,signal,async item=>{
    const source=await fetchList(item.url)
    return source&&{item,source}
  })
  const children=new Set()
  for(const {source} of roots)for(const row of source.variants||[]){
    children.add(mediaRoute(row.url))
    if(row.audioUrl)children.add(mediaRoute(row.audioUrl))
  }
  const groups=roots.filter(({item,source})=>source.variants||!children.has(mediaRoute(item.url)))
  const candidates=groups.flatMap(({source,item})=>(source.variants||[{url:item.url}]).slice(0,24)
    .map((variant,quality)=>({item,variant,quality})))
  const routes=new Set(sources.map(row=>mediaRoute(row.url)))
  // Check the dimensions that the player is actually rendering first.
  const priority=({variant:v})=>Number(!routes.has(mediaRoute(v.url)))+Number(!!v.height&&v.height!==frame.height)*2
  candidates.sort((a,b)=>priority(a)-priority(b))
  let remaining=32*1024*1024
  const probe=async row=>{
    const {item,variant}=row
    const list=await fetchList(variant.url,item.url)
    if(!list||list.variants||!sameTime(list.duration,frame.duration))return
    const point=list.at(frame.position)
    return {...row,list,point}
  }
  // Resolve contenders at the actual playback resolution first. A slow
  // unrelated UHD list cannot block a verified current rendition.
  const primary=candidates.filter(({variant:v})=>!v.height||v.height===frame.height)
  if(primary.length>32)throw Error(ambiguous)
  const rows=await batches(primary,4,signal,probe)
  const urls=rows.map(row=>row.point.url)
  const hits=await talk('mse-requests',{token,urls}).catch(()=>null)
  if(!Array.isArray(hits)||hits.length!==rows.length)throw Error(unresolved)
  rows.forEach((row,i)=>{row.played=hits[i]===true})
  rows.sort((a,b)=>Number(b.played)-Number(a.played)||priority(a)-priority(b))
  const attempt=async row=>{
    const {point,list,variant:v,item,quality}=row
    try{
      if(!samples.has(list)){
        let size=0
        const media=point.load(delta=>{
          remaining-=delta
          size+=delta
          if(remaining<0||size>budget)throw Error('超过分片核对上限。')
        })
        // The initial 16 KiB proof can progress alongside the sampled segment.
        samples.set(list,Promise.all([media,point.index&&row.played?list.proof():null]).then(async ([{blob,seal}])=>{
          const matching=await compare(blob,point,frame,signal)
          return matching?{...matching,...await seal()}:null
        }))
      }
      const result=await samples.get(list)
      if(!result||v.height&&Math.abs(v.height-result.height)>1)return
      const audio=v.audioUrl&&await fetchList(v.audioUrl,item.url)
      if(v.audioUrl&&(!audio||!sameTime(audio.duration,result.duration)))return
      const proofs=[result.proof]
      if(audio)proofs.push((await audio.proof()).proof)
      const size=Math.round(result.duration*(v.averageRate||v.rate||0)/8)
      const height=v.height||result.height
      return {item,played:row.played,score:result.score,
        choice:{url:item.url,kind:'hls',format:'mp4',declared:false,streamToken:token,quality,
          height,duration:result.duration,codec:'HLS',digest:await variantDigest(v),manifest:proofs,
          size:Number.isSafeInteger(size)&&size>0?size:0,soundState:audio||result.audio?'paired':'playlist',
          encrypted:result.encrypted}}
    }catch(error){return reject(error)}
  }
  // A timing entry alone never proves which player a prefetch belongs to.
  // If the browser timing buffer has evicted the segment, insist on the
  // exact observed rendition and a tighter match at the rendered size.
  if(rows.filter(row=>row.played).length>8||rows.length>8&&!rows[0].played)throw Error(ambiguous)
  const examined=rows.slice(0,8)
  const verified=await batches(examined,2,signal,attempt)
  const anchored=verified.filter(r=>r.choice.height===frame.height&&
    (r.played||r.score<=6&&examined.some(x=>x.item===r.item&&x.quality===r.choice.quality&&routes.has(mediaRoute(x.variant.url)))))
  if(!anchored.length){
    const detail=failures.find(m=>/DRM|SAMPLE-AES|受保护|HTTP (?:401|403|410|429)|非视频/.test(m))
    if(detail&&(!rows.length||rows.every(r=>r.played)))throw Error(detail)
    throw Error(unresolved)
  }
  const owners=[...new Set(anchored.map(r=>r.item))]
  if(owners.length!==1)throw Error(ambiguous)
  const owner=owners[0]
  const passed=verified.filter(r=>r.item===owner)
  const others=candidates.filter(r=>r.item===owner&&!examined.some(x=>x.item===owner&&x.quality===r.quality))
  let latest
  async function approve(){
    const choices=passed.map(r=>r.choice).sort((a,b)=>b.height-a.height||a.quality-b.quality)
    const unique=choices.filter((q,i)=>choices.findIndex(k=>k.height===q.height)===i)
    const hashes=await Promise.all(unique.map(streamChoiceHash))
    const ok=await talk('mse-seal',{token,hashes}).catch(()=>false)
    if(!ok)throw Error('选中的播放器已变化，请重新解析。')
    latest=unique
  }
  signal.throwIfAborted()
  await approve()
  const result=()=>{
    const offered=new Set(candidates.filter(row=>row.item===owner).map(row=>row.variant.height).filter(Boolean))
    for(const q of latest)offered.delete(q.height)
    return {choices:latest,missing:offered.size}
  }
  if(!others.length)return result()
  onReady?.(latest)
  // Seal the first result before exposing the download button. A late
  // rendition can add an option but never invalidate an already shown one.
  let updates=Promise.resolve()
  await batches(others,3,signal,async candidate=>{
    const row=await probe(candidate)
    const extra=row&&await attempt(row)
    if(!extra||signal.aborted)return
    updates=updates.then(async()=>{
      if(signal.aborted||passed.some(r=>r.choice.height===extra.choice.height))return
      passed.push(extra)
      await approve()
      onReady?.(latest)
    })
    return updates
  })
  return result()
}
