// AES-128-ECB（带 PKCS#7 填充）解密，基于 aes-js (MIT)
import aesjs from 'aes-js';

// 网易云 NCM 固定的两把 AES key（公开算法常量，见 unlock-music / ncmdump）
export const SCORE_KEY = new Uint8Array([
  0x68, 0x7a, 0x48, 0x52, 0x41, 0x6d, 0x73, 0x6f,
  0x35, 0x6b, 0x49, 0x6e, 0x62, 0x61, 0x78, 0x57,
]);

export const META_KEY = new Uint8Array([
  0x23, 0x31, 0x34, 0x6c, 0x6a, 0x6b, 0x5f, 0x21,
  0x5c, 0x5d, 0x26, 0x30, 0x55, 0x3c, 0x27, 0x28,
]);

/**
 * AES-128-ECB 解密并去掉 PKCS#7 填充
 * @param {Uint8Array} key 16 字节 key
 * @param {Uint8Array} data 密文，长度须为 16 的倍数
 * @returns {Uint8Array}
 */
export function aesEcbDecrypt(key, data) {
  if (!data || data.length === 0 || data.length % 16 !== 0) {
    throw new Error('AES 数据长度非法');
  }
  const ecb = new aesjs.ModeOfOperation.ecb(key);
  const out = ecb.decrypt(data);
  // PKCS#7 去填充
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16 || pad > out.length) throw new Error('AES 填充非法');
  for (let i = out.length - pad; i < out.length; i++) {
    if (out[i] !== pad) throw new Error('AES 填充非法');
  }
  return out.subarray(0, out.length - pad);
}