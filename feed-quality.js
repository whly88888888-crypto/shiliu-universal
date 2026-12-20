import {scriptTarget} from './player-pin.js'

// Touch only the quality menu of the visible, selected work. Never change
// playback just because the panel opened. Return only labels and dimensions.
export function playerQuality(id,choose,restoreFrom,index){
  if(!/^\d{10,22}$/.test(id)||!['www.douyin.com','douyin.com'].includes(location.hostname))return
  const clip=[...document.querySelectorAll('video')].find((v,i)=>{
    if(Number.isInteger(index)&&index>=0&&i!==index)return false
    const b=v.getBoundingClientRect()
    return v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')===id&&
      (restoreFrom!=null||b.left<innerWidth&&b.right>0&&b.top<innerHeight&&b.bottom>0)&&v.videoWidth&&
      !v.mediaKeys&&(restoreFrom!=null||getComputedStyle(v).visibility!=='hidden')
  })
  const gear=clip?.closest('[data-e2e-vid]')?.querySelector('.xgplayer-playclarity-setting .gear')
  if(!gear)return
  const rows=[...gear.querySelectorAll('.virtual .item')].filter(o=>!o.matches('[disabled],[aria-disabled=true],.disabled,.locked')&&!/会员|付费|登录|专享/.test(o.textContent))
  const tag=o=>{
    const s=o?.textContent.trim()||''
    if(s==='智能'||s==='自动')return 0
    const n=s.match(/(?:^|\s)(\d{3,4})p$/i)
    if(n)return +n[1]
    if(/4K$/i.test(s))return 2160
    if(/2K$/i.test(s))return 1440
  }
  const active=tag(rows.find(o=>o.classList.contains('selected'))??gear.querySelector('.btn'))
  const levels=[...new Set(rows.map(tag).filter(n=>n>=240&&n<=4320))]
  const result={active,levels,width:clip.videoWidth,height:clip.videoHeight}
  if(choose===undefined||choose===null)return result
  if(restoreFrom!=null&&active!==restoreFrom)return
  const item=rows.find(o=>tag(o)===choose)
  if(!item||!Number.isInteger(active))return
  if(active!==choose){
    item.click()
    if(restoreFrom==null){
      const card=clip.closest('[data-e2e-vid]')
      const end=Date.now()+13000
      const timer=setInterval(()=>{
        const rect=clip.getBoundingClientRect()
        const offscreen=!clip.isConnected||rect.bottom<=0||rect.top>=innerHeight||rect.left>=innerWidth||rect.right<=0
        const items=[...gear.querySelectorAll('.virtual .item')]
        const value=tag(items.find(o=>o.classList.contains('selected'))??gear.querySelector('.btn'))
        if(!offscreen&&Date.now()<end&&value===choose)return
        clearInterval(timer)
        if(value===choose&&card.getAttribute('data-e2e-vid')===id&&gear.closest('[data-e2e-vid]')===card)
          items.find(o=>tag(o)===active)?.click()
      },200)
    }
  }
  return result
}

export async function gearFor(tab,page,choice,restoreFrom){
  if(tab.playerDocument||page?.name!=='抖音')return
  const id=page.url.split('/').at(-1)
  const [row]=await chrome.scripting.executeScript({target:scriptTarget(tab),func:playerQuality,
    args:[id,choice??null,restoreFrom??null,tab.playerIndex??null]}).catch(()=>[])
  return row?.result
}
