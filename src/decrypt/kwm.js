// 酷我音乐 .kwm 解密（unlock-music MIT 算法）
import { DecryptError } from './errors.js';
import { KWM_MAGIC1, KWM_MAGIC2, matchMagic } from './detect.js';

const HEADER_SIZE = 0x400;
const PREDEF = 'MoOtOiTvINGwd2E6n0E1i7L5t2IoOoNk';

function generateMask(key) {
  // key[0..7] 按小端拼成 uint64，再转十进制字符串
  let n = 0n;
  for (let i = 0; i < 8; i++) n |= BigInt(key[i]) << BigInt(8 * i);
  const raw = n.toString(10);

  let padded;
  if (raw.length === 0) padded = '\0'.repeat(32);
  else if (raw.length >= 32) padded = raw.slice(0, 32);
  else {
    padded = '';
    for (let i = 0; i < 32; i++) padded += raw[i % raw.length];
  }

  const mask = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    mask[i] = (PREDEF.charCodeAt(i) ^ padded.charCodeAt(i)) & 0xff;
  }
  return mask;
}

/**
 * @param {Uint8Array} u8 完整 KWM 文件
 * @returns {{audio: Uint8Array}}
 */
export function decryptKwm(u8) {
  if (u8.length < HEADER_SIZE) throw new DecryptError('KWM 文件过短');
  if (!matchMagic(u8, KWM_MAGIC1) && !matchMagic(u8, KWM_MAGIC2)) {
    throw new DecryptError('不是有效的酷我 KWM 文件');
  }
  const mask = generateMask(u8.subarray(0x18, 0x20));
  const audio = u8.slice(HEADER_SIZE);
  for (let i = 0; i < audio.length; i++) audio[i] ^= mask[i & 0x1f];
  return { audio };
}