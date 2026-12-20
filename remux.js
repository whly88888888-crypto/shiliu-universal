// Keep the input limited to local media bytes. Never let the demuxer resolve URLs.
import {
  Input, BlobSource, MPEG_TS, MP4, WEBM, MATROSKA, ADTS, MP3, OGG, QTFF,
  EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource,
  Output, Mp4OutputFormat, StreamTarget, AudioSampleSink, AudioSampleSource, canEncodeAudio,
} from './vendor/mediabunny.mjs';

const formats = [MP4, MPEG_TS, WEBM, MATROSKA, ADTS, MP3, OGG, QTFF];

export async function remux(blobs, onProgress = () => {}, {preferAAC=false,audioTimeline=0}={}) {
  if (!Array.isArray(blobs)) blobs = [blobs];
  if (!blobs.length || blobs.some(blob => !(blob instanceof Blob) || !blob.size)) {
    throw new Error('还没有可保存的媒体数据。');
  }
  const inputs = blobs.map(blob => new Input({ formats, source: new BlobSource(blob) }));
  const parts = [];
  let size = 0;
  const format = new Mp4OutputFormat({fastStart:false});
  const output = new Output({
    format,
    target: new StreamTarget(new WritableStream({
      write({data,position}) {
        // The MP4 muxer patches the mdat header on finalization. Blob slices
        // preserve a single contiguous file without a second full-size array.
        if (position === size) parts.push(new Blob([data]));
        else {
          const prior = new Blob(parts);
          if (position > size) throw new Error('封装数据不连续。');
          parts.length = 0;
          parts.push(prior.slice(0,position),new Blob([data]),prior.slice(position+data.length));
        }
        size = Math.max(size,position+data.length);
      }
    }), {chunked:true,chunkSize:2*1024*1024})
  });
  try {
    // Prefer the first video and the last audio (a separate default rendition, if present).
    const tracks = await Promise.all(inputs.map(async input => ({
      video: await input.getPrimaryVideoTrack(), audio: await input.getPrimaryAudioTrack()
    })));
    const video = tracks.find(t => t.video)?.video;
    const audio = tracks.reverse().find(t => t.audio)?.audio;
    if (!video && !audio) throw new Error('没有识别到音视频轨道。请从播放开头重试。');
    const jobs = [];
    for (const track of [video, audio].filter(Boolean)) {
      const codec = await track.getCodec();
      if (!codec || !format.getSupportedCodecs().includes(codec)) {
        throw new Error('当前媒体编码无法直接封装为 MP4。');
      }
      const isVideo = track.isVideoTrack();
      const sink = new EncodedPacketSink(track);
      let first = isVideo ? await sink.getFirstKeyPacket() : await sink.getFirstPacket();
      if (!first) throw new Error('缺少完整音帧或视频关键帧，请从开头播放后重试。');
      // Some split AAC renditions include decoder preroll before the video
      // timeline. Only trim whole packets preceding frame zero, and only if
      // the actual surplus agrees with this track's own movie header.
      if(!isVideo&&codec==='aac'&&audioTimeline>0&&jobs.length===1){
        const videoStart=jobs[0].first.timestamp,lead=videoStart-first.timestamp
        if(lead>.045&&lead<.5&&Math.abs(await track.computeDuration()-videoStart-audioTimeline)<.04){
          for(let i=0;i<32&&first.timestamp+first.duration<=videoStart+.00001;i++){
            const next=await sink.getNextPacket(first)
            if(!next||next.timestamp>videoStart+.00001||next.timestamp<=first.timestamp)break
            first=next
          }
        }
      }
      const decoderConfig = await track.getDecoderConfig();
      if (!decoderConfig) throw new Error('媒体缺少必要的编码信息。');
      // Preserve video packets. On Macs with an AAC encoder, make Opus audio
      // playable in native MP4 players without changing any existing HLS jobs.
      if (!isVideo && preferAAC && codec==='opus' && await track.canDecode() &&
          await canEncodeAudio('aac',{sampleRate:decoderConfig.sampleRate,
            numberOfChannels:decoderConfig.numberOfChannels,bitrate:192000})) {
        const source = new AudioSampleSource({codec:'aac',bitrate:192000});
        output.addAudioTrack(source);
        jobs.push({first,source,pcm:new AudioSampleSink(track)});
        continue;
      }
      const source = isVideo ? new EncodedVideoPacketSource(codec) : new EncodedAudioPacketSource(codec);
      if (isVideo) output.addVideoTrack(source, {rotation: await track.getRotation()});
      else output.addAudioTrack(source);
      jobs.push({first, sink, source, decoderConfig});
    }

    // Subtract one origin for both tracks, preserving the original audio/video offset.
    const origin = Math.min(...jobs.map(job => job.first.timestamp));
    const total = blobs.reduce((sum, blob) => sum + blob.size, 0);
    let bytes = 0, last = 0;
    await output.start();
    await Promise.all(jobs.map(async ({first, sink, source, decoderConfig, pcm}) => {
      if (pcm) {
        for await (const sample of pcm.samples()) {
          try {
            sample.setTimestamp(Math.max(0,sample.timestamp-origin));
            await source.add(sample);
          } finally { sample.close(); }
        }
        source.close();
        return;
      }
      let meta = {decoderConfig};
      for await (const packet of sink.packets(first)) {
        await source.add(packet.clone({timestamp:packet.timestamp - origin}), meta);
        meta = undefined;
        bytes += packet.data.byteLength;
        if (bytes - last > total / 100) {
          last = bytes;
          onProgress(Math.min(.99, bytes / total));
        }
      }
      source.close();
    }));
    await output.finalize();
    onProgress(1);
    return new Blob(parts, {type:'video/mp4'});
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    for (const input of inputs) input.dispose();
  }
}
