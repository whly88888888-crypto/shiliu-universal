import {showCover,showFileCover} from './covers.js'
import {gearFor} from './feed-quality.js'
import {outputChoices,shortEdge,checkConversion} from './quality-options.js'
import {saveFields} from './save-fields.js'
import {verifiedPageData,isBiliVideo,checkNativeTitle,verifyBili,changedBili} from './bili-video.js'
import {bindTab,readPlayer,usesPlatform,scriptTarget} from './player-pin.js'
import {webChoices,qualityTitle} from './player-options.js'
import {episodeKey} from './platform.js'
import {activeMedia,fastOptions,streamProof} from './fast.js'
import {accessStream} from './page-stream.js'
import {inspectWatch,cleanTitle} from './youtube.js'
import {selectedPage,siteChoices} from './site-media.js'
import {permission,probePlatform} from './native.js'
import {cleanName,bytes,seconds} from './media.js'
import {withSuffix} from './naming.js'
import {$,el} from './job-ui.js'
import {icon} from './icons.js'
import {cleanMessage} from './ledger.js'

const settle=signal=>new Promise(resolve=>{
  const timer=setTimeout(end,850)
  function end(){clearTimeout(timer);signal.removeEventListener('abort',end);resolve()}
  signal.addEventListener('abort',end,{once:true})
})
function refreshDouyin(tabId,url,signal,open=false){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted()
    const port=chrome.runtime.connect({name:'douyin-reference'})
    const finish=(data,error)=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',cancel)
      port.disconnect()
      if(data||data===null&&!error&&!open)resolve(data)
      else reject(Error(error||'当前作品页暂时不可用，请稍后重新解析。'))
    }
    const cancel=()=>finish(null)
    const timer=setTimeout(cancel,90000)
    port.onDisconnect.addListener(cancel)
    signal.addEventListener('abort',cancel,{once:true})
    port.onMessage.addListener(res=>finish(res?.result,res?.error))
    port.postMessage({tabId,url,open})
  })
}
export function sitePanel({onSelect,record,onTracks,onPage,withOrigin}){
  const box=$('platform'),options=$('platformOptions'),status=$('platformStatus')
  const enable=$('platformEnable'),refresh=$('platformRefresh'),save=$('platformDownload')
  const quality=$('platformQuality'),info=$('platformInfo'),capture=$('platformCapture')
  const fields=saveFields($('saveEditor'),true)
  const proof=$('videoProof'),changeSource=$('switchSource')
  let previous
  window.addEventListener('pagehide',()=>previous?.abort())
  return async function display(original,binding,selectedCid=0){
    let tab=original
    const pin=binding?.pin
    previous?.abort()
    box.hidden=true
    document.body.classList.remove('expanded')
    $('fastControls').hidden=true
    $('moreOptions').setAttribute('aria-expanded','false')
    $('movieImage').hidden=true
    $('movieImage').removeAttribute('src')
    $('coverFallback').hidden=false
    $('coverFallback').textContent='正在读取封面'
    $('movieTime').hidden=true
    const match=(text,good=false)=>{
      $('matchLabel').textContent=text
      $('movieMatch').firstElementChild.hidden=!good
    }
    match('正在核对音画')
    function time(value){
      if(!Number.isFinite(value)||value<=0)return
      $('movieTime').textContent=seconds(Math.round(value))
      $('movieTime').hidden=false
    }
    $('mediaReport').hidden=true
    $('mediaReport').open=false
    $('douyinOpen').hidden=true
    $('douyinOpen').onclick=null
    enable.textContent='连接本机助手'
    changeSource.hidden=$('sourceOptions').hidden=proof.hidden=$('fastSubmit').hidden=$('saveEditor').hidden=true
    fields.lock(false)
    fields.location($('saveMode').value)
    const controller=previous=new AbortController()
    const observer=new MutationObserver(()=>{
      if(!$('fastLine').hidden)return
      const limited=/保护|拒绝|验证|请先登录|要求登录|HTTP 40/.test(status.textContent)
      if(limited||!refresh.hidden){
        match(limited?'访问受限':'待确认音画')
        if($('movieImage').hidden)$('coverFallback').textContent='暂无封面'
      }
    })
    observer.observe(status,{childList:true})
    observer.observe(refresh,{attributes:true,attributeFilter:['hidden']})
    controller.signal.addEventListener('abort',()=>observer.disconnect(),{once:true})
    const {signal}=controller
    if(!tab)return
    let sample,web=false
    const recheck=()=>display(original,binding)
    changeSource.onclick=recheck
    let submitting=false,gearChanged=false,changing=false,gearInfo
    const probeCache=new Map()
    const mode=()=>tab.incognito?'picker':$('fastLine').hidden?$('saveMode').value:$('fastTarget').value
    const fieldKey=()=>[original.id,page.url,page.bili?.cid,binding?.request].join('|')
    const choose=async(m,filename)=>{
      if(signal.aborted||submitting)return
      const dest=mode(),selection=fields.read(filename,dest)
      if(!selection)return
      submitting=true
      fields.lock(true)
      changeSource.disabled=refresh.disabled=true
      try{
        return await onSelect({...m,source:original.url,...selection,autoSave:dest==='chrome',askChrome:dest==='ask',
          ...(isBiliVideo(page)?{videoCid:page.bili.cid,anchorCid:page.bili.anchor}:{}),...(pin?{selection:binding.request}:{})},selection.filename)
      }finally{
        submitting=false
        if(!signal.aborted){fields.lock(false);changeSource.disabled=refresh.disabled=false}
      }
    }
    changeSource.disabled=refresh.disabled=false
    if(pin){
      box.hidden=false
      for(const id of ['fastLine','watchLine','platformOptions','platformEnable','platformCapture','platformRefresh'])$(id).hidden=true
      $('platformSite').textContent=pin.frameId?'嵌入视频':'所选视频'
      $('platformTitle').textContent=tab.title||'当前视频'
      status.textContent='正在识别所选播放器…'
      onPage?.(original)
      try{
        sample=await readPlayer(tab,pin)
        if(signal.aborted)return
        tab=bindTab(tab,pin,sample)
        time(sample.duration)
        showCover(tab,sample,signal).catch(()=>{})
        web=!usesPlatform(tab,pin,sample)
      }catch(e){
        if(!signal.aborted){
          status.textContent=cleanMessage(e)
          refresh.textContent='重新解析'
          refresh.hidden=false
          refresh.onclick=recheck
        }
        return
      }
    }
    let page=web?{name:pin.frameId?'嵌入视频':'网页视频',url:tab.url}:await selectedPage(tab,selectedCid).catch(()=>null)
    if(!page&&!signal.aborted&&/^https:\/\/(?:www\.)?douyin\.com\//.test(tab.url)){
      await settle(signal)
      if(!signal.aborted)page=await selectedPage(tab,selectedCid).catch(()=>null)
    }
    if(!signal.aborted&&sample?.work&&page?.url?.split('/').at(-1)!==sample.work){
      status.textContent='当前抖音作品已切换或仍在滑动，请在目标视频上打开拾流。'
      refresh.hidden=false
      refresh.onclick=recheck
      return
    }
    if(!page&&pin){web=true;page={name:'网页视频',url:tab.url}}
    if(!page||signal.aborted)return
    const title=$('platformTitle')
    const setTitle=name=>{title.textContent=title.title=name}
    setTitle((page.bili?.title||tab.title||'当前视频').replace(/(?: - YouTube|_哔哩哔哩_bilibili| - 抖音)$/i,''))
    const host=new URL(tab.url).hostname
    const siteName=[page.name,host].filter(Boolean).join(' · ')
    $('platformSite').textContent=siteName
    $('platformSite').title=siteName
    if(!pin)showCover(tab,{},signal).catch(()=>{})
    box.hidden=false
    onPage?.(original)
    enable.hidden=refresh.hidden=options.hidden=capture.hidden=true
    refresh.textContent='重新解析'
    status.textContent='正在检查本机助手…'
    capture.onclick=()=>record('buffer')
    const stream=$('watchDownload'),watchLine=$('watchLine')
    const fastLine=$('fastLine'),fast=$('fastDownload'),fastQuality=$('fastQuality'),target=$('fastTarget')
    fastLine.hidden=true
    fast.disabled=target.disabled=fastQuality.disabled=false
    $('fastAction').textContent='高速下载'
    for(const opt of target.options)if(opt.value!=='picker')opt.disabled=!!tab.incognito
    target.value=tab.incognito?'picker':$('saveMode').value
    target.onchange=()=>fields.location(mode())
    stream.className='primary'
    let mainChoices,coverStarted=false
    function showFast(m,keepHeight){
      if(signal.aborted)return
      mainChoices=m.choices||fastOptions(m)
      if(!mainChoices.length)return
      if(web&&!coverStarted){
        const q=mainChoices.find(row=>row.active)||mainChoices[0]
        if(q?.kind==='direct'&&q.declared&&q.proof?.fingerprint){
          coverStarted=true
          showFileCover(tab,q,signal).catch(()=>{})
        }
      }
      const douyin=page.name==='抖音'
      const pendingGears=(gearInfo?.levels||[]).filter(h=>!mainChoices.some(q=>
        shortEdge(q)===h||h===540&&shortEdge(q)===576))
        .map(height=>({height,gear:true,label:height+'p · 网页切换'}))
      const choices=douyin?outputChoices([...mainChoices,...pendingGears],true):mainChoices
      const label=q=>douyin?shortEdge(q):q.height
      const captionFor=q=>qualityTitle({...q,height:label(q)})
      if(m.title)setTitle(m.title)
      $('platformSite').textContent=siteName
      time(m.displayDuration||m.duration||sample?.duration)
      fastQuality.replaceChildren()
      for(const q of choices)fastQuality.add(new Option(captionFor(q),String(q.height||0)))
      $('qualityCount').textContent=choices.length>1?choices.length+' 档':''
      const grid=$('qualityGrid')
      grid.replaceChildren()
      grid.hidden=false
      fastQuality.hidden=!grid.hidden
      if(!grid.hidden)for(const [i,q] of choices.entries()){
        const button=el('button','level')
        button.type='button'
        button.setAttribute('role','radio')
        const caption=captionFor(q),[quality,...desc]=caption.split(' · ')
        if(q.sourceHeight||q.gear||q.transport==='native'||choices.some(other=>other!==q&&label(other)===label(q)))button.classList.add('localQuality')
        if(douyin&&!q.sourceHeight&&q.transport==='media')button.title='网页原生画质，直接保存'
        button.setAttribute('aria-label',caption)
        button.append(el('strong','num',quality),el('small','',q.transport==='native'?'本机助手':desc.join(' · ')),icon('check'))
        button.onclick=()=>{
          if(fast.disabled)return
          fastQuality.selectedIndex=i
          fastQuality.onchange()
        }
        button.onkeydown=e=>{
          if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return
          e.preventDefault()
          const offset=['ArrowLeft','ArrowUp'].includes(e.key)?-1:1
          const other=grid.children[(i+offset+choices.length)%choices.length]
          other.click();other.focus()
        }
        grid.append(button)
      }
      fastQuality.selectedIndex=web||douyin||page.name==='小红书'?0:Math.max(0,choices.findIndex(q=>q.codec==='H.264'))
      if(keepHeight&&choices.some(q=>q.height===keepHeight))fastQuality.value=String(keepHeight)
      const current=()=>choices[fastQuality.selectedIndex]
      const file=q=>withSuffix(cleanName(page.name==='YouTube'?cleanTitle(tab.title):title.textContent,q.format||'mp4'),q.height?'—'+label(q)+'p':'')
      const key=fieldKey()
      let confirmed=fastQuality.selectedIndex
      async function changeGear(q){
        if(changing||submitting||signal.aborted)return
        changing=true
        const before=confirmed
        let previous
        const switchSignal=AbortSignal.any([signal,AbortSignal.timeout(12500)])
        const restore=async()=>{
          if(previous&&previous.active!==q.height){
            const initial=previous.active
            previous=null
            await gearFor(tab,page,initial,q.height)
          }
        }
        signal.addEventListener('abort',restore,{once:true})
        fast.disabled=refresh.disabled=fastQuality.disabled=true
        for(const [i,b] of [...grid.children].entries()){
          b.disabled=true
          b.setAttribute('aria-checked',String(i===fastQuality.selectedIndex))
        }
        $('fastSize').textContent='正在核对画质'
        $('fastAction').textContent='正在获取 '+q.height+'p…'
        status.textContent='正在切换网页画质，核对后恢复原播放设置。'
        const gearWindow=open=>pin?chrome.tabs.sendMessage(tab.id,{action:'gear-window',work:sample.work,key:pin.key,open},
          {documentId:pin.documentId}).catch(()=>false):true
        try{
          if(!await gearWindow(true))throw Error('当前播放器已切换，请重新选择。')
          previous=await gearFor(tab,page,q.height)
          if(!previous)throw Error('当前作品已变化或该档暂不可用。')
          gearChanged=true
          let result,choice
          for(let i=0;i<12&&!switchSignal.aborted;i++){
            await settle(switchSignal)
            if(switchSignal.aborted)break
            const live=await gearFor(tab,page)
            if(!live)throw Error('当前视频已切换。')
            const actual=Math.min(live.height,live.width)
            if(live.active!==q.height||![live.height,actual].includes(q.height)&&
              !(q.height===540&&[live.height,actual].includes(576)))continue
            result=await siteChoices(tab,page,switchSignal,()=>{},probeCache)
            choice=result?.choices?.find(o=>o.height===live.height&&(!o.width||o.width===live.width))
            if(choice||i>=5)break
          }
          if(signal.aborted)return
          if(!choice||(await selectedPage(tab))?.url!==page.url)throw Error('没有取得这档的完整音画，已保留原画质。')
          choice.canConvert=await checkConversion(choice)
          const merged=[choice,...mainChoices.filter(o=>shortEdge(o)!==shortEdge(choice))].sort((a,b)=>b.height-a.height)
          if(choice.height!==q.height)gearInfo.levels=gearInfo.levels.filter(h=>h!==q.height)
          showFast({...result,choices:merged},choice.height)
          status.textContent='已匹配 '+label(choice)+'p 网页原片。'
        }catch(e){
          if(!signal.aborted){
            fastQuality.selectedIndex=before
            fastQuality.onchange()
            status.textContent=switchSignal.aborted?'该档加载较慢，已保留原画质。':cleanMessage(e)
          }
        }finally{
          signal.removeEventListener('abort',restore)
          await restore().catch(()=>{})
          await gearWindow(false)
          changing=false
          if(!signal.aborted){
            fast.disabled=refresh.disabled=fastQuality.disabled=false
            for(const b of grid.children)b.disabled=false
          }
        }
      }
      fastQuality.onchange=()=>{
        if(status.textContent.startsWith('已匹配 ')||status.textContent.startsWith('没有取得这档'))status.textContent=''
        if(current()?.gear){changeGear(current());return}
        confirmed=fastQuality.selectedIndex
        for(const [i,b] of [...grid.children].entries()){
          const picked=fastQuality.selectedIndex===i
          b.setAttribute('aria-checked',String(picked))
          b.tabIndex=picked?0:-1
        }
        fields.suggest(file(current()),key,target.value)
        const q=current()
        time(q.duration||m.displayDuration||m.duration||sample?.duration)
        if(q.streamToken)match(q.soundState==='paired'?'音画已匹配':'已核对分片',true)
        else if(q.soundState==='silent')match('原片无音轨')
        else if(q.soundState==='unknown')match('音轨待核对')
        else if(q.soundState==='playlist'||q.transport==='playlist'&&!q.audioUrl)match(q.encrypted?'AES-128 分片':'已核对分片')
        else if(q.transport==='native')match('助手已核对音轨',true)
        else match('音画已匹配',true)
        $('fastSize').textContent=(q.sourceHeight?'需下载 ':'')+(q.size?'约 '+bytes(q.size):'大小待定')
        describe()
      }
      const hint=$('fastHint')
      const describe=()=>{
        fields.location(target.value)
        const local=current()?.sourceHeight
        $('methodHint').lastChild.textContent=local?'原片下载后本机转码':current()?.transport==='native'?'本机助手 · 公开来源':'自动选择下载方式'
        $('fastAction').textContent=local?'下载并转为 '+current().height+'p':'高速下载'
        hint.textContent=local?'先下载 '+current().sourceLabel+'p，再在本机转码':target.value==='directory'?'直接保存，不进 浏览器下载记录':target.value==='picker'?'手动选文件，不进 浏览器记录':target.value==='ask'?'完成后弹出另存为窗口':
          !m.observed?'准备时可能短暂静音加载':'自动加入 浏览器下载记录'
      }
      target.onchange=describe
      fastQuality.onchange()
      fast.onclick=async event=>{
        if(event.detail>1||submitting||changing||current()?.gear)return
        const q=current()
        const filename=file(q)
        fast.disabled=target.disabled=fastQuality.disabled=true
        for(const b of grid.children)b.disabled=true
        $('methodHint').lastChild.textContent='正在等待后台接管'
        $('fastAction').textContent=douyin?'正在启动下载…':'准备中…'
        hint.textContent='正在等待后台接管，请保留视频页和选片窗'
        const waiting=douyin?setTimeout(()=>{
          if(!signal.aborted&&fast.disabled)hint.textContent='正在核对当前作品和保存位置'
        },1500):null
        try{
          const source=web?{mode:'player',url:q.url,kind:q.kind,quality:q.quality,digest:q.digest,proof:q.proof,manifest:q.manifest,mirrors:q.mirrors,
            height:q.height,duration:q.duration||0,...(q.streamToken?{streamToken:q.streamToken}:{})}:{mode:'platform',url:page.url,fast:true,transport:q.transport,quality:q.sourceHeight||q.height,
              ...(q.sourceHeight?{outputHeight:q.height}:{}),
              ...(q.nativeProof?{nativeProof:q.nativeProof}:{}),...(q.choiceKey?{choiceKey:q.choiceKey}:{}),...(q.mediaKey?{mediaKey:q.mediaKey}:{}),...(q.reference?{reference:true}:{})}
          const launched=await choose({action:'launch',tabId:tab.id,...source,concurrency:Number($('concurrency').value),
            hintSize:q.size},filename)
          if(launched&&!signal.aborted)target.value=tab.incognito?'picker':$('saveMode').value
        }finally{
          clearTimeout(waiting)
          if(!signal.aborted){
            fast.disabled=target.disabled=fastQuality.disabled=false
            for(const b of grid.children)b.disabled=false
            $('fastAction').textContent='高速下载'
            describe()
          }
        }
      }
      fastLine.hidden=$('fastSubmit').hidden=false
      stream.className='outline'
      if(page.name==='YouTube')$('watchDuration').textContent=seconds(m.duration)+' · 播放兼容模式'
    }
    watchLine.hidden=true
    stream.disabled=false
    if(web){
      refresh.onclick=recheck
      status.textContent='正在核对文件和可用画质…'
      if(sample.title)setTitle(sample.title)
      const key='media:'+tab.id
      const deadline=Date.now()+12000
      try{
        while(!signal.aborted){
          const items=(await chrome.storage.session.get(key))[key]||[]
          let early=false
          const result=await webChoices(tab,pin,sample,items,signal,fetch,ready=>{
            if(signal.aborted||submitting)return
            showFast(ready,early?Number(fastQuality.value):0)
            early=true
            status.textContent='当前画质可下载，正在检查其他画质…'
          },withOrigin)
          if(signal.aborted)return
          if(!result.waiting){
            if(!submitting)showFast(result,early?Number(fastQuality.value):0)
            status.textContent=result.missing?'还有 '+result.missing+' 档未能核对。可先下载已显示的画质，或重新解析。':''
            return
          }
          if(Date.now()>deadline)throw Error('播放器还没有提供完整来源。请播放几秒后重新解析。')
          status.textContent='等待播放器加载，画质就绪后会自动显示。'
          await settle(signal)
          if(signal.aborted)return
          sample=await readPlayer(tab,pin)
        }
      }catch(e){
        if(!signal.aborted)status.textContent=cleanMessage(e)
      }finally{if(!signal.aborted)refresh.hidden=false}
      return
    }
    if(episodeKey(page.url)){
      // A season is not a movie. Only the player may resolve its current
      // episode. Never fall through to the signed-out native extractor.
      refresh.onclick=recheck
      status.textContent='正在核对当前分集和音视频轨道…'
      const deadline=Date.now()+30000
      try{
        while(!signal.aborted){
          if(episodeKey(page.url).startsWith('ss'))page=await selectedPage(tab)
          const m=await siteChoices(tab,page,signal)
          if(signal.aborted)return
          if(m?.choices){
            showFast(m)
            status.textContent=''
            return
          }
          if(!m?.waiting||Date.now()>=deadline){
            status.textContent='尚未核对到完整正片。请确认当前集能正常播放，再点「重新解析」。'
            return
          }
          status.textContent='等待当前集的正片加载，画质就绪后会自动显示。'
          await settle(signal)
        }
      }catch(e){
        if(!signal.aborted)status.textContent=cleanMessage(e)
      }finally{if(!signal.aborted)refresh.hidden=false}
      return
    }
    if(isBiliVideo(page)){
      refresh.onclick=recheck
      const until=Date.now()+6500
      while((page?.bili?.waiting||page?.bili?.conflict)&&Date.now()<until&&!signal.aborted){
        status.textContent='正在核对主播放器和分 P…'
        await settle(signal)
        if(signal.aborted)return
        page=await selectedPage(tab,selectedCid).catch(()=>null)
      }
      if(signal.aborted)return
      try{
        const media=verifyBili(page,page?.bili?.cid)
        if(selectedCid&&media.cid!==selectedCid)throw Error(changedBili)
        if(!media.original&&sample?.duration&&Math.abs(sample.duration-media.player.duration)>1.5)throw Error(changedBili)
        changeSource.hidden=!(selectedCid&&(media.previous||media.original))
        if(media.previous&&!selectedCid){
          // The original is independently identified. A network failure while
          // refreshing the current title must not hide the original choice.
          setTitle('选择要下载的视频')
          const add=(id,label,m,name=m.title)=>{
            const button=$(id)
            button.replaceChildren(el('strong','',label+' · '+seconds(Math.round(m.player.duration))),el('span','',name),el('small','',m.id))
            button.onclick=()=>display(original,binding,m.cid)
          }
          add('choosePlaying','正在播放',media,'按播放器编号核对片名…')
          add('chooseOriginal','页面标题',media.previous)
          $('sourceOptions').hidden=false
          status.textContent=''
          refresh.hidden=false
          let fresh
          try{
            fresh=await verifiedPageData(tab,media,signal)
            if(!fresh&&!signal.aborted&&!tab.incognito&&await chrome.permissions.contains(permission)&&!signal.aborted){
              const alt=await probePlatform(page.url,signal)
              if(alt.duration&&Math.abs(alt.duration-media.player.duration)<=2)fresh=alt
            }
          }catch{ /* A failed title lookup never hides the independently verified original. */ }
          if(!signal.aborted)add('choosePlaying','正在播放',media,fresh?.title||'点击重新核对当前播放内容')
          return
        }
        if(!media.matched){
          status.textContent='正在核对当前播放器片名…'
          const fresh=await verifiedPageData(tab,media,signal)
          if(signal.aborted)return
          if(fresh){
            media.title=fresh.title
            media.partTitle=fresh.partTitle
            page.verified=fresh
          }else if(media.previous){
            media.title=''
            media.partTitle=''
          }
        }
        setTitle(media.title||'正在核对当前播放内容…')
        $('videoCheck').textContent=[media.original?'页面标题':media.routeMatches?'主播放器':'已按主播放器校正',media.id,'P'+media.part].join(' · ')
        proof.hidden=false
      }catch(e){
        const media=page?.bili
        if(signal.aborted)return
        if(media?.live||media?.initial){
          $('videoCheck').textContent=['主播放器 '+(media.live||'待确认'),'页面 '+(media.initial||'待确认'),'地址 '+media.route].join(' · ')
          proof.hidden=false
        }
        status.textContent=cleanMessage(e)
        refresh.hidden=false
        return
      }
    }
    let ready=false,firstCheck,dyReport,dyError
    let protectedMedia=false
    if(page.name!=='YouTube'){
      status.textContent='正在匹配当前视频的画面和声音…'
      const inspect=()=>siteChoices(tab,page,signal,(rows,report)=>{
        if(signal.aborted)return
        onTracks?.(tab,rows)
        if(page.name!=='抖音'||!report)return
        dyReport=report
        if(report.title)setTitle(report.title)
        else setTitle('抖音视频—'+page.url.split('/').at(-1).slice(-6))
        $('platformSite').textContent=siteName
        time(report.duration)
        const description=rows.map(({track:t,size})=>[
          t.kind==='both'?'音画合一':t.kind==='soun'?'声音':'画面',
          t.width?t.width+' × '+t.height:'',t.duration.toFixed(2)+' 秒',bytes(size),t.id?'有作品标识':''
        ].filter(Boolean).join(' · '))
        $('mediaReport').querySelector('p').textContent=[
          '播放器 '+report.width+' × '+report.height+' · '+report.duration.toFixed(2)+' 秒',
          '作品提供 '+report.declared+' 个地址，播放器直连 '+report.linked+' 个。',
          '核对 '+report.checked+' 个地址，读到 '+rows.length+' 份音视频信息。',
          ...report.issues,...new Set(description)
        ].join('\n')
      },probeCache)
      firstCheck=inspect().then(async m=>{
        // A card may arrive before the selected player's first media request.
        // Re-scan for new links without re-fetching rejected card addresses.
        const untilPlayer=Date.now()+6000
        for(let pass=0;!m&&page.name==='抖音'&&!signal.aborted&&pass<6&&Date.now()<untilPlayer;pass++){
          if(dyReport?.restricted&&!dyReport.waitingForPlayer)break
          if(pass>=2&&!dyReport?.waitingForPlayer)break
          status.textContent='正在等待播放器加载，稍后自动核对音画…'
          await settle(signal)
          if(signal.aborted)return
          m=await inspect()
        }
        if(!m&&dyReport?.canRefresh&&!tab.incognito&&!tab.playerDocument&&!signal.aborted){
          try{
            status.textContent='正在后台静音核对同一作品的画质…'
            m=await refreshDouyin(tab.id,page.url,signal,'background')
            if(m){
              m.choices=m.choices.map(q=>({...q,reference:true}))
              m.title=dyReport.title||m.title
            }
          }catch(e){
            if(signal.aborted)return
            if(/受保护|要求验证|要求登录|已切换/.test(e.message)){
              protectedMedia=true
              status.textContent=cleanMessage(e)
              refresh.hidden=false
              return
            }
            dyError=cleanMessage(e)
            status.textContent='正在核对播放期间新加载的音画…'
            m=await inspect()
          }
        }
        if(m?.choices&&page.name==='抖音'&&!signal.aborted){
          const current=await selectedPage(tab)
          if(current?.url!==page.url)throw Error('当前抖音作品已切换。')
        }
        if(!m&&!signal.aborted&&!dyReport?.checked&&!dyError&&['哔哩哔哩','Vimeo','小红书'].includes(page.name)){
          await settle(signal)
          if(!signal.aborted)m=await inspect()
        }
        const until=Date.now()+45000
        while(m?.waiting&&!signal.aborted&&Date.now()<until){
          status.textContent='等待小红书播放器加载，画质就绪后会自动显示。'
          await settle(signal)
          if(!signal.aborted)m=await inspect()
        }
        if(m?.choices&&!signal.aborted){
          if(page.name==='抖音'){
            const [live]=await Promise.all([gearFor(tab,page),...m.choices.map(async q=>{q.canConvert=await checkConversion(q)})])
            gearInfo=live
          }
          showFast(m)
          if(page.name==='抖音'&&!gearInfo?.levels.length){
            for(const delay of [450,1300,3000,6000])setTimeout(async()=>{
              if(signal.aborted||submitting||changing||gearInfo?.levels.length)return
              const late=await gearFor(tab,page)
              if(signal.aborted||submitting||changing||!late?.levels.length||!mainChoices?.length)return
              gearInfo=late
              showFast({...m,choices:mainChoices},Number(fastQuality.value))
            },delay)
          }
        }
      }).catch(e=>{
        if(!signal.aborted&&(/受保护|抖音网页要求|当前抖音作品已切换/.test(e.message)||isBiliVideo(page))){
          protectedMedia=true
          status.textContent=cleanMessage(e)
          refresh.hidden=false
        }
      })
    }
    if(page.name==='YouTube'){
      setTitle(cleanTitle(tab.title))
      // A picker can open before the first frame or during a pre-roll.
      // Recheck just this player's readiness without running more network probes.
      let timer,deadline=Date.now()+360000
      signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
      const checkPlayer=()=>inspectWatch(tab.id,page.url,tab.playerDocument).then(meta=>{
        if(signal.aborted)return
        if(meta.waiting&&Date.now()<deadline){
          if(meta.ad&&options.hidden)status.textContent='等待片头广告结束，正片开始后会自动显示下载按钮。'
          timer=setTimeout(checkPlayer,1200)
          return
        }
        if(meta.error){
          if(meta.waiting&&options.hidden)status.textContent='请确认正片可以播放，再点「重新解析」。'
          return
        }
        ready=true
        time(meta.duration)
        const inspected=activeMedia(tab,page.url).then(async m=>{
          if(!m)return
          const choices=await Promise.all(fastOptions(m).map(async q=>({...q,choiceKey:await streamProof(m,q)})))
          showFast({...m,choices})
        }).catch(()=>{})
        watchLine.hidden=!!tab.playerDocument
        if(!watchLine.hidden&&fastLine.hidden)fields.suggest(cleanName(cleanTitle(tab.title),'mp4'),fieldKey(),mode())
        capture.hidden=true
        $('watchDuration').textContent=seconds(meta.duration)+' · 播放器画质'
        stream.onclick=async()=>{
          const filename=cleanName(cleanTitle(tab.title),'mp4')
          stream.disabled=true
          try{
            await choose({action:'launch',tabId:tab.id,source:tab.url,url:page.url,mode:'platform',
              quality:0,stream:true},filename)
          }finally{if(!signal.aborted)stream.disabled=false}
        }
        if(options.hidden&&!/^正在/.test(status.textContent))status.textContent=''
        return inspected
      }).catch(()=>{})
      firstCheck=checkPlayer()
    }
    async function fallback(){
      const [state]=await chrome.scripting.executeScript({target:scriptTarget(tab),func:()=>{
        const player=document.querySelector('#movie_player')
        const v=player?.querySelector('video')
        return {playing:!!v?.videoWidth&&v.readyState>=1&&Number.isFinite(v.duration),
          protected:!!v?.mediaKeys,ad:!!player?.classList.contains('ad-showing')||!!player?.classList.contains('ad-interrupting')}
      }}).catch(()=>[])
      if(signal.aborted)return
      if(state?.result?.protected){status.textContent='视频受保护，无法下载。';return}
      if(state?.result?.ad){status.textContent='等待片头广告结束，正片开始后会自动显示下载按钮。';return}
      if(!state?.result?.playing){
        status.textContent+=' 请先在原网页确认视频能正常播放，再点「重新解析」。'
        return
      }
      if(ready){status.textContent='';return}
      if(tab.playerDocument)return
      capture.hidden=false
      status.textContent+=' 可保存网页播放缓冲。此操作会刷新原页，请从头播放并保持画质不变。'
    }
    function connect(){
      enable.hidden=false
      enable.disabled=false
      status.textContent='允许拾流调用 本机下载助手，自动合并画面和声音。只发送公开作品地址、画质、音画编号和校验摘要。'
      enable.onclick=async()=>{
        enable.disabled=true
        try{
          const granted=await chrome.permissions.request(permission)
          if(signal.aborted)return
          if(!granted){
            status.textContent='未开启本机通信。仍可使用网页资源和录制模式。'
            return
          }
          // Existing extension documents can keep the pre-grant chrome.runtime bindings.
          // Refresh only this selector, never the extension or any running task.
          if(typeof chrome.runtime.connectNative!=='function'&&await chrome.permissions.contains(permission)){
            location.reload()
            return
          }
          await probe()
        }catch{if(!signal.aborted)status.textContent='未能连接，请从工具栏重新打开拾流。'}
        finally{if(!signal.aborted)enable.disabled=false}
      }
    }
    async function probe(webOnly=false){
      if(signal.aborted)return
      if(page.name==='抖音')$('douyinOpen').disabled=true
      enable.hidden=refresh.hidden=options.hidden=capture.hidden=true
      status.textContent=page.name==='YouTube'?'正在检查其他可选画质…':'正在获取可下载的画质和声音…'
      try{
        let data
        try{
          if(webOnly)throw Error('未找到可直接下载的网页视频。')
          data=await probePlatform(page.url,signal)
        }
        catch(error){
          if(signal.aborted||page.name!=='YouTube'||/DRM/.test(error.message))throw error
          status.textContent='正在核对当前播放器提供的音视频…'
          if(tab.playerDocument)throw error
          data=await accessStream(tab,signal)
          if(!data)throw error
        }
        if(signal.aborted)return
        if(page.name==='抖音'){
          const now=await selectedPage(tab)
          if(signal.aborted)return
          if(now?.url!==page.url||dyReport&&data.duration&&Math.abs(dyReport.duration-data.duration)>1.5)
            throw Error('当前作品已切换，请重新解析。')
          $('douyinOpen').hidden=$('mediaReport').hidden=true
        }
        if(isBiliVideo(page)){
          checkNativeTitle(page,data)
          const updated=await selectedPage(tab,page.bili.cid)
          if(signal.aborted)return
          if(updated?.url!==page.url)throw Error(changedBili)
          const confirmed=verifyBili(updated,page.bili.cid)
          if(confirmed.anchor!==page.bili.anchor)throw Error(changedBili)
          if(page.bili.previous&&!page.bili.title){
            page.bili.title=data.title
            setTitle(data.title)
          }
        }else if(fastLine.hidden)setTitle(page.name==='YouTube'?cleanTitle(data.title):data.title)
        if(page.name!=='YouTube'&&data.options?.length){
          // Keep a single source of truth for the actual filename, quality,
          // transport and folder. Never append an unsynchronised MP4 button.
          const prior=mainChoices||[]
          const extra=data.options.filter(q=>!prior.some(row=>row.height===q.height))
            .map(q=>({...q,codec:'MP4',transport:'native'}))
          if(extra.length)showFast({observed:true,duration:page.bili?.player.duration||data.duration,
            choices:[...prior,...extra].sort((a,b)=>b.height-a.height)},Number(fastQuality.value))
          status.textContent=extra.length?'':'当前画质已全部列出。'
          return
        }
        time(data.duration)
        quality.replaceChildren()
        for(const [i,q] of data.options.entries()){
          quality.add(new Option(q.height+'p'+(i===0?' · 最高':''),String(q.height)))
        }
        const current=()=>data.options[quality.selectedIndex]
        quality.onchange=()=>{
          if(fastLine.hidden)fields.suggest(withSuffix(cleanName(title.textContent,'mp4'),'—'+current().height+'p'),
            fieldKey(),mode())
          info.textContent=[data.duration?seconds(data.duration):'',current().size?'约 '+bytes(current().size):''].filter(Boolean).join(' · ')
        }
        quality.onchange()
        options.hidden=!!tab.playerDocument
        status.textContent=options.hidden?'当前画质已全部列出。':data.browser?'已核对网页播放器的音画。':''
        save.disabled=false
        save.onclick=async()=>{
          const q=current()
          const filename=withSuffix(cleanName(title.textContent,'mp4'),'—'+q.height+'p')
          save.disabled=true
          try{
            await choose({action:'launch',tabId:tab.id,source:tab.url,url:page.url,mode:'platform',
              quality:q.height,browser:data.browser,nativeProof:q.nativeProof,choiceKey:q.choiceKey,hintSize:q.size},filename)
          }finally{if(!signal.aborted)save.disabled=false}
        }
      }catch(e){
        if(signal.aborted)return
        status.textContent=cleanMessage(e)
        if(page.name==='抖音'&&e.code==='DOUYIN_HELPER_UNAVAILABLE'){
          status.textContent=fastLine.hidden?'本机助手未取得这条作品。若网页能播放，请播放几秒后点「重新解析」。':
            '本机助手未取得其他画质，仍可直接下载上方画质。'
        }
        if(page.name==='YouTube'&&!/DRM|受保护/.test(e.message)){
          await fallback()
        }
      }finally{
        if(!signal.aborted&&page.name==='抖音')$('douyinOpen').disabled=false
        if(!signal.aborted)refresh.hidden=false
      }
    }
    refresh.onclick=recheck
    chrome.permissions.contains(permission).then(async allowed=>{
      await firstCheck
      if(signal.aborted||protectedMedia)return
      // No second request to a signed-out extractor when the active player
      // already offers independent transfers. Other methods remain available.
      if(!fastLine.hidden&&!tab.incognito){
        status.textContent=''
        refresh.hidden=false
        refresh.textContent='其他画质'
        let searchedWork=false
        refresh.onclick=async()=>{
          if(refresh.disabled||signal.aborted||submitting||fast.disabled)return
          if(!searchedWork&&page.name==='抖音'&&dyReport?.canRefresh&&!tab.playerDocument&&
            !mainChoices?.some(q=>q.reference)){
            searchedWork=true
            refresh.disabled=true
            refresh.textContent='查找中…'
            status.textContent='正在核对作品页的其他画质，现有画质可直接下载。'
            try{
              const extra=await refreshDouyin(tab.id,page.url,signal,'background')
              if(signal.aborted)return
              const next=(extra?.choices||[]).filter(q=>!mainChoices.some(o=>shortEdge(o)===shortEdge(q)))
                .map(q=>({...q,reference:true}))
              await Promise.all(next.map(async q=>{q.canConvert=await checkConversion(q)}))
              if(signal.aborted)return
              if(next.length&&!submitting&&!changing&&!fast.disabled){
                showFast({observed:true,duration:extra.duration,
                  choices:[...mainChoices,...next].sort((a,b)=>b.height-a.height)},Number(fastQuality.value))
                status.textContent='已加入 '+next.length+' 档网页画质。'
                return
              }
              status.textContent='作品页没有提供更多可用画质。'
            }catch(error){
              if(signal.aborted)return
              status.textContent='作品页未返回其他画质，已保留当前可用选项。'
            }finally{
              if(!signal.aborted){
                refresh.disabled=submitting||fast.disabled
                refresh.textContent=allowed?'本机助手':'连接助手'
              }
            }
            return
          }
          refresh.textContent='重新解析'
          refresh.onclick=recheck
          if(allowed)probe()
          else connect()
        }
        return
      }
      if(page.name==='抖音'&&fastLine.hidden){
        // An extractor with no browser session cannot speak for the page.
        // Report the player match first; only try the helper on request.
        const reason=dyReport?.restricted?'检测到受保护轨道或服务器拒绝访问，已停止自动重试。':
          dyReport?.issues.some(s=>s.includes('超时'))?'视频地址响应超时，自动重试后仍未取得完整音画。':
          dyReport?.checked?'已自动核对，仍未匹配到当前作品的完整音画。':
          '自动检查后仍未读到视频，请确认网页能正常播放。'
        if(allowed){
          enable.hidden=enable.disabled=false
          enable.textContent='尝试本机助手'
          enable.onclick=()=>probe()
        }else connect()
        status.textContent=dyError||reason
        $('mediaReport').hidden=!dyReport
        if(dyReport?.canRefresh&&!tab.incognito&&!tab.playerDocument){
          const open=$('douyinOpen')
          status.textContent=dyError||'后台未取得完整音画。也可在前台静音核对作品。'
          open.disabled=open.hidden=false
          open.onclick=async()=>{
            open.disabled=enable.disabled=refresh.disabled=true
            status.textContent='正在核对同一作品的画质，完成后自动返回。'
            try{
              const result=await refreshDouyin(tab.id,page.url,signal,true)
              if(signal.aborted)return
              if(!result?.choices?.length)throw Error('未取得完整音画，请稍后再试。')
              await Promise.all(result.choices.map(async q=>{q.canConvert=await checkConversion(q)}))
              if(signal.aborted)return
              showFast({...result,title:dyReport.title||result.title,
                choices:result.choices.map(q=>({...q,reference:true}))})
              open.hidden=enable.hidden=$('mediaReport').hidden=true
              status.textContent=''
            }catch(e){
              if(!signal.aborted){
                status.textContent=cleanMessage(e)
                if(/受保护|要求验证|要求登录|已切换/.test(e.message))open.hidden=enable.hidden=true
              }
            }finally{
              if(!signal.aborted)open.disabled=enable.disabled=refresh.disabled=false
            }
          }
        }
        refresh.textContent='重新解析'
        refresh.hidden=false
        refresh.onclick=recheck
        return
      }
      if(!allowed){
        if(page.name==='YouTube'&&!tab.incognito){
          probe(true).then(()=>{
            if(!signal.aborted&&options.hidden&&!ready){
              const why=status.textContent
              connect()
              status.textContent=why+' 也可连接本机助手尝试解析。'
            }
          })
        }else connect()
      }
      else if(tab.incognito){
        status.textContent='无痕窗口仅在点击后向本机助手发送当前视频地址。'
        refresh.textContent='解析视频'
        refresh.hidden=false
        refresh.onclick=()=>probe()
      }else{
        refresh.textContent='重新解析'
        probe()
      }
    }).catch(()=>{if(!signal.aborted)connect()})
  }
}
