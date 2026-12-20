// One policy for discovery, preflight and background transfers. Chrome selects
// the current session for each request. Never inspect or copy its credentials.
function originOf(value){
  try{
    const u=new URL(value)
    if(/^https?:$/.test(u.protocol)&&!u.username&&!u.password)return u.origin
  }catch{}
  return ''
}
export function sessionOptions(context,url,init={}){
  const origin=originOf(context.entryOrigin||context.source)
  const same=!!origin&&!init.omitSession&&!context.privateTab&&!context.incognito&&originOf(url)===origin&&
    (!context.url||originOf(context.url)===origin)&&['GET','HEAD'].includes(init.method||'GET')
  const options={...init,credentials:same?'include':'omit',cache:'no-store',referrerPolicy:'no-referrer'}
  delete options.omitSession
  if(same&&(!init.redirect||init.redirect==='follow'))options.redirect='error'
  // Only extension-generated media headers may enter the request.
  if(init.headers){
    const pairs=init.headers instanceof Headers||Array.isArray(init.headers)?[...init.headers]:Object.entries(init.headers)
    options.headers=Object.fromEntries(pairs.filter(([key])=>/^(?:accept|content-type|range|if-range)$/i.test(key)))
  }
  return options
}
export function sessionFetch(context,send=fetch){
  return (url,init)=>send(url,sessionOptions(context,url,init))
}
