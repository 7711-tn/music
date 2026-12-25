// 酷狗音乐 .kgm / .kgma / .vpr（KGM crypto v3） + .kgg（v5，需要 KGMusicV3.db 里的密钥）
// 算法与 unlock-music CLI (MIT) algo/kgm/kgm_v3.go、kgm_v5.go 一致
import md5 from 'js-md5';
import { DecryptError } from './errors.js';
import { KGM_MAGIC, VPR_MAGIC, matchMagic } from './detect.js';
import { deriveKey, makeCipher } from './qmc.js';
import { hasKggKeys, getKggEkey, getKggCandidates, rememberKggKey } from './kggdb.js';

const utf8 = new TextDecoder('utf-8');
const utf8Enc = new TextEncoder();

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
    return decryptKgmV5(u8, dv, audioOffset, len);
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

/**
 * KGM v5（.kgg）：文件头里带 AudioHash，密钥要查 KGMusicV3.db 里的 ekey。
 * 头部：magic 16 + AudioOffset(0x10) + CryptoVersion(0x14) + CryptoSlot(0x18)
 *      + testData 16(0x1c) + CryptoKey 16(0x2c)  → 跳过 8 字节 → AudioHashLen(0x44) + AudioHash(0x48)
 */
function decryptKgmV5(u8, dv, audioOffset, len) {
  if (!hasKggKeys()) {
    throw new DecryptError(
      '这是酷狗新版加密（KGM v5 / .kgg）。先到上方「酷狗密钥库」导入电脑上的 KGMusicV3.db，再点重试就能解啦。',
      'KGG_NEEDS_DB'
    );
  }
  if (len < 0x48) throw new DecryptError('KGG 文件头过短');
  const hashLen = dv.getUint32(0x44, true);
  if (hashLen <= 0 || hashLen > 256 || 0x48 + hashLen > len) throw new DecryptError('KGG 音频哈希非法');
  const audioHash = utf8.decode(u8.subarray(0x48, 0x48 + hashLen));

  if (audioOffset < 0x48 || audioOffset > len) throw new DecryptError('KGG 音频偏移非法');

  // 文件头里的 hash 可能带尾随字符 / 大小写各异 → 取出其中的 32 位 hex 来查
  const m32 = audioHash.match(/[0-9a-fA-F]{32}/);
  const hashKey = (m32 ? m32[0] : audioHash).toLowerCase();

  let ekey = getKggEkey(hashKey);
  if (!ekey) {
    // 库里的 hash 对不上（换过账号 / 表名变了 / hash 写法不同）：
    // 拿库里所有「疑似 ekey」逐个试 —— 解开头几个字节，看是不是音频魔数。
    ekey = tryCandidates(u8.subarray(audioOffset, Math.min(len, audioOffset + 64)));
    if (ekey) rememberKggKey(hashKey, ekey);
  }
  if (!ekey) {
    throw new DecryptError(
      `密钥库里没有这首歌的密钥（audioHash=${audioHash}）。
已用库里的 ${getKggCandidates().length} 条候选 ekey 逐个试过，都不匹配。` +
        `可能这份 KGMusicV3.db 不是下载这首歌时用的酷狗账号/电脑；在电脑酷狗里把这首歌重新下载或播放一次后再导出 KGMusicV3.db。`,
      'KGG_KEY_MISSING'
    );
  }
  let cipher;
  try {
    cipher = makeCipher(deriveKey(utf8Enc.encode(ekey)));
  } catch (e) {
    throw new DecryptError(`密钥库里的密钥解析失败：${e?.message || e}`, 'KGG_BAD_KEY');
  }

  const audio = u8.slice(audioOffset);
  cipher.decrypt(audio, 0);
  return { audio, audioHash };
}

/** 开头像不像一个真实音频文件 */
function looksLikeAudio(head) {
  if (head.length < 4) return false;
  const b = head;
  if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) return true; // fLaC
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true; // ID3
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return true; // OggS
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return true; // RIFF
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return true; // MP3 帧同步
  return false;
}

/** 同一个候选 ekey 的几种可能写法：原样 / hex 转 base64 / 原始字节再 base64 */
function ekeyVariants(c) {
  const out = [c];
  const t = c.trim();
  if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0 && t.length >= 64) {
    let bin = '';
    for (let i = 0; i < t.length; i += 2) bin += String.fromCharCode(parseInt(t.substr(i, 2), 16));
    out.push(btoa(bin));
  }
  try {
    out.push(btoa(t));
  } catch {
    /* 非 latin1 的字符就不能当字节 */
  }
  return out;
}

/** 用库里所有疑似 ekey 逐个试解音频开头，成功就返回这个 ekey */
function tryCandidates(sample) {
  const cands = getKggCandidates();
  if (!cands || !cands.length) return null;
  for (const c of cands) {
    for (const v of ekeyVariants(c)) {
      try {
        const cipher = makeCipher(deriveKey(utf8Enc.encode(v)));
        const buf = sample.slice();
        cipher.decrypt(buf, 0);
        if (looksLikeAudio(buf)) return v;
      } catch {
        /* 这个候选不行，试下一个 */
      }
    }
  }
  return null;
}