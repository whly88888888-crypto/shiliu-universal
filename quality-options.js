// Douyin labels portrait renditions by short edge. Keep the actual encoded
// height for selecting the verified download, independent of the UI label.
export const localHeights=[720,480,360]
export const shortEdge=q=>q.width?Math.min(q.width,q.height):q.height
export function outputSize(w,h,edge){
  const even=n=>Math.max(2,Math.round(n/2)*2)
  return w<h?{width:edge,height:even(h*edge/w)}:{width:even(w*edge/h),height:edge}
}
const codecs={'H.264':'avc1.42E01F',HEVC:'hvc1.1.6.L120.B0',AV1:'av01.0.08M.08'}
const supported=new Map()
export async function checkConversion(q){
  if(q.transport!=='media'||!q.mediaKey||!codecs[q.codec]||!globalThis.VideoEncoder||!globalThis.VideoDecoder)return false
  const key=[q.codec,q.width,q.height].join('/')
  if(!supported.has(key))supported.set(key,(async()=>{
    const edge=localHeights.find(h=>h<shortEdge(q))
    if(!edge)return false
    const size=outputSize(q.width||q.height*16/9,q.height,edge)
    const [dec,enc]=await Promise.all([
      VideoDecoder.isConfigSupported({codec:codecs[q.codec]}),
      VideoEncoder.isConfigSupported({codec:'avc1.42001f',...size,bitrate:1500000,framerate:30})])
    return dec.supported&&enc.supported
  })().catch(()=>false))
  return supported.get(key)
}
export function outputChoices(sources,canConvert){
  if(!canConvert)return sources
  const list=[...sources]
  for(const height of localHeights){
    if(sources.some(q=>shortEdge(q)===height))continue
    const source=sources.filter(q=>q.transport==='media'&&shortEdge(q)>height&&q.mediaKey&&
      q.canConvert!==false&&codecs[q.codec]).sort((a,b)=>shortEdge(a)-shortEdge(b))[0]
    if(source)list.push({...source,height,width:undefined,sourceHeight:source.height,sourceLabel:shortEdge(source),label:height+'p · 本机转码'})
  }
  return list
}
