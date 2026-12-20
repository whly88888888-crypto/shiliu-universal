import {trackCandidate,matches} from './tracks.js'

const dimension=n=>Number.isInteger(n)&&n>0&&n<=16384
const duration=n=>Number.isFinite(n)&&n>0&&n<=86400
const unique=list=>[...new Set(list)]
export function douyinAddress(url){
  return typeof url==='string'&&url.length<=16384&&trackCandidate({type:'direct',format:'mp4',url},'https://www.douyin.com')
}
function mediaIdentity(row){
  const {track:t,size,url}=row
  if(t.kind==='both'&&t.fingerprint&&size&&(t.sampleHash||t.id))
    return JSON.stringify([t.kind,t.fingerprint,t.sampleHash,size])
  return t.kind!=='both'&&t.id?t.kind+':'+t.id:url
}
function sameCopies(rows){
  const t=rows[0].track
  return rows.filter(r=>!t.fingerprint||r.track.fingerprint===t.fingerprint&&r.size===rows[0].size&&r.track.sampleHash===t.sampleHash)
}
function proofFor(row){
  const {offset,moovSize,ftypSize,fingerprint,sampleOffset,sampleHash}=row.track
  return {size:row.size,offset,moovSize,ftypSize,fingerprint,...(sampleHash?{sampleOffset,sampleHash}:{})}
}
// Restrict to the player on screen. Prefer its src when present, and require
// one unambiguous matching media identity for a blob: player.
export function matchDouyin(m,rows){
  const p=m?.player
  if(!p||m.protected||!duration(p.duration)||!dimension(p.height)||!dimension(p.width))return []
  const direct=douyinAddress(p.current)?[p.current]:(p.links||[]).filter(douyinAddress)
  const candidates=rows.filter(t=>douyinAddress(t.url)&&t.track&&Math.abs(t.track.duration-p.duration)<=.25)
  const videos=candidates.filter(t=>['vide','both'].includes(t.track.kind)&&
    (!direct.length||direct.includes(t.url))&&(!t.track.height||t.track.height===p.height)&&(!t.track.width||t.track.width===p.width))
  if(!videos.length||unique(videos.map(mediaIdentity)).length!==1)return []
  const first=videos[0],combined=first.track.kind==='both'
  const sounds=combined?[]:candidates.filter(t=>matches(first.track,t.track)&&!videos.some(v=>v.url===t.url))
  if(!combined&&!sounds.length)return []
  const size=first.size&&(combined||sounds[0].size)?first.size+(combined?0:sounds[0].size):0
  const parts=combined?[first]:[first,sounds[0]]
  return [{height:p.height,width:p.width,codec:first.track.codec||'MP4',size,transport:'media',duration:p.duration,audioTimeline:combined?0:sounds[0].track.duration,
    video:unique(sameCopies(videos).map(t=>t.url)).slice(0,3),audio:combined?[]:unique(sameCopies(sounds).map(t=>t.url)).slice(0,3),mediaId:first.track.id,
    ...(parts.every(row=>row.track.fingerprint)?{trackProofs:parts.map(proofFor)}:{})}]
}
// A feed can keep an already playing blob alive after the resource timing
// buffer has rotated. Use only the selected card's playback descriptors.
// This isolated function must be serializable for chrome.scripting.
export function douyinPlayback(expected,activeDuration=0,index){
  if(!/^\d{10,22}$/.test(expected)||!/^https:\/\/(?:www\.)?douyin\.com\//i.test(location.href))return
  const url=new URL(location.href)
  const route=url.searchParams.get('modal_id')||url.pathname.match(/^\/video\/(\d+)\/?$/)?.[1]
  if(route&&route!==expected)return
  const detail=route===expected&&url.pathname.replace(/\/$/,'')==='/video/'+expected&&
    Number.isFinite(activeDuration)&&activeDuration>0
  const videos=[...document.querySelectorAll('video')].filter((v,i)=>{
    if(Number.isInteger(index)&&index>=0&&i!==index)return false
    const frame=v.getBoundingClientRect()
    const w=Math.max(0,Math.min(innerWidth,frame.right)-Math.max(0,frame.left))
    const h=Math.max(0,Math.min(innerHeight,frame.bottom)-Math.max(0,frame.top))
    if(!detail&&(!v.videoWidth||!Number.isFinite(v.duration)||v.duration<=0||w*h<8000||getComputedStyle(v).visibility==='hidden'))return false
    const key=v.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')
    return (key||route)===expected
  })
  if(!detail&&videos.length!==1)return
  const video=videos[0]||(detail&&document.querySelector('[data-e2e-vid="'+expected+'"],[data-e2e="video-detail"],[data-e2e="video-detail-container"]'))
  if(!video)return
  if(video.mediaKeys)return {protected:true}
  const expectedTime=detail?activeDuration:video.duration
  const safeAddress=raw=>{
    if(typeof raw!=='string'||raw.length>16384||!/^((https?:)?\/\/)/i.test(raw))return
    try{
      const u=new URL(raw,location.href)
      if(u.port||u.hash||u.username||u.password||!(/^[a-z0-9.-]+\.douyinvod\.com$/i.test(u.hostname)||
        /^v[0-9a-z-]+\.zjcdn\.com$/i.test(u.hostname)))return
      u.protocol='https:'
      return u.href
    }catch{return}
  }
  const isProtected=row=>row&&[row.drmType,row.drm_type,row.drm,row.isDrm,row.is_drm].some(
    v=>v!=null&&!['0','none','false',''].includes(String(v).toLowerCase()))
  function read(post){
    if(!post||typeof post!=='object')return
    const id=post.awemeId??post.aweme_id??post.itemId??post.id
    if(String(id)!==expected)return
    const movie=post.video
    if(!movie||typeof movie!=='object')return
    if(isProtected(post)||isProtected(movie))return {protected:true}
    const time=Number(movie.duration||post.duration)
    if(time>0&&Math.min(Math.abs(time-expectedTime),Math.abs(time/1000-expectedTime))>1.5)return
    const urls=new Set(),ids=new Set()
    const take=value=>{
      if(typeof value==='string'&&/^[A-Za-z0-9_-]{32}$/.test(value))ids.add(value)
    }
    const takeLink=value=>{
      if(typeof value!=='string'||value.length>16384||!/^((https?:)?\/\/|\/)/.test(value))return
      try{
        const u=new URL(value,location.href)
        if(!/(^|\.)(douyin|douyinvod|zjcdn)\.com$/i.test(u.hostname))return
        for(const name of ['video_id','vid','videoId'])take(u.searchParams.get(name))
      }catch{}
    }
    function add(value,depth=0){
      if(!value||depth>7||urls.size>=24)return
      if(typeof value==='string'){
        takeLink(value)
        const address=safeAddress(value)
        if(address)urls.add(address)
      }else if(Array.isArray(value)){
        for(const item of value.slice(0,8))add(item,depth+1)
      }else if(typeof value==='object'&&!isProtected(value)){
        for(const k of ['vid','videoId','video_id','uri'])take(value[k])
        for(const key of ['src','url','urlList','url_list','mainUrl','main_url','backupUrl','backup_url','playAddr','play_addr','playAddrH264','play_addr_h264','playAddrH265','play_addr_265','playAddrBytevc1','play_addr_bytevc1','audioAddr','audio_addr'])
          if(Object.hasOwn(value,key))add(value[key],depth+1)
      }
    }
    // Playback only. Do not read request headers, account data, cookies,
    // general application state, or descriptors for neighbouring posts.
    add(movie.playAddr)
    add(movie.play_addr)
    for(const key of ['bitRateList','bit_rate_list','bitRate','bit_rate','playAddrBytevc1','play_addr_bytevc1','playAddrH264','play_addr_h264','playAddr265','play_addr_265',
      'playAddrH265','playAddrLowbr','audioBitRateList','audioBitRate','audio_bit_rate','audioAddr','audio_addr'])add(movie[key])
    // Read only the selected work's playback list, never neighbouring posts.
    let model=movie.videoModel||movie.video_model
    if(typeof model==='string'&&model.length<250000){
      try{model=JSON.parse(model)}catch{model=null}
    }
    if(model&&typeof model==='object'&&!isProtected(model)){
      for(const list of [model.video_list,model.videoList,model.dynamic_video_list,model.dynamic_audio_list]){
        if(list&&typeof list==='object')add(Object.values(list).slice(0,8))
      }
    }
    for(const value of [movie.playApi,movie.play_api,movie.playUrl,movie.play_url])takeLink(value)
    for(const v of [post.videoId,post.video_id,movie.vid,movie.id,movie.videoId,movie.video_id,movie.uri,post.vid,model?.vid,model?.video_id,
      movie.playAddr?.uri,movie.play_addr?.uri,movie.playAddr?.videoId,movie.playAddr?.[0]?.uri])take(v)
    if(!urls.size&&!ids.size)return
    const title=typeof post.desc==='string'?post.desc.split(/[#\n]/)[0].trim().slice(0,80):''
    return {id:expected,urls:[...urls],title,mediaIds:[...ids].slice(0,8)}
  }
  const seen=new Set()
  function inspect(props){
    if(!props||typeof props!=='object'||seen.has(props))return
    seen.add(props)
    for(const item of [props,props.awemeInfo,props.aweme,props.awemeDetail,props.videoInfo,props.videoData,props.item,props.itemData,
      props.data,props.data?.awemeInfo,props.data?.aweme,props.detail,props.currentAweme]){
      const result=read(item)
      if(result)return result
    }
  }
  const card=video.closest('[data-e2e-vid]')
  const fibers=new Set()
  for(let node=video,n=0;node&&n<18;node=node.parentElement,n++){
    const keys=Object.keys(node)
    const props=keys.find(k=>k.startsWith('__reactProps$'))
    const result=props&&inspect(node[props])
    if(result)return result
    const key=keys.find(k=>k.startsWith('__reactFiber$'))
    if(key){
      for(let f=node[key],i=0;f&&i<22&&!fibers.has(f);f=f.return,i++){
        fibers.add(f)
        const result=inspect(f.memoizedProps)
        if(result)return result
      }
    }
    if(node===card)break
  }
}

// Additional renditions are eligible only if declared for the exact
// selected post and independently verified in the actual MP4. A cached
// neighbour is never a source of alternative resolutions.
export function declaredChoices(m,rows){
  const p=m?.player
  if(m?.protected||!p||!duration(p.duration)||!dimension(p.width)||!dimension(p.height)||!m.declared?.length)return []
  const options=new Map()
  const allowed=new Set(m.declared.filter(douyinAddress))
  const inCard=rows.filter(r=>r.track&&allowed.has(r.url)&&r.track.fingerprint&&
    Math.abs(r.track.duration-p.duration)<=.25)
  for(const row of inCard){
    const t=row.track
    if(!dimension(t.width)||!dimension(t.height)||Math.abs((t.width/t.height)/(p.width/p.height)-1)>.02)continue
    if(options.has(t.height))continue
    const same=inCard.filter(other=>mediaIdentity(other)===mediaIdentity(row))
    const sounds=rows.filter(r=>r.track&&matches(t,r.track))
    const player={...p,current:'',links:same.map(x=>x.url),height:t.height,width:t.width}
    const [choice]=matchDouyin({player},[...same,...sounds])
    if(choice)options.set(choice.height,{...choice,declared:true})
  }
  return [...options.values()].sort((a,b)=>b.height-a.height)
}


// Extra player renditions require the same embedded movie ID as the
// selected video, including on feeds where the visible src is a blob.
export function linkedChoices(m,rows,anchors){
  const ids=new Set(anchors.map(q=>q.mediaId).filter(Boolean))
  if(ids.size!==1||m.onlyDeclared||m.protected)return []
  const linked=rows.filter(r=>r.track?.fingerprint&&ids.has(r.track.id))
  const video=linked.filter(r=>r.track.kind!=='soun').map(r=>r.url)
  if(!video.length)return []
  return declaredChoices({...m,declared:video},linked).map(q=>{
    const {declared,...option}=q
    return {...option,linked:true}
  })
}
