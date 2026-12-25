import './style.css';
import JSZip from 'jszip';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { decryptFile } from './decrypt/index.js';
import { EXT_LABEL, MIME_BY_EXT } from './decrypt/detect.js';
import { decodeAudio, encodeWav, encodeMp3 } from './audio/transcode.js';
import { parseMmkvKeys } from './decrypt/mmkv.js';
import {
  loadKggKeys,
  setKggKeys,
  hasKggKeys,
  kggKeyCount,
  loadKggKeysFromStorage,
  saveKggKeysToStorage,
  clearKggKeysStorage,
} from './decrypt/kggdb.js';

const isNative = Capacitor.isNativePlatform();

const $ = (sel) => document.querySelector(sel);
const fileInput = $('#fileInput');
const dropzone = $('#dropzone');
const formatSelect = $('#formatSelect');
const optHint = $('#optHint');
const listSection = $('#listSection');
const listEl = $('#list');
const summaryEl = $('#summary');
const saveAllBtn = $('#saveAllBtn');
const clearBtn = $('#clearBtn');
const toastEl = $('#toast');
const playerEl = $('#player');
const envPill = $('#envPill');
const kggCard = $('#kggCard');
const kggStatus = $('#kggStatus');
const kggImportBtn = $('#kggImportBtn');
const kggClearBtn = $('#kggClearBtn');
const kggDbInput = $('#kggDbInput');
const kggFindBtn = $('#kggFindBtn');

if (isNative) envPill.textContent = '安卓版 · 本地处理';

const state = {
  items: [],
  seq: 0,
  outputMode: formatSelect.value,
  playingId: null,
  busyAll: false,
};

const queue = [];
let activeCount = 0;
const MAX_CONCURRENCY = 2;

/* ───────────── 小工具 ───────────── */

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function u8ToBase64(u8) {
  const CHUNK = 0x8000;
  let s = '';
  for (let i = 0; i < u8.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CHUNK, u8.length)));
  }
  return btoa(s);
}

function sanitize(s) {
  return String(s)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
}

const ENC_EXTS = new Set([
  'ncm', 'kgm', 'kgma', 'vpr', 'kwm', 'kwma', 'kgg',
  // QQ 音乐 QMC 家族
  'qmc0', 'qmc3', 'qmc2', 'qmc4', 'qmc6', 'qmc8', 'qmcflac', 'qmcogg', 'tkm',
  'bkcmp3', 'bkcm4a', 'bkcflac', 'bkcwav', 'bkcape', 'bkcogg', 'bkcwma',
  'mflac', 'mflac0', 'mflac1', 'mflaca', 'mflach', 'mflacl', 'mflacm',
  'mgg', 'mgg0', 'mgg1', 'mgga', 'mggh', 'mggl', 'mggm',
  'mmp4', '666c6163', '6d7033', '6f6767', '6d3461', '776176',
]);
const AUDIO_EXTS = new Set(['flac', 'mp3', 'ogg', 'm4a', 'ape']);

/** "晴天.kgm.flac" → "晴天" */
function stripEncExt(name) {
  const parts = String(name).split('.');
  while (parts.length > 1) {
    const last = parts[parts.length - 1].toLowerCase();
    const prev = parts.length > 2 ? parts[parts.length - 2].toLowerCase() : '';
    if (ENC_EXTS.has(last) || (AUDIO_EXTS.has(last) && ENC_EXTS.has(prev))) parts.pop();
    else break;
  }
  return parts.join('.');
}

function guessType(name) {
  const parts = String(name).toLowerCase().split('.');
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p === 'ncm') return 'NCM';
    if (p === 'kgm' || p === 'kgma' || p === 'kge') return 'KGM';
    if (p === 'vpr') return 'VPR';
    if (p === 'kwm' || p === 'kwma') return 'KWM';
    if (p === 'kgg') return 'KGG';
    if (ENC_EXTS.has(p)) return 'QMC';
  }
  return '';
}

function guessImageType(bytes) {
  if (bytes.length > 3 && bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes.length > 11 && bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif';
  if (bytes.length > 11 && bytes[0] === 0x52 && bytes[8] === 0x57) return 'image/webp';
  return 'image/jpeg';
}

let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ───────────── 解密队列 ───────────── */

async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const f of files) {
    const it = {
      id: ++state.seq,
      name: f.name,
      size: f.size,
      file: f,
      status: 'waiting',
      busy: false,
      error: '',
      result: null,
      objectUrl: '',
      coverUrl: '',
      cache: {},
    };
    state.items.push(it);
    queue.push(it);
  }
  render();
  pump();
}

function pump() {
  while (activeCount < MAX_CONCURRENCY && queue.length) {
    const it = queue.shift();
    activeCount++;
    processItem(it)
      .catch((e) => {
        it.status = 'error';
        it.error = e?.message || '解密失败';
      })
      .finally(() => {
        activeCount--;
        pump();
      });
  }
}

async function processItem(it) {
  if (!state.items.includes(it)) return;
  it.status = 'working';
  render();
  let u8 = it.raw || null;
  try {
    if (!u8) {
      const raw = await it.file.arrayBuffer();
      it.file = null;
      u8 = new Uint8Array(raw);
    }
    const res = decryptFile(u8, it.name);
    if (!state.items.includes(it)) return;
    it.raw = null;
    it.result = res;
    it.objectUrl = URL.createObjectURL(
      new Blob([res.audio], { type: MIME_BY_EXT[res.ext] || 'application/octet-stream' })
    );
    if (res.cover) {
      it.coverUrl = URL.createObjectURL(new Blob([res.cover], { type: guessImageType(res.cover) }));
    }
    it.status = 'done';
    it.error = '';
    it.errorCode = '';
  } catch (e) {
    it.file = null;
    it.status = 'error';
    it.error = e?.message || '解密失败';
    it.errorCode = e?.code || '';
    // 只留着 KGG 相关失败的原始字节，便于导入密钥库后直接重试（不用重新选文件）
    it.raw = it.errorCode.startsWith('KGG') ? u8 : null;
  }
  if (state.items.includes(it)) render();
}

function removeItem(it) {
  if (state.playingId === it.id) {
    playerEl.pause();
    playerEl.removeAttribute('src');
    state.playingId = null;
  }
  if (it.objectUrl) URL.revokeObjectURL(it.objectUrl);
  if (it.coverUrl) URL.revokeObjectURL(it.coverUrl);
  state.items = state.items.filter((x) => x !== it);
  render();
}

function clearAll() {
  if (state.playingId) {
    playerEl.pause();
    playerEl.removeAttribute('src');
    state.playingId = null;
  }
  for (const it of state.items) {
    if (it.objectUrl) URL.revokeObjectURL(it.objectUrl);
    if (it.coverUrl) URL.revokeObjectURL(it.coverUrl);
  }
  state.items = [];
  queue.length = 0;
  render();
}

/* ───────────── 试听 ───────────── */

function togglePlay(it) {
  if (!it.objectUrl) return;
  if (state.playingId === it.id && !playerEl.paused) {
    playerEl.pause();
    return;
  }
  if (state.playingId !== it.id) {
    playerEl.pause();
    playerEl.src = it.objectUrl;
    state.playingId = it.id;
    render();
  }
  playerEl.play().catch(() => {
    toast('试听失败：当前浏览器不支持这种音频格式');
    state.playingId = null;
    render();
  });
}

playerEl.addEventListener('pause', () => {
  if (state.playingId !== null) {
    state.playingId = null;
    render();
  }
});

playerEl.addEventListener('ended', () => {
  state.playingId = null;
  render();
});

/* ───────────── 输出准备 / 保存 ───────────── */

function targetExtFor(it) {
  const mode = state.outputMode;
  if (mode === 'original') return it.result.ext;
  const target = mode === 'wav' ? 'wav' : 'mp3';
  if (it.result.ext === target) return it.result.ext;
  if (it.result.ext === 'mp3' && target === 'mp3') return 'mp3';
  return target;
}

function makeBaseName(it) {
  const m = it.result.meta || {};
  let base = '';
  if (m.title) base = m.artist ? `${m.artist} - ${m.title}` : m.title;
  else base = stripEncExt(it.name);
  base = sanitize(base);
  return base || '未命名';
}

async function prepareOutput(it, mode = state.outputMode) {
  if (it.cache[mode]) return it.cache[mode];
  const srcExt = it.result.ext;
  let bytes = it.result.audio;
  let ext = srcExt;

  if (mode !== 'original') {
    const target = mode === 'wav' ? 'wav' : 'mp3';
    if (ext !== target) {
      let audio;
      try {
        audio = await decodeAudio(bytes);
      } catch {
        throw new Error(`无法解码 ${EXT_LABEL[ext] || ext}，浏览器不支持转码；请改用「原格式」保存`);
      }
      if (target === 'wav') bytes = encodeWav(audio);
      else bytes = await encodeMp3(audio, Number(mode.split('-')[1]) || 192);
      ext = target;
    }
  }

  const out = { bytes, filename: `${makeBaseName(it)}.${ext}`, ext };
  it.cache[mode] = out;
  return out;
}

function dedupeName(name, used) {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let i = 2;
  let n = `${base} (${i})${ext}`;
  while (used.has(n)) {
    i++;
    n = `${base} (${i})${ext}`;
  }
  used.add(n);
  return n;
}

async function deliverOutputs(outs) {
  if (!outs.length) return;

  if (isNative) {
    try {
      await Filesystem.requestPermissions();
    } catch { /* 新系统不需要 */ }
    let saved = 0;
    for (const out of outs) {
      try {
        await Filesystem.writeFile({
          path: `音匣/${out.filename}`,
          data: u8ToBase64(out.bytes),
          directory: Directory.Documents,
          recursive: true,
        });
        saved++;
      } catch (e) {
        console.error('writeFile failed', e);
      }
    }
    if (saved === outs.length) toast(`已保存 ${saved} 首到「文档/音匣」`);
    else toast(`保存成功 ${saved} 首，失败 ${outs.length - saved} 首`);
    return;
  }

  // 网页端
  if (outs.length === 1) {
    downloadBlob(
      new Blob([outs[0].bytes], { type: MIME_BY_EXT[outs[0].ext] || 'application/octet-stream' }),
      outs[0].filename
    );
    toast(`已保存：${outs[0].filename}`);
    return;
  }
  const zip = new JSZip();
  for (const o of outs) zip.file(o.filename, o.bytes);
  const blob = await zip.generateAsync({ type: 'blob' });
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  downloadBlob(blob, `音匣_解锁结果_${stamp}.zip`);
  toast(`已打包 ${outs.length} 首为 ZIP`);
}

async function saveItem(it) {
  if (it.busy || it.status !== 'done') return;
  it.busy = true;
  render();
  try {
    const out = await prepareOutput(it);
    await deliverOutputs([out]);
  } catch (e) {
    toast('保存失败：' + (e?.message || '未知错误'));
  } finally {
    delete it.cache[state.outputMode];
    it.busy = false;
    render();
  }
}

async function saveAll() {
  if (state.busyAll) return;
  const ready = state.items.filter((i) => i.status === 'done');
  if (!ready.length) {
    toast('还没有可保存的歌曲');
    return;
  }
  state.busyAll = true;
  render();
  const failed = [];
  try {
    const used = new Set();
    const outs = [];
    for (const it of ready) {
      it.busy = true;
      render();
      try {
        const out = await prepareOutput(it);
        outs.push({ ...out, filename: dedupeName(out.filename, used) });
      } catch (e) {
        // 单首转码失败（例如音频流不完整）不拖累整批，记录下来最后统一提示；
        // 解密结果保留，用户可改选「原格式」重新全部保存。
        failed.push({ it, msg: e?.message || '转码失败' });
      }
      it.busy = false;
      render();
    }
    if (outs.length) await deliverOutputs(outs);
    if (failed.length) {
      const note = failed.length === 1 ? `「${stripEncExt(failed[0].it.name) || failed[0].it.name}」转码失败` : `${failed.length} 首转码失败`;
      setTimeout(() => toast(`${note}，可改选「原格式」后重新全部保存`), 3200);
    }
  } catch (e) {
    toast('保存失败：' + (e?.message || '未知错误'));
  } finally {
    for (const it of ready) {
      it.busy = false;
      it.cache = {};
    }
    state.busyAll = false;
    render();
  }
}

/* ───────────── 渲染 ───────────── */

const NOTE_SVG =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><path d="M9.5 17.5V6.2L18.5 4v11.3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="7" cy="17.6" r="2.3" fill="currentColor"/><circle cx="16" cy="15.4" r="2.3" fill="currentColor"/></svg>';

function renderItem(it) {
  const done = it.status === 'done';
  const inLabel = done ? it.result.type.toUpperCase() : guessType(it.name) || '文件';

  let title;
  let sub;
  if (done) {
    const m = it.result.meta;
    title = m.title || stripEncExt(it.name);
    sub = [m.artist, m.album].filter(Boolean).join(' · ') || stripEncExt(it.name);
  } else {
    title = stripEncExt(it.name) || it.name;
    sub = formatBytes(it.size);
  }

  let statusText;
  let statusCls;
  if (it.busy) {
    statusText = '正在准备保存…';
    statusCls = 'working';
  } else if (it.status === 'waiting') {
    statusText = '排队中…';
    statusCls = 'working';
  } else if (it.status === 'working') {
    statusText = '正在解密…';
    statusCls = 'working';
  } else if (done) {
    statusText = `解密完成 · ${EXT_LABEL[it.result.ext]} · ${formatBytes(it.result.audio.length)}`;
    statusCls = 'ok';
  } else {
    statusText = it.error || '解密失败';
    statusCls = 'err';
  }

  const outExt = done ? targetExtFor(it) : '';
  const cover = it.coverUrl
    ? `<img src="${it.coverUrl}" alt="" onerror="this.style.display='none'" />`
    : NOTE_SVG;
  const playing = state.playingId === it.id;

  const chips = done
    ? `<span class="badge in">${esc(inLabel)}</span><span class="arrow">→</span>` +
      `<span class="badge out">${esc(EXT_LABEL[outExt] || outExt)}</span>` +
      `<span class="size">${formatBytes(it.result.audio.length)}</span>`
    : `<span class="badge in">${esc(inLabel)}</span><span class="size">${formatBytes(it.size)}</span>`;

  return `<li class="item ${it.status === 'error' ? 'error' : ''}" data-id="${it.id}">
    <div class="cover">${cover}</div>
    <div class="info">
      <div class="ttl" title="${esc(it.name)}">${esc(title)}</div>
      <div class="sub">${esc(sub)}</div>
      <div class="chips">${chips}</div>
      <div class="status ${statusCls}">${esc(statusText)}</div>
    </div>
    <div class="acts">
      <div class="acts-row">
        ${done ? `<button class="icon-btn ${playing ? 'playing' : ''}" type="button" data-act="play" aria-label="试听" title="试听">${playing ? '❚❚' : '▶'}</button>` : ''}
        <button class="icon-btn" type="button" data-act="remove" aria-label="移除" title="移除">✕</button>
      </div>
      ${done ? `<button class="btn primary" type="button" data-act="save" ${it.busy ? 'disabled' : ''}>保存</button>` : ''}
      ${!done && it.status === 'error' && String(it.errorCode || '').startsWith('KGG') ? `<button class="btn ghost" type="button" data-act="retry">重试</button>` : ''}
    </div>
  </li>`;
}

function render() {
  const items = state.items;
  if (!items.length) {
    listSection.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  listSection.hidden = false;
  listEl.innerHTML = items.map(renderItem).join('');

  const done = items.filter((i) => i.status === 'done').length;
  const err = items.filter((i) => i.status === 'error').length;
  summaryEl.textContent = `共 ${items.length} 首 · 成功 ${done}${err ? ` · 失败 ${err}` : ''}`;
  saveAllBtn.disabled = state.busyAll || done === 0;
  saveAllBtn.textContent = state.busyAll ? '保存中…' : '全部保存';
}

/* ───────────── 事件绑定 ───────────── */

fileInput.addEventListener('change', (e) => {
  addFiles(e.target.files);
  e.target.value = '';
});

['dragenter', 'dragover'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  })
);
['dragleave', 'drop'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
  })
);
dropzone.addEventListener('drop', (e) => {
  const files = e.dataTransfer?.files;
  if (files && files.length) addFiles(files);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

listEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const li = btn.closest('.item');
  if (!li) return;
  const it = state.items.find((x) => x.id === Number(li.dataset.id));
  if (!it) return;
  const act = btn.dataset.act;
  if (act === 'remove') removeItem(it);
  else if (act === 'play') togglePlay(it);
  else if (act === 'save') saveItem(it);
  else if (act === 'retry') retryItem(it);
});

function retryItem(it) {
  if (it.status !== 'error') return;
  it.error = '';
  it.errorCode = '';
  it.status = 'waiting';
  it.raw = it.raw || null;
  queue.push(it);
  render();
  pump();
}

/* ───────────── 酷狗密钥库（解 .kgg 用） ───────────── */

function refreshKggUi() {
  if (!kggCard) return;
  const ready = hasKggKeys();
  kggCard.classList.toggle('ready', ready);
  if (ready) {
    kggStatus.textContent = `已导入 · ${kggKeyCount()} 条密钥`;
  } else {
    kggStatus.textContent = '未导入 · .kgg 需要它才能解';
  }
  if (kggClearBtn) kggClearBtn.hidden = !ready;
}

if (kggImportBtn) {
  kggImportBtn.addEventListener('click', () => kggDbInput && kggDbInput.click());
}

if (kggDbInput) {
  kggDbInput.addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const old = kggStatus ? kggStatus.textContent : '';
    if (kggStatus) kggStatus.textContent = '正在解析密钥库…';
    try {
      const u8 = new Uint8Array(await f.arrayBuffer());
      await applyKggDb(u8, '');
    } catch (err) {
      if (kggStatus) kggStatus.textContent = old;
      toast('导入失败：' + (err?.message || '未知错误'));
    }
  });
}

async function applyKggDb(u8, sourceLabel) {
  // 两种密钥库都认：
  //   · 电脑酷狗  KGMusicV3.db            （SQLite，分页 AES 加密）
  //   · 安卓酷狗  mggkey_multi_process     （MMKV 文件，root 才能从私有目录拷出）
  let keys = null;
  let dbErr = null;
  try {
    ({ keys } = await loadKggKeys(u8));
  } catch (e) {
    dbErr = e;
  }
  if (!keys) {
    try {
      ({ keys } = parseMmkvKeys(u8));
    } catch (e2) {
      throw dbErr || e2;
    }
  }
  setKggKeys(keys);
  await saveKggKeysToStorage();
  refreshKggUi();
  toast(`已导入 ${keys.size} 条密钥${sourceLabel ? '（' + sourceLabel + '）' : ''}，可解 .kgg 了`);
  retryFailedKgg();
}

/* ── 安卓端：在手机存储里自动找密钥库文件（KGMusicV3.db / mggkey_multi_process） ── */

function b64ToU8(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i) & 0xff;
  return u8;
}

async function findKggDbOnPhone() {
  const nb = window.NativeDb;
  if (!nb) return;
  try {
    const st = JSON.parse(nb.state() || '{}');
    if (!st.granted) {
      toast('请在系统设置里开启「所有文件访问权限」，回来再点一次');
      nb.openSettings();
      return;
    }
    toast('正在手机里找密钥库文件（KGMusicV3.db / mggkey_multi_process）…');
    if (kggStatus) kggStatus.textContent = '正在手机里查找…';
    const res = JSON.parse(nb.scan() || '{}');
    const list = (res.paths || []).slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    if (!list.length) {
      refreshKggUi();
      toast('没找到密钥库文件（KGMusicV3.db / mggkey_multi_process）——把文件放到 Download 目录再试一次');
      return;
    }
    const path = list[0].path;
    const b64 = nb.readB64(path);
    if (!b64) {
      refreshKggUi();
      toast('读取失败：' + path);
      return;
    }
    await applyKggDb(b64ToU8(b64), path.split('/').pop());
  } catch (err) {
    refreshKggUi();
    toast('查找失败：' + (err?.message || err));
  }
}

if (kggFindBtn) {
  if (isNative && window.NativeDb) {
    kggFindBtn.hidden = false;
    kggFindBtn.addEventListener('click', findKggDbOnPhone);
  } else {
    kggFindBtn.hidden = true;
  }
}


if (kggClearBtn) {
  kggClearBtn.addEventListener('click', async () => {
    await clearKggKeysStorage();
    refreshKggUi();
    toast('已清除密钥库');
  });
}

/** 密钥库导入后，自动把之前因缺密钥而失败的 .kgg 重新跑一遍 */
function retryFailedKgg() {
  const waitingRetry = state.items.filter(
    (x) => x.status === 'error' && String(x.errorCode || '').startsWith('KGG') && x.raw
  );
  if (!waitingRetry.length) return;
  for (const it of waitingRetry) {
    it.error = '';
    it.errorCode = '';
    it.status = 'waiting';
    queue.push(it);
  }
  render();
  pump();
}

// 启动时把上次导入的密钥库读回来
loadKggKeysFromStorage().then(() => refreshKggUi());

formatSelect.addEventListener('change', () => {
  state.outputMode = formatSelect.value;
  render();
  if (state.outputMode === 'original') {
    optHint.textContent = '保持解密后的原始格式（MP3 / FLAC / OGG / WAV…），速度最快。';
  } else if (state.outputMode === 'wav') {
    optHint.textContent = '转成 16-bit PCM WAV，录音机 / 复读机兼容性最好，文件会大一些。';
  } else {
    optHint.textContent = '转成 MP3，录音机基本都认；原文件本身是 MP3 的话直接保留，不重复压缩。';
  }
});

saveAllBtn.addEventListener('click', saveAll);
clearBtn.addEventListener('click', clearAll);

/* ───────────── PWA ───────────── */

if ('serviceWorker' in navigator && !isNative && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}