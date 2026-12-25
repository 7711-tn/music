// 统一解密入口
import { sniffEncryptedType, detectAudioFormat } from './detect.js';
import { decryptNcm } from './ncm.js';
import { decryptKgm } from './kgm.js';
import { decryptKwm } from './kwm.js';
import { decryptQmc } from './qmc.js';
import { readAudioTags } from './tags.js';
import { DecryptError } from './errors.js';

export { DecryptError };

export const TYPE_LABEL = {
  ncm: '网易云 NCM',
  kgm: '酷狗 KGM',
  vpr: '酷狗 VPR',
  kwm: '酷我 KWM',
  kgg: '酷狗 KGG',
  qmc: 'QQ 音乐 QMC',
};

/**
 * @param {Uint8Array} bytes 加密文件内容
 * @param {string} filename 原始文件名（用于兜底识别）
 * @returns {{type: string, audio: Uint8Array, ext: string, meta: {title:string, artist:string, album:string}, cover: Uint8Array|null}}
 */
export function decryptFile(bytes, filename = '') {
  let type = sniffEncryptedType(bytes, filename);
  if (!type) {
    throw new DecryptError(
      '无法识别的格式：支持网易云 .ncm、酷狗 .kgm/.kgma/.vpr、QQ 音乐 .qmc0/.qmcflac/.mflac/.mgg、酷我 .kwm'
    );
  }
  if (type === 'kgg') {
    // .kgg 就走 KGM v5：有密钥库（KGMusicV3.db）就能解，没有会在 decryptKgm 里抛 KGG_NEEDS_DB
  } else if (type !== 'kgm' && type !== 'vpr') {
    // 其它格式不需要额外处理
  }

  let result;
  if (type === 'ncm') result = decryptNcm(bytes);
  else if (type === 'kgm' || type === 'vpr' || type === 'kgg') {
    result = decryptKgm(bytes);
    if (result.audioHash) type = 'kgg'; // v5 的显示为 KGG
  }
  else if (type === 'kwm') result = decryptKwm(bytes);
  else if (type === 'qmc') result = decryptQmc(bytes);
  else throw new DecryptError('不支持的格式');

  const ext = detectAudioFormat(result.audio);

  // 元数据：优先用容器里自带的，缺的字段再从音频标签（ID3 / Vorbis）里补
  const meta = { title: '', artist: '', album: '', ...(result.meta || {}) };
  let cover = result.cover || null;
  if (!meta.title || !meta.artist || !meta.album || !cover) {
    const tag = readAudioTags(result.audio);
    if (tag) {
      for (const k of ['title', 'artist', 'album']) {
        if (!meta[k] && tag.meta && tag.meta[k]) meta[k] = tag.meta[k];
      }
      if (!cover && tag.cover && tag.cover.bytes) cover = tag.cover.bytes;
    }
  }

  return {
    type,
    audio: result.audio,
    ext,
    meta,
    cover,
  };
}