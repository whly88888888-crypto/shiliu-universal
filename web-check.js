import {verifyPrefix} from './media-proof.js'
import {validateMp4} from './mp4-inspect.js'
import {Input,BlobSource,MP4,WEBM,MATROSKA,QTFF,MPEG_TS} from './vendor/mediabunny.mjs'

// Verify the assembled file, including legitimately silent clips. Formats
// outside this demuxer's set retain the existing direct-file checks.
export async function checkVideo(blob,expected){
  if(expected.proof?.hash)await verifyPrefix(blob,expected.proof)
  else if(expected.proof)await validateMp4(blob,expected.proof)
  const start=new Uint8Array(await blob.slice(0,48).arrayBuffer())
  const brand=String.fromCharCode(...start.slice(4,8))
  if(!['ftyp','moov','mdat','wide','free'].includes(brand)&&!(start[0]===26&&start[1]===69))return
  const input=new Input({source:new BlobSource(blob),formats:[MP4,WEBM,MATROSKA,QTFF,MPEG_TS]})
  try{
    const v=await input.getPrimaryVideoTrack()
    if(!v)throw Error('收到的文件没有完整画面。')
    const [h,display,seconds]=await Promise.all([v.getCodedHeight(),v.getDisplayHeight(),v.computeDuration()])
    if(expected.height&&expected.height!==h&&Math.abs(expected.height-display)>1)
      throw Error('文件分辨率与所选画质不符，请重新解析。')
    if(!(seconds>0)||expected.duration&&Math.abs(seconds-expected.duration)>Math.max(1.5,expected.duration*.002))
      throw Error('文件时长与播放器不符，已停止保存。')
  }finally{input.dispose()}
}
