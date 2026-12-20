// A new extension context sees the permission immediately. No URL or file
// destination in this page's address, no persistent state and no web messages.
const nonce=location.hash.slice(1)
if(/^[a-f0-9-]{36}$/.test(nonce)){
  const port=chrome.runtime.connect({name:'first-grant:'+nonce})
  let native,closed=false
  function close(){
    if(closed)return
    closed=true
    native?.disconnect()
    port.disconnect()
    window.close()
  }
  port.onDisconnect.addListener(close)
  port.onMessage.addListener(m=>{
    try{
      if(!native){
        if(m?.cmd!=='download')return close()
        native=chrome.runtime.connectNative('cn.shiliu.media')
        native.onMessage.addListener(data=>{if(!closed)port.postMessage(data)})
        native.onDisconnect.addListener(()=>{
          const error=chrome.runtime.lastError?.message
          if(!closed&&error)port.postMessage({event:'error',message:'本机连接中断，请重新下载。'})
          if(!closed)port.disconnect()
          close()
        })
      }
      native.postMessage(m)
    }catch{close()}
  })
  setTimeout(()=>{if(!native)close()},12000)
}
