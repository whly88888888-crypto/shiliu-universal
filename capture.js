// This function runs only in the user's chosen top-level document. MAIN is
// necessary for MSE. The real-time path runs in Chrome's isolated world.
// There are no page-to-extension listeners or web-accessible resources.
import './capture-start.js';
export const installCapture = globalThis[Symbol.for('stream-saver.installer')];
delete globalThis[Symbol.for('stream-saver.installer')];

// A fast player can append its entire movie before tabs.onUpdated fires.
// A short-lived, tab-scoped nonce gates the document_start hook. No site
// address or media bytes are stored there, and no page can request a job.
function markReload(token, url, clear, expectedSeconds) {
  const key = 'stream-saver.buffer-once.v1';
  if (location.href !== url) return false;
  if (clear) {
    const marker = sessionStorage.getItem(key);
    if (marker && JSON.parse(marker)?.token === token) sessionStorage.removeItem(key);
    return true;
  }
  let hash = 0;
  for (const char of location.href) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  if (sessionStorage.getItem(key)) return false;
  sessionStorage.setItem(key, JSON.stringify({token, expectedSeconds, expires:Date.now() + 25000, page:hash}));
  return true;
}

export function pullCapture(token, action, rate) {
  const handler = globalThis[Symbol.for('stream-saver.capture.v1')];
  return typeof handler === 'function' ? handler(token, action, rate) : null;
}

const delay = ms => new Promise(r => setTimeout(r, ms));
function decode(data) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(data);
  return Uint8Array.from(atob(data), c => c.charCodeAt(0));
}

export async function capture(tabId, mode, control, url) {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('请选择原视频标签页。');
  if (!/^https?:\/\//i.test(url)) throw new Error('只能录制普通网页中的视频。');
  if (!['buffer','record'].includes(mode)) throw new Error('录制模式无效。');
  const buffer = mode === 'buffer';
  const token = crypto.randomUUID();
  let doc, bytes = 0;
  const tracks = new Map();
  const invoke = async (func, ...args) => {
    const [injection] = await chrome.scripting.executeScript({
      target: doc ? {tabId, documentIds: [doc]} : {tabId},
      injectImmediately: true,
      world: buffer ? 'MAIN' : 'ISOLATED', func, args,
    });
    return injection;
  };
  const scriptId = 'capture-' + token;
  let registered = false;
  const unregister = async () => {
    if (!registered) return;
    await Promise.all([
      chrome.scripting.unregisterContentScripts({ids:[scriptId]}).catch(() => {}),
      invoke(markReload, token, url, true).catch(() => {}),
    ]);
    registered = false;
  };
  const release = () => {
    unregister();
    if (doc) invoke(pullCapture, token, 'dispose').catch(() => {});
  };
  control.signal.throwIfAborted();
  globalThis.window?.addEventListener('pagehide', release, { once: true });
  try {
    let previous = null;
    if (buffer) {
      control.progress({bytes, message:'正在刷新源网页，请在原页播放视频并保持清晰度不变。'});
      const check = await invoke(() => ({url:location.href, time:performance.timeOrigin}));
      if (check?.result?.url !== url) throw new Error('源网页已改变，请重新选择。');
      previous = check.result.time;
      const target = new URL(url);
      try {
        await chrome.scripting.registerContentScripts([{
          id:scriptId, matches:[target.protocol + '//' + target.hostname + '/*'],
          runAt:'document_start', world:'MAIN', allFrames:false,
          js:['capture-start.js'], persistAcrossSessions:false,
        }]);
        registered = true;
        const marked = await invoke(markReload, token, url, false, control.expectedSeconds||0);
        if (!marked?.result) await unregister();
      } catch {
        await unregister();
        // Browsers without dynamic registration or storage can still attach
        // directly to the reloaded document using injectImmediately.
      }
      control.signal.throwIfAborted();
      await new Promise((resolve, reject) => {
        const done = error => {
          chrome.tabs.onUpdated.removeListener(changed);
          clearTimeout(timer);
          error ? reject(error) : resolve();
        };
        const changed = (id, info) => {
          if (id === tabId && info.status === 'loading') done();
        };
        const timer = setTimeout(() => done(), 1800);
        chrome.tabs.onUpdated.addListener(changed);
        chrome.tabs.reload(tabId).catch(done);
      });
    }
    const startPolling = Date.now();
    const deadline = startPolling + 20000;
    while (!doc) {
      control.signal.throwIfAborted();
      let injection;
      try { injection = await invoke(installCapture, token, mode, url, previous, control.expectedSeconds||0); }
      catch (e) {
        if (!buffer || Date.now() > deadline || !/frame|document|navigat/i.test(e.message)) throw e;
      }
      if (injection?.result?.error) throw new Error(injection.result.error);
      if (injection?.result?.ok) doc = injection.documentId;
      if (!doc) {
        if (Date.now() > deadline) throw new Error('刷新超时，请在源网页加载完成后重试。');
        await delay(Date.now() - startPolling < 75 ? 2 : 100);
      }
    }
    await unregister();
    const started = Date.now();
    let previousTick = started, elapsed = 0;
    for (;;) {
      control.signal.throwIfAborted();
      const state = await control.drive?.(doc);
      const action = state?.ended || control.finish ? 'stop' : control.paused && !buffer ? 'pause' : 'read';
      const result = (await invoke(pullCapture, token, action, control.rate || 1))?.result;
      if (!result) throw new Error('录制已断开，请保持源网页和任务页打开。');
      if (result.error) throw new Error(String(result.error).slice(0,160));
      if (!Array.isArray(result.items) || result.items.length > 100) throw new Error('无效的缓冲数据。');
      // A browser-page download forwards already encoded batches to the offscreen
      // engine. The service worker owns only the selected tab and its short-lived hook.
      if (control.feed) {
        await control.feed(result.items, state, result.done);
        if (result.done) return;
        if (!result.more) await delay(260);
        continue;
      }
      let batch = 0;
      for (const item of result.items) {
        if (![0,1].includes(item.id) || !['video/mp4','audio/mp4','video/webm','audio/webm'].includes(item.type)
          || typeof item.data !== 'string' || (batch += item.data.length) > 4*1024*1024 + 300) throw new Error('录制数据格式无效。');
        const part = new Blob([decode(item.data)]);
        if (!tracks.has(item.id)) tracks.set(item.id,{type:item.type, parts:[]});
        tracks.get(item.id).parts.push(part);
        bytes += part.size;
      }
      const now = Date.now();
      if (action !== 'pause') elapsed += now - previousTick;
      previousTick = now;
      const message = !bytes && buffer
        ? '等待播放器缓冲，请在原网页播放。若一直为 0，请尝试实时录制。'
        : buffer ? '正在接收播放缓冲，请勿快进或切换清晰度。' : '正在实时录制，请保持原视频播放。';
      // MSE data can arrive far ahead of playback, especially at higher rates.
      control.progress({bytes, duration: buffer ? undefined : elapsed / 1000, message});
      if (result.done) break;
      if (!result.more) await delay(action === 'stop' ? 100 : 350);
    }
  } finally {
    globalThis.window?.removeEventListener('pagehide', release);
    await unregister();
    if (doc) await invoke(pullCapture, token, 'dispose').catch(() => {});
    if (doc) await control.restore?.(doc);
  }
  control.signal.throwIfAborted();
  if (!bytes) throw new Error('未收到视频数据，请先播放视频再录制。');
  const sources = [...tracks.values()].sort((a,b) => b.type.localeCompare(a.type))
    .map(({parts,type}) => new Blob(parts,{type}));
  if (!buffer) return sources[0];
  control.progress({bytes, ratio:0, message:'正在将缓冲合并为 MP4…'});
  const { remux } = await import('./remux.js');
  return remux(sources, ratio => {
    control.signal.throwIfAborted();
    control.progress({bytes, ratio, message:'正在将缓冲合并为 MP4…'});
  });
}
