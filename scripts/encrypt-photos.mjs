// 把 private-photos/ 里的照片压缩 + 用密码加密，输出到 public/photos-enc/
// 用法：node scripts/encrypt-photos.mjs <密码>   （deploy.sh 会自动调用）
// 加密方式：PBKDF2-SHA256 (25万次) 派生密钥 + AES-256-GCM，和浏览器 WebCrypto 完全兼容。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(root, 'private-photos');
const OUT = path.join(root, 'public', 'photos-enc');
const ITER = 250000;
const MAX_PX = 1000;

const password = process.argv[2];
if (!password) { console.error('缺少密码'); process.exit(1); }

const exts = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.webp', '.tif', '.tiff']);
const files = fs.readdirSync(SRC)
  .filter(f => exts.has(path.extname(f).toLowerCase()) && !f.startsWith('.'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
if (files.length === 0) { console.error('private-photos/ 里没有照片'); process.exit(1); }

const { subtle } = globalThis.crypto;
const enc = new TextEncoder();
const salt = crypto.getRandomValues(new Uint8Array(16));
const baseKey = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
const key = await subtle.deriveKey(
  { name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' },
  baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']
);
const seal = async (bytes) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return out;
};
const b64 = (u8) => Buffer.from(u8).toString('base64');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-photos-'));

let total = 0;
for (let i = 0; i < files.length; i++) {
  const src = path.join(SRC, files[i]);
  const small = path.join(tmp, `${i}.jpg`);
  // macOS 自带 sips：最长边缩到 1000px，转 JPEG（HEIC 也能转），不动原图
  execFileSync('sips', ['-Z', String(MAX_PX), '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', src, '--out', small], { stdio: 'ignore' });
  const sealed = await seal(fs.readFileSync(small));
  fs.writeFileSync(path.join(OUT, `${i}.bin`), sealed);
  total += sealed.length;
}
fs.rmSync(tmp, { recursive: true, force: true });

const manifest = {
  v: 1,
  build: Date.now().toString(36),
  count: files.length,
  iter: ITER,
  salt: b64(salt),
  check: b64(await seal(enc.encode('merry-christmas'))), // 用来判断密码对不对
};
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest));
console.log(`🔒 已加密 ${files.length} 张照片（共 ${(total / 1024 / 1024).toFixed(1)} MB）→ public/photos-enc/`);
