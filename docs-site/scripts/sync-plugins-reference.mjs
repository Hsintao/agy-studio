#!/usr/bin/env node
/**
 * Static source generator: reads `studio/install-manifest.mjs` and
 * `studio/plugin/maga-{*}/{plugin.json,hooks.json,skills/<name>/SKILL.md,agents/<name>.md}`
 * and updates `<!-- BEGIN GENERATED:PLUGINS --> ... <!-- END GENERATED:PLUGINS -->` markers
 * inside EN and ZH `reference/managed-plugins.md`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  MANAGED_PLUGINS_DEFAULT,
  MANAGED_PLUGINS_OPTIONAL,
} from '../../studio/install-manifest.mjs';

const __filename = fileURLToPath(import.meta.url);
const DOCS_SITE_DIR = path.resolve(path.dirname(__filename), '..');
const REPO_ROOT = path.resolve(DOCS_SITE_DIR, '..');
const PLUGINS_ROOT = path.join(REPO_ROOT, 'studio', 'plugin');

const BEGIN_MARK = '<!-- BEGIN GENERATED:PLUGINS -->';
const END_MARK = '<!-- END GENERATED:PLUGINS -->';

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function listDirNames(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function listAgentNames(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.md'))
    .map((d) => d.name.replace(/\.md$/, ''))
    .sort();
}

export function collectPluginsMetadata() {
  const ordered = [
    ...MANAGED_PLUGINS_DEFAULT.map((name) => ({ name, mode: 'default' })),
    ...MANAGED_PLUGINS_OPTIONAL.map((name) => ({ name, mode: 'optional' })),
  ];
  return ordered.map(({ name, mode }) => {
    const dir = path.join(PLUGINS_ROOT, name);
    const meta = readJsonSafe(path.join(dir, 'plugin.json')) || {};
    const hooksObj = readJsonSafe(path.join(dir, 'hooks.json'));
    const pluginHooks = hooksObj && typeof hooksObj[name] === 'object' ? hooksObj[name] : null;
    const hookEvents = pluginHooks ? Object.keys(pluginHooks) : [];
    const hookTools = new Set();
    if (pluginHooks) {
      for (const entries of Object.values(pluginHooks)) {
        if (!Array.isArray(entries)) continue;
        for (const e of entries) {
          if (e?.matcher) {
            for (const tok of String(e.matcher).split('|')) {
              const t = tok.trim();
              if (t) hookTools.add(t);
            }
          }
        }
      }
    }
    const skills = listDirNames(path.join(dir, 'skills'));
    const agents = listAgentNames(path.join(dir, 'agents'));
    return {
      name,
      mode,
      description: String(meta.description || '').trim(),
      hookEvents,
      hookTools: [...hookTools],
      skills,
      agents,
    };
  });
}

export function renderPluginsMarkdown(plugins, lang = 'en') {
  const isZh = lang === 'zh';
  const rows = plugins.map((p) => {
    const modeLabel =
      p.mode === 'default'
        ? isZh
          ? '默认安装'
          : 'Default'
        : isZh
          ? '可选（`--with-rules`）'
          : 'Optional (`--with-rules`)';
    const hooksLabel = p.hookEvents.length ? p.hookEvents.map((e) => `\`${e}\``).join(', ') : isZh ? '无 Hook' : 'None';
    const extras = [
      ...p.skills.map((s) => (isZh ? `技能 \`${s}\`` : `Skill \`${s}\``)),
      ...p.agents.map((a) => (isZh ? `子代理 \`${a}\`` : `Agent \`${a}\``)),
    ];
    const extraLabel = extras.length ? extras.join(', ') : isZh ? '无' : 'None';
    const desc = p.description.replace(/\|/g, '\\|');
    return `| \`${p.name}\` | ${modeLabel} | ${hooksLabel} | ${extraLabel} | ${desc} |`;
  });
  const header = isZh
    ? ['| 插件名 | 安装方式 | 挂载 Hook | 内置技能 / 子代理 | 职责说明 |', '| :--- | :--- | :--- | :--- | :--- |']
    : ['| Plugin | Install Tier | Lifecycle Hooks | Bundled Skills / Agents | Summary |', '| :--- | :--- | :--- | :--- | :--- |'];
  return [...header, ...rows].join('\n');
}

export function replaceGeneratedBlock(filePath, content) {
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

export function runSyncPluginsReference() {
  const plugins = collectPluginsMetadata();
  const targets = [
    { rel: path.join(DOCS_SITE_DIR, 'reference', 'managed-plugins.md'), lang: 'en' },
    { rel: path.join(DOCS_SITE_DIR, 'zh', 'reference', 'managed-plugins.md'), lang: 'zh' },
  ];
  let updated = 0;
  for (const t of targets) {
    if (replaceGeneratedBlock(t.rel, renderPluginsMarkdown(plugins, t.lang))) updated += 1;
  }
  return { count: plugins.length, updated };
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
  const res = runSyncPluginsReference();
  console.log(`[sync-plugins-reference] Parsed ${res.count} plugins (updated ${res.updated} docs)`);
}
