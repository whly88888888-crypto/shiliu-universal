import {inspectMp4} from './mp4-inspect.js'
import {canonical,mp4Proof,readPrefix,hashValue} from './media-proof.js'

// The job owns only its player's previously inspected routes. Refreshing a
// signed link never changes the requested quality, object, or write target.
export function fileRecovery(job,control){
  const proof=job.expected?.proof
  if(!proof||job.type!=='direct'||job.audioUrl)return
  const routes=[...new Set([job.url,...(job.mirrors||[])])]
  let tried=false
  return async(previous,reason)=>{
    const denied=/HTTP (401|403)/.test(reason.message)
    const fingerprint=await hashValue(proof)
    for(;;){
      await control.wait()
      const candidates=[...routes.filter(u=>u!==previous),previous]
      for(const url of candidates){
        if(new URL(url).origin!==new URL(previous).origin)continue
        control.signal.throwIfAborted()
        const report={}
        let next
        try{
          if(proof.hash)next=await readPrefix(url,control.signal,control.fetch)
          else{
            const head=await inspectMp4(url,control.signal,control.fetch,true,report,true)
            if(head)next=mp4Proof(head)
          }
        }catch{control.signal.throwIfAborted()}
        if(!next)continue
        if(await hashValue(next)!==fingerprint){
          if(url===previous)throw Error('恢复时媒体指纹已变化，已停止写入。')
          continue
        }
        return url
      }
      if(!denied||tried)throw reason
      // A new login must be observed on the next Chrome request. A rejected
      // request alone cannot tell us whether the login or the link expired.
      tried=true
      await control.recover(Error('访问被拒绝。请检查网站权限或链接，再点继续。'))
    }
  }
}
export function sameRenewal(job,plan,fresh){
  if(!fresh||!plan||fresh.url!==job.url||fresh.height!==job.quality||fresh.transport!==plan.transport)return false
  if(job.transport==='dash')return !!job.choiceKey&&fresh.choiceKey===job.choiceKey&&fresh.choiceKey===plan.choiceKey&&
    fresh.cid===plan.cid&&fresh.episodeId===plan.episodeId&&Math.abs(fresh.duration-plan.duration)<=1.5
  return job.transport==='media'&&!!job.mediaKey&&fresh.mediaKey===job.mediaKey&&
    !!plan.trackProofs&&canonical(plan.trackProofs)===canonical(fresh.trackProofs)
}
export function platformRecovery(job,plan,control,request){
  if(job.transport==='dash'?!job.choiceKey:job.transport!=='media'||!job.mediaKey||!plan?.trackProofs)return
  let pending
  return async(previous,index)=>{
    if(!pending)pending=request().then(fresh=>{
      if(!sameRenewal(job,plan,fresh))
        throw Error('作品或媒体指纹已变化，未切换地址。')
      return fresh
    })
    const fresh=await pending
    control.signal.throwIfAborted()
    const next=(index?fresh.audio:fresh.video)?.find(u=>u!==previous&&new URL(u).origin===new URL(previous).origin)
    if(next)return next
    throw Error('未取得可续传的同源地址，请重新解析。')
  }
}
