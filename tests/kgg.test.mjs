// KGM v5 (.kgg) + KGMusicV3.db 的 Node 自测
//   python 独立实现 db 加密 → JS 解密 db → sql.js 查 ShareFileItems → 用 ekey 解 .kgg → 与官方向量逐字节比对
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptKugouDb, loadKggKeys, setKggKeys, clearKggKeys, hasKggKeys, getKggEkey, kggKeyCount } from '../src/decrypt/kggdb.js';
import { decryptFile, DecryptError } from '../src/decrypt/index.js';
import { parseMmkvKeys } from '../src/decrypt/mmkv.js';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = join(here, 'tmp');

let pass = 0, fail = 0;
const check = (cond, msg) => {
  if (cond) { pass++; console.log('✓', msg); } else { fail++; console.log('✗', msg); }
};
const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

if (!existsSync(join(tmp, 'kgg_manifest.json'))) {
  execFileSync('python', [join(here, 'make_kgg_fixtures.py')], { stdio: 'inherit' });
}

const manifest = JSON.parse(readFileSync(join(tmp, 'kgg_manifest.json'), 'utf8'));
const encDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3.db')));
const plainDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_plain.expected.db')));
const kgg = new Uint8Array(readFileSync(join(tmp, 'kgg_v5_test.kgg')));
const expectedAudio = new Uint8Array(readFileSync(join(tmp, 'kgg_v5_test.expected.bin')));
const kggMissing = new Uint8Array(readFileSync(join(tmp, 'kgg_v5_missing.kgg')));

/* 1) db 解密逐字节一致 */
const dec = decryptKugouDb(encDb);
check(dec.length === plainDb.length && bytesEqual(dec, plainDb), `decryptKugouDb → 与明文 SQLite 逐字节一致（${dec.length} 字节）`);

/* 明文 db 也能原样处理 */
const dec2 = decryptKugouDb(plainDb);
check(bytesEqual(dec2, plainDb), 'decryptKugouDb 对已明文 db 原样返回');

/* 2) 解析密钥表 */
const { keys, total } = await loadKggKeys(encDb);
check(keys.size === 2, `ShareFileItems 解析：2 条有效密钥（实际 ${keys.size}）`);
check(keys.get(manifest.audioHash.toLowerCase()) === readFileSync(join(here, 'qmc', 'mflac0_rc4_key_raw.bin'), 'utf8').trim(), 'eney 值 = 向量里的 ekey 原文');

/* 3) 没导入密钥库时：明确报 KGG_NEEDS_DB */
clearKggKeys();
check(!hasKggKeys(), '清除后 hasKggKeys() = false');
try {
  decryptFile(kgg, 'x.kgg');
  check(false, '没密钥库时应当报错');
} catch (e) {
  check(e instanceof DecryptError && e.code === 'KGG_NEEDS_DB', `没密钥库 → DecryptError [${e.code}]`);
}

/* 4) 导入密钥库后：.kgg 解密结果与官方 target 逐字节一致 */
setKggKeys(keys);
check(kggKeyCount() === 2, 'kggKeyCount() = 2');
check(getKggEkey(manifest.audioHash) !== null, '按 AudioHash 能查到 ekey');
check(getKggEkey(manifest.audioHash.toLowerCase()) !== null, '小写 AudioHash 也能查到');

const res = decryptFile(kgg, 'kgg_v5_test.kgg');
check(res.type === 'kgg', `识别类型 = kgg（实际 ${res.type}）`);
check(res.audio.length === expectedAudio.length && bytesEqual(res.audio, expectedAudio), `解密结果与官方 target 逐字节一致（${res.audio.length} 字节）`);
check(res.ext === 'flac', `音频格式 = flac（实际 ${res.ext}）`);

/* 5) 哈希不在库里：要明确说「密钥库里没有这首歌」 */
try {
  decryptFile(kggMissing, 'kgg_v5_missing.kgg');
  check(false, '查不到密钥时应当报错');
} catch (e) {
  check(e instanceof DecryptError && e.code === 'KGG_KEY_MISSING', `查不到密钥 → DecryptError [${e.code}]`);
}

/* 6) 乱数据不崩 */
try {
  decryptKugouDb(new Uint8Array(2048).fill(7));
  check(false, '乱数据应当报错');
} catch (e) {
  check(e instanceof DecryptError, '乱数据 → DecryptError（不崩）');
}

/* 7) ShareFileItems 被清空、密钥只在 DownloadItem.EnKey 的新版库 */
const dlDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_dl.db')));
const dlParsed = await loadKggKeys(dlDb);
check(dlParsed.keys.size === 1, `DownloadItem(EnHash/EnKey) 兜底：1 条有效密钥（实际 ${dlParsed.keys.size}）`);
check(dlParsed.keys.get(manifest.audioHash.toLowerCase()) !== undefined, 'DownloadItem 里的 hash → ekey 对应上了');
check(dlParsed.dlRows === 2, `DownloadItem 空 / 全0 hash 的行应跳过（实际有效行 ${dlParsed.dlRows}）`);
setKggKeys(dlParsed.keys);
const res2 = decryptFile(kgg, 'kgg_v5_test.kgg');
check(res2.audio.length === expectedAudio.length && bytesEqual(res2.audio, expectedAudio), '用 DownloadItem 的 ekey 解 .kgg → 与官方 target 逐字节一致');

/* 8) 两张已知表都空、密钥藏在未知表里 → 整库扫描兜底 */
const altDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_alt.db')));
const altParsed = await loadKggKeys(altDb);
check(altParsed.keys.size === 1, `未知表兜底：整库扫描找到 1 条密钥（实际 ${altParsed.keys.size}）`);
check(altParsed.diag.foundIn.includes('EncryptCache'), `foundIn 指向 EncryptCache（实际 ${altParsed.diag.foundIn.join(',')}）`);
setKggKeys(altParsed.keys);
const res3 = decryptFile(kgg, 'kgg_v5_test.kgg');
check(res3.audio.length === expectedAudio.length && bytesEqual(res3.audio, expectedAudio), '用未知表里的 ekey 解 .kgg → 与官方 target 逐字节一致');

/* 9) 完全没密钥的库：错误信息要带诊断（表清单 + -wal 提示） */
const emptyDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_empty.db')));
try {
  await loadKggKeys(emptyDb);
  check(false, '空库应当报错');
} catch (e) {
  check(e instanceof DecryptError && e.code === 'KGG_DB_NO_KEY', `空库 → DecryptError [${e.code}]`);
  check(e.message.includes('ShareFileItems'), '诊断信息含 ShareFileItems 表名');
  check(e.message.includes('-wal'), '诊断信息提示 -wal');
}

/* 9) 表名按账号分表（ShareFileItems_1134550567）→ 整库扫描兜底能认 */
const sufDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_suffix.db')));
const sufParsed = await loadKggKeys(sufDb);
check(sufParsed.keys.size === 1, `分表名兜底：找到 1 条密钥（实际 ${sufParsed.keys.size}）`);
check(sufParsed.diag.foundIn.some((t) => t.startsWith('ShareFileItems_')), `foundIn 指向 ShareFileItems_xxx（实际 ${sufParsed.diag.foundIn.join(',')}）`);
setKggKeys(sufParsed.keys);
const r9 = decryptFile(kgg, 'kgg_v5_test.kgg');
check(bytesEqual(r9.audio, expectedAudio), '用分表里的 ekey 解 .kgg → 逐字节一致');

/* 10) ekey 存成 hex 文本 */
const hexDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_hex.db')));
const hexParsed = await loadKggKeys(hexDb);
check(hexParsed.keys.size === 1, `hex ekey：解析出 1 条（实际 ${hexParsed.keys.size}）`);
setKggKeys(hexParsed.keys);
const r10 = decryptFile(kgg, 'kgg_v5_test.kgg');
check(bytesEqual(r10.audio, expectedAudio), '用 hex 形式的 ekey 解 .kgg → 逐字节一致');

/* 11) hash 对不上，但库里有 ekey → 按候选 ekey 试解 */
const nohDb = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3_nohash.db')));
const nohParsed = await loadKggKeys(nohDb);
check(nohParsed.diag.candidates >= 1, `候选 ekey 已收集（${nohParsed.diag.candidates} 条）`);
setKggKeys(nohParsed.keys);
const r11 = decryptFile(kgg, 'kgg_v5_test.kgg');
check(bytesEqual(r11.audio, expectedAudio), 'hash 对不上时按候选试解 → 逐字节一致');
check(getKggEkey(manifest.audioHash) !== null, '试解成功后会记住这个 hash→ekey');

/* 12) 文件头 hash 带尾随 NUL → 归一化后仍能查到 */
{
  const dbPlain = new Uint8Array(readFileSync(join(tmp, 'KGMusicV3.db')));
  const parsed = await loadKggKeys(dbPlain);
  setKggKeys(parsed.keys);
  const junk = new Uint8Array(readFileSync(join(tmp, 'kgg_v5_junkhash.kgg')));
  const rj = decryptFile(junk, 'kgg_v5_junkhash.kgg');
  check(bytesEqual(rj.audio, expectedAudio), 'hash 带尾随 NUL 也能对上密钥 → 逐字节一致');
}
/* 10) 安卓酷狗的 mggkey_multi_process（MMKV 文件）也能读，并能解 .kgg */
const mmkvBytes = new Uint8Array(readFileSync(join(tmp, 'mggkey_multi_process')));
let dbPathFailed = false;
try {
  await loadKggKeys(mmkvBytes);
} catch {
  dbPathFailed = true;
}
check(dbPathFailed, 'mggkey 文件走 KGMusicV3.db 解析会失败（所以需要 MMKV 兜底）');
const mmkvParsed = parseMmkvKeys(mmkvBytes);
check(mmkvParsed.keys.size === 1, `mggkey（MMKV）解析出 1 条密钥（实际 ${mmkvParsed.keys.size}）`);
setKggKeys(mmkvParsed.keys);
const r12 = decryptFile(kgg, 'kgg_v5_test.kgg');
check(r12.audio.length === expectedAudio.length && bytesEqual(r12.audio, expectedAudio), '用 mggkey 里的 ekey 解 .kgg → 与官方 target 逐字节一致');
try {
  parseMmkvKeys(new Uint8Array(512).fill(7));
  check(false, '乱数据应当报错');
} catch (e) {
  check(e instanceof DecryptError && e.code === 'MMKV_NO_KEY', `乱数据 → DecryptError [${e.code}]`);
}

console.log(`\nKGG v5 测试：通过 ${pass}，失败 ${fail}`);
if (fail) process.exit(1);