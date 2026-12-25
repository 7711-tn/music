// 酷狗 PC 客户端密钥库 KGMusicV3.db：
//   1) 整个数据库按 1024 字节分页，每页用「页号相关」的 AES-128-CBC 加密（首页另有特殊处理）
//   2) 解密后是标准 SQLite，密钥可能放在两张表里（酷狗会定期把 ShareFileItems.EncryptionKey 清空、
//      把密钥回写到 DownloadItem.EnKey —— 所以两张表都读，ShareFileItems 优先）：
//      └ ShareFileItems(EncryptionKeyId, EncryptionKey)
//      └ DownloadItem(EnHash, EnKey)
//      里面 Id/Hash 就是 .kgg 文件头里的 AudioHash；key 是 QQ 音乐那套 ekey
// 算法与 unlock-music CLI (MIT) algo/kgm/pc_kugou_db/cipher.go 一致
import aesjs from 'aes-js';
import md5 from 'js-md5';
import initSqlJs from 'sql.js';
import { DecryptError } from './errors.js';

const PAGE_SIZE = 0x400;

const SQLITE_HEADER = new Uint8Array([
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
]);

// 把页号放进主密钥里再 MD5，得到每页自己的 key / iv
const MASTER_KEY = new Uint8Array([
  0x1d, 0x61, 0x31, 0x45, 0xb2, 0x47, 0xbf, 0x7f, 0x3d, 0x18, 0x96, 0x72, 0x14, 0x4f, 0xe4, 0xbf,
  0x00, 0x00, 0x00, 0x00, 0x73, 0x41, 0x6c, 0x54,
]);

function nextPageIv(seed) {
  const left = Math.imul(seed, 0x9ef4) >>> 0;
  const right = Math.imul(Math.floor(seed / 0xce26), 0x7fffff07) >>> 0;
  const value = (left - right) >>> 0;
  if ((value & 0x80000000) === 0) return value;
  return (value + 0x7fffff07) >>> 0;
}

function derivePageKey(seed) {
  const buf = MASTER_KEY.slice();
  new DataView(buf.buffer).setUint32(0x10, seed >>> 0, true);
  return md5.array(buf);
}

function derivePageIv(seed) {
  const iv = new Uint8Array(16);
  const dv = new DataView(iv.buffer);
  let s = (seed + 1) >>> 0;
  for (let i = 0; i < 16; i += 4) {
    s = nextPageIv(s);
    dv.setUint32(i, s, true);
  }
  return md5.array(iv);
}

/** AES-128-CBC 解密（无填充，原地替换 page 的内容） */
function decryptPage(page, pageNumber) {
  const cbc = new aesjs.ModeOfOperation.cbc(derivePageKey(pageNumber), derivePageIv(pageNumber));
  const out = cbc.decrypt(page.slice());
  page.set(out);
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function validatePage1Header(page) {
  const dv = new DataView(page.buffer, page.byteOffset, page.byteLength);
  const o10 = dv.getUint32(0x10, true);
  const o14 = dv.getUint32(0x14, true);
  const v6 = ((o10 & 0xff) << 8) | ((o10 & 0xff00) << 16);
  return o14 === 0x20204000 && v6 - 0x200 <= 0xfe00 && ((v6 - 1) & v6) === 0;
}

function decryptPage1(page) {
  if (!validatePage1Header(page)) throw new DecryptError('KGMusicV3.db 首页头校验失败（可能不是酷狗的密钥库）');
  const expected = page.slice(0x10, 0x18);
  // 首页特殊：把密文的 [0x08,0x10) 挪到 [0x10,0x18) 再解密
  page.copyWithin(0x10, 0x08, 0x10);
  decryptPage(page.subarray(0x10), 1);
  if (!bytesEqual(page.subarray(0x10, 0x18), expected)) throw new DecryptError('KGMusicV3.db 首页解密失败');
  page.set(SQLITE_HEADER, 0);
}

/**
 * 解密整个 KGMusicV3.db（已经是明文 SQLite 的原样返回）
 * @param {Uint8Array} input
 * @returns {Uint8Array} 解密后的 SQLite 数据库字节
 */
export function decryptKugouDb(input) {
  const buf = input.slice();
  if (buf.length >= 16 && bytesEqual(buf.subarray(0, 16), SQLITE_HEADER)) return buf; // 没加密
  if (buf.length === 0 || buf.length % PAGE_SIZE !== 0) {
    throw new DecryptError(`KGMusicV3.db 大小不对（${buf.length} 字节，应为 1024 的整数倍）`);
  }
  decryptPage1(buf.subarray(0, PAGE_SIZE));
  for (let off = PAGE_SIZE, pageNo = 2; off < buf.length; off += PAGE_SIZE, pageNo++) {
    decryptPage(buf.subarray(off, off + PAGE_SIZE), pageNo);
  }
  return buf;
}

let sqlPromise = null;

async function loadSqlJs() {
  if (!sqlPromise) {
    const isNode = typeof process !== 'undefined' && !!process.versions?.node;
    let p;
    if (isNode) {
      // Node 里（跑测试时）直接用本地文件；用字符串拼接而不是 new URL(..., import.meta.url)，
      // 否则 Vite 会把 sql.js/dist 下所有文件（包括 zip）都打包进来
      const dir = `${process.cwd().replace(/\\/g, '/')}/node_modules/sql.js/dist`;
      p = initSqlJs({ locateFile: (f) => `${dir}/${f}` });
    } else {
      // 浏览器 / Capacitor WebView：自己把 wasm 拉下来作为 wasmBinary 传进去，
      // 比 emscripten 的 instantiateStreaming 更靠谱（WebViewAssetLoader 给的 MIME 不一定是 wasm）。
      const url = new URL('sql-wasm-browser.wasm', document.baseURI).href;
      p = fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then((buf) => initSqlJs({ wasmBinary: buf }))
        .catch(() => initSqlJs({ locateFile: (f) => new URL(f, document.baseURI).href }));
    }
    // 失败时别把坏掉的 promise 缓存住
    sqlPromise = p.catch((e) => {
      sqlPromise = null;
      throw e;
    });
  }
  return sqlPromise;
}

/**
 * 从 KGMusicV3.db（加密或明文都行）里读出密钥映射
 * @param {Uint8Array} rawDb 文件字节
 * @returns {Promise<{keys: Map<string,string>, total: number, imported: number}>}
 */
export async function loadKggKeys(rawDb) {
  const plain = decryptKugouDb(rawDb);
  const SQL = await loadSqlJs();
  let db;
  try {
    db = new SQL.Database(plain);
  } catch (e) {
    throw new DecryptError('解密后的 KGMusicV3.db 不是有效的 SQLite 数据库');
  }
  try {
    const keys = new Map();
    let shareRows = 0;
    let dlRows = 0;

    // ① DownloadItem：酷狗会定期清空 ShareFileItems.EncryptionKey，把密钥挪到这里（兜底）
    //    列名：EnHash / EnKey
    try {
      const stmt = db.prepare(
        "select EnHash, EnKey from DownloadItem where EnKey is not null and EnKey != ''"
      );
      while (stmt.step()) {
        const row = stmt.get();
        dlRows++;
        const id = String(row[0] ?? '').trim().toLowerCase();
        const ekey = normalizeEkey(String(row[1] ?? ''));
        if (!id || !ekey || id === '0'.repeat(32)) continue;
        keys.set(id, ekey);
      }
      stmt.free();
    } catch {
      /* 老版本数据库没有 DownloadItem 表 */
    }

    // ② ShareFileItems（优先，覆盖 DownloadItem 里的同一条）
    //    列名：EncryptionKeyId / EncryptionKey
    try {
      const stmt = db.prepare(
        "select EncryptionKeyId, EncryptionKey from ShareFileItems where EncryptionKey is not null and EncryptionKey != ''"
      );
      while (stmt.step()) {
        const row = stmt.get();
        shareRows++;
        const id = String(row[0] ?? '').trim().toLowerCase();
        const ekey = normalizeEkey(String(row[1] ?? ''));
        if (!id || !ekey) continue;
        keys.set(id, ekey);
      }
      stmt.free();
    } catch {
      /* 有些版本可能没有这张表 */
    }

    // ③ 不同版本的酷狗可能把密钥换个表名/列名存放（比如按账号分表 ShareFileItems_<uid>），
    //    所以再扫一遍整库所有表：找「一行里同时有 32 位 hex hash + ekey」的键，同时收集所有
    //    疑似 ekey 的字符串（给「按候选密钥试解」兜底用 —— 就算 hash 对不上也能试出来）。
    const scan = scanAllTables(db);
    for (const [h, k] of scan.keys) if (!keys.has(h)) keys.set(h, k);

    // 候选 ekey：扫描时认出的「像 ekey」的字符串 + 已读到的所有 key 值（不管长相）
    const candSet = new Set(scan.candidates);
    for (const v of keys.values()) {
      const t = String(v).trim();
      if (t.length >= 16) candSet.add(t);
    }
    ekeyCandidates = Array.from(candSet).slice(0, 500);

    const diag = {
      shareRows,
      dlRows,
      tables: scan.tables,
      scannedKeys: scan.keys.size,
      foundIn: scan.foundIn,
      candidates: ekeyCandidates.length,
    };

    if (!keys.size) {
      throw new DecryptError(
        `这个 KGMusicV3.db 里没读到密钥。` +
          `ShareFileItems ${shareRows} 条、DownloadItem ${dlRows} 条，整库扫描也没找到 hash→key 的行` +
          `（疑似 ekey 字符串 ${diag.candidates} 条）。` +
          (diag.tables.length ? `（库里的表：${diag.tables.join('，')}）` : '') +
          ' 先在电脑酷狗里把要解的歌播放 / 重新下载一遍（密钥才会写进这个库），' +
          '然后**先把酷狗完全退出**（右下角托盘退出，避免还有数据留在 KGMusicV3.db-wal 里）再复制 KGMusicV3.db 导入。',
        'KGG_DB_NO_KEY'
      );
    }
    return { keys, total: shareRows + dlRows, imported: keys.size, shareRows, dlRows, diag };
  } finally {
    db.close();
  }
}

/* ───────────── 整库扫描 / 诊断 ───────────── */

const HEX32 = /^[0-9a-fA-F]{32}$/;

/** 把一行里的 text / blob 单元格都转成字符串（blob 按 UTF-8 解码） */
function cellText(v) {
  if (typeof v === 'string') return v;
  if (v instanceof Uint8Array) {
    try {
      return new TextDecoder('utf-8').decode(v);
    } catch {
      return '';
    }
  }
  return '';
}

/** 像不像 QQ 音乐那套 ekey（base64 文本，或带 QQMusic EncV2 头，或 hex 文本） */
function looksLikeEkey(s) {
  const t = s.trim();
  if (t.length < 40) return false;
  if (t.includes('QQMusic')) return true;
  if (/^[0-9a-fA-F]+$/.test(t)) return t.length >= 64 && t.length % 2 === 0; // hex 编码的 ekey
  return /^[A-Za-z0-9+/=]+$/.test(t);
}

function bytesToB64(u8) {
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin);
}

/** hex 文本 → base64 文本（deriveKey 只吃 base64）；不是 hex 就原样返回 */
export function normalizeEkey(s) {
  const t = s.trim();
  if (!/^[0-9a-fA-F]+$/.test(t) || t.length % 2 !== 0) return t;
  let bin = '';
  for (let i = 0; i < t.length; i += 2) bin += String.fromCharCode(parseInt(t.substr(i, 2), 16));
  return btoa(bin);
}

/**
 * 扫整库：列出每张表的行数，并找「同一行里有 32 位 hex hash + ekey」的行
 * @returns {{keys: Map<string,string>, tables: string[], foundIn: string[], keysByTable: Object}}
 */
function scanAllTables(db) {
  const keys = new Map();
  const tables = [];
  const foundIn = new Set();
  const seenCand = new Set();
  const candidates = [];
  const addCand = (v) => {
    if (!seenCand.has(v) && candidates.length < 500) {
      seenCand.add(v);
      candidates.push(v);
    }
  };

  let names = [];
  try {
    const r = db.exec("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'");
    if (r.length) names = r[0].values.map((v) => String(v[0]));
  } catch {
    /* ignore */
  }

  for (const name of names) {
    const q = '"' + name.replace(/"/g, '""') + '"';
    let columns = [];
    let rows = [];
    try {
      const info = db.exec(`PRAGMA table_info(${q})`);
      if (info.length) columns = info[0].values.map((v) => String(v[1]));
      const r = db.exec(`select * from ${q} limit 50000`);
      if (r.length) rows = r[0].values;
    } catch {
      /* 单张表读失败不影响其它表 */
    }
    tables.push(`${name}(${rows.length}行)`);
    if (!rows.length) continue;

    for (const row of rows) {
      let hash = null;
      let ekey = null;
      for (let i = 0; i < row.length; i++) {
        const raw = row[i];
        if (raw instanceof Uint8Array && raw.length >= 32) {
          // 二进制 blob：可能是 ekey 原文或它的 base64 文本
          try { addCand(bytesToB64(raw)); } catch { /* ignore */ }
        }
        const t = cellText(raw);
        if (!t) continue;
        const s = t.trim();
        if (!hash && HEX32.test(s)) hash = s.toLowerCase();
        if (looksLikeEkey(s)) {
          const ek = normalizeEkey(s);
          addCand(ek);
          if (!ekey) ekey = ek;
        }
      }
      if (hash && ekey && hash !== '0'.repeat(32)) {
        if (!keys.has(hash)) {
          keys.set(hash, ekey);
          foundIn.add(name);
        }
      }
    }
  }

  return { keys, tables, foundIn: Array.from(foundIn), candidates };
}

/* ───────────── 密钥表（内存 + IndexedDB 持久化） ───────────── */

let ekeyMap = null;
let ekeyCandidates = [];

export function setKggKeys(map) {
  ekeyMap = map;
}

/** 库里的疑似 ekey（按候选试解用） */
export function getKggCandidates() {
  return ekeyCandidates;
}

/** 试解成功后：把这个 ekey 记到当前 audioHash 名下 */
export function rememberKggKey(hash, ekey) {
  if (!ekeyMap) ekeyMap = new Map();
  ekeyMap.set(String(hash).trim().toLowerCase(), ekey);
}

export function clearKggKeys() {
  ekeyMap = null;
  ekeyCandidates = [];
}

export function hasKggKeys() {
  return !!ekeyMap && ekeyMap.size > 0;
}

export function kggKeyCount() {
  return ekeyMap ? ekeyMap.size : 0;
}

/** 按 .kgg 头里的 AudioHash 查 ekey（大小写不敏感） */
export function getKggEkey(audioHash) {
  if (!ekeyMap) return null;
  const k = String(audioHash || '').trim().toLowerCase();
  if (!k) return null;
  return ekeyMap.get(k) || ekeyMap.get(k.toUpperCase()) || null;
}

const IDB_NAME = 'yinxia-kgg';
const IDB_STORE = 'kv';
const IDB_KEY = 'kekys';
const IDB_CANDS = 'cands';

function idbOpen() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveKggKeysToStorage() {
  if (!ekeyMap) return;
  try {
    const idb = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(Array.from(ekeyMap), IDB_KEY);
      tx.objectStore(IDB_STORE).put(ekeyCandidates.slice(0, 200), IDB_CANDS);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
  } catch {
    /* 浏览器不让存就算了，本次会话里还能用 */
  }
}

export async function loadKggKeysFromStorage() {
  try {
    const idb = await idbOpen();
    const got = await new Promise((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const st = tx.objectStore(IDB_STORE);
      const req = st.get(IDB_KEY);
      const req2 = st.get(IDB_CANDS);
      let pairs = null, cands = null;
      tx.oncomplete = () => resolve({ pairs: req.result || null, cands: req2.result || null });
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
    const { pairs, cands } = got || {};
    if (Array.isArray(cands) && cands.length) ekeyCandidates = cands;
    if (Array.isArray(pairs) && pairs.length) {
      ekeyMap = new Map(pairs);
      return true;
    }
  } catch {
    /* 忽略 */
  }
  return false;
}

export async function clearKggKeysStorage() {
  ekeyMap = null;
  ekeyCandidates = [];
  try {
    const idb = await idbOpen();
    await new Promise((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.objectStore(IDB_STORE).delete(IDB_CANDS);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    idb.close();
  } catch {
    /* 忽略 */
  }
}