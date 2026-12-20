// Chrome can release one-time directory access when the last top-level
// extension page closes. Reuse a single, ordinary download manager tab. Never
// focus it, open a new window, or reopen it automatically after the user closes it.
let opening
export function directorySession(tabId){
  return opening??=prepare(tabId).finally(()=>{opening=null})
}
async function prepare(tabId){
  const url=chrome.runtime.getURL('manager.html')
  const views=await chrome.runtime.getContexts({documentUrls:[url]})
  const view=views.find(v=>v.tabId>=0&&!v.incognito&&v.frameId===0)
  if(view)return
  const source=Number.isInteger(tabId)&&tabId>=0?await chrome.tabs.get(tabId).catch(()=>null):null
  if(source?.incognito)throw Error('请在普通窗口中选择保存文件夹。')
  const windows=await chrome.windows.getAll({windowTypes:['normal']})
  const normal=windows.filter(w=>!w.incognito)
  const win=normal.find(w=>w.id===source?.windowId)||normal.find(w=>w.focused)||normal[0]
  if(!win)throw Error('请保留一个普通 浏览器窗口再选择文件夹。')
  const tab=await chrome.tabs.create({url,windowId:win.id,active:false})
  // Wait until a real extension document exists, not just a pending navigation.
  for(let n=0;n<40;n++){
    const open=await chrome.runtime.getContexts({documentUrls:[url],tabIds:[tab.id]})
    if(open.some(v=>!v.incognito&&v.frameId===0))return
    await new Promise(resolve=>setTimeout(resolve,75))
  }
  throw Error('下载管理页未就绪，请打开「下载管理」后重试。')
}
