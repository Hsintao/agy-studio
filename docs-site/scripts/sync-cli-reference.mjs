#!/usr/bin/env node
/**
 * Static source generator: reads `package.json` npm scripts and top JSDoc headers of
 * AGY Studio CLI entrypoints and updates `<!-- BEGIN GENERATED:CLI --> ... <!-- END GENERATED:CLI -->`
 * inside EN and ZH `reference/cli-shortcuts-and-prefs.md`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const DOCS_SITE_DIR = path.resolve(path.dirname(__filename), '..');
const REPO_ROOT = path.resolve(DOCS_SITE_DIR, '..');

const BEGIN_MARK = '<!-- BEGIN GENERATED:CLI -->';
const END_MARK = '<!-- END GENERATED:CLI -->';

function extractCliDocLines(relPath) {
  const full = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(full)) return [];
  const head = fs.readFileSync(full, 'utf8').split(/\r?\n/).slice(0, 35).join('\n');
  const lines = [];
  for (const line of head.split('\n')) {
    const m = line.match(/^\s*\*\s+(node\s+\S+.*?)(?:\s{2,}|\s+-\s+)(.+)$/);
    if (m) {
      lines.push({ cmd: m[1].trim(), desc: m[2].trim() });
    }
  }
  return lines;
}

export function collectCliReference() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const scripts = Object.entries(pkg.scripts || {}).map(([name, cmd]) => ({ name, cmd: String(cmd) }));
  const studioCliCommands = extractCliDocLines('studio/cli.mjs');
  const standaloneEntries = [
    { file: 'studio/cli.mjs', en: 'Unified installer, deploy, doctor, learn & remote CLI', zh: '统一安装、热部署、体检、经验提炼与远程网关控制' },
    { file: 'studio/wt-cli.mjs', en: 'Repo-local worktree lifecycle (`wt:list`, `wt:new`, `wt:clean`)', zh: '仓内 Worktree 生命周期命令（列出、新建、清理）' },
    { file: 'studio/plugin/maga-git-workflow/bin/wt.mjs', en: 'Global worktree helper across any Antigravity Git repository', zh: '面向所有受管仓库的全局 Worktree 管理工具' },
    { file: 'studio/plugin/maga-git-workflow/bin/gov.mjs', en: 'Adaptive governance CLI (`probe`, `replay`, `apply`, `rollback`, `persona`)', zh: '项目规则治理工具（探测、历史试跑、应用、回滚与画像）' },
    { file: 'studio/remote-cli.mjs', en: 'Loopback remote gateway lifecycle & device pairing', zh: '回环远程控制网关启停、配对与设备撤销' },
    { file: 'scripts/build-android-apk.mjs', en: 'Build & locally sign `AGY-Studio-Remote.apk` (JDK 17 + Android SDK)', zh: '本地编译并签名 Android 原生客户端 APK' },
    { file: 'cli/statusline.mjs', en: 'Zero-dependency terminal status line for Antigravity CLI (`agy`)', zh: '面向 `agy` 终端的无依赖单行状态栏' },
  ].filter((item) => fs.existsSync(path.join(REPO_ROOT, item.file)));
  return { scripts, studioCliCommands, standaloneEntries };
}

export function renderCliMarkdown(data, lang = 'en') {
  const isZh = lang === 'zh';
  const lines = [];
  lines.push(isZh ? '### `studio/cli.mjs` 子命令' : '### `studio/cli.mjs` Subcommands');
  lines.push('');
  lines.push(isZh ? '| 命令 | 用途 |' : '| Command | Purpose |');
  lines.push('| :--- | :--- |');
  for (const row of data.studioCliCommands) {
    lines.push(`| \`${row.cmd}\` | ${row.desc.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  lines.push(isZh ? '### 独立命令行工具' : '### Standalone CLI Entrypoints');
  lines.push('');
  lines.push(isZh ? '| 脚本路径 | 说明 |' : '| Entrypoint | Scope |');
  lines.push('| :--- | :--- |');
  for (const entry of data.standaloneEntries) {
    lines.push(`| \`${entry.file}\` | ${isZh ? entry.zh : entry.en} |`);
  }
  lines.push('');
  lines.push(isZh ? '### `package.json` 常用脚本' : '### `package.json` npm Scripts');
  lines.push('');
  lines.push(isZh ? '| npm 脚本 | 执行内容 |' : '| npm Script | Underlying Command |');
  lines.push('| :--- | :--- |');
  for (const sc of data.scripts) {
    lines.push(`| \`npm run ${sc.name}\` | \`${sc.cmd.replace(/`/g, '\\`').replace(/\|/g, '\\|')}\` |`);
  }
  return lines.join('\n');
}

function replaceGeneratedBlock(filePath, content) {
  if (!fs.existsSync(filePath)) return false;
  const raw = fs.readFileSync(filePath, 'utf8');
  const startIdx = raw.indexOf(BEGIN_MARK);
  const endIdx = raw.indexOf(END_MARK);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return false;
  const next = `${raw.slice(0, startIdx + BEGIN_MARK.length)}\n${content.trim()}\n${raw.slice(endIdx)}`;
  if (next === raw) return false;
  fs.writeFileSync(filePath, next, 'utf8');
  return true;
}

export function runSyncCliReference() {
  const data = collectCliReference();
  const targets = [
    { rel: path.join(DOCS_SITE_DIR, 'reference', 'cli-shortcuts-and-prefs.md'), lang: 'en' },
    { rel: path.join(DOCS_SITE_DIR, 'zh', 'reference', 'cli-shortcuts-and-prefs.md'), lang: 'zh' },
  ];
  let updated = 0;
  for (const t of targets) {
    if (replaceGeneratedBlock(t.rel, renderCliMarkdown(data, t.lang))) updated += 1;
  }
  return { scripts: data.scripts.length, updated };
}

function isDirectExec() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync.native(fileURLToPath(import.meta.url)).toLowerCase() ===
      fs.realpathSync.native(path.resolve(process.argv[1])).toLowerCase()
    );
  } catch {
    return false;
  }
}

if (isDirectExec()) {
  const res = runSyncCliReference();
  console.log(`[sync-cli-reference] Parsed ${res.scripts} npm scripts (updated ${res.updated} docs)`);
}
