import {candidates,sourceTime,videoHeight} from './player-pin.js'
import {sessionFetch} from './session-fetch.js'
import {mp4Proof,readPrefix,matchesBlob,variantDigest,canonical} from './media-proof.js'
import {inspectSizeList,hlsProof} from './hls.js'
import {inspectMp4} from './mp4-inspect.js'
import {matchHlsPlayer} from './mse.js'

export function qualityTitle(q){
  if(q.label)return q.label
  return [q.height?q.height+'p':'原画',q.codec].filter(Boolean).join(' · ')
}
export {variantDigest}
const sameTime=(a,b)=>Math.abs(a-b)<=Math.max(.25,Math.min(1.5,a*.003))
async function hlsOptions(item,sample,signal,send){
  const info=await inspectSizeList(item.url,signal,send)
  const variants=info.variants.length?info.variants:[{url:item.url}]
  if(!info.variants.length&&info.live)throw Error('这是直播，请在本页资源中选择录制。')
  const reads=new Map(),choices=[]
  const probe=url=>{
    if(!reads.has(url))reads.set(url,hlsProof(url,signal,send))
    return reads.get(url)
  }
  let error
  for(let i=0;i<Math.min(24,variants.length)&&!signal.aborted;i+=4){
    const batch=await Promise.all(variants.slice(i,i+4).map(async(v,n)=>{
      try{
        const rows=await Promise.all([v.url,v.audioUrl].filter(Boolean).map(probe))
        const duration=sourceTime(rows[0].duration)
        if(!duration||sample.duration&&!sameTime(sample.duration,duration)||rows.some(r=>!sameTime(r.duration,duration)))return
        const height=videoHeight(v.height)||(variants.length===1?videoHeight(sample.height):0)
        const size=Math.round(duration*(v.averageRate||v.rate||0)/8)
        return {quality:i+n,height,duration,size,codec:'HLS',digest:await variantDigest(v),manifest:rows.map(r=>r.proof),
          soundState:v.audioUrl?'paired':'playlist',encrypted:rows.some(r=>r.encrypted),
          ...(!height&&variants.length>1?{label:v.label||'线路 '+(i+n+1)}:{})}
      }catch(e){error=e}
    }))
    choices.push(...batch.filter(Boolean))
  }
  if(!choices.length&&error)throw error
  return choices
}
async function optionsFor(item,sample,signal,send){
  if(item.type==='dash'){
    const {dashList,dashProof}=await import('./dash.js')
    const data=await dashList(item.url,signal,send)
    if(sample.duration&&!sameTime(sample.duration,data.duration))return []
    const options=[]
    const seen=new Map()
    for(let i=0;i<data.choices.length&&!signal.aborted;i+=3){
      const batch=await Promise.all(data.choices.slice(i,i+3).map(async choice=>{
        try{
          const selected=data.resolve(choice.quality)
          const manifest=await dashProof(selected,signal,send,seen)
          return {...choice,manifest,soundState:selected.tracks.length>1?'paired':'playlist'}
        }catch{}
      }))
      options.push(...batch.filter(Boolean))
    }
    return options
  }
  if(item.type==='hls')return hlsOptions(item,sample,signal,send)
  const mp4=['mp4','m4v','mov'].includes(item.format)
  let head,proof
  if(mp4){
    const result={}
    head=await inspectMp4(item.url,signal,send,true,result,true)
    if(!head)throw Error(result.reason||'未能核对视频文件头。')
    proof=mp4Proof(head)
  }else proof=await readPrefix(item.url,signal,send)
  if(head?.kind==='soun'||head?.kind==='vide'&&!head.silent||sample.duration&&head?.duration&&!sameTime(sample.duration,head.duration))return []
  if(!item.declared&&(!head?.duration||head.height!==sample.height||head.width!==sample.width))return []
  const height=videoHeight(head?.height)||item.height||(item.active?videoHeight(sample.height):0)
  if(item.height&&height&&item.height!==height&&!item.active)return []
  const duration=sourceTime(head?.duration)||sourceTime(sample.duration)
  const size=head?.size||proof.size||item.size||0
  return [{height,duration,quality:0,size,proof,soundState:head?.kind==='both'?'paired':head?.silent?'silent':'unknown',
    codec:head?.codec||String(item.format).toUpperCase()}]
}
// A <source> on the same element is a possible rendition, never a
// reason to ignore an explicit conflicting work ID or a different payload.
function conflicts(active,item){
  if(!active||!item.declared)return false
  const previous=new URL(active.url),next=new URL(item.url)
  for(const name of ['video_id','videoId','aweme_id','item_id','episode_id','ep_id','bvid','content_id']){
    const left=previous.searchParams.getAll(name),right=next.searchParams.getAll(name)
    if(new Set(left).size>1||new Set(right).size>1||left.length&&right.some(v=>v!==left[0]))return true
  }
  return false
}
export async function webChoices(tab,pin,sample,items,signal,send=fetch,onReady,withOrigin){
  if(sample.protected)throw Error('视频受保护，无法下载。')
  if(sample.stream)throw Error('这是实时媒体流，请使用录制模式并保留原页。')
  const sources=candidates(tab,pin,sample,items)
  if(!sources.length){
    if(!sample.duration&&!sample.links?.length)return {waiting:true}
    throw Error('没有找到这段视频的完整文件。请播放几秒后点「重新解析」。')
  }
  const implicitHls=sample.blob?sources.filter(row=>!row.declared&&row.type==='hls'):[]
  const timeout=AbortSignal.timeout(implicitHls.length?24000:10000)
  const limit=signal?AbortSignal.any([signal,timeout]):timeout
  const groups=[],errors=[]
  const playing=sources.find(row=>row.active&&row.declared)
  const ranked=sources.filter(row=>!conflicts(playing,row)).sort((a,b)=>Number(b.active)-Number(a.active)||Number(a.type==='direct')-Number(b.type==='direct'))
  const list=ranked.slice(0,16)
  const title=sample.title||[sample.documentTitle||tab.title||'网页视频',sample.multiple?'视频 '+sample.position:''].filter(Boolean).join(' · ')
  let early
  if(implicitHls.length){
    // Use the same scoped, observed origin hint as preview and download.
    // The port belongs to this selector and is released on every exit path.
    const scoped=new AbortController()
    const hint=implicitHls.find(item=>item.hints)
    try{
      if(hint&&withOrigin)await withOrigin(hint,AbortSignal.any([limit,scoped.signal]))
      limit.throwIfAborted()
      const found=await matchHlsPlayer(tab,pin,sample,implicitHls,limit,send,verified=>{
        if(!signal?.aborted)onReady?.({choices:verified,observed:true,duration:verified[0].duration,title})
      })
      signal?.throwIfAborted()
      if(found?.waiting)return found
      if(found?.choices?.length)return {...found,observed:true,duration:found.choices[0].duration,title}
    }catch(error){
      signal?.throwIfAborted()
      if(timeout.aborted)throw Error('分片核对超时，请重新解析或点「本页全部」预览。')
      throw error
    }finally{scoped.abort()}
  }

  for(let i=0;i<list.length&&!limit.aborted;i+=4){
    const batch=await Promise.all(list.slice(i,i+4).map(async item=>{
      try{
        if(!item.declared&&(item.type!=='direct'||!sample.blob))return []
        const request=sessionFetch({source:tab.url,url:item.url,privateTab:tab.incognito},send)
        const options=await optionsFor(item,sample,limit,request)
        if(!item.declared&&(!options.length||!await matchesBlob(tab,pin,options[0].proof)))return []
        const choices=options.map(q=>({...q,url:item.url,kind:item.type,format:item.format,declared:item.declared,active:item.active}))
        if(onReady&&item===playing&&item.type==='direct'&&list.length>1&&choices[0]?.proof){
          early=setTimeout(()=>{
            if(!limit.aborted)onReady({choices,observed:true,duration:choices[0].duration||sourceTime(sample.duration),title})
          },240)
        }
        return choices
      }catch(e){errors.push(e);return []}
    }))
    groups.push(...batch.filter(group=>group.length))
  }
  clearTimeout(early)
  signal?.throwIfAborted()
  if(!groups.length){
    if(errors.length)throw Error(/HTTP [45]\d\d|保护|DRM|直播|DASH|试|权限|分片|支持|预检/.test(errors[0].message)?errors[0].message:'无法读取这段视频的画质。请播放后重新解析。')
    throw Error('未能核对该播放器的画面和声音。请重新选择视频。')
  }
  // A blob fallback already matched the selected element's bytes. Deduplicate
  // verified mirrors only, never elevate a master from a resource timing hint.
  const rows=groups.flat()
  if(playing&&!rows.some(q=>q.active))
    throw Error('无法核对当前播放源，请播放后重新解析。')
  const activeHeights=new Set(rows.filter(q=>q.active).map(q=>q.height))
  const eligible=rows.filter(q=>q.active||!activeHeights.has(q.height))
  const choices=[]
  for(const q of eligible.sort((a,b)=>b.height-a.height||Number(b.active)-Number(a.active))){
    const same=choices.find(r=>r.height===q.height&&r.codec===q.codec&&r.kind===q.kind)
    if(!same){choices.push(q);continue}
    if(same.url!==q.url&&!same.active&&canonical(same.proof||same.manifest)!==canonical(q.proof||q.manifest))
      throw Error('有多个同档视频，无法确定当前播放源。请先播放所选视频。')
  }
  if(!choices.length)throw Error('没有可保存的画质。')
  for(const q of choices){
    if(q.kind!=='direct'||!q.proof||!q.declared)continue
    const mirrors=rows.filter(other=>other.url!==q.url&&other.declared&&other.height===q.height&&
      new URL(q.url).origin===new URL(other.url).origin&&other.kind===q.kind&&canonical(other.proof)===canonical(q.proof)).map(x=>x.url).slice(0,3)
    if(mirrors.length)q.mirrors=mirrors
  }
  if(choices.length>1)choices.forEach((q,i)=>{if(!q.height&&!q.label)q.label='来源 '+(i+1)+' · '+q.codec})
  return {choices,observed:true,duration:choices[0].duration||sourceTime(sample.duration),title}
}
