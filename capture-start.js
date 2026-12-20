// Loaded as a module in the task page and, for an explicitly requested
// buffer recording only, as a one-shot document_start script on the source.
// Keep the injection function self-contained for chrome.scripting.
(() => {
'use strict';
function installCapture(token, mode, url, previousTime, expectedSeconds) {
  if (previousTime === performance.timeOrigin) return { pending: true };
  if (location.href !== url) return { error: '源网页已改变，请回到目标网页重新开始。' };
  const slot = Symbol.for('stream-saver.capture.v1');
  if (globalThis[slot]?.owns?.(token)) return { ok:true };
  if (globalThis[slot]) return { error: '这页已有录制，请先结束原任务。' };
  const videos = () => Array.from(document.querySelectorAll('video'));
  const protectedMessage = '遇到加密或受保护的视频，已停止录制。';
  if (videos().some(v => v.mediaKeys)) return { error: protectedMessage };

  let error, done = false, disposed = false, watchdog, recorder, stream;
  let chooseSource;
  let bytes = 0, chunks = [], wantedRate, adjusted, oldRate;
  const MAX_QUEUE = 96 * 1024 * 1024;
  const BATCH = 3 * 1024 * 1024;
  const cleanups = [];
  function listen(target, type, fn) {
    target.addEventListener(type, fn, true);
    cleanups.push(() => target.removeEventListener(type, fn, true));
  }
  function finish() {
    if (done) return;
    done = true;
    for (const fn of cleanups.reverse()) {
      try { fn(); } catch { /* Player was removed or replaced. */ }
    }
    if (adjusted && adjusted.playbackRate === wantedRate) {
      try { adjusted.playbackRate = oldRate; } catch {}
    }
    if (stream) for (const track of stream.getTracks()) track.stop();
  }
  function block(reason) {
    error = reason;
    chunks = [];
    bytes = 0;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    finish();
  }
  function dispose() {
    disposed = true;
    clearTimeout(watchdog);
    block('录制已取消。');
    if (globalThis[slot] === command) delete globalThis[slot];
  }
  function keepAlive() {
    clearTimeout(watchdog);
    watchdog = setTimeout(dispose, 30000);
  }
  function enqueue(id, type, data) {
    if (done || disposed || error) return;
    if (bytes + data.size > MAX_QUEUE) {
      block('暂存区已满。请保持录制页打开，并尝试降低清晰度。');
      return;
    }
    for (let i = 0; i < data.size; i += BATCH) {
      chunks.push({ id, type, blob: data.slice(i, i + BATCH) });
    }
    bytes += data.size;
  }
  function setSpeed(rate) {
    if (rate === 1 && !adjusted && !wantedRate) return;
    if (![1, 1.5, 2, 3, 4, 5].includes(rate)) return;
    if (wantedRate === rate && adjusted) return;
    const candidates = videos();
    const player = adjusted || candidates.find(v => !v.paused) || candidates[0];
    if (!player) return;
    try {
      if (!adjusted) oldRate = player.playbackRate;
      player.playbackRate = rate;
      adjusted = player;
      wantedRate = rate;
    } catch { /* Player controls can limit playback speed. */ }
  }
  async function serialize(blob) {
    const data = new Uint8Array(await blob.arrayBuffer());
    if (data.toBase64) return data.toBase64();
    let s = '';
    for (let i = 0; i < data.length; i += 32768) {
      s += String.fromCharCode(...data.subarray(i, i + 32768));
    }
    return btoa(s);
  }
  async function command(key, action, rate) {
    if (key !== token || disposed) return null;
    if (action === 'dispose') { dispose(); return null; }
    keepAlive();
    if (videos().some(v => v.mediaKeys)) block(protectedMessage);
    if (!done) {
      chooseSource?.();
      if (action === 'stop') {
        if (!recorder) finish();
        else if (recorder.state !== 'inactive') recorder.stop();
      } else if (recorder) {
        if (action === 'pause' && recorder.state === 'recording') recorder.pause();
        if (action === 'read' && recorder.state === 'paused') recorder.resume();
      } else setSpeed(rate);
    }
    let n = 0;
    const items = [];
    while (chunks.length && n + chunks[0].blob.size <= BATCH && items.length < 100) {
      const {id, type, blob} = chunks.shift();
      n += blob.size;
      bytes -= blob.size;
      items.push({ id, type, data: await serialize(blob) });
    }
    if (error) return { error };
    return { items, done: done && !chunks.length, more: !!chunks.length };
  }
  // Reject protected initialization metadata without extracting any keys.
  // The browser's encrypted event and mediaKeys checks remain authoritative.
  function isProtectedInit(data, mime) {
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    const header = view.subarray(0, 2 * 1024 * 1024);
    if (mime.endsWith('/mp4')) {
      const sizes = new DataView(header.buffer, header.byteOffset, header.byteLength);
      for (const kind of ['encv', 'enca', 'pssh', 'senc', 'tenc']) {
        const start = kind.charCodeAt(0);
        for (let i = header.indexOf(start, 4); i !== -1; i = header.indexOf(start, i + 1)) {
          if (header[i+1] === kind.charCodeAt(1) && header[i+2] === kind.charCodeAt(2)
            && header[i+3] === kind.charCodeAt(3)) {
            const size = sizes.getUint32(i - 4);
            if (size >= 8 && size <= 16777216) return true;
          }
        }
      }
    } else if (view[0] === 0x1a && view[1] === 0x45 && view[2] === 0xdf && view[3] === 0xa3) {
      // WebM ContentEncryption and its algorithm / key ID element.
      for (let i = 4; i < Math.min(65536, header.length); i++) {
        if (header[i] === 0x1f && header[i+1] === 0x43 && header[i+2] === 0xb6 && header[i+3] === 0x75) break;
        if (header[i] !== 0x50 || header[i+1] !== 0x35) continue;
        for (let j = i+3; j < i+19; j++) {
          if (header[j] === 0x47 && (header[j+1] === 0xe1 || header[j+1] === 0xe2)) return true;
        }
      }
    }
    return false;
  }
  // Only for an explicit single-film download. A pre-roll and the actual movie
  // can have separate MediaSources and can be loaded at the same time. Never
  // forward a source until the selected player and the source match the film.
  function hookMovie() {
    if (!globalThis.MediaSource) throw new Error('浏览器不支持播放器缓冲。');
    const sources = new Map();
    const proto = MediaSource.prototype;
    const original = proto.addSourceBuffer;
    const matches = n => Number.isFinite(n) && Math.abs(n-expectedSeconds)<=Math.max(.6,expectedSeconds*.001);
    let selected, pendingBytes = 0;
    function drop(group) {
      for (const part of group.pending) pendingBytes-=part.blob.size;
      group.pending=[];
      group.dropped=true;
    }
    chooseSource = () => {
      if (done || selected) return;
      const player=document.querySelector('#movie_player');
      if (!player || player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')
          || !matches(player.querySelector('video')?.duration)) return;
      const usable=[...sources.values()].filter(g=>!g.dropped && matches(g.media.duration));
      if (usable.length>1) { block('存在多个同长度视频，请重新打开正片。'); return; }
      if (!usable.length) return;
      selected=usable[0];
      for (const g of sources.values()) if (g!==selected) drop(g);
      for (const part of selected.pending) enqueue(part.id,part.type,part.blob);
      pendingBytes=0;
      selected.pending=[];
      if (selected.ended) finish();
    };
    function add(type) {
      const buffer=original.call(this,type);
      const mime=type.split(';')[0].trim().toLowerCase();
      if (done || !['video/mp4','audio/mp4','video/webm','audio/webm'].includes(mime)
          || (selected && selected.media!==this)) return buffer;
      let group=sources.get(this);
      if (!group) {
        group={media:this,tracks:0,pending:[],ended:false,dropped:false};
        sources.set(this,group);
        listen(this,'sourceended',()=>{
          group.ended=true;
          if (group===selected) finish();
          else if (!matches(group.media.duration)) drop(group);
        });
      }
      const id=group.tracks++;
      const desc=Object.getOwnPropertyDescriptor(buffer,'appendBuffer');
      const append=buffer.appendBuffer;
      function write(data) {
        const result=append.call(this,data);
        if (!done && this===buffer && !group.dropped) {
          try {
            if (isProtectedInit(data,mime)) block(protectedMessage);
            else if (group===selected && id>1) block('播放器已切换轨道，请固定画质后重试。');
            else if (group===selected) enqueue(id,mime,new Blob([data]));
            else if (group.ended && !matches(group.media.duration)) drop(group);
            else {
              const blob=new Blob([data]);
              pendingBytes+=blob.size;
              if (pendingBytes>MAX_QUEUE) block('等待正片时缓冲区已满，请重新打开视频。');
              else group.pending.push({id,type:mime,blob});
            }
          } catch { block('无法接收当前播放器的缓冲。'); }
        }
        return result;
      }
      try {
        buffer.appendBuffer=write;
        cleanups.push(()=>{
          if (buffer.appendBuffer!==write) return;
          if (desc) Object.defineProperty(buffer,'appendBuffer',desc);
          else delete buffer.appendBuffer;
        });
      } catch { block('无法接收当前播放器的缓冲。'); }
      return buffer;
    }
    proto.addSourceBuffer=add;
    cleanups.push(()=>{
      if (proto.addSourceBuffer===add) proto.addSourceBuffer=original;
      sources.clear();
    });
  }
  function hookBuffer() {
    if (!globalThis.MediaSource) throw new Error('浏览器不支持媒体缓冲录制。');
    const proto = MediaSource.prototype;
    const add = proto.addSourceBuffer;
    const bufferProto = globalThis.SourceBuffer?.prototype;
    const originalAppend = bufferProto?.appendBuffer;
    let first, tracks = 0;
    const known = new WeakSet();
    function attach(buffer, mime) {
      if (tracks >= 2) { block('音视频轨道已切换，请固定清晰度后重试。'); return; }
      const id = tracks++;
      const original = Object.getOwnPropertyDescriptor(buffer, 'appendBuffer');
      const append = originalAppend || buffer.appendBuffer;
      function recordAppend(data) {
        const result = append.call(this, data);
        if (!done && this === buffer) {
          try {
            // Blob snapshots the exact view, including offset, before the
            // player can reuse its ArrayBuffer for another chunk.
            if (isProtectedInit(data, mime)) block(protectedMessage);
            else enqueue(id, mime, new Blob([data]));
          } catch { block('浏览器无法复制此缓冲类型，请改用实时录制。'); }
        }
        return result;
      }
      try {
        buffer.appendBuffer = recordAppend;
        cleanups.push(() => {
          if (buffer.appendBuffer !== recordAppend) return;
          if (original) Object.defineProperty(buffer, 'appendBuffer', original);
          else delete buffer.appendBuffer;
        });
      } catch { block('无法读取该播放器的缓冲，请改用实时录制。'); }
    }
    function addBuffer(type) {
      const buffer = add.call(this, type);
      known.add(buffer);
      if (done || (first && this !== first) || !/^(audio|video)\/(mp4|webm)\b/i.test(type)) return buffer;
      if (!first) {
        first = this;
        listen(first, 'sourceended', finish);
      }
      attach(buffer, type.split(';')[0].toLowerCase());
      return buffer;
    }
    // Some players create their SourceBuffers before the loading event
    // arrives. Accept only recognisable initialization segments on them.
    function earlyAppend(data) {
      if (!done && !known.has(this) && !first) {
        known.add(this);
        const v = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        const mp4 = v[4]===0x66 && v[5]===0x74 && v[6]===0x79 && v[7]===0x70;
        const webm = v[0]===0x1a && v[1]===0x45 && v[2]===0xdf && v[3]===0xa3;
        if (mp4 || webm) {
          attach(this, mp4 ? 'video/mp4' : 'video/webm');
          if (this.appendBuffer !== earlyAppend) return this.appendBuffer(data);
        }
      }
      return originalAppend.call(this, data);
    }
    if (originalAppend) {
      bufferProto.appendBuffer = earlyAppend;
      cleanups.push(() => {
        if (bufferProto.appendBuffer === earlyAppend) bufferProto.appendBuffer = originalAppend;
      });
    }
    proto.addSourceBuffer = addBuffer;
    cleanups.push(() => {
      if (proto.addSourceBuffer === addBuffer) proto.addSourceBuffer = add;
    });
  }
  function hookRecorder() {
    const area = v => v.clientWidth * v.clientHeight;
    const player = videos().filter(v => !v.ended && !v.paused && v.readyState >= 2 && !v.srcObject)
      .sort((a,b) => area(b) - area(a))[0];
    if (!player) throw new Error('请先在原网页播放视频，再开始实时录制。');
    if (!player.captureStream || !globalThis.MediaRecorder) throw new Error('浏览器不支持实时录制。');
    stream = player.captureStream();
    if (!stream.getVideoTracks().length) throw new Error('无法读取视频轨道，请确认视频正在播放。');
    const mimeType = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
    ].find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('缺少适用的录制编码器。');
    recorder = new MediaRecorder(stream, { mimeType });
    listen(recorder, 'dataavailable', e => enqueue(0, mimeType.split(';')[0], e.data));
    listen(recorder, 'stop', finish);
    listen(recorder, 'error', () => block('播放器中断或不支持该编码，录制已停止。'));
    listen(player, 'emptied', () => {
      if (recorder.state !== 'inactive') recorder.stop();
    });
    listen(player, 'ended', () => { if (recorder.state !== 'inactive') recorder.stop(); });
    recorder.start(1000);
  }
  try {
    command.owns = value => token === value;
    globalThis[slot] = command;
    keepAlive();
    listen(document, 'encrypted', () => block(protectedMessage));
    listen(document, 'waitingforkey', () => block(protectedMessage));
    if (globalThis.addEventListener) listen(globalThis, 'pagehide', dispose);
    if (mode === 'buffer' && Number.isFinite(expectedSeconds) && expectedSeconds>0) hookMovie();
    else if (mode === 'buffer') hookBuffer();
    else hookRecorder();
    return { ok: true };
  } catch (e) {
    dispose();
    return { error: e.name === 'Error' ? e.message :
      '该播放器不允许录制，请尝试可直接下载的视频。' };
  }
}

if (typeof location === 'undefined' || location.protocol === 'chrome-extension:') {
  globalThis[Symbol.for('stream-saver.installer')] = installCapture;
  return;
}
try {
  if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return;
  const key = 'stream-saver.buffer-once.v1';
  const marker = sessionStorage.getItem(key);
  if (!marker) return;
  const {token, expires, page, expectedSeconds} = JSON.parse(marker);
  if (!/^[0-9a-f-]{36}$/.test(token) || typeof expires !== 'number') return;
  sessionStorage.removeItem(key);
  let hash = 0;
  for (const char of location.href) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  if (page !== hash || Date.now() > expires || expires > Date.now() + 30000) return;
  installCapture(token, 'buffer', location.href, null, expectedSeconds);
} catch { /* Storage may be unavailable. The task page also injects directly. */ }
})();
