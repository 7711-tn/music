// 安卓酷狗（含酷狗概念版）的 KGG 密钥库：mggkey_multi_process
//
//   路径：/data/data/com.kugou.android/files/mmkv/mggkey_multi_process
//        （概念版是 com.kugou.android.lite；也叫 /data/user/0/<包名>/files/mmkv/mggkey_multi_process）
//        应用私有目录 —— 要 root 才能拷出来（或用带 root 的模拟器 / adb shell su）
//
//   它是腾讯 MMKV 的文件格式（没有固定文件头，一串键值对），不是电脑那种 SQLite。
//   每条大致是：[32 位十六进制的 audioHash][varint 总长][varint 字符串长度][ekey 字符串]
//   所以这里扫一遍，找「32 位 hex 后面紧跟可打印 ASCII 字符串」的组合。
//   思路与 Aaron-gx/KGG-Decryptor (MIT) 的 parse_mmkv_ekey_map 一致。
import { DecryptError } from './errors.js';
import { normalizeEkey } from './kggdb.js';

const HEX32 = /^[0-9a-f]{32}$/;

function readVarint(u8, pos) {
  let val = 0;
  let shift = 0;
  let i = pos;
  for (;;) {
    if (i >= u8.length) return null;
    const b = u8[i++];
    val += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return { val, next: i };
    shift += 7;
    if (shift > 49) return null;
  }
}

function isPrintableAscii(u8, start, len) {
  for (let i = 0; i < len; i++) {
    const b = u8[start + i];
    if (b !== 0 && (b < 0x20 || b > 0x7e)) return false;
  }
  return true;
}

/**
 * 从 mggkey_multi_process（MMKV 文件）里读出 audioHash → ekey 映射
 * @param {Uint8Array} u8
 * @returns {{keys: Map<string,string>, candidates: string[]}}
 */
export function parseMmkvKeys(u8) {
  const keys = new Map();
  const candidates = [];
  const dec = new TextDecoder('latin1');

  for (let i = 0; i + 32 <= u8.length; ) {
    // 先看这 32 个字节是不是 hex
    let allHex = true;
    for (let k = 0; k < 32; k++) {
      const c = u8[i + k];
      const ok = (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66) || (c >= 0x41 && c <= 0x46);
      if (!ok) {
        allHex = false;
        break;
      }
    }
    if (!allHex) {
      i++;
      continue;
    }
    const hash = dec.decode(u8.subarray(i, i + 32)).toLowerCase();

    // hash 之后：varint（整项长度），再 varint（字符串长度），再字符串
    const v1 = readVarint(u8, i + 32);
    if (v1) {
      const v2 = readVarint(u8, v1.next);
      if (v2 && v2.val >= 16 && v2.val <= 8192 && v2.next + v2.val <= u8.length) {
        const len = v2.val;
        if (isPrintableAscii(u8, v2.next, len)) {
          const raw = dec.decode(u8.subarray(v2.next, v2.next + len)).replace(/\0+$/, '');
          const ekey = normalizeEkey(raw);
          if (ekey.length >= 16) {
            keys.set(hash, ekey);
            candidates.push(ekey);
            i = v2.next + len;
            continue;
          }
        }
      }
    }
    i++;
  }

  if (!keys.size) {
    throw new DecryptError(
      '这个 mggkey 文件里没读出密钥（可能不是酷狗的 mggkey_multi_process，或格式变了）。' +
        '确认文件名是 mggkey_multi_process，并且是在酷狗里播放/下载过歌之后才拷出来的。',
      'MMKV_NO_KEY'
    );
  }
  return { keys, candidates };
}