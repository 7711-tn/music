// 从解密后的音频里读取标签（歌名 / 歌手 / 专辑 / 封面）
// 支持：MP3 的 ID3v2、FLAC 的 Vorbis Comment、OGG 的 Vorbis Comment
// 仅做常见的只读解析，不做完整标签库

const utf8 = new TextDecoder('utf-8');
const latin1 = new TextDecoder('latin1');
const utf16le = new TextDecoder('utf-16le');
const utf16be = new TextDecoder('utf-16be');

function readU32LE(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function readU32BE(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function decodeText(bytes, enc) {
  if (!bytes.length) return '';
  let s;
  if (enc === 1) {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) s = utf16le.decode(bytes.subarray(2));
    else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) s = utf16be.decode(bytes.subarray(2));
    else s = utf16le.decode(bytes);
  } else if (enc === 2) {
    s = utf16be.decode(bytes);
  } else if (enc === 3) {
    s = utf8.decode(bytes);
  } else {
    s = latin1.decode(bytes);
  }
  return s.replace(/\u0000+$/g, '').replace(/^\u0000+/g, '').trim();
}

/* ───────────────────────── ID3v2 ───────────────────────── */

function synchsafe(b, o) {
  return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
}

function findImageMagic(buf, start) {
  for (let i = start; i < buf.length - 4; i++) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff) return { offset: i, type: 'image/jpeg' };
    if (buf[i] === 0x89 && buf[i + 1] === 0x50 && buf[i + 2] === 0x4e && buf[i + 3] === 0x47) return { offset: i, type: 'image/png' };
  }
  return null;
}

function readId3v2(audio) {
  if (audio.length < 10) return null;
  if (audio[0] !== 0x49 || audio[1] !== 0x44 || audio[2] !== 0x33) return null;
  const ver = audio[3];
  if (ver !== 2 && ver !== 3 && ver !== 4) return null;
  const flags = audio[5];
  const tagSize = synchsafe(audio, 6);
  const end = Math.min(10 + tagSize, audio.length);

  let pos = 10;
  // 扩展头（v2.3/v2.4）
  if ((flags & 0x40) && ver !== 2) {
    const extSize = ver === 4 ? synchsafe(audio, pos) : readU32BE(audio, pos);
    pos += extSize;
  }

  const meta = { title: '', artist: '', album: '' };
  let cover = null;

  while (pos + 6 <= end) {
    let id;
    let size;
    let headerLen;
    if (ver === 2) {
      id = latin1.decode(audio.subarray(pos, pos + 3));
      size = (audio[pos + 3] << 16) | (audio[pos + 4] << 8) | audio[pos + 5];
      headerLen = 6;
    } else {
      id = latin1.decode(audio.subarray(pos, pos + 4));
      size = ver === 4 ? synchsafe(audio, pos + 4) : readU32BE(audio, pos + 4);
      headerLen = 10;
    }
    if (!/^[A-Z0-9]{3,4}$/.test(id) || size <= 0) break;
    const body = audio.subarray(pos + headerLen, Math.min(pos + headerLen + size, end));
    pos += headerLen + size;
    if (body.length < 2) continue;

    if (id === 'TIT2' || id === 'TT2') meta.title = decodeText(body.subarray(1), body[0]);
    else if (id === 'TPE1' || id === 'TP1') meta.artist = decodeText(body.subarray(1), body[0]);
    else if (id === 'TALB' || id === 'TAL') meta.album = decodeText(body.subarray(1), body[0]);
    else if (id === 'APIC' || id === 'PIC') {
      if (!cover) {
        // 跳过 MIME / 图片类型 / 描述，找图片数据的魔数
        const img = findImageMagic(body, 4);
        if (img) {
          cover = {
            bytes: body.subarray(img.offset),
            type: img.type,
          };
        }
      }
    }
  }

  if (!meta.title && !meta.artist && !meta.album && !cover) return null;
  return { meta, cover };
}

/* ───────────────────────── Vorbis Comment（FLAC / OGG 共用） ───────────────────────── */

function parseVorbisComment(buf, start) {
  const out = {};
  let pos = start;
  if (pos + 4 > buf.length) return out;
  const vendorLen = readU32LE(buf, pos);
  pos += 4 + vendorLen;
  if (pos + 4 > buf.length) return out;
  const count = readU32LE(buf, pos);
  pos += 4;
  for (let i = 0; i < count && pos + 4 <= buf.length; i++) {
    const len = readU32LE(buf, pos);
    pos += 4;
    if (pos + len > buf.length) break;
    const line = utf8.decode(buf.subarray(pos, pos + len));
    pos += len;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).toUpperCase();
    const val = line.slice(eq + 1);
    if (!out[key]) out[key] = val;
  }
  return out;
}

function metaFromVorbis(v) {
  const meta = {
    title: (v.TITLE || '').trim(),
    artist: (v.ARTIST || '').trim(),
    album: (v.ALBUM || '').trim(),
  };
  return meta;
}

/** FLAC PICTURE 块 / OGG 的 METADATA_BLOCK_PICTURE（base64 后同一结构） */
function parseFlacPicture(buf, start, end) {
  let pos = start;
  if (pos + 32 > end) return null;
  const type = readU32BE(buf, pos); pos += 4;
  const mimeLen = readU32BE(buf, pos); pos += 4;
  const mime = latin1.decode(buf.subarray(pos, pos + mimeLen)); pos += mimeLen;
  const descLen = readU32BE(buf, pos); pos += 4;
  pos += descLen;
  pos += 16; // width / height / depth / colors
  const dataLen = readU32BE(buf, pos); pos += 4;
  if (pos + dataLen > end) return null;
  return { bytes: buf.subarray(pos, pos + dataLen), type: mime || 'image/jpeg', picType: type };
}

function readFlac(audio) {
  if (audio.length < 8 || audio[0] !== 0x66 || audio[1] !== 0x4c || audio[2] !== 0x61 || audio[3] !== 0x43) return null;
  let pos = 4;
  let meta = { title: '', artist: '', album: '' };
  let cover = null;
  let found = false;

  while (pos + 4 <= audio.length) {
    const h = audio[pos];
    const last = (h & 0x80) !== 0;
    const type = h & 0x7f;
    const len = (audio[pos + 1] << 16) | (audio[pos + 2] << 8) | audio[pos + 3];
    const start = pos + 4;
    const end = Math.min(start + len, audio.length);
    pos = start + len;

    if (type === 4) {
      const v = parseVorbisComment(audio, start);
      meta = metaFromVorbis(v);
      found = true;
      if (!cover && v.METADATA_BLOCK_PICTURE) {
        try {
          const bin = atob(v.METADATA_BLOCK_PICTURE);
          const pic = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) pic[i] = bin.charCodeAt(i);
          const p = parseFlacPicture(pic, 0, pic.length);
          if (p) cover = p;
        } catch { /* 忽略坏封面 */ }
      }
    } else if (type === 6 && !cover) {
      const p = parseFlacPicture(audio, start, end);
      if (p) cover = p;
    }
    if (last) break;
  }

  if (!found && !cover) return null;
  return { meta, cover };
}

function readOgg(audio) {
  // OggS 开头，找到 Vorbis 的 comment header（\x03vorbis）即可
  if (audio.length < 100 || audio[0] !== 0x4f || audio[1] !== 0x67 || audio[2] !== 0x67 || audio[3] !== 0x53) return null;
  const limit = Math.min(audio.length - 7, 65536);
  let idx = -1;
  for (let i = 0; i < limit; i++) {
    if (audio[i] === 3 && audio[i + 1] === 0x76 && audio[i + 2] === 0x6f && audio[i + 3] === 0x72 &&
        audio[i + 4] === 0x62 && audio[i + 5] === 0x69 && audio[i + 6] === 0x73) {
      idx = i + 7;
      break;
    }
  }
  if (idx < 0) return null;
  const v = parseVorbisComment(audio, idx);
  return { meta: metaFromVorbis(v), cover: null };
}

/**
 * 读取解密后音频的标签
 * @param {Uint8Array} audio
 * @returns {{meta: {title:string, artist:string, album:string}, cover: {bytes: Uint8Array, type: string} | null} | null}
 */
export function readAudioTags(audio) {
  try {
    const r = readId3v2(audio) || readFlac(audio) || readOgg(audio);
    if (!r) return null;
    if (!r.cover) r.cover = null;
    return r;
  } catch {
    return null;
  }
}