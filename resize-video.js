import {Conversion,Input,Output,MP4,BlobSource,Mp4OutputFormat,StreamTarget} from './vendor/mediabunny.mjs'
import {verifyMovie} from './page-stream.js'
import {localHeights,outputSize} from './quality-options.js'

// Resize only after the selected source has passed its original audio and
// video checks. No file is committed until both output tracks verify.
export async function resizeVideo(blob,job,plan,control){
  const edge=job.outputHeight
  if(!localHeights.includes(edge)||edge>=job.quality||job.transport!=='media')
    throw Error('所选输出尺寸无效。')
  await control.wait()
  const input=new Input({source:new BlobSource(blob),formats:[MP4]})
  let conversion
  const cancel=()=>conversion?.cancel().catch(()=>{})
  try{
    const video=await input.getPrimaryVideoTrack()
    if(!video||!await video.canDecode())throw Error('浏览器无法转换这个编码，请选网页原片。')
    const w=await video.getDisplayWidth(),h=await video.getDisplayHeight()
    if(edge>=Math.min(w,h))throw Error('所选输出尺寸无效。')
    const {width,height}=outputSize(w,h,edge)
    const rate=Math.max(180000,Math.round(Math.min(width*height*3.3,blob.size*8/plan.duration*.75)))
    const parts=[]
    let size=0
    const target=new StreamTarget(new WritableStream({
      write({data,position}){
        control.signal.throwIfAborted()
        if(position===size)parts.push(new Blob([data]))
        else{
          if(position>size)throw Error('转码输出不连续。')
          const prior=new Blob(parts)
          parts.length=0
          parts.push(prior.slice(0,position),new Blob([data]),prior.slice(position+data.length))
        }
        size=Math.max(size,position+data.length)
      }
    }),{chunked:true,chunkSize:2*1024*1024})
    const output=new Output({format:new Mp4OutputFormat({fastStart:false}),target})
    conversion=await Conversion.init({input,output,video:{width,height,fit:'contain',codec:'avc',bitrate:rate},audio:{codec:'aac'}})
    if(!conversion.isValid||conversion.discardedTracks.length)
      throw Error('当前浏览器无法完成转码，请选网页原片。')
    const progress=ratio=>control.progress({ratio:Math.min(.99,ratio||0),message:'正在转码为 '+edge+'p',canFinish:false})
    progress(0)
    conversion.onProgress=progress
    control.signal.addEventListener('abort',cancel,{once:true})
    control.signal.throwIfAborted()
    await conversion.execute()
    await control.wait()
    const result=new Blob(parts,{type:'video/mp4'})
    await verifyMovie(result,plan.duration,height,width)
    control.signal.throwIfAborted()
    return result
  }finally{
    control.signal.removeEventListener('abort',cancel)
    input.dispose()
  }
}
