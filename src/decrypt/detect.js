// 加密容器与音频格式的识别
// 参考 unlock-music (MIT) / Brayn-Studio/freenote (MIT) 的实现

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

export const NCM_MAGIC = ascii('CTENFDAM');
export const KGM_MAGIC = new Uint8Array([
  0x7c, 0xd5, 0x32, 0xeb, 0x86, 0x02, 0x7f, 0x4b,
  0xa8, 0xaf, 0xa6, 0x8e, 0x0f, 0xff, 0x99, 0x14,
]);
export const VPR_MAGIC = new Uint8Array([
  0x05, 0x28, 0xbc, 0x96, 0xe9, 0xe4, 0x5a, 0x43,
  0x91, 0xaa, 0xbd, 0xd0, 0x7a, 0xf5, 0x36, 0x31,
]);
export const KWM_MAGIC1 = ascii('yeelion-kuwo-tme');
export const KWM_MAGIC2 = ascii('yeelion-kuwo\0\0\0\0');

// QQ 音乐 QMC 家族：没有固定魔数，只能凭扩展名识别
// （qmc0/qmc3/qmcflac/qmcogg... 以及 mflac/mgg 系列、Moo 的 bkc*、微云十六进制后缀）
export const QMC_EXTS = new Set([
  'qmc0', 'qmc3', 'qmc2', 'qmc4', 'qmc6', 'qmc8', 'qmcflac', 'qmcogg', 'tkm',
  'bkcmp3', 'bkcm4a', 'bkcflac', 'bkcwav', 'bkcape', 'bkcogg', 'bkcwma',
  'mflac', 'mflac0', 'mflac1', 'mflaca', 'mflach', 'mflacl', 'mflacm',
  'mgg', 'mgg0', 'mgg1', 'mgga', 'mggh', 'mggl', 'mggm',
  'mmp4',
  '666c6163', '6d7033', '6f6767', '6d3461', '776176',
]);

export function matchMagic(bytes, magic, offset = 0) {
  if (bytes.length < offset + magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[offset + i] !== magic[i]) return false;
  }
  return true;
}

/**
 * 识别加密文件类型
 * @returns {'ncm'|'kgm'|'vpr'|'kwm'|'kgg'|'qmc'|null}
 */
export function sniffEncryptedType(bytes, filename = '') {
  if (matchMagic(bytes, NCM_MAGIC)) return 'ncm';
  if (matchMagic(bytes, KGM_MAGIC)) return 'kgm';
  if (matchMagic(bytes, VPR_MAGIC)) return 'vpr';
  if (matchMagic(bytes, KWM_MAGIC1) || matchMagic(bytes, KWM_MAGIC2)) return 'kwm';

  // 没有魔数（例如酷狗安卓端 ".kgm.flac" 这种复合后缀）时，用扩展名兜底
  const parts = filename.toLowerCase().split('.');
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p === 'ncm') return 'ncm';
    if (p === 'kgm' || p === 'kgma' || p === 'kge') return 'kgm';
    if (p === 'vpr') return 'vpr';
    if (p === 'kwm' || p === 'kwma') return 'kwm';
    if (p === 'kgg') return 'kgg';
    if (QMC_EXTS.has(p)) return 'qmc';
  }
  return null;
}

/**
 * 通过文件头判断解密后的真实音频格式
 * @returns {'mp3'|'flac'|'ogg'|'wav'|'m4a'|'ape'|'aac'|'dff'|'bin'}
 */
export function detectAudioFormat(bytes) {
  if (!bytes || bytes.length < 4) return 'bin';
  const b = bytes;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'mp3'; // ID3
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'mp3'; // MPEG 帧
  if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) return 'flac'; // fLaC
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'ogg'; // OggS
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return 'wav'; // RIFF
  if (b[0] === 0x4d && b[1] === 0x41 && b[2] === 0x43 && b[3] === 0x20) return 'ape'; // MAC␣
  if (b[0] === 0x41 && b[1] === 0x41 && b[2] === 0x43 && b[3] === 0x00) return 'aac'; // AAC\0
  if (b[0] === 0x46 && b[1] === 0x52 && b[2] === 0x4d && b[3] === 0x38) return 'dff'; // FRM8
  if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'm4a'; // ftyp
  return 'bin';
}

export const MIME_BY_EXT = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ape: 'audio/x-ape',
  dff: 'audio/dff',
  bin: 'application/octet-stream',
};

export const EXT_LABEL = {
  mp3: 'MP3',
  flac: 'FLAC',
  ogg: 'OGG',
  wav: 'WAV',
  m4a: 'M4A',
  aac: 'AAC',
  ape: 'APE',
  dff: 'DFF',
  bin: '未知',
};