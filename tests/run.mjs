// 解密核心的 Node 自测：python 生成合成样本 → JS 解密 → 逐字节比对
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptFile, DecryptError } from '../src/decrypt/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = join(here, 'tmp');

rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

execFileSync('python', [join(here, 'make_fixtures.py'), tmp], { stdio: 'inherit' });

const manifest = JSON.parse(readFileSync(join(tmp, 'manifest.json'), 'utf8'));
let failed = 0;

function eq(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

for (const item of manifest) {
  const buf = new Uint8Array(readFileSync(join(tmp, item.file)));
  try {
    const res = decryptFile(buf, item.file);
    if (item.errorCode) {
      console.log(`✗ ${item.file}: 预期报错 ${item.errorCode}，实际却解密成功`);
      failed++;
      continue;
    }
    const expect = new Uint8Array(readFileSync(join(tmp, item.expected)));
    let ok = eq(res.audio, expect) && res.ext === item.ext && res.type === item.type;
    if (item.title && res.meta.title !== item.title) ok = false;
    if (item.artist && res.meta.artist !== item.artist) ok = false;
    if (item.album && res.meta.album !== item.album) ok = false;
    if (item.cover) {
      const c = new Uint8Array(readFileSync(join(tmp, item.cover)));
      if (!res.cover || !eq(res.cover, c)) ok = false;
    }
    console.log(`${ok ? '✓' : '✗'} ${item.file} → ${res.type} → ${res.ext}` +
      (res.meta.title ? `  《${res.meta.title}》- ${res.meta.artist}${res.cover ? ' +封面' : ''}` : ''));
    if (!ok) failed++;
  } catch (e) {
    if (item.errorCode && e instanceof DecryptError && e.code === item.errorCode) {
      console.log(`✓ ${item.file} → 正确报错 [${e.code}] ${e.message.slice(0, 30)}…`);
    } else {
      console.log(`✗ ${item.file}: 意外错误 ${e.message}`);
      failed++;
    }
  }
}

// .kge（酷狗概念版 / 试听缓存，KGM v3）→ 免密钥，按 kgm 解
{
  const buf = new Uint8Array(readFileSync(join(tmp, 'c_flac.kgm')));
  const r = decryptFile(buf, 'c_flac.kge');
  const expect = new Uint8Array(readFileSync(join(tmp, 'c_flac.expected.bin')));
  const ok = r.type === 'kgm' && r.ext === 'flac' && eq(r.audio, expect);
  console.log(`${ok ? '✓' : '✗'} c_flac.kge（酷狗概念版缓存）→ ${r.type} → ${r.ext}，免密钥`);
  if (!ok) failed++;
}

if (failed) {
  console.error(`\n${failed} 项失败`);
  process.exit(1);
} else {
  console.log(`\n全部 ${manifest.length} 项通过 ✓`);
}