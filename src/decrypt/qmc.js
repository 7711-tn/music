// QQ 音乐 QMC 系列（.qmc0/.qmc3/.qmcflac/.qmcogg/.mflac*/.mgg*/.tkm/.bkc* 等）解密
// 算法与 unlock-music CLI (MIT, algo/qmc) 保持逐行一致
//   · 尾部无/有密钥：静态表 / map / RC4 三种流密码
//   · 密钥：文件名尾部追加的 base64 原始密钥（可能带 QQMusic EncV2 前缀，需 TEA 派生）
import { DecryptError } from './errors.js';
import { detectAudioFormat } from './detect.js';

/* ───────────────────────── TEA（腾讯变体，32 轮） ───────────────────────── */
// 注意：Go 的 x/crypto/tea 用的是「大端」字节序（词与 key 都是），而且
// NewCipherWithRounds(key, 32) 内部循环 16 次（rounds/2，每次处理两个半轮）。
const DELTA = 0x9e3779b9;

function readBeU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function writeBeU32(b, o, v) {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

function readLeU32(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

/** 解密 8 字节块（TEA，x/crypto/tea 同款：大端 + 16 次双轮） */
export function teaDecrypt8(block, off, key) {
  const k0 = readBeU32(key, 0);
  const k1 = readBeU32(key, 4);
  const k2 = readBeU32(key, 8);
  const k3 = readBeU32(key, 12);

  let v0 = readBeU32(block, off);
  let v1 = readBeU32(block, off + 4);
  let sum = Math.imul(DELTA, 16) >>> 0;

  for (let i = 0; i < 16; i++) {
    const m1 = (((v0 << 4) >>> 0) + k2) ^ ((v0 + sum) >>> 0) ^ ((v0 >>> 5) + k3);
    v1 = (v1 - m1) >>> 0;
    const m0 = (((v1 << 4) >>> 0) + k0) ^ ((v1 + sum) >>> 0) ^ ((v1 >>> 5) + k1);
    v0 = (v0 - m0) >>> 0;
    sum = (sum - DELTA) >>> 0;
  }

  const out = new Uint8Array(8);
  writeBeU32(out, 0, v0);
  writeBeU32(out, 4, v1);
  return out;
}

/**
 * 腾讯 TEA CBC 解密：inBuf 为若干 8 字节块
 * （与 Go 版 unlock-music decryptTencentTea 完全一致）
 */
export function decryptTencentTea(inBuf, key) {
  const saltLen = 2;
  const zeroLen = 7;
  if (inBuf.length % 8 !== 0) throw new DecryptError('QQ 音乐密钥长度非法（TEA 块不对齐）');
  if (inBuf.length < 16) throw new DecryptError('QQ 音乐密钥长度非法（TEA 数据太短）');

  let destBuf = teaDecrypt8(inBuf, 0, key);
  const padLen = destBuf[0] & 0x7;
  const outLen = inBuf.length - 1 - padLen - saltLen - zeroLen;
  if (outLen < 0) throw new DecryptError('QQ 音乐密钥数据非法');

  const out = new Uint8Array(outLen);
  let ivPrev = new Uint8Array(8);
  let ivCur = inBuf.subarray(0, 8);
  let inBufPos = 8;
  let destIdx = 1 + padLen;

  const cryptBlock = () => {
    ivPrev = ivCur;
    ivCur = inBuf.subarray(inBufPos, inBufPos + 8);
    const x = new Uint8Array(8);
    for (let i = 0; i < 8; i++) x[i] = destBuf[i] ^ inBuf[inBufPos + i];
    destBuf = teaDecrypt8(x, 0, key);
    inBufPos += 8;
    destIdx = 0;
  };

  for (let i = 1; i <= saltLen; ) {
    if (destIdx < 8) {
      destIdx++;
      i++;
    } else if (destIdx === 8) {
      cryptBlock();
    }
  }

  let outPos = 0;
  while (outPos < outLen) {
    if (destIdx < 8) {
      out[outPos] = destBuf[destIdx] ^ ivPrev[destIdx];
      destIdx++;
      outPos++;
    } else if (destIdx === 8) {
      cryptBlock();
    }
  }

  for (let i = 1; i <= zeroLen; i++) {
    if (destBuf[destIdx] !== ivPrev[destIdx]) {
      throw new DecryptError('QQ 音乐密钥校验失败（zero check）');
    }
  }

  return out;
}

export function simpleMakeKey(salt, length) {
  const keyBuf = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const tmp = Math.tan(salt + i * 0.1);
    keyBuf[i] = Math.trunc(Math.abs(tmp) * 100.0) & 0xff;
  }
  return keyBuf;
}

const ENC_V2_PREFIX = 'QQMusic EncV2,Key:';

const DERIVE_V2_KEY1 = new Uint8Array([
  0x33, 0x38, 0x36, 0x5a, 0x4a, 0x59, 0x21, 0x40,
  0x23, 0x2a, 0x24, 0x25, 0x5e, 0x26, 0x29, 0x28,
]);
const DERIVE_V2_KEY2 = new Uint8Array([
  0x2a, 0x2a, 0x23, 0x21, 0x28, 0x23, 0x24, 0x25,
  0x26, 0x5e, 0x61, 0x31, 0x63, 0x5a, 0x2c, 0x54,
]);

const latin1 = { enc: null, dec: null };
function binToStr(u8) {
  if (!latin1.dec) latin1.dec = new TextDecoder('latin1');
  return latin1.dec.decode(u8);
}
function strToBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function base64ToBytes(bytesOrStr) {
  const s = typeof bytesOrStr === 'string' ? bytesOrStr : binToStr(bytesOrStr);
  const clean = s.replace(/\s+/g, '');
  let bin;
  try {
    bin = atob(clean);
  } catch {
    throw new DecryptError('QQ 音乐密钥不是合法的 base64');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

function deriveKeyV1(rawKeyDec) {
  if (rawKeyDec.length < 16) throw new DecryptError('QQ 音乐密钥太短');
  const simpleKey = simpleMakeKey(106, 8);
  const teaKey = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    teaKey[i << 1] = simpleKey[i];
    teaKey[(i << 1) | 1] = rawKeyDec[i];
  }
  const rs = decryptTencentTea(rawKeyDec.subarray(8), teaKey);
  const out = new Uint8Array(8 + rs.length);
  out.set(rawKeyDec.subarray(0, 8), 0);
  out.set(rs, 8);
  return out;
}

function deriveKeyV2(raw) {
  let buf = decryptTencentTea(raw, DERIVE_V2_KEY1);
  buf = decryptTencentTea(buf, DERIVE_V2_KEY2);
  return base64ToBytes(buf);
}

/** 把尾部原始密钥（base64 文本）派生成真正的流密码 key */
export function deriveKey(rawKeyBytes) {
  let dec = base64ToBytes(rawKeyBytes);
  const text = binToStr(dec);
  if (text.startsWith(ENC_V2_PREFIX)) {
    dec = deriveKeyV2(strToBytes(text.slice(ENC_V2_PREFIX.length)));
  }
  return deriveKeyV1(dec);
}

/* ───────────────────────── 三种流密码 ───────────────────────── */

const STATIC_BOX = new Uint8Array([
  0x77, 0x48, 0x32, 0x73, 0xde, 0xf2, 0xc0, 0xc8, 0x95, 0xec, 0x30, 0xb2, 0x51, 0xc3, 0xe1, 0xa0,
  0x9e, 0xe6, 0x9d, 0xcf, 0xfa, 0x7f, 0x14, 0xd1, 0xce, 0xb8, 0xdc, 0xc3, 0x4a, 0x67, 0x93, 0xd6,
  0x28, 0xc2, 0x91, 0x70, 0xca, 0x8d, 0xa2, 0xa4, 0xf0, 0x08, 0x61, 0x90, 0x7e, 0x6f, 0xa2, 0xe0,
  0xeb, 0xae, 0x3e, 0xb6, 0x67, 0xc7, 0x92, 0xf4, 0x91, 0xb5, 0xf6, 0x6c, 0x5e, 0x84, 0x40, 0xf7,
  0xf3, 0x1b, 0x02, 0x7f, 0xd5, 0xab, 0x41, 0x89, 0x28, 0xf4, 0x25, 0xcc, 0x52, 0x11, 0xad, 0x43,
  0x68, 0xa6, 0x41, 0x8b, 0x84, 0xb5, 0xff, 0x2c, 0x92, 0x4a, 0x26, 0xd8, 0x47, 0x6a, 0x7c, 0x95,
  0x61, 0xcc, 0xe6, 0xcb, 0xbb, 0x3f, 0x47, 0x58, 0x89, 0x75, 0xc3, 0x75, 0xa1, 0xd9, 0xaf, 0xcc,
  0x08, 0x73, 0x17, 0xdc, 0xaa, 0x9a, 0xa2, 0x16, 0x41, 0xd8, 0xa2, 0x06, 0xc6, 0x8b, 0xfc, 0x66,
  0x34, 0x9f, 0xcf, 0x18, 0x23, 0xa0, 0x0a, 0x74, 0xe7, 0x2b, 0x27, 0x70, 0x92, 0xe9, 0xaf, 0x37,
  0xe6, 0x8c, 0xa7, 0xbc, 0x62, 0x65, 0x9c, 0xc2, 0x08, 0xc9, 0x88, 0xb3, 0xf3, 0x43, 0xac, 0x74,
  0x2c, 0x0f, 0xd4, 0xaf, 0xa1, 0xc3, 0x01, 0x64, 0x95, 0x4e, 0x48, 0x9f, 0xf4, 0x35, 0x78, 0x95,
  0x7a, 0x39, 0xd6, 0x6a, 0xa0, 0x6d, 0x40, 0xe8, 0x4f, 0xa8, 0xef, 0x11, 0x1d, 0xf3, 0x1b, 0x3f,
  0x3f, 0x07, 0xdd, 0x6f, 0x5b, 0x19, 0x30, 0x19, 0xfb, 0xef, 0x0e, 0x37, 0xf0, 0x0e, 0xcd, 0x16,
  0x49, 0xfe, 0x53, 0x47, 0x13, 0x1a, 0xbd, 0xa4, 0xf1, 0x40, 0x19, 0x60, 0x0e, 0xed, 0x68, 0x09,
  0x06, 0x5f, 0x4d, 0xcf, 0x3d, 0x1a, 0xfe, 0x20, 0x77, 0xe4, 0xd9, 0xda, 0xf9, 0xa4, 0x2b, 0x76,
  0x1c, 0x71, 0xdb, 0x00, 0xbc, 0xfd, 0x0c, 0x6c, 0xa5, 0x47, 0xf7, 0xf6, 0x00, 0x79, 0x4a, 0x11,
]);

function staticMask(offset) {
  if (offset > 0x7fff) offset %= 0x7fff;
  return STATIC_BOX[(offset * offset + 27) & 0xff];
}

function makeStaticCipher() {
  return {
    decrypt(buf, offset) {
      for (let i = 0; i < buf.length; i++) buf[i] ^= staticMask(offset + i);
    },
  };
}

function makeMapCipher(key) {
  const size = key.length;
  const rotate = (value, bits) => {
    const r = (bits + 4) % 8;
    return ((value << r) | (value >> r)) & 0xff;
  };
  const getMask = (offset) => {
    if (offset > 0x7fff) offset %= 0x7fff;
    const idx = (offset * offset + 71214) % size;
    return rotate(key[idx], idx & 0x7);
  };
  return {
    decrypt(buf, offset) {
      for (let i = 0; i < buf.length; i++) buf[i] ^= getMask(offset + i);
    },
  };
}

const BODY_SEG_SIZE = 5120;
const FIRST_SEG_SIZE = 128;

function makeRc4Cipher(key) {
  const n = key.length;
  if (!n) throw new DecryptError('QQ 音乐密钥为空');
  const baseBox = new Uint8Array(n);
  for (let i = 0; i < n; i++) baseBox[i] = i & 0xff;

  let j = 0;
  for (let i = 0; i < n; i++) {
    j = (j + baseBox[i] + key[i % n]) % n;
    const t = baseBox[i];
    baseBox[i] = baseBox[j];
    baseBox[j] = t;
  }

  // 哈希基数（uint32 乘法，遇到 0 或不再增长就停）
  let hash = 1;
  for (let i = 0; i < n; i++) {
    const v = key[i];
    if (v === 0) continue;
    const next = Math.imul(hash, v) >>> 0;
    if (next === 0 || next <= hash) break;
    hash = next;
  }

  const segmentSkip = (id) => {
    const seed = key[id % n];
    const idx = Math.trunc((hash / ((id + 1) * seed)) * 100.0);
    return idx % n;
  };

  const firstSegment = (buf, offset) => {
    for (let i = 0; i < buf.length; i++) buf[i] ^= key[segmentSkip(offset + i)];
  };

  const aSegment = (buf, offset) => {
    const box = baseBox.slice();
    let jj = 0;
    let k = 0;
    const skipLen = (offset % BODY_SEG_SIZE) + segmentSkip(Math.floor(offset / BODY_SEG_SIZE));
    for (let i = -skipLen; i < buf.length; i++) {
      jj = (jj + 1) % n;
      k = (box[jj] + k) % n;
      const t = box[jj];
      box[jj] = box[k];
      box[k] = t;
      if (i >= 0) buf[i] ^= box[(box[jj] + box[k]) % n];
    }
  };

  return {
    decrypt(buf, startOffset) {
      let offset = startOffset;
      let toProcess = buf.length;
      let processed = 0;
      const mark = (p) => {
        offset += p;
        toProcess -= p;
        processed += p;
        return toProcess === 0;
      };

      if (offset < FIRST_SEG_SIZE) {
        let blockSize = toProcess;
        if (blockSize > FIRST_SEG_SIZE - offset) blockSize = FIRST_SEG_SIZE - offset;
        firstSegment(buf.subarray(0, blockSize), offset);
        if (mark(blockSize)) return;
      }

      if (offset % BODY_SEG_SIZE !== 0) {
        let blockSize = toProcess;
        if (blockSize > BODY_SEG_SIZE - (offset % BODY_SEG_SIZE))
          blockSize = BODY_SEG_SIZE - (offset % BODY_SEG_SIZE);
        aSegment(buf.subarray(processed, processed + blockSize), offset);
        if (mark(blockSize)) return;
      }

      while (toProcess > BODY_SEG_SIZE) {
        aSegment(buf.subarray(processed, processed + BODY_SEG_SIZE), offset);
        mark(BODY_SEG_SIZE);
      }

      if (toProcess > 0) aSegment(buf.subarray(processed), offset);
    },
  };
}

/** 由派生好的 key 造流密码（>300 字节走 RC4，否则 map） */
export function makeCipher(key) {
  if (key.length > 300) return makeRc4Cipher(key);
  if (key.length !== 0) return makeMapCipher(key);
  return makeStaticCipher();
}

/* ───────────────────────── 尾部（密钥 / 元数据）解析 ───────────────────────── */

function readUnicodeTagName(buf, start, maxLen) {
  let s = '';
  for (let i = 0; i < maxLen; i += 2) {
    const ch = buf[start + i];
    if (ch === 0) break;
    s += String.fromCharCode(ch);
  }
  return s;
}

const MUSICEX_MSG =
  '这是 QQ 音乐新版加密（musicex 后缀）：密钥存放在本机 QQ 音乐客户端的数据库（mmkv）里，离线解不了。' +
  '可以在电脑上用 QQ 音乐客户端登录后，用 unlock-music CLI 指定 mmkv 目录来解，或用旧版格式的文件。';

function readRawKey(bytes, size) {
  const n = bytes.length;
  const start = n - 4 - size;
  if (start < 0) throw new DecryptError('QQ 音乐文件尾部密钥长度非法');
  const raw = bytes.subarray(start, n - 4);
  let len = raw.length;
  while (len > 0 && raw[len - 1] === 0) len--;
  const key = deriveKey(raw.subarray(0, len));
  return { audioLen: start, key };
}

function readRawMetaQTag(bytes) {
  const n = bytes.length;
  if (n < 8) throw new DecryptError('QQ 音乐文件太短');
  const metaLen = ((bytes[n - 8] << 24) | (bytes[n - 7] << 16) | (bytes[n - 6] << 8) | bytes[n - 5]) >>> 0;
  const audioLen = n - (8 + metaLen);
  if (audioLen < 0) throw new DecryptError('QQ 音乐 QTag 元数据长度非法');
  const meta = binToStr(bytes.subarray(audioLen, n - 8));
  const items = meta.split(',');
  if (items.length !== 3) throw new DecryptError('QQ 音乐 QTag 元数据格式异常');
  const key = deriveKey(strToBytes(items[0]));
  return { audioLen, key };
}

/**
 * 从文件尾部解析出「音频长度 + 密钥」
 * @returns {{audioLen: number, key: Uint8Array|null}}
 */
function parseFooter(bytes) {
  const n = bytes.length;
  if (n < 16) throw new DecryptError('QQ 音乐文件太短');

  const tag = binToStr(bytes.subarray(n - 4));
  if (tag === 'QTag') return readRawMetaQTag(bytes);
  if (tag === 'STag') {
    throw new DecryptError('这个 QQ 音乐文件（STag）不含音质密钥，无法离线解密');
  }
  if (bytes[n - 4] === 0x63 && bytes[n - 3] === 0x65 && bytes[n - 2] === 0x78 && bytes[n - 1] === 0) {
    // "cex\0"：musicex footer v1
    if (n >= 16) {
      const size = readLeU32(bytes, n - 16);
      const magicOk =
        bytes[n - 12] === 0x6d && bytes[n - 11] === 0x75 && bytes[n - 10] === 0x73 &&
        bytes[n - 9] === 0x69 && bytes[n - 8] === 0x63 && bytes[n - 7] === 0x65 &&
        bytes[n - 6] === 0x78 && bytes[n - 5] === 0;
      if (magicOk && size >= 0xc0) {
        throw new DecryptError(MUSICEX_MSG, 'QMC_NEEDS_MMKV');
      }
    }
    throw new DecryptError(MUSICEX_MSG, 'QMC_NEEDS_MMKV');
  }

  // 默认：最后 4 字节 = 密钥长度（小端）
  const size = readLeU32(bytes, n - 4);
  if (size > 0 && size <= 0xffff) return readRawKey(bytes, size);

  // 没有密钥 → 用静态表
  return { audioLen: n, key: null };
}

/**
 * 解密 QQ 音乐 QMC 文件
 * @param {Uint8Array} bytes
 */
export function decryptQmc(bytes) {
  const { audioLen, key } = parseFooter(bytes);
  const cipher = makeCipher(key || new Uint8Array(0));

  // 先用前 64 字节验证（密钥不对 → 解出来不是已知音频格式）
  const probeLen = Math.min(64, audioLen);
  if (probeLen < 16) throw new DecryptError('QQ 音乐文件太短');
  const probe = bytes.subarray(0, probeLen).slice();
  cipher.decrypt(probe, 0);
  if (detectAudioFormat(probe) === 'bin') {
    throw new DecryptError('QQ 音乐文件解密失败：密钥与文件不匹配，或文件已损坏');
  }

  const audio = bytes.subarray(0, audioLen).slice();
  cipher.decrypt(audio, 0);
  return { audio, meta: null, cover: null };
}