// The toolbar popup can be torn down while a native save panel has focus.
// Keep the page that calls the picker alive in a normal extension window.
export const panelKey=incognito=>incognito?'selector:private':'selector:normal'

const panelURL=chrome.runtime.getURL('popup.html')
let opening=Promise.resolve()

async function show(tab,pin){
  const id=tab?.id
  if(!Number.isInteger(id)||id<0)return
  const incognito=!!tab.incognito
  // No source URLs or titles in the panel address. The extension page can
  // still use its exact sender URL, and only an explicit toolbar click retargets it.
  const key=panelKey(incognito)
  await chrome.storage.session.set({[key]:{id,request:crypto.randomUUID(),...(pin?{pin}:{})}})
  const views=await chrome.runtime.getContexts({documentUrls:[panelURL]})
  for(const view of views){
    if(!(view.windowId>=0)||!!view.incognito!==incognito)continue
    try{
      const win=await chrome.windows.get(view.windowId)
      if(win.type!=='popup'||!!win.incognito!==incognito)continue
      if(win.state==='minimized')await chrome.windows.update(win.id,{state:'normal'})
      await chrome.windows.update(win.id,{focused:true})
      return
    }catch{ /* A closed panel is replaced below. */ }
  }
  const origin=await chrome.windows.get(tab.windowId).catch(()=>null)
  const width=500,height=Math.min(726,Math.max(500,(origin?.height||800)-62))
  const options={url:panelURL,type:'popup',width,height,focused:true,incognito}
  if(origin?.state!=='minimized'&&Number.isInteger(origin?.top)&&Number.isInteger(origin?.left)&&origin.width>=width){
    options.left=origin.left+Math.max(0,origin.width-width-24)
    options.top=origin.top+Math.max(0,Math.min(92,origin.height-height))
  }
  try{await chrome.windows.create(options)}
  catch{
    // The original window may have moved to another screen or full screen.
    delete options.top
    delete options.left
    await chrome.windows.create(options)
  }
}
export function openPanel(tab,pin){
  const current=opening.then(()=>show(tab,pin))
  opening=current.catch(()=>{})
  return current
}
