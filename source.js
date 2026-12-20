import { pageAllowed } from './media.js'
import {episodeKey} from './platform.js'

// Only two booleans survive from the request's actual headers. Never copy an
// arbitrary header value, the page path, query, cookies or authentication data.
export function sourceHints({tabId,method,url,initiator,requestHeaders=[]}){
  if(!Number.isInteger(tabId)||tabId<0||method!=='GET'||!pageAllowed(url)||!pageAllowed(initiator))return null
  const origin=new URL(initiator).origin
  const sentOrigin=requestHeaders.some(h=>h.name.toLowerCase()==='origin'&&h.value===origin)
  const referer=requestHeaders.some(h=>h.name.toLowerCase()==='referer'&&pageAllowed(h.value)&&new URL(h.value).origin===origin)
  return referer||sentOrigin?{origin,referer,sentOrigin}:null
}

export function ruleFor(item,source,tabId,extensionId){
  if(item?.fast===true&&item.type==='platform'&&item.transport==='dash'&&
    source==='https://www.bilibili.com'&&(item.url?.startsWith(source+'/video/')||episodeKey(item.url).startsWith('ep'))&&
    Number.isInteger(tabId)&&tabId>0){
    return {id:tabId,priority:1,action:{type:'modifyHeaders',requestHeaders:[
      {header:'referer',operation:'set',value:source+'/'}]},
      condition:{tabIds:[tabId],initiatorDomains:[extensionId],resourceTypes:['xmlhttprequest','media'],
        requestDomains:['bilivideo.com','bilivideo.cn','upos-hz-mirrorakam.akamaized.net','upos-sz-mirrorakam.akamaized.net'],
        requestMethods:['get'],urlFilter:'|https://*.m4s'}}
  }
  const hints=item?.hints
  if(!hints||!pageAllowed(item.url)||!pageAllowed(source)||!Number.isInteger(tabId)||tabId<=0)return null
  const from=new URL(source)
  const to=new URL(item.url)
  if(from.origin!==hints.origin||from.protocol==='https:'&&to.protocol!=='https:')return null
  const headers=[]
  if(hints.referer)headers.push({header:'referer',operation:'set',value:from.origin+'/'})
  if(hints.sentOrigin)headers.push({header:'origin',operation:'set',value:from.origin})
  if(!headers.length)return null
  // Chrome's rule IDs are scoped to this extension. The tab ID is unique in
  // the browser session. A rule cannot apply to a user's own website requests.
  return {id:tabId,priority:1,action:{type:'modifyHeaders',requestHeaders:headers},
    condition:{tabIds:[tabId],initiatorDomains:[extensionId],resourceTypes:['xmlhttprequest','media'],
      requestMethods:['get'],urlFilter:'|'+to.origin+'/'}}
}

// Only called by a task tab. Serialise start and finish across quality changes.
let sequence=Promise.resolve()
export function beginSource(job){
  const setup=sequence.then(async()=>{
    if(!job.media?.hints||!chrome.declarativeNetRequest)return ()=>{}
    const tab=await chrome.tabs.getCurrent()
    const rule=ruleFor(job.media,job.source,tab?.id,chrome.runtime.id)
    if(!rule)return ()=>{}
    const dnr=chrome.declarativeNetRequest
    const removeRuleIds=[rule.id]
    await dnr.updateSessionRules({removeRuleIds,addRules:[rule]})
    const clean=()=>dnr.updateSessionRules({removeRuleIds}).catch(()=>{})
    window.addEventListener('pagehide',clean,{once:true})
    return ()=>{
      window.removeEventListener('pagehide',clean)
      if(sequence===setup)sequence=clean()
    }
  }).catch(()=>()=>{})
  sequence=setup
  return setup
}
