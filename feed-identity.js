import {hashValue,mp4Proof} from './media-proof.js'

// For an actual Blob (not a MediaSource) compare the selected player's
// own index and sample, never a different video with similar dimensions.
export async function samePlayerBytes(id,proof,index){
  const clip=[...document.querySelectorAll('video')].find((v,i)=>{
    if(Number.isInteger(index)&&index>=0&&index!==i)return false
    const b=v.getBoundingClientRect()
    const own=v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')||
      new URL(location.href).searchParams.get('modal_id')||location.pathname.match(/^\/video\/(\d+)\/?$/)?.[1]
    return own===id&&
      b.right>0&&b.left<innerWidth&&b.bottom>0&&b.top<innerHeight&&!v.mediaKeys&&
      getComputedStyle(v).visibility!=='hidden'
  })
  const src=clip?.currentSrc
  if(!src?.startsWith('blob:'+location.origin+'/')||!proof?.fingerprint)return false
  // An actual MediaSource cannot be read as a Blob. Only that unavailable
  // byte check may defer to the verified player metadata. Once a Blob
  // responds, a mismatch must never be overridden by a matching card ID.
  let readable=false
  try{
    const signal=AbortSignal.timeout(1300)
    const read=async(start,size)=>{
      const r=await fetch(src,{headers:{Range:'bytes='+start+'-'+(start+size-1)},credentials:'omit',signal})
      readable=true
      if(r.status!==206||r.headers.get('content-range')!=='bytes '+start+'-'+(start+size-1)+'/'+proof.size){
        await r.body?.cancel()
        throw Error('range')
      }
      return r.arrayBuffer()
    }
    const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('')
    if(proof.sampleHash){
      const sample=await read(proof.sampleOffset,4096)
      if(await hash(sample)!==proof.sampleHash)return false
    }
    const header=await Promise.all([read(0,proof.ftypSize),read(proof.offset,proof.moovSize)])
    return await hash(await new Blob(header).arrayBuffer())===proof.fingerprint&&clip.currentSrc===src
  }catch{return readable||clip?.currentSrc!==src?false:null}
}

export async function checkVisibleBytes(tab,active,options){
  if(!active?.player?.blob)return
  const visible=options.find(q=>q.width===active.player.width&&q.height===active.player.height&&
    q.trackProofs?.length===1&&!q.audio?.length)
  if(!visible)return
  const documentId=tab.playerDocument||tab.boundDocument
  const [entry]=await chrome.scripting.executeScript({target:{tabId:tab.id,...(documentId?{documentIds:[documentId]}:{})},
    world:'ISOLATED',func:samePlayerBytes,args:[active.id,mp4Proof(visible.trackProofs[0]),tab.playerIndex??null]}).catch(()=>[])
  if(!entry||entry.result!==true&&(entry.result!==null||visible.blobVerified))
    throw Error('当前抖音作品已切换或画面指纹不一致，请重选播放器。')
  return entry.result
}

export function conflictingWork(url,meta){
  try{
    const u=new URL(url)
    return ['aweme_id','item_id'].some(k=>u.searchParams.getAll(k).some(id=>id!==meta.id))||
      !!meta.mediaIds?.length&&u.searchParams.getAll('video_id').some(id=>!meta.mediaIds.includes(id))
  }catch{return true}
}
export function boundAddress(url,meta){
  try{
    const u=new URL(url)
    if(conflictingWork(url,meta))return false
    if(meta.declared?.includes(url)||meta.player.current===url)return true
    if(!meta.player.current&&meta.player.links?.length===1&&meta.player.links[0]===url)return true
    if(u.searchParams.get('aweme_id')===meta.id||u.searchParams.get('item_id')===meta.id)return true
    if(meta.mediaIds?.includes(u.searchParams.get('video_id')))return true
    return false
  }catch{return false}
}

// A cached quality is valid only while its work, player binding, and
// per-track digests agree. A refreshed reference came from the exact
// canonical work page, but never overrides a conflicting active ID.
export async function checkWorkProof(id,plan,key){
  const proofs=plan?.trackProofs
  if(!id||!key||plan?.mediaKey!==key||plan?.transport!=='media'||!plan?.video?.length||
     !Array.isArray(plan.audio)||!Array.isArray(proofs)||proofs.length!==(plan.audio.length?2:1)||
     await hashValue([id,proofs.map(mp4Proof)])!==key)throw Error('媒体指纹已失效，请重新选择。')
}
export async function confirmWork(tab,active,selected,options,id,reference=false){
  const changed='当前抖音作品已切换，请重新选择。'
  if(active?.gate)throw Error(active.gate)
  if(active?.protected||!active?.player||active.id!==id||
    !Number.isFinite(active.player.duration)||!Number.isFinite(selected.duration)||
    Math.abs(active.player.duration-selected.duration)>.25||
    active.player.current&&conflictingWork(active.player.current,active)||
    selected.mediaId&&active.mediaIds?.length&&!active.mediaIds.includes(selected.mediaId))throw Error(changed)
  await checkWorkProof(id,selected,selected.mediaKey)
  const visibleMatch=await checkVisibleBytes(tab,active,[selected,...(options||[])])
  if([...selected.video,...selected.audio].some(u=>conflictingWork(u,active)))throw Error(changed)
  if(reference||selected.mediaId&&active.mediaIds?.includes(selected.mediaId))return
  const anchored=q=>q.video.some(url=>boundAddress(url,active))
  if(anchored(selected))return
  if(selected.mediaId&&options?.some(q=>q!==selected&&q.mediaId===selected.mediaId&&anchored(q)))return
  if(selected.blobVerified&&!active.player.current){
    if(visibleMatch===true&&active.player.width===selected.width&&active.player.height===selected.height)return
    const [same]=await chrome.scripting.executeScript({target:{tabId:tab.id,
      ...(tab.playerDocument||tab.boundDocument?{documentIds:[tab.playerDocument||tab.boundDocument]}:{})},func:samePlayerBytes,
      args:[id,selected.trackProofs[0],tab.playerIndex??null]}).catch(()=>[])
    if(same?.result===true)return
  }
  throw Error(changed)
}
