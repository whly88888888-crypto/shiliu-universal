import {segmentIdentity,readPrefix,verifyPrefix,hashValue,hashBytes} from './media-proof.js';
import { pageAllowed } from './media.js';
// Only the offscreen transfer engine needs the muxer. Keep manifest checks lightweight.
const remux = async (...args) => (await import('./remux.js')).remux(...args);

import { Unsupported, keySpec, decodeSegment } from './segments.js';

// Playlists are untrusted data. The extension must not be used as a proxy to
// another local host. Same-origin development servers remain usable.
export function mediaUrl(value, base) {
  let url;
  try { url = new URL(value, base); } catch { throw new Unsupported('播放列表包含无效地址。'); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new Unsupported('仅支持不含账号密码的 HTTP 或 HTTPS 地址。');
  }
  if (!pageAllowed(url.href)) throw new Unsupported('此媒体来源不受支持。');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (base && url.origin !== new URL(base).origin) {
    const local = !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|lan|home|arpa)$/.test(host)
      || /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./.test(host);
    if (local) throw new Unsupported('已阻止播放列表访问其他本地地址。');
  }
  url.hash = '';
  return url.href;
}

function attrs(line) {
  const values = Object.create(null);
  for (const [,key,quoted,plain] of line.matchAll(/(?:^|,)\s*([\w-]+)=(?:"([^"]*)"|([^,]*))/g)) {
    values[key] = quoted ?? plain.trim();
  }
  return values;
}

function rangeOf(raw, url, previous) {
  if (!raw) return;
  const match = /^(\d+)(?:@(\d+))?$/.exec(raw);
  const length = Number(match?.[1]);
  const start = match?.[2] != null ? Number(match[2]) : previous?.url === url ? previous.range?.end + 1 : NaN;
  const end = start + length - 1;
  if (!(length > 0) || !Number.isSafeInteger(end)) throw new Unsupported('播放列表中的分段范围无效。');
  return {start,end};
}

function parse(text, base) {
  const lines = text.trim().split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
  if (lines.shift() !== '#EXTM3U') throw new Unsupported('没有找到有效的 M3U8 播放列表。');
  const audio = new Map(), variants = [], segments = [];
  let stream, duration, sequence = 0n, range, map, target = 6, live = true, key = null;
  for (const line of lines) {
    const value = line.slice(line.indexOf(':') + 1);
    // A master playlist can advertise session keys for *other* renditions.
    // Choose a rendition first and validate each of its actual media keys.
    if (line.startsWith('#EXT-X-SESSION-KEY:')) continue;
    if (line.startsWith('#EXT-X-KEY:')) {
      key = keySpec(attrs(value),base,mediaUrl);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) stream = attrs(value);
    else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attrs(value);
      if (a.TYPE === 'AUDIO' && a.URI && (!audio.has(a['GROUP-ID']) || a.DEFAULT === 'YES')) {
        audio.set(a['GROUP-ID'], mediaUrl(a.URI, base));
      }
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) target = Number(value) || 6;
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      if (!/^[0-9]{1,20}$/.test(value)) throw new Unsupported('分片序号格式无效。');
      sequence = BigInt(value);
    }
    else if (line.startsWith('#EXTINF:')) duration = parseFloat(value);
    else if (line.startsWith('#EXT-X-BYTERANGE:')) range = value;
    else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attrs(value);
      if (!a.URI) throw new Unsupported('没有找到初始化片段。');
      const url = mediaUrl(a.URI, base);
      if (key && !key.iv) throw new Unsupported('加密的初始化片段必须声明显式 IV。');
      map = {url,key,range:rangeOf(a.BYTERANGE,url,map)};
    } else if (line === '#EXT-X-ENDLIST') live = false;
    else if (line === '#EXT-X-GAP' || line === '#EXT-X-DISCONTINUITY' && segments.length) {
      throw new Unsupported('此列表存在缺失片段或不连续时间轴，请使用记录模式。');
    } else if (!line.startsWith('#')) {
      const url = mediaUrl(line, base);
      if (stream) {
        const height = Number(stream.RESOLUTION?.split('x')[1]) || 0;
        const rate = Number(stream.BANDWIDTH) || 0;
        const label = [height && height+'p',rate && Math.round(rate/1000)+' kbps'].filter(Boolean).join(' · ') || '线路 '+(variants.length+1);
        const averageRate = Number(stream['AVERAGE-BANDWIDTH']);
        variants.push({url,label,height,rate,group:stream.AUDIO,
          ...(Number.isSafeInteger(averageRate) && averageRate > 0 ? {averageRate} : {})});
        stream = undefined;
      } else {
        if (!(duration > 0) || !Number.isFinite(duration) || sequence > 0xffffffffffffffffn) {
          throw new Unsupported('分片时长或序号无效。');
        }
        segments.push({url, duration, sequence:sequence++, key, map, range:rangeOf(range,url,segments.at(-1))});
        duration = range = undefined;
      }
    }
  }
  for (const variant of variants) variant.audioUrl = audio.get(variant.group);
  variants.sort((a,b) => b.height-a.height || b.rate-a.rate);
  if (!variants.length && !segments.length) throw new Unsupported('没有可下载的完整片段。');
  return {variants, segments, target, live};
}

function sleep(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve,reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort',abort); resolve(); }, ms);
    signal?.addEventListener('abort',abort,{once:true});
  });
}

// Preserve each playlist boundary. Even a child pointing back to the
// original web page cannot restore its session after a cross-origin hop.
function descendants(base,send){
  const origin=new URL(base).origin
  return (url,init)=>send(url,new URL(url).origin===origin?init:{...init,omitSession:true})
}
async function request(item, signal, playlist = false, initial = false, send = fetch, onBytes) {
  const {url,range}=item;
  if(item.pull)send=item.pull
  const timeout = AbortSignal.timeout(30000);
  const response = await send(mediaUrl(url), {
    signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
    credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store',
    // Do not follow arbitrary redirects embedded by a third-party manifest.
    redirect: initial ? 'follow' : 'manual',
    headers:range ? {Range:'bytes='+range.start+'-'+range.end} :
      playlist ? {Accept:'application/vnd.apple.mpegurl, application/x-mpegURL, */*;q=0.8'} : {}
  });
  if (response.type === 'opaqueredirect' || response.status >= 300 && response.status < 400) {
    throw new Unsupported('分片需要重定向，请直接选择最终的媒体地址。');
  }
  if (!response.ok) {
    response.body?.cancel().catch(()=>{});
    const stage=playlist?'播放列表':'视频分片';
    if ([401,403].includes(response.status)) throw new Unsupported(stage+'访问被拒绝（HTTP '+response.status+'），请确认权限和链接有效期。');
    if (response.status===404 || response.status===410) throw new Unsupported(stage+'已失效或不存在（HTTP '+response.status+'）。');
    throw new Error(stage+'请求失败，服务器返回 HTTP '+response.status+'。');
  }
  if(!playlist&&/^(?:text\/|image\/|application\/(?:json|xml|xhtml))/i.test(response.headers.get('content-type')||'')){
    await response.body?.cancel()
    throw new Unsupported('分片返回了非视频响应。')
  }
  const base = mediaUrl(response.url || url, url);
  if (playlist) {
    const cap = 8 * 1024 * 1024;
    const reader = response.body?.getReader();
    if (!reader) throw new Unsupported('播放列表为空。');
    const decoder = new TextDecoder();
    let text = '', size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > cap) { await reader.cancel(); throw new Unsupported('播放列表过大。'); }
      text += decoder.decode(chunk.value,{stream:true});
    }
    const body=text+decoder.decode()
    if(/^\s*(?:<(?:!doctype|html|head|body)|\{|\[)/i.test(body))
      throw new Unsupported('播放列表返回了网页或非视频响应。请检查原网页能否正常播放。')
    return {...parse(body,base),base,pull:descendants(base,send)};
  }
  if (range) {
    const expected = 'bytes '+range.start+'-'+range.end+'/';
    if (response.status !== 206 || !response.headers.get('Content-Range')?.startsWith(expected)) {
      await response.body?.cancel();
      throw new Unsupported('服务器未返回所需的分段数据。');
    }
  }
  // Report actual network bytes even when a single segment is large. Do
  // not append it to the playable prefix until it has passed validation.
  let body = response;
  if (onBytes && response.body) {
    const identity = (response.headers.get('content-encoding') || 'identity') === 'identity';
    const size = identity ? Number(response.headers.get('content-length')) : 0;
    let received = 0;
    const stream = response.body.pipeThrough(new TransformStream({
      async transform(chunk, sink) {
        received += chunk.byteLength;
        await onBytes(received, size);
        sink.enqueue(chunk);
      }
    }));
    body = new Response(stream, {headers:{'Content-Type':response.headers.get('content-type')||'application/octet-stream'}});
  }
  const blob = await body.blob();
  if (!blob.size || range && blob.size !== range.end-range.start+1) throw new Error('分片不完整。');
  if(item.proof)await verifyPrefix(blob,item.proof)
  if(item.confirm)await item.confirm(blob)
  return decodeSegment(blob,item,signal,send);
}

// Used for size probes only. Never follow redirects or expose key descriptors.
export async function inspectSizeList(url, signal, send) {
  const {live, variants, segments}=await request({url},signal,true,false,send);
  return {live, variants, segments:segments.map(({url,duration,range,map})=>({
    url,duration,range,initRange:map?.range
  }))};
}

// Bind each selected VOD rendition to its segment timeline and a bounded
// media sample. Never return key URLs, key bytes, or private request headers.
async function vodProof(info,signal,head,timeout){
  if(info.live||!info.segments.length||info.variants.length)throw new Unsupported('无法核对这档点播清单。')
  const first=info.segments[0]
  const [digest,sample]=await Promise.all([segmentIdentity(info.segments),head||readPrefix(first.url,signal,info.pull,first.range,timeout)])
  return {duration:info.segments.reduce((sum,s)=>sum+s.duration,0),proof:{digest,first:sample},encrypted:!!first.key}
}
export async function hlsProof(url,signal,send){
  return vodProof(await request({url},signal,true,false,send),signal)
}

// Keep parsed keys and URLs inside the request closure. An MSE frame probe
// reads only the segment covering the selected instant plus its optional init.
// For encrypted HLS the byte seal covers ciphertext, checked before decoding.
export async function inspectHlsFrame(url,signal,send){
  const info=await request({url},signal,true,false,send)
  if(info.variants.length)return {variants:info.variants}
  if(info.live||!info.segments.length)throw new Unsupported('仅支持已结束的点播分片。')
  const duration=info.segments.reduce((s,row)=>s+row.duration,0)
  const locate=position=>{
    let time=0
    for(const [index,item] of info.segments.entries()){
      if(position<time+item.duration||index===info.segments.length-1)
        return {time,index,item}
      time+=item.duration
    }
  }
  let head
  const proof=()=>head??=vodProof(info,signal,undefined,8500)
  return {
    duration,proof,
    at(position){
      const {time,index,item}=locate(position)
      return {url:item.url,offset:Math.max(0,position-time),length:item.duration,index,
        async load(reserve){
          const witness={index}
          let prefix
          const read=async(part,field)=>{
            let previous=0
            const confirm=async raw=>{
              witness[field]=await hashBytes(await raw.arrayBuffer())
              if(field==='hash'&&!index){
                const length=Math.min(16384,raw.size)
                prefix={size:raw.size,length,hash:await hashBytes(await raw.slice(0,length).arrayBuffer())}
              }
            }
            return request({...part,confirm},signal,false,false,info.pull,received=>{
              reserve(received-previous)
              previous=received
            })
          }
          const data=[]
          if(item.map)data.push(await read(item.map,'initHash'))
          data.push(await read(item,'hash'))
          const blob=new Blob(data)
          return {blob,seal:async()=>{
            const value=prefix?await vodProof(info,signal,prefix):await proof()
            return {...value,proof:{...value.proof,witness}}
          }}
        }}
    }
  }
}

async function verifyWitness(blob,expected){
  if(blob.size>16*1024*1024||await hashBytes(await blob.arrayBuffer())!==expected)
    throw new Unsupported('分片内容指纹已变化，已停止保存。')
}
function attachWitness(info,seal){
  const mark=seal.witness
  if(!mark)return
  const part=info.segments[mark.index]
  if(!part||!!mark.initHash!==!!part.map)throw new Unsupported('分片内容指纹缺失，请重新选择。')
  part.confirm=blob=>verifyWitness(blob,mark.hash)
  if(part.map)part.map.confirm=blob=>verifyWitness(blob,mark.initHash)
}
export async function inspectHls(url, signal, send) {
  const info = await request({url},signal,true,true,send);
  return info.variants.length ? info.variants : [{url:info.base,label:'原始画质',live:info.live,encrypted:info.segments.some(x=>!!(x.key||x.map?.key))}];
}

async function retry(item, control, playlist = false, onBytes) {
  for (let attempt=0; ; attempt++) {
    await control.wait();
    control.signal.throwIfAborted();
    if (control.finish) return null;
    const stop = new AbortController();
    const poll = setInterval(()=> { if (control.finish) stop.abort(); }, 250);
    const previous=item.url
    try { return await request(item,AbortSignal.any([control.signal,stop.signal]),playlist,false,control.fetch,onBytes); }
    catch (error) {
      control.signal.throwIfAborted();
      if(onBytes)await onBytes(0,0);
      if (control.finish) return null;
      if(item.refresh&&attempt===0&&/HTTP (?:401|403|404|410)|非视频|没有找到有效的 M3U8/.test(error.message)){
        if(previous===item.url)await item.refresh()
        continue
      }
      if (/指纹/.test(error.message)||error instanceof Unsupported || attempt >= 2) throw error;
      await sleep(400 * (2 ** attempt),control.signal);
    } finally {
      clearInterval(poll);
    }
  }
}

async function recoverable(run, control, hasPartial) {
  while (!control.finish) {
    try { return await run(); }
    catch (error) {
      control.signal.throwIfAborted();
      if (/指纹/.test(error.message)||error instanceof Unsupported && !hasPartial) throw error;
      if (!control.finish) await control.recover(error);
    }
  }
  return null;
}

// Only cut *after* each track has supplied data for the next volume. A stop
// at exactly the threshold then returns a real last MP4, never just its init.
// Mux completed volumes in sequence without blocking live playlist refreshes.
function liveVolumes(tracks, control) {
  const cap = control.partBytes > 0 ? control.partBytes : 2 * 1024 ** 3;
  let previous = 0, index = 0, cut, error;
  let pending = Promise.resolve();
  function append(bytes) {
    if (!control.onPart) return;
    if (error) throw error;
    if (cut && tracks.every((t,i) => t.duration > cut.ends[i].time)) {
      const files = tracks.map((track,i) => {
        const end = cut.ends[i].length;
        const data = track.blobs.slice(0,end);
        // Keep the fMP4 initialization segment in front of every volume.
        track.blobs = (track.init ? [data[0]] : []).concat(track.blobs.slice(end));
        return new Blob(data);
      });
      previous = cut.bytes;
      cut = null;
      const number = ++index;
      pending = pending.then(async () => {
        if (error) return;
        const check = () => control.signal.throwIfAborted();
        check();
        const blob = await remux(files,check);
        check();
        await control.onPart(blob,number);
      }).catch(e => { error=e; });
    }
    if (!cut && bytes - previous >= cap && tracks.every(t=>t.duration)) {
      const times = tracks.map(t=>t.duration);
      if (Math.max(...times) - Math.min(...times) < .25) {
        cut = {bytes, ends:tracks.map(t=>({length:t.blobs.length,time:t.duration}))};
      }
    }
  }
  return {append, check(){if (error) throw error;}, async flush(){await pending; if(error) throw error;}};
}

// A refreshed playlist is adopted atomically, only after both its segment
// identity and initial sample match. Already completed segments stay intact.
function attachRenewal(info,track,seal,control){
  let pending,attempts=0
  async function renew(){
    if(++attempts>3)throw new Unsupported('播放清单多次失效，请重新解析。')
    await control.wait()
    const next=await retry(track,control,true)
    if(!next||next.live||next.segments.length!==info.segments.length||await segmentIdentity(next.segments)!==seal.digest)
      throw new Unsupported('分片清单指纹已变化，已停止保存。')
    const first=next.segments[0]
    const sample=await readPrefix(first.url,control.signal,next.pull,first.range)
    if(!seal.first||await hashValue(sample)!==await hashValue(seal.first))
      throw new Unsupported('分片内容指纹已变化，已停止保存。')
    control.signal.throwIfAborted()
    info.segments.forEach((part,i)=>{
      const other=next.segments[i]
      part.url=other.url
      part.key=other.key
      if(part.map)Object.assign(part.map,other.map)
    })
  }
  const refresh=()=>pending??=renew().finally(()=>{pending=null})
  for(const item of info.segments){
    item.refresh=refresh
    if(item.map)item.map.refresh=refresh
  }
}
export async function downloadHls(variant, control) {
  const tracks = [variant.url,variant.audioUrl].filter(Boolean).map(url => ({
    url, blobs:[], duration:0, next:null, ended:false
  }));
  if(control.reloadVariant){
    for(const [i,track] of tracks.entries()){
      track.refresh=async()=>{
        const next=await control.reloadVariant()
        const address=i?next.audioUrl:next.url
        if(!address||address===track.url)throw new Unsupported('未找到更新的画质地址，请重新解析。')
        track.url=address
      }
    }
  }
  let bytes = 0, segments = 0, count, live = false;
  const volumes = liveVolumes(tracks,control);
  let wasLive = false, encrypted = false;
  const hasPartial = () => tracks.every(track=>track.duration>0);
  const progress = extra => control.progress({
    bytes, segments, count, duration:tracks[0].duration, live, encrypted, canFinish:!control.manifest&&hasPartial(), segmentRatio:null, ...extra
  });
  refresh: while (!control.finish && tracks.some(track => !track.ended)) {
    volumes.check();
    const jobs = [];
    let interval = Infinity;
    for (const track of tracks) {
      if (track.ended) continue;
      let info;
      const path=new Set();
      for (;;) {
        if(path.has(track.url)||path.size>=4) throw new Unsupported('播放列表嵌套太深或出现循环。');
        path.add(track.url);
        info=await recoverable(() => retry(track,control,true),control,hasPartial());
        if(!info || !info.variants.length) break;
        const child=info.variants[0];
        track.url=child.url;
        track.pull=info.pull
        if(child.audioUrl && track===tracks[0] && tracks.length===1){
          tracks.push({url:child.audioUrl,pull:info.pull,blobs:[],duration:0,next:null,ended:false});
        }
      }
      if(!info) break;
      if(control.manifest){
        const seal=control.manifest[tracks.indexOf(track)]
        if(!seal||tracks.length!==control.manifest.length||info.live||await segmentIdentity(info.segments)!==seal.digest)
          throw new Unsupported('分片清单指纹发生变化，请重新选择当前作品。')
        if(seal.first)info.segments[0].proof=seal.first
        attachWitness(info,seal)
        attachRenewal(info,track,seal,control)
      }else if(control.identify&&!info.live&&info.segments.length&&!wasLive){
        const i=tracks.indexOf(track)
        const digest=await segmentIdentity(info.segments)
        await control.identify('playlist'+i,digest)
        const seal={digest}
        info.segments[0].confirm=async blob=>{
          const length=Math.min(16384,blob.size)
          const hash=await hashBytes(await blob.slice(0,length).arrayBuffer())
          seal.first={hash,length,size:blob.size}
          await control.identifyBlob('sample'+i,blob)
        }
        attachRenewal(info,track,seal,control)
      }
      if(control.vodDuration){
        const duration=info.segments.reduce((n,s)=>n+s.duration,0);
        if(info.live || !Number.isFinite(duration) || Math.abs(duration-control.vodDuration)>1.5)
          throw new Unsupported('视频时长已改变或仍在直播，请重新选择。');
      }
      interval = Math.min(interval,info.target * 500);
      track.ended = !info.live;
      let start = track.duration;
      if (track.next != null && info.segments[0].sequence > track.next) {
        const missed = info.segments[0].sequence - track.next;
        await control.recover(new Error('错过了 '+missed+' 个直播片段。可先保存已有内容，或继续并跳过空缺。'));
        if (control.finish) break;
      }
      for (const segment of info.segments) {
        encrypted ||= Boolean(segment.key || segment.map?.key);
        if (track.next != null && segment.sequence < track.next) continue;
        segment.pull=info.pull
        if (segment.map) {
          segment.map.pull=info.pull
          const id = JSON.stringify(segment.map);
          if (track.init && track.init !== id) {
            const reason=new Unsupported('直播初始化信息发生变化，请保存已有内容，或继续检查原线路。');
            if(!hasPartial())throw reason;
            await control.recover(reason);
            track.ended=false;
            if(control.finish)break refresh;
            continue refresh;
          }
          if (!track.init) {
            jobs.push({track,item:segment.map,start});
            track.init = id;
          }
        }
        jobs.push({track,item:segment,start});
        start += segment.duration;
      }
    }
    live = tracks.some(track => !track.ended);
    wasLive ||= live;
    count = live ? undefined : segments + jobs.filter(job=>job.track===tracks[0] && job.item.duration).length;
    progress({message:live?'正在保存直播':'正在下载片段'});
    // Interleave audio/video by presentation time. Only commit a contiguous
    // prefix, even if requests resolve out of order or the user stops early.
    jobs.sort((a,b)=>a.start-b.start);
    for (let i=0; i<jobs.length && !control.finish;) {
      const batch = jobs.slice(i,i+(live ? 1 : Math.max(1,Math.min(3,control.concurrency || 1))));
      // Each pending lane is replaced on retry, then removed exactly once
      // when its decoded bytes become part of the contiguous output.
      const pending = batch.map(()=>({received:0,part:0}));
      const showBatch=()=>{
        const raw=pending.reduce((n,p)=>n+p.received,0);
        const parts=pending.reduce((n,p)=>n+p.part,0);
        progress({bytes:bytes+raw,segmentRatio:count?(segments+parts)/count:null});
      };
      const report = lane=>async (received,size)=>{
        if(control.paused)await control.wait();
        if(control.finish||control.signal.aborted)return;
        const {track,item}=batch[lane];
        const fraction=track===tracks[0]&&item.duration&&size>0 ? Math.min(0.999,received/size) : 0;
        pending[lane]={received,part:fraction};
        showBatch();
      };
      const results = await Promise.allSettled(batch.map((job,lane)=>retry(job.item,control,false,report(lane))));
      await control.wait();
      control.signal.throwIfAborted();
      for (const [j,{track,item}] of batch.entries()) {
        const result = results[j];
        let blob = result.value;
        if (result.status === 'rejected') {
          control.signal.throwIfAborted();
          if (/指纹/.test(result.reason?.message)||result.reason instanceof Unsupported && !hasPartial()) throw result.reason;
          if (control.finish) break;
          await control.recover(result.reason);
          blob = await recoverable(() => retry(item,control,false,report(j)), control,hasPartial());
        }
        if (!blob) break;
        pending[j]={received:0,part:0};
        track.blobs.push(blob);
        bytes += blob.size;
        if (item.duration) {
          track.next = item.sequence + 1n;
          track.duration += item.duration;
          if (track === tracks[0]) segments++;
          if (wasLive) volumes.append(bytes);
          showBatch();
        }
      }
      i += batch.length;
    }
    if (live && !control.finish) {
      const until = Date.now() + Math.max(500, Math.min(interval,10000));
      while (Date.now() < until && !control.finish) {
        await sleep(Math.min(200,until-Date.now()),control.signal);
        await control.wait();
      }
    }
  }
  control.signal.throwIfAborted();
  if (!segments || tracks.some(track=>!track.duration)) throw new Error('还没有足够的完整片段可供保存。');
  await control.wait();
  const inputs = tracks.map(track => new Blob(track.blobs));
  progress({message:'正在合并 MP4', ratio:0});
  await volumes.flush();
  control.signal.throwIfAborted();
  return remux(inputs, ratio => {
    control.signal.throwIfAborted();
    progress({message:'正在合并 MP4',ratio});
  });
}
