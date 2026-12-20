import { pageAllowed } from './media.js';

// Only join byte ranges when the server can identify the same representation.
// A 200 response to the first range request already contains the entire file.
const BLOCK = 2 * 1024 * 1024;
const TYPES = new Map(Object.entries({
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/x-flv': 'flv',
  'video/quicktime': 'mov', 'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi',
  'video/mpeg': 'mpeg', 'video/ogg': 'ogv', 'video/x-m4v': 'm4v',
  'video/3gpp':'3gp', 'video/3gpp2':'3g2', 'video/x-ms-wmv':'wmv', 'video/flv':'flv'
}));
class InvalidMedia extends Error {}
class SingleStream extends Error {}
class TransferError extends Error {}

function validator(headers) {
  const tag = headers.get('etag');
  if (tag && /^"[^"]*"$/.test(tag)) return tag;
  const date = headers.get('last-modified');
  return date && Number.isFinite(Date.parse(date)) ? date : null;
}

function describe(response, request, source, audio) {
  const { headers, status } = response;
  if (status === 416 && request && !source) throw new SingleStream();
  if (status !== 200 && status !== 206) {
    const message = '下载请求失败（HTTP ' + status + '）';
    if (status >= 500 || status === 408 || status === 429) throw new TransferError(message);
    throw new InvalidMedia(message);
  }
  const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase() || source?.type || 'application/octet-stream';
  if (!type.startsWith('video/') && !(audio && ['audio/mp4', 'audio/x-m4a'].includes(type)) && !/^(application\/(octet-stream|x-flv|mp4|binary|force-download|download)|binary\/octet-stream)$/.test(type)) {
    throw new InvalidMedia('服务器没有返回视频，请确认链接仍然有效。');
  }
  const encoded = (headers.get('content-encoding') || 'identity').toLowerCase() !== 'identity';
  const length = encoded ? 0 : Number(headers.get('content-length'));
  if (!Number.isSafeInteger(length) || length < 0) throw new InvalidMedia('文件长度无效。');
  if (status === 200) {
    if (source) throw new InvalidMedia('分段下载期间文件或服务器响应发生变化，请重新下载。');
    return { type, size: length, total: length };
  }
  if (!request) throw new InvalidMedia('服务器只返回了部分视频，无法保存完整文件。');
  if (encoded && !source) throw new SingleStream();
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(headers.get('content-range') || '');
  if (!match && !source) throw new SingleStream();
  if (!match || encoded) throw new InvalidMedia('服务器返回了无效的分段。');
  const [, start, end, total] = match.map(Number);
  const size = end - start + 1;
  if (!Number.isSafeInteger(total) || start !== request.start || end < start || end >= total ||
      end > request.end || (source && end !== request.end) || (length && length !== size)) {
    throw new InvalidMedia('服务器返回的分段范围不匹配，已停止合并。');
  }
  const version = validator(headers);
  if (source && (version !== source.version || total !== source.total || type !== source.type)) {
    throw new InvalidMedia('下载期间源文件发生变化，已停止合并。');
  }
  if (!source && size < total && (!version || size < 65536)) throw new SingleStream();
  return { type, size, total, version };
}

// Convert small chunks into browser-managed Blobs regularly. The final Blob can
// then be assembled from Blob references without one file-sized JS buffer.
async function readPart(url, request, source, control, signal, report) {
  const stop = new AbortController();
  const headers = {};
  if (request) headers.Range = 'bytes=' + request.start + '-' + request.end;
  if (source) headers['If-Range'] = source.version;
  let touch = Date.now(), meta, size = 0, held = 0;
  const blobs = [], chunks = [];
  const flush = () => {
    if (held) blobs.push(new Blob(chunks));
    chunks.length = held = 0;
  };
  const timer = setInterval(() => {
    if (control.finish || (touch && Date.now() - touch > 30000)) stop.abort();
  }, 200);
  try {
    // Never forward If-Range metadata to a redirector or a different server.
    const response = await (control.fetch || fetch)(source?.resolved || url, {
      headers, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      redirect: control.noRedirect ? 'error' : source ? 'manual' : 'follow',
      signal: AbortSignal.any([signal, stop.signal])
    });
    if (response.type === 'opaqueredirect' || !pageAllowed(response.url || url)) {
      throw new InvalidMedia('视频地址发生变化或不受支持，请刷新列表。');
    }
    meta = describe(response, request, source, control.audio);
    meta.resolved = response.url || url;
    if (!response.body) throw new InvalidMedia('服务器未返回文件内容。');
    const reader = response.body.getReader();
    report(0, meta);
    while (!control.finish) {
      touch = 0;
      await control.wait();
      signal.throwIfAborted();
      if (control.finish) break;
      touch = Date.now();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (meta.size && size > meta.size) throw new InvalidMedia('分段长度超出预期。');
      held += value.byteLength;
      chunks.push(value);
      if (held >= BLOCK) flush();
      report(size, meta);
    }
    if (!control.finish && meta.size && size !== meta.size) throw new TransferError('分段未完整接收。');
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SingleStream || error instanceof InvalidMedia || error instanceof TransferError) throw error;
    if (!control.finish) throw new Error(stop.signal.aborted ? '下载请求超时。' : '网络中断或未能读取完整数据。');
  } finally {
    clearInterval(timer);
    stop.abort();
  }
  signal.throwIfAborted();
  flush();
  const blob = new Blob(blobs, { type: meta?.type });
  if (!blob.size && !control.finish) throw new InvalidMedia('服务器返回了空文件。');
  if (!request?.start && blob.size) {
    const bytes = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
      bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    const prefix = new TextDecoder(encoding).decode(bytes);
    if (/^\s*(?:<|\{|\[|#EXTM3U)/i.test(prefix)) {
      throw new InvalidMedia('链接返回了网页或播放清单，无法按静态视频保存。');
    }
    if (!TYPES.has(meta.type)) {
      const brand = String.fromCharCode(...bytes.slice(4, 12));
      if (prefix.startsWith('FLV')) meta.detected = 'video/x-flv';
      else if (brand.startsWith('ftyp')) {
        if (!control.audio && brand.startsWith('ftypM4A')) throw new InvalidMedia('服务器返回了独立音轨。');
        meta.detected = brand.startsWith('ftypqt') ? 'video/quicktime' : brand.startsWith('ftyp3gp') ? 'video/3gpp' : 'video/mp4';
      } else if (bytes.length >= 4 && new DataView(bytes.buffer).getUint32(0) === 0x1a45dfa3) {
        meta.detected = prefix.includes('matroska') ? 'video/x-matroska' : 'video/webm';
      }
    }
  }
  return { ...meta, blob };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export async function downloadDirect(url, control) {
  if (!pageAllowed(url)) {
    throw new InvalidMedia('此视频地址不受支持。');
  }
  const stop = new AbortController();
  const signal = AbortSignal.any([control.signal, stop.signal]);
  let recovering, saved = 0, current = [], source;
  // Re-acquire once per expired route. Every lane must retain If-Range and
  // describe() must still validate the representation, size and byte interval.
  let renewal, renewalCount = 0;
  async function refresh(previous, error) {
    if (!control.renew || !/HTTP (?:401|403|404|410)|没有返回视频|返回了网页/.test(error.message)) throw error;
    if (previous !== (source?.resolved || url)) return;
    if (!renewal) {
      if (renewalCount++ >= 2) throw error;
      renewal = (async () => {
        await control.wait();
        const next = await control.renew(previous, error);
        signal.throwIfAborted();
        if (!next || !pageAllowed(next) || new URL(next).origin !== new URL(previous).origin) throw error;
        url = next;
        if (source) source.resolved = next;
      })().finally(() => { renewal = null; });
    }
    return renewal;
  }
  const report = (lane, size, meta, message) => {
    current[lane] = size;
    const bytes = saved + current.reduce((a, b) => a + b, 0);
    const total = meta?.total || source?.total || undefined;
    const extension = TYPES.get(source?.detected || meta?.type || source?.type);
    control.progress({ bytes, total, ...(extension ? { extension } : {}), message,
      ratio: total ? bytes / total : undefined });
  };
  async function part(request, lane = 0) {
    for (let failures = 0; ; ) {
      signal.throwIfAborted();
      await control.wait();
      signal.throwIfAborted();
      if (control.finish) return { blob: new Blob() };
      const previous = source?.resolved || url;
      try {
        return await readPart(url, request, source, control, signal,
          (bytes, meta) => report(lane, bytes, meta));
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof SingleStream) throw error;
        if (error instanceof InvalidMedia) {
          await refresh(previous, error);
          report(lane, 0, source, '已核对同一视频，正在继续下载');
          continue;
        }
        if (++failures <= 2) {
          report(lane, 0, source, '请求失败，正在重试…');
          await sleep(failures * 350, signal);
        } else {
          // Concurrent failures share a single user decision.
          recovering ??= control.recover(error).finally(() => { recovering = null; });
          await recovering;
          failures = 0;
        }
      }
    }
  }

  try {
    try {
      source = await part({ start: 0, end: BLOCK - 1 });
    } catch (error) {
      if (!(error instanceof SingleStream)) throw error;
      source = await part(null);
    }
    if (!source.blob.size) throw new InvalidMedia('暂时没有可保存的数据。');
    if (control.first && !control.finish) await control.first(source.blob);
    const result = [source.blob];
    saved = source.blob.size;
    // Keep only the consecutive prefix when the user stops multiple lanes.
    while (source.version && saved < source.total && !control.finish) {
      current = [];
      const lanes = Math.min(3, Math.max(1, Math.floor(control.concurrency) || 1));
      const batch = [];
      for (let i = 0; i < lanes; i++) {
        const start = saved + i * source.size;
        if (start >= source.total) break;
        batch.push(part({ start, end: Math.min(start + source.size, source.total) - 1 }, i));
      }
      for (const item of await Promise.all(batch)) {
        if (item.blob.size) result.push(item.blob);
        saved += item.blob.size;
        if (item.blob.size !== item.size) break;
      }
    }
    signal.throwIfAborted();
    if (!control.finish && source.total && saved !== source.total) throw new InvalidMedia('下载不完整。');
    current = [];
    report(0, 0, source);
    return new Blob(result, { type: source.detected || source.type });
  } finally {
    stop.abort();
  }
}
