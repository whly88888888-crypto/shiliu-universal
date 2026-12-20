import {sessionFetch} from './session-fetch.js'
import {ruleFor} from './source.js'

// The offscreen document has one Chrome request context. Matching requests
// can be issued together, without a limit. A different header policy only
// waits for response headers, never for the body, file write, pause or mux.
export function requestPool(apply,send=fetch){
  let tail
  return job=>{
    const request=sessionFetch(job,send)
    const rule=ruleFor(job,job.source,1,'shared')
    const key=rule?JSON.stringify([rule.condition.urlFilter,rule.action.requestHeaders]):''
    return async (url,init={})=>{
      init.signal?.throwIfAborted()
      if(!tail||tail.key!==key){
        const previous=tail?.finished
        let release
        const finished=new Promise(resolve=>{release=resolve})
        const ready=Promise.resolve(previous).then(()=>apply(job))
        tail={key,ready,finished,release,count:0}
      }
      const group=tail
      group.count++
      try{
        await group.ready
        init.signal?.throwIfAborted()
        return await request(url,init)
      }finally{
        if(!--group.count){
          if(tail===group)tail=undefined
          group.release()
        }
      }
    }
  }
}
