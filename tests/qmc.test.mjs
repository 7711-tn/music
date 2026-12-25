// QQ 音乐 QMC 测试：完全使用 unlock-music CLI 的官方测试向量（tests/qmc/，MIT）
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptFile, DecryptError } from '../src/decrypt/index.js';
import { deriveKey } from '../src/decrypt/qmc.js';
import { sniffEncryptedType } from '../src/decrypt/detect.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'qmc');
const rd = (n) => new Uint8Array(readFileSync(join(dir, n)));
const rdSuffix = (n) => (existsSync(join(dir, n)) ? rd(n) : new Uint8Array(0));

let pass = 0;
let fail = 0;
function check(cond, msg) {
  if (cond) { pass++; console.log('✓', msg); }
  else { fail++; console.log('✗', msg); }
}
function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/* 1) 密钥派生（deriveKey） */
for (const [name, expectLen] of [
  ['mflac_map', 256],
  ['mgg_map', 256],
  ['mflac_rc4', 512],
  ['mflac0_rc4', 512],
]) {
  const raw = rd(`${name}_key_raw.bin`);
  const want = rd(`${name}_key.bin`);
  const got = deriveKey(raw);
  check(got.length === expectLen && bytesEqual(got, want), `deriveKey ${name} → ${expectLen} 字节，与官方一致`);
}

/* 2) 整文件解密（raw + suffix → target） */
const cases = [
  ['mflac0_rc4', 'mflac0', 'flac'],
  ['mflac_rc4', 'mflac', 'flac'],
  ['mflac_map', 'mflac', 'flac'],
  ['mgg_map', 'mgg', 'ogg'],
  ['qmc0_static', 'qmc0', 'mp3'],
];
const results = {};
for (const [name, ext, wantAudioExt] of cases) {
  const raw = rd(`${name}_raw.bin`);
  const suffix = rdSuffix(`${name}_suffix.bin`);
  const target = rd(`${name}_target.bin`);
  const all = new Uint8Array(raw.length + suffix.length);
  all.set(raw, 0);
  all.set(suffix, raw.length);

  const r = decryptFile(all, `测试.${ext}`);
  results[name] = r;
  check(r.type === 'qmc', `${name}: 识别为 QMC`);
  check(bytesEqual(r.audio, target), `${name}: 解密结果与官方 target 逐字节一致（${target.length} 字节）`);
  check(r.ext === wantAudioExt, `${name}: 音频格式为 ${wantAudioExt}（实际 ${r.ext}）`);
}

/* 3) 标签读取（ID3 / Vorbis Comment） */
{
  const t1 = results.qmc0_static;
  check(t1.meta.title === '小小' && t1.meta.artist === '容祖儿', `qmc0 ID3 标签：${t1.meta.title} / ${t1.meta.artist}`);
  const t2 = results.mflac_map;
  check(t2.meta.title === '岁月如歌' && t2.meta.artist === '陈奕迅' && t2.meta.album === 'Live For Today', `mflac FLAC 标签：${t2.meta.title} / ${t2.meta.artist} / ${t2.meta.album}`);
  const t3 = results.mgg_map;
  check(t3.meta.title === '遇见' && t3.meta.artist === '孙燕姿' && t3.meta.album === 'SHER 2009遇见...我要快乐', `mgg OGG 标签：${t3.meta.title} / ${t3.meta.artist} / ${t3.meta.album}`);
}

/* 4) 扩展名识别 */
for (const n of ['a.qmc0', 'a.qmcflac', 'a.mflac', 'a.mflac0', 'a.mgg', 'a.tkm', 'a.bkcflac']) {
  check(sniffEncryptedType(new Uint8Array(0), n) === 'qmc', `扩展名识别 ${n} → qmc`);
}

/* 5) 错误处理 */
{
  let ok = false;
  try {
    decryptFile(new Uint8Array(4096).fill(7), 'random.qmc0');
  } catch (e) {
    ok = e instanceof DecryptError;
    if (ok) console.log('  ->', e.message);
  }
  check(ok, '随机数据 .qmc0 抛出 DecryptError（不崩溃）');
}

console.log(`\nQMC 测试：通过 ${pass}，失败 ${fail}`);
if (fail > 0) process.exit(1);