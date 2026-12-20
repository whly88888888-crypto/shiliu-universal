// Only this isolated world knows which element was actually clicked. The page
// sees a button, never a download capability or a link to the extension.
(()=>{
  if(!chrome.runtime?.id)return
  const guard=Symbol.for('shiliu.controls.180')
  if(globalThis[guard])return
  globalThis[guard]=true
  const youtube=/(^|\.)youtube(?:-nocookie)?\.com$/i.test(location.hostname)
  const records=new Map(),roots=new Set(),videos=new Set()
  const css=':host{color-scheme:light}button{all:initial;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 11px 0 9px;border:1px solid #c8e3ff66;border-radius:10px;background:linear-gradient(125deg,#203b66fa,#0d1932f7);color:#f7fffd;box-shadow:inset 0 1px 0 #ffffff13,0 3px 12px #061c3542;font:600 12.5px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;letter-spacing:.055em;white-space:nowrap;transition:background-color .18s,transform .18s,border-color .18s}svg{width:16px;height:16px;stroke:#73e5ff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;fill:none}button:hover,button:focus-visible{background:#1749a3;border-color:#91dbff;box-shadow:0 3px 14px #00272455}button:focus-visible{outline:2px solid #fff;outline-offset:2px}button:active{transform:scale(.96)}button:disabled{cursor:progress}button.tiny{height:29px;width:29px;padding:0;border-radius:9px}.tiny span{display:none}@media(prefers-reduced-motion:reduce){button{transition:none}}'
  let enabled=false,raf=0,interval,selected,closed=false,serial=0
  const finite=v=>Number.isFinite(v.duration)&&v.duration>0?v.duration:0
  const address=s=>typeof s==='string'&&s.length<=16384&&/^https?:\/\//i.test(s)?s:''
  const clean=s=>String(s||'').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,110)
  const src=v=>v?.currentSrc||v?.src||''
  function sources(v){
    const rows=new Map()
    function add(link,type='',height=0,active=false){
      if(!address(link)||rows.size>=24)return
      const prev=rows.get(link)
      const h=Number(height)
      rows.set(link,{url:link,type:clean(type)||prev?.type||'',height:h>0&&h<=16384&&Number.isInteger(h)?h:prev?.height||0,
        active:!!(active||prev?.active)})
    }
    add(v.currentSrc,'',v.videoHeight,true)
    if(v.hasAttribute('src'))add(v.src,v.getAttribute('type'),v.src===src(v)?v.videoHeight:0,v.src===src(v))
    for(const s of v.querySelectorAll('source[src]')){
      const label=['size','height','res','data-height','data-quality','data-res','label'].map(k=>s.getAttribute(k)).find(Boolean)
      const h=label?.match(/(?:^|\D)(\d{2,5})\s*p?(?:$|\D)/i)?.[1]
      add(s.src,s.type,s.src===src(v)&&v.videoHeight?v.videoHeight:h,s.src===src(v))
    }
    return [...rows.values()]
  }
  const face=node=>node.tagName==='VIDEO'?node:node.querySelector('video')
  const workId=v=>/^(?:www\.)?douyin\.com$/i.test(location.hostname)?
    v?.closest('[data-e2e-vid]')?.getAttribute('data-e2e-vid')||'':''
  function getSelection(key){
    if(!selected||selected.key!==key||!selected.node.isConnected||!enabled)return
    const {node,first,signature,position}=selected,v=face(node)
    if(!v)return youtube?{primary:true,waiting:true,frameUrl:location.href,position}:null
    const current=src(v),links=sources(v),blob=current.startsWith('blob:')
    const work=workId(v)
    if(selected.video&&selected.video!==v)return {changed:true}
    if(!selected.video)selected.video=v
    if(selected.work&&work!==selected.work)return {changed:true}
    if(work&&!selected.work)selected.work=work
    const mainYT=youtube&&!!v.closest('#movie_player')
    const onBili=/(^|\.)bilibili\.com$/.test(location.hostname)
    const onRed=/(^|\.)(xiaohongshu|rednote)\.com$/.test(location.hostname)
    if(onBili&&v.closest('.video-page-card,.recommend-list-v1,.video-page-special-card,.rec-list,.video-card-ad-small,.bili-video-card'))
      return {preview:true}
    const focused=onBili?!!v.closest('.bpx-player-video-wrap,#bilibili-player,#bofqi,.bpx-player-container'):
      onRed?!!v.closest('.player-container'):mainYT
    const siblings=[...records.keys()].filter(n=>n!==node&&n.isConnected&&face(n)!==v)
    const route=links.map(s=>s.url).sort().join('\n')
    // Bilibili replaces its temporary MediaSource object while the same
    // player initialises. The worker separately checks BV, CID, part and both
    // track identifiers. Only the same element and two blob: URLs qualify.
    const initialising=onBili&&focused&&first.startsWith('blob:')&&current.startsWith('blob:')&&!signature&&!route
    if(!mainYT&&!initialising&&((first&&current&&current!==first)||(signature&&signature!==route))){
      // Only our explicit quality switch can rebind the same DOM node and work.
      if(!work||work!==selected.work||!selected.gearUntil||Date.now()>selected.gearUntil)return {changed:true}
      selected.first=current
      selected.signature=route
    }
    if(!selected.first&&current)selected.first=current
    if(v.mediaKeys)return {protected:true}
    const rect=v.getBoundingClientRect()
    const box=v.closest('figure')
    const label=clean(v.getAttribute('aria-label')||v.title||box?.querySelector('figcaption')?.innerText||
      v.closest('article')?.querySelector('h1,h2,h3')?.innerText)
    const names=blob||!links.length?performance.getEntriesByType('resource').slice(-500).map(e=>address(e.name)):[]
    const hints=[...new Set([...names.filter(l=>/\.(?:m3u8?|mpd)(?:[?#]|$)/i.test(l)).slice(-16),
      ...names.filter(l=>/\.(?:mp4|webm)(?:[?#]|$)/i.test(l)).slice(-32)])]
    const index=[...document.querySelectorAll('video')].indexOf(v)
    return {position,index,work,frameUrl:location.href,primary:focused||(!youtube&&!onBili&&!onRed&&
      siblings.every(n=>{const b=n.getBoundingClientRect();return b.width*b.height<rect.width*rect.height*.8})),
      multiple:!!siblings.length,focused,blob,links,hints,title:label,documentTitle:clean(document.title),
      duration:finite(v),height:v.videoHeight,width:v.videoWidth,stream:!!v.srcObject}
  }
  function make(node){
    const host=document.createElement('div')
    host.setAttribute('data-shiliu-player','')
    const root=host.attachShadow({mode:'closed'}),style=document.createElement('style')
    style.textContent=css
    const button=document.createElement('button')
    button.type='button'
    button.title='拾流下载 · 选择画质'
    button.setAttribute('aria-label','拾流下载')
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
    svg.setAttribute('viewBox','0 0 20 20')
    svg.setAttribute('aria-hidden','true')
    path.setAttribute('d','M10 2.5v10m-4-4 4 4 4-4M3 13v2.1A1.9 1.9 0 0 0 4.9 17h10.2a1.9 1.9 0 0 0 1.9-1.9V13')
    svg.append(path)
    const label=document.createElement('span')
    label.textContent='拾流下载'
    button.append(svg,label)
    root.append(style,button)
    button.addEventListener('click',async e=>{
      if(!e.isTrusted||button.disabled||!enabled||!node.isConnected||!chrome.runtime?.id)return
      e.preventDefault()
      e.stopPropagation()
      const key=crypto.randomUUID(),video=face(node)
      stopStream()
      selected={node,video,key,work:workId(video),first:src(video),signature:video?sources(video).map(x=>x.url).sort().join('\n'):'',
        position:Math.max(1,[...records.keys()].indexOf(node)+1)}
      button.disabled=true
      try{
        const result=await chrome.runtime.sendMessage({action:'open-player',key})
        if(!result?.ok)throw Error()
      }catch{label.textContent='请点工具栏拾流'}
      finally{button.disabled=false}
    })
    return {host,button,last:'',order:++serial}
  }
  function schedule(){
    if(!closed&&enabled&&!document.hidden&&!raf)raf=requestAnimationFrame(draw)
  }
  const resize=new ResizeObserver(schedule)
  function collect(el){
    if(el.nodeType===1&&el.localName==='video')register(el)
    if(el.shadowRoot)watch(el.shadowRoot)
    if(!el.querySelectorAll)return
    for(const v of el.querySelectorAll('video'))register(v)
    // Walk only newly inserted subtrees. A page with thousands of elements
    // and no video should not be polled for layout every frame.
    for(const child of el.querySelectorAll('*'))if(child.shadowRoot)watch(child.shadowRoot)
  }
  function register(v){
    if(videos.has(v))return
    videos.add(v);resize.observe(v)
  }
  const observer=new MutationObserver(mutations=>{
    let changed=false
    for(const m of mutations){
      if(m.type==='attributes'){changed=true;continue}
      for(const n of m.addedNodes)if(n.nodeType===1&&!n.hasAttribute('data-shiliu-player')){
        collect(n)
        if(videos.size||youtube)changed=true
      }
      if(m.removedNodes.length&&records.size)changed=true
    }
    if(changed)schedule()
  })
  function watch(root){
    if(roots.has(root))return
    roots.add(root)
    observer.observe(root,{childList:true,subtree:true})
    root.addEventListener('scroll',schedule,{capture:true,passive:true})
    collect(root)
  }
  const parentOf=n=>n.parentElement||n.getRootNode()?.host
  function measure(node,parent){
    if(!node.isConnected||!node.getClientRects().length)return
    const box=node.getBoundingClientRect()
    let top=Math.max(0,box.top),left=Math.max(0,box.left),right=Math.min(innerWidth,box.right),bottom=Math.min(innerHeight,box.bottom)
    const mini=box.width<160||box.height<88
    if(right-left<44||bottom-top<36)return
    if(node.checkVisibility&&!node.checkVisibility({opacityProperty:true,visibilityProperty:true}))return
    let inside=parent===document.documentElement
    for(let p=node;p;p=parentOf(p)){
      if(p===parent)inside=true
      const s=getComputedStyle(p)
      if(s.visibility!=='visible'||s.display==='none'||Number(s.opacity)<.025)return
      if(p===node||p===document.body||p===document.documentElement||s.overflow==='visible')continue
      const r=p.getBoundingClientRect()
      if(s.overflowX!=='visible'){left=Math.max(left,r.left);right=Math.min(right,r.right)}
      if(s.overflowY!=='visible'){top=Math.max(top,r.top);bottom=Math.min(bottom,r.bottom)}
    }
    if(!inside||right-left<44||bottom-top<36)return
    return {node,top,right,left,bottom,mini:mini||right-left<145||bottom-top<85,area:(right-left)*(bottom-top)}
  }
  function draw(){
    raf=0
    if(!chrome.runtime?.id){dispose();return}
    if(!enabled||document.hidden)return
    const parent=document.fullscreenElement||document.documentElement
    if(!parent)return
    for(const v of videos)if(!v.isConnected){resize.unobserve(v);videos.delete(v)}
    const candidates=[...videos]
    if(youtube&&/^\/(?:watch$|shorts\/|live\/|embed\/)/.test(location.pathname)){
      const main=document.querySelector('#movie_player')
      if(main&&!candidates.some(v=>main.contains(v)&&v.clientWidth))candidates.push(main)
    }
    const placed=[]
    const boxes=candidates.map(n=>measure(n,parent)).filter(Boolean)
    for(const b of boxes){
      // Preloading players sometimes occupy exactly the same viewport.
      const duplicate=placed.find(e=>Math.abs(e.right-b.right)<28&&Math.abs(e.top-b.top)<28)
      if(duplicate){
        if(face(b.node)?.paused!==false||face(duplicate.node)?.paused===false)continue
        placed.splice(placed.indexOf(duplicate),1)
      }
      placed.push(b)
    }
    const kept=new Set(placed.map(b=>b.node))
    for(const [n,entry] of records)if(!kept.has(n)){entry.host.remove();records.delete(n)}
    for(const {node,top,right,mini} of placed){
      const entry=records.get(node)||make(node)
      records.set(node,entry)
      const {host,button}=entry
      const inset=mini?4:11,x=Math.round(right-inset),y=Math.round(top+inset)
      const style='all:initial!important;position:fixed!important;display:block!important;z-index:2147483646!important;left:'+x+'px!important;top:'+y+'px!important;transform:translateX(-100%)!important;pointer-events:auto!important;direction:ltr!important;isolation:isolate!important'
      if(style!==entry.last){host.style.cssText=style;entry.last=style}
      button.classList.toggle('tiny',mini)
      if(host.parentNode!==parent)parent.append(host)
    }
    const first=records.values().next().value
    if(first&&!first.host.id&&!document.getElementById('shiliu-player-button'))first.host.id='shiliu-player-button'
  }
  const events=['resize','fullscreenchange','playing','loadedmetadata','loadeddata','emptied','yt-navigate-finish','visibilitychange']
  function disable(){
    cancelAnimationFrame(raf);raf=0
    observer.disconnect();resize.disconnect()
    for(const r of roots)r.removeEventListener('scroll',schedule,true)
    for(const e of records.values())e.host.remove()
    roots.clear();records.clear();videos.clear()
    stopStream()
    selected=null
  }
  function dispose(){
    closed=true
    clearInterval(interval)
    disable()
    for(const t of events)window.removeEventListener(t,schedule,true)
    delete globalThis[guard]
  }
  function toggle(flag){
    if(enabled===flag)return
    enabled=flag
    if(!flag){disable();return}
    watch(document);schedule()
  }
  async function matchesSelectedBlob(key,p){
    const v=selected?.video,link=src(v)
    if(!p?.sampleHash||!getSelection(key)?.blob||!link.startsWith('blob:'+location.origin+'/')||
       !Number.isSafeInteger(p.size)||p.moovSize>2097152||p.ftypSize>4096)return false
    const read=async(start,n)=>{
      if(!Number.isSafeInteger(start)||start<0||!Number.isInteger(n)||n<1||start+n>p.size)throw Error()
      const signal=AbortSignal.timeout(1500)
      const result=await fetch(link,{headers:{Range:'bytes='+start+'-'+(start+n-1)},signal,credentials:'omit'})
      if(result.status!==206||result.headers.get('content-range')!=='bytes '+start+'-'+(start+n-1)+'/'+p.size){
        await result.body?.cancel()
        throw Error()
      }
      return result.arrayBuffer()
    }
    const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('')
    const [sample,ftyp,moov]=await Promise.all([read(p.sampleOffset,4096),read(0,p.ftypSize),read(p.offset,p.moovSize)])
    return await hash(sample)===p.sampleHash&&await hash(await new Blob([ftyp,moov]).arrayBuffer())===p.fingerprint&&
      !!getSelection(key)?.blob&&src(v)===link
  }
  // Keep an approval only in the isolated world that owns the clicked
  // element. A reload or replacement must invalidate it, even on a SPA.
  let stream
  function stopStream(){
    stream?.lifetime.abort()
    stream=null
  }
  function activeStream(key,token){
    const current=stream
    if(!current||current.token!==token||current.key!==key||selected?.video!==current.video||
       current.page!==location.href||current.source!==src(current.video)||current.lifetime.signal.aborted||
       performance.now()-current.time>300000)return
    const state=getSelection(key)
    if(!state?.blob||state.stream||current.video.mediaKeys||Math.abs(state.duration-current.duration)>1.5)return
    return current
  }
  function readPixels(v){
    // First scale both decoder surfaces to the same intermediate size.
    // Direct video-to-tiny-canvas scaling aliases moving edges on some GPUs.
    const layer=document.createElement('canvas')
    layer.width=192
    layer.height=112
    layer.getContext('2d',{alpha:false}).drawImage(v,0,0,192,112)
    const frame=document.createElement('canvas')
    frame.width=24
    frame.height=14
    const ctx=frame.getContext('2d',{alpha:false,willReadFrequently:true})
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(layer,0,0,24,14)
    const rgba=ctx.getImageData(0,0,24,14).data
    return Array.from(rgba.filter((_,i)=>i%4!==3))
  }
  async function streamFrame(key){
    const state=getSelection(key),v=selected?.video,source=src(v)
    if(!state?.blob||state.stream||!v||v.mediaKeys||!source.startsWith('blob:'+location.origin+'/'))return
    stopStream()
    // A file Blob can be compared byte-for-byte with its original MP4.
    // Never replace that stronger check by a visual look-alike.
    try{
      const response=await fetch(source,{headers:{Range:'bytes=0-0'},credentials:'omit',signal:AbortSignal.timeout(450)})
      await response.body?.cancel().catch(()=>{})
      if(response.ok)return {file:true}
    }catch{}
    if(v!==selected?.video||src(v)!==source||!getSelection(key)?.blob||v.mediaKeys||v.error)return
    if(v.readyState<2||!Number.isFinite(v.currentTime)||!finite(v)||v.seeking)return {loading:true}
    const pixels=readPixels(v)
    const lifetime=new AbortController(),token=crypto.randomUUID()
    stream={key,video:v,page:location.href,source,duration:finite(v),time:performance.now(),lifetime,token,allowed:new Set()}
    const expiry=setTimeout(()=>lifetime.abort(),300000)
    lifetime.signal.addEventListener('abort',()=>{
      clearTimeout(expiry)
      if(stream?.token===token)stream=null
    },{once:true})
    for(const event of ['emptied','loadstart','encrypted','abort','error'])
      v.addEventListener(event,()=>lifetime.abort(),{once:true,signal:lifetime.signal})
    return {token,position:v.currentTime,duration:finite(v),width:v.videoWidth,height:v.videoHeight,moving:!v.paused,pixels}
  }
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if(sender.id!==chrome.runtime.id||!m?.key)return
    if(typeof m.action==='string'&&m.action.startsWith('mse-')){
      if(m.action==='mse-check'){
        const current=activeStream(m.key,m.token)
        reply(!!current?.allowed.has(m.hash))
        return
      }
      if(sender.url!==chrome.runtime.getURL('popup.html'))return
      if(m.action==='mse-frame'){
        streamFrame(m.key).then(data=>reply(data||null),()=>reply(null))
        return true
      }
      const current=activeStream(m.key,m.token)
      if(!current){reply(false);return}
      if(m.action==='mse-requests'&&Array.isArray(m.urls)&&m.urls.length<=128){
        const observed=new Set(performance.getEntriesByType('resource').slice(-1500).map(e=>e.name))
        reply(m.urls.map(url=>typeof url==='string'&&url.length<=16384&&observed.has(url)))
        return
      }
      if(m.action==='mse-seal'&&Array.isArray(m.hashes)&&m.hashes.length>0&&m.hashes.length<=24&&
          m.hashes.every(hash=>typeof hash==='string'&&/^[0-9a-f]{64}$/.test(hash))){
        current.allowed=new Set(m.hashes)
        reply(true)
        return
      }
      reply(false)
      return
    }
    if(m.action==='auto-pin'&&enabled){
      if(m.restoreBili&&(selected&&selected.key!==m.key||!/(^|\.)bilibili\.com$/.test(location.hostname))){
        reply(false);return
      }
      const visible=[...videos].map(v=>measure(v,document.fullscreenElement||document.documentElement)).filter(Boolean)
        .sort((a,b)=>b.area-a.area)
      const playing=visible.filter(row=>!row.node.paused&&!row.node.ended)
      const top=playing.length===1?playing[0]:visible[0]
      if(!top||playing.length!==1&&visible[1]?.area>=top.area*.8){reply(false);return}
      const node=top.node
      if(m.restoreBili&&!node.closest('#bilibili-player,#bofqi,.bpx-player-video-wrap,.bpx-player-container')){
        reply(false);return
      }
      stopStream()
      selected={node,video:node,key:m.key,work:workId(node),first:src(node),
        signature:sources(node).map(x=>x.url).sort().join('\n'),position:Math.max(1,[...videos].indexOf(node)+1)}
      reply(true)
      return
    }
    if(m.action==='match-blob'){
      matchesSelectedBlob(m.key,m.proof).then(reply,()=>reply(false))
      return true
    }
    if(m.action==='gear-window'&&selected?.key===m.key&&selected.work&&selected.work===m.work){
      if(!getSelection(m.key)?.work){reply(false);return}
      selected.gearUntil=m.open?Date.now()+15000:0
      reply(true)
      return
    }
    if(m.action==='inspect-player')reply(getSelection(m.key)||null)
  })
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes.playerButton)toggle(changes.playerButton.newValue!==false)
  })
  for(const t of events)window.addEventListener(t,schedule,{capture:true,passive:true})
  interval=setInterval(()=>{
    if(!chrome.runtime?.id){dispose();return}
    if(enabled&&!document.hidden&&(videos.size||youtube||records.size))schedule()
  },900)
  chrome.storage.local.get({playerButton:true}).then(s=>toggle(s.playerButton!==false)).catch(()=>{})
})()
