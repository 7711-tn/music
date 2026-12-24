// 网易云音乐 .ncm 解密
// 算法与 unlock-music (MIT) / taurusxin/ncmdump (MIT) 一致
import { aesEcbDecrypt, SCORE_KEY, META_KEY } from './aes.js';
import { DecryptError } from './errors.js';
import { NCM_MAGIC, matchMagic } from './detect.js';

const utf8 = new TextDecoder('utf-8');

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

/**
 * 由 NCM 密钥材料生成 256 字节的异或掩码
 * （自定义 KSA + 掩码表，不是标准 RC4）
 */
export function buildNcmMask(key) {
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i++) box[i] = i;

  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (box[i] + j + key[i % key.length]) & 0xff;
    const t = box[i];
    box[i] = box[j];
    box[j] = t;
  }

  const mask = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const idx = (i + 1) & 0xff;
    const si = box[idx];
    const sj = box[(idx + si) & 0xff];
    mask[i] = box[(si + sj) & 0xff];
  }
  return mask;
}

function parseNcmMeta(metaBlock) {
  const meta = { title: '', artist: '', album: '' };
  try {
    const m = metaBlock.slice();
    for (let i = 0; i < m.length; i++) m[i] ^= 0x63;
    const b64 = utf8.decode(m.subarray(22)).replace(/\s+/g, '');
    const cipher = base64ToBytes(b64);
    const plain = aesEcbDecrypt(META_KEY, cipher);
    const text = utf8.decode(plain);
    const sep = text.indexOf(':');
    const json = JSON.parse(text.slice(sep + 1));
    if (json.musicName) meta.title = String(json.musicName);
    if (json.album) meta.album = String(json.album);
    if (Array.isArray(json.artist)) {
      meta.artist = json.artist
        .map((a) => (Array.isArray(a) ? a[0] : (a && a.name) || ''))
        .filter(Boolean)
        .join(' / ');
    }
  } catch {
    // 元数据坏了也不能影响解密
  }
  return meta;
}

/**
 * @param {Uint8Array} u8 完整 NCM 文件
 * @returns {{audio: Uint8Array, meta: {title:string, artist:string, album:string}, cover: Uint8Array|null}}
 */
export function decryptNcm(u8) {
  const len = u8.length;
  if (len < 40 || !matchMagic(u8, NCM_MAGIC)) {
    throw new DecryptError('不是有效的网易云 NCM 文件');
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let pos = 10; // 跳过 magic(8) + 2 字节保留位

  // 1) 密钥
  const keyLen = dv.getUint32(pos, true);
  pos += 4;
  if (keyLen === 0 || keyLen > 1 << 20 || pos + keyLen > len) {
    throw new DecryptError('NCM 密钥长度非法');
  }
  const rawKey = u8.slice(pos, pos + keyLen);
  for (let i = 0; i < rawKey.length; i++) rawKey[i] ^= 0x64;
  let keyPlain;
  try {
    keyPlain = aesEcbDecrypt(SCORE_KEY, rawKey);
  } catch {
    throw new DecryptError('NCM 密钥数据损坏');
  }
  if (keyPlain.length <= 17) throw new DecryptError('NCM 密钥数据损坏');
  const mask = buildNcmMask(keyPlain.subarray(17));
  pos += keyLen;

  // 2) 元数据（JSON：歌名 / 歌手 / 专辑）
  if (pos + 4 > len) throw new DecryptError('NCM 头部不完整');
  const metaLen = dv.getUint32(pos, true);
  pos += 4;
  if (metaLen > 4 << 20 || pos + metaLen > len) throw new DecryptError('NCM 元数据长度非法');
  let meta = { title: '', artist: '', album: '' };
  if (metaLen > 0) {
    meta = parseNcmMeta(u8.slice(pos, pos + metaLen));
    pos += metaLen;
  }

  // 3) 跳过 CRC32(4) + 版本(1)
  pos += 5;
  if (pos + 8 > len) throw new DecryptError('NCM 头部不完整');

  // 4) 封面：coverFrameLen(u32) + imgLen(u32) + imgLen 字节图片
  const coverFrameLen = dv.getUint32(pos, true);
  pos += 4; // 现在指向 imgLen 字段
  const imgLen = dv.getUint32(pos, true);
  pos += 4; // 现在指向图片数据
  if (coverFrameLen > 32 << 20 || imgLen > 32 << 20) throw new DecryptError('NCM 封面长度非法');
  let cover = null;
  if (imgLen > 0) {
    if (pos + imgLen > len) throw new DecryptError('NCM 封面数据不完整');
    cover = u8.slice(pos, pos + imgLen);
  }
  const coverSkip = coverFrameLen === 0 ? imgLen : coverFrameLen;
  const audioStart = pos + coverSkip;
  if (audioStart > len) throw new DecryptError('NCM 音频偏移非法');

  // 5) 音频解密
  const audio = u8.slice(audioStart);
  for (let i = 0; i < audio.length; i++) audio[i] ^= mask[i & 0xff];

  return { audio, meta, cover };
}