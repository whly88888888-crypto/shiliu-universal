import {inspectSizeList,downloadHls,hlsProof} from './hls.js'
import {Unsupported} from './segments.js'

// Only CDN requests already associated with this platform can be collected.
// Apply the same policy to master playlists, media lists, maps and segments.
const domains=new Map([
  ['Vimeo',/^(?:[a-z0-9-]+\.)+(?:vimeocdn\.com|vimeo\.com)$|^vod-[a-z0-9-]+\.akamaized\.net$/],
  ['X',/^video\.twimg\.com$/],
  ['Instagram',/^(?:[a-z0-9-]+\.)+(?:cdninstagram\.com|fbcdn\.net)$/],
  ['小红书',/^(?:[a-z0-9-]+\.)+xhscdn\.com$/],
  ['TikTok',/^(?:[a-z0-9-]+\.)+(?:tiktokcdn\.com|tiktokcdn-us\.com|tiktokv\.com)$/]
])
export function playlistAddress(name,value){
  if(typeof value!=='string'||value.length>16384)return false
  try{
    const u=new URL(value)
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&!!domains.get(name)?.test(u.hostname)
  }catch{return false}
}
function scoped(name,send){
  return (url,options)=>{
    if(!playlistAddress(name,url))throw new Unsupported('当前清单引用了其他站点，请重新选择。')
    return send(url,{...options,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
  }
}

export async function playlistOptions(page,m,items,signal,send=fetch){
  const duration=m?.player?.duration,name=page.name
  if(!duration||!Number.isFinite(duration)||duration<=0||duration>86400||m.protected||!domains.has(name))return []
  // A performance entry by itself is not linked to the selected player.
  const declared=[m.player.current,...(m.player.links||[])].filter(u=>playlistAddress(name,u))
  const urls=[...new Set(declared.filter(u=>/\.m3u8?(?:\?|$)/i.test(u)))].slice(0,10)
  if(!urls.length)return []
  const timeout=AbortSignal.timeout(5300)
  const stop=signal?AbortSignal.any([signal,timeout]):timeout
  const request=scoped(name,send)
  const pending=new Map()
  function read(u){
    if(!pending.has(u))pending.set(u,inspectSizeList(u,stop,request).catch(()=>null))
    return pending.get(u)
  }
  async function check(u){
    const info=await read(u)
    if(!info||info.live||!info.segments.length||info.variants.length)return false
    const length=info.segments.reduce((sum,s)=>sum+s.duration,0)
    return Math.abs(length-duration)<=Math.min(1.5,Math.max(.25,duration*.003))
  }
  const candidates=await Promise.all(urls.map(async u=>{
    const data=await read(u)
    const variants=data?.variants.filter(v=>v.height>0&&v.height<=16384&&Number.isInteger(v.height)&&
      playlistAddress(name,v.url)&&(!v.audioUrl||playlistAddress(name,v.audioUrl)))||[]
    if(!variants.length)return
    const top=variants[0]
    const ok=await Promise.all([top.url,top.audioUrl].filter(Boolean).map(check))
    if(!ok.every(Boolean))return
    return variants
  }))
  const found=[...new Map(candidates.filter(Boolean).map(vs=>[JSON.stringify(vs.map(v=>[v.url,v.audioUrl])),vs])).values()]
  if(found.length!==1)return []
  const options=new Map()
  for(const v of found[0]){
    if(options.has(v.height))continue
    const size=Math.round((v.averageRate||v.rate)*duration/8)
    options.set(v.height,{height:v.height,codec:'HLS',duration,transport:'playlist',
      size:Number.isSafeInteger(size)&&size>0?size:0,variant:{url:v.url,audioUrl:v.audioUrl,height:v.height}})
  }
  return [...options.values()]
}

export async function playlistProof(page,option,signal,send=fetch){
  const request=scoped(page.name,send)
  return Promise.all([option.variant.url,option.variant.audioUrl].filter(Boolean).map(async url=>{
    const {duration,proof}=await hlsProof(url,signal,request)
    if(Math.abs(duration-option.duration)>1.5)throw Error('播放清单已变化。')
    return proof
  }))
}
export async function transferPlaylist(page,plan,control,timings,start){
  const wrapped={
    signal:control.signal,wait:()=>control.wait(),recover:async e=>{throw e},
    fetch:scoped(page.name,control.fetch),get paused(){return control.paused},
    get concurrency(){return control.concurrency},vodDuration:plan.duration,manifest:plan.manifest,
    progress(p){
      if(p.live)throw Error('当前播放列表是直播，无法独立下载。')
      const merge=p.message?.includes('合并')
      if(merge)timings.downloadMs??=Math.round(performance.now()-start)
      control.progress({...p,canFinish:false,total:plan.size||0,ratio:p.ratio??p.segmentRatio??(p.count?p.segments/p.count:0),
        message:merge?p.message:'正在高速下载'})
    }
  }
  return downloadHls(plan.variant,wrapped)
}
