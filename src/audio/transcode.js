// 把解密后的音频转成录音机能放的格式（浏览器/WebView 内的 WebAudio + lamejs）
import { Mp3Encoder } from '@breezystack/lamejs';

/** 用 WebAudio 解码成 PCM（Chrome / 安卓 WebView 支持 MP3、FLAC、OGG、WAV、M4A） */
export async function decodeAudio(bytes) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('当前环境不支持 WebAudio，无法转码');
  const ctx = new AC();
  try {
    // decodeAudioData 会接管 ArrayBuffer，所以复制一份
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return await ctx.decodeAudioData(ab);
  } finally {
    try { await ctx.close(); } catch { /* ignore */ }
  }
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/** 编码为 16-bit PCM WAV */
export function encodeWav(audioBuffer) {
  const channels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const frames = audioBuffer.length;
  const dataSize = frames * channels * 2;
  const out = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(out);

  writeAscii(dv, 0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeAscii(dv, 8, 'WAVE');
  writeAscii(dv, 12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, channels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * channels * 2, true);
  dv.setUint16(32, channels * 2, true);
  dv.setUint16(34, 16, true);
  writeAscii(dv, 36, 'data');
  dv.setUint32(40, dataSize, true);

  const chans = [];
  for (let c = 0; c < channels; c++) chans.push(audioBuffer.getChannelData(c));
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      let s = chans[c][i];
      s = Math.max(-1, Math.min(1, s));
      dv.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Uint8Array(out);
}

function floatTo16(f) {
  const s = Math.max(-1, Math.min(1, f));
  return s < 0 ? s * 0x8000 : s * 0x7fff;
}

const LAME_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

/** 编码为 MP3（lamejs），按块处理并让出主线程，避免界面卡死 */
export async function encodeMp3(audioBuffer, kbps = 192) {
  const channels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = LAME_RATES.includes(audioBuffer.sampleRate) ? audioBuffer.sampleRate : 44100;
  const encoder = new Mp3Encoder(channels, sampleRate, kbps);

  const left = audioBuffer.getChannelData(0);
  const right = channels > 1 ? audioBuffer.getChannelData(1) : null;
  const total = audioBuffer.length;
  const BLOCK = 1152;
  const l16 = new Int16Array(BLOCK);
  const r16 = new Int16Array(BLOCK);
  const chunks = [];
  let totalBytes = 0;

  for (let i = 0; i < total; i += BLOCK) {
    const n = Math.min(BLOCK, total - i);
    for (let j = 0; j < n; j++) {
      l16[j] = floatTo16(left[i + j]);
      if (right) r16[j] = floatTo16(right[i + j]);
    }
    const buf = right
      ? encoder.encodeBuffer(l16.subarray(0, n), r16.subarray(0, n))
      : encoder.encodeBuffer(l16.subarray(0, n));
    if (buf.length > 0) {
      const u = new Uint8Array(buf.length);
      u.set(buf);
      chunks.push(u);
      totalBytes += u.length;
    }
    // 每处理约 0.5 秒音频让出一次主线程
    if ((i / BLOCK) % 20 === 19) await new Promise((r) => setTimeout(r, 0));
  }
  const tail = encoder.flush();
  if (tail.length > 0) {
    const u = new Uint8Array(tail.length);
    u.set(tail);
    chunks.push(u);
    totalBytes += u.length;
  }

  const out = new Uint8Array(totalBytes);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}