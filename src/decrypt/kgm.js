// 酷狗音乐 .kgm / .kgma / .vpr（KGM crypto v3）
// 算法与 unlock-music CLI (MIT) algo/kgm/kgm_v3.go 一致
import md5 from 'js-md5';
import { DecryptError } from './errors.js';
import { KGM_MAGIC, VPR_MAGIC, matchMagic } from './detect.js';

// v3 目前公开的密钥槽只有 1
const SLOT_KEYS = {
  1: new Uint8Array([0x6c, 0x2c, 0x2f, 0x27]),
};

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

// 酷狗魔改过的 MD5：把每对字节逆序（d[14-i], d[15-i]）
function kugouMd5(bytes) {
  const d = hexToBytes(md5(bytes));
  const ret = new Uint8Array(16);
  for (let i = 0; i < 16; i += 2) {
    ret[i] = d[14 - i];
    ret[i + 1] = d[15 - i];
  }
  return ret;
}

function xorCollapseU32(i) {
  return (i ^ (i >>> 8) ^ (i >>> 16) ^ (i >>> 24)) & 0xff;
}

/**
 * @param {Uint8Array} u8 完整 KGM / KGMA / VPR 文件
 * @returns {{audio: Uint8Array}}
 */
export function decryptKgm(u8) {
  const len = u8.length;
  const isKgm = matchMagic(u8, KGM_MAGIC);
  const isVpr = matchMagic(u8, VPR_MAGIC);
  if (!isKgm && !isVpr) throw new DecryptError('不是有效的酷狗 KGM / VPR 文件');
  if (len < 0x3c) throw new DecryptError('KGM 头部过短');

  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const audioOffset = dv.getUint32(0x10, true);
  const cryptoVersion = dv.getUint32(0x14, true);
  const cryptoSlot = dv.getUint32(0x18, true);

  if (cryptoVersion === 5) {
    throw new DecryptError(
      '这是酷狗新版加密（KGM v5 / .kgg），密钥存在酷狗客户端数据库里，手机离线解不了；需要用电脑版（导入 KGMusicV3.db）处理。',
      'KGG_NEEDS_DB'
    );
  }
  if (cryptoVersion !== 3) {
    throw new DecryptError(`不支持的酷狗加密版本 v${cryptoVersion}`);
  }

  const slotKey = SLOT_KEYS[cryptoSlot];
  if (!slotKey) throw new DecryptError(`不支持的酷狗密钥槽 ${cryptoSlot}`);
  if (audioOffset < 0x3c || audioOffset > len) throw new DecryptError('KGM 音频偏移非法');

  const slotBox = kugouMd5(slotKey);
  const fileBox = new Uint8Array(17);
  fileBox.set(kugouMd5(u8.slice(0x2c, 0x3c)));
  fileBox[16] = 0x6b;

  const audio = u8.slice(audioOffset);
  for (let i = 0; i < audio.length; i++) {
    let b = audio[i];
    b ^= fileBox[i % 17];
    b = (b ^ (b << 4)) & 0xff;
    b ^= slotBox[i % 16];
    b ^= xorCollapseU32(i);
    audio[i] = b;
  }
  return { audio };
}