#!/usr/bin/env node
/**
 * Sync verified visual assets from `../docs/images/` into `docs-site/public/images/`
 * prior to VitePress dev/build so the Git repository never duplicates ~18 MB of images.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_SITE_DIR = path.resolve(SCRIPT_DIR, '..');
const SRC_DIR = path.resolve(DOCS_SITE_DIR, '..', 'docs', 'images');
const DEST_DIR = path.join(DOCS_SITE_DIR, 'public', 'images');

function copyRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

if (!fs.existsSync(SRC_DIR)) {
  console.error(`[sync-images] Missing source directory: ${SRC_DIR}`);
  process.exit(1);
}

fs.rmSync(DEST_DIR, { recursive: true, force: true });
copyRecursive(SRC_DIR, DEST_DIR);

let count = 0;
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.isFile()) count += 1;
  }
};
walk(DEST_DIR);
console.log(`[sync-images] Synced ${count} assets -> ${path.relative(DOCS_SITE_DIR, DEST_DIR)}`);
