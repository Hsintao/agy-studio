/**
 * Optional Managed `maga-fast-io` Plugin Service & Legacy `~/.gemini/AGENTS.md` Migrator.
 * - Keeps `~/.gemini/AGENTS.md` untouched on fresh installs (`maga-fast-io` is opt-in via `--with-rules` / `-WithRules`).
 * - Automatically and atomically migrates any pre-existing `<!-- BEGIN agy-fast-io-pruned -->` block
 *   from `~/.gemini/AGENTS.md` into `~/.gemini/config/plugins/maga-fast-io/rules/AGENTS.md`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { HOME, writeAtomicUtf8 } from '../../core/daemon/env.mjs';
import { isPluginInstalled, syncManagedPlugin } from './plugin-sync.mjs';

export const FAST_IO_PLUGIN_NAME = 'maga-fast-io';
export const FAST_IO_LEGACY_BEGIN = '<!-- BEGIN agy-fast-io-pruned -->';
export const FAST_IO_LEGACY_END = '<!-- END agy-fast-io-pruned -->';

const PLUGIN_FILES = ['plugin.json', 'rules/AGENTS.md'];
const REQUIRED_PLUGIN_FILES = ['plugin.json', 'rules/AGENTS.md'];

function stripMarkedBlock(content, beginMarker, endMarker) {
  const start = content.indexOf(beginMarker);
  if (start === -1) return content;
  const end = content.indexOf(endMarker, start);
  if (end === -1) return content;
  const before = content.slice(0, start).replace(/\s+$/, '');
  const after = content.slice(end + endMarker.length).replace(/^\s+/, '');
  if (before && after) return `${before}\n\n${after}`;
  return before || after;
}

export function isFastIoPluginInstalled(opts = {}) {
  return isPluginInstalled(FAST_IO_PLUGIN_NAME, REQUIRED_PLUGIN_FILES, opts);
}

export function hasLegacyFastIoAgentsMdRule(agentsMdPath = path.join(HOME, '.gemini', 'AGENTS.md')) {
  try {
    if (!fs.existsSync(agentsMdPath)) return false;
    return fs.readFileSync(agentsMdPath, 'utf8').includes(FAST_IO_LEGACY_BEGIN);
  } catch {
    return false;
  }
}

export function stripLegacyFastIoAgentsMdRule(agentsMdPath = path.join(HOME, '.gemini', 'AGENTS.md')) {
  if (!fs.existsSync(agentsMdPath)) {
    return { ok: true, removed: false, path: agentsMdPath };
  }
  const existing = fs.readFileSync(agentsMdPath, 'utf8');
  const start = existing.indexOf(FAST_IO_LEGACY_BEGIN);
  if (start === -1 || existing.indexOf(FAST_IO_LEGACY_END, start) === -1) {
    return { ok: true, removed: false, path: agentsMdPath };
  }
  const cleaned = stripMarkedBlock(existing, FAST_IO_LEGACY_BEGIN, FAST_IO_LEGACY_END).trim();
  writeAtomicUtf8(agentsMdPath, cleaned ? `${cleaned}\n` : '');
  return { ok: true, removed: true, path: agentsMdPath };
}

export function syncFastIoPlugin({ remove = false } = {}, opts = {}) {
  return syncManagedPlugin(
    {
      pluginName: FAST_IO_PLUGIN_NAME,
      pluginFiles: PLUGIN_FILES,
      requiredFiles: REQUIRED_PLUGIN_FILES,
      remove,
    },
    opts
  );
}

/**
 * Reconciles optional `maga-fast-io` plugin state without writing into `~/.gemini/AGENTS.md`.
 * - `mode: 'enable'`: installs/updates `maga-fast-io` plugin and atomically strips any legacy `~/.gemini/AGENTS.md` block.
 * - `mode: 'disable'`: removes `maga-fast-io` plugin and atomically strips any legacy `~/.gemini/AGENTS.md` block.
 * - `mode: 'auto'`: migrates legacy `~/.gemini/AGENTS.md` block if present, keeps plugin synced if already installed,
 *   or leaves opt-in disabled on fresh installs.
 */
export function reconcileFastIoRules({ mode = 'auto', agentsMdPath, pluginsDir, pluginSrcDir } = {}) {
  const targetAgentsMd = agentsMdPath || path.join(HOME, '.gemini', 'AGENTS.md');
  const pluginOpts = {};
  if (pluginsDir) pluginOpts.pluginsDir = pluginsDir;
  if (pluginSrcDir) pluginOpts.pluginSrcDir = pluginSrcDir;

  const hadLegacy = hasLegacyFastIoAgentsMdRule(targetAgentsMd);
  const alreadyInstalled = isFastIoPluginInstalled(pluginOpts);

  if (mode === 'disable') {
    const legacy = stripLegacyFastIoAgentsMdRule(targetAgentsMd);
    const plugin = syncFastIoPlugin({ remove: true }, pluginOpts);
    return {
      ok: Boolean(legacy.ok && plugin.ok),
      mode,
      installed: false,
      migratedFromLegacy: false,
      legacyRemoved: legacy.removed,
      removed: Boolean(legacy.removed || alreadyInstalled),
      plugin,
      legacy,
    };
  }

  if (mode === 'enable') {
    const legacy = stripLegacyFastIoAgentsMdRule(targetAgentsMd);
    const plugin = syncFastIoPlugin({ remove: false }, pluginOpts);
    return {
      ok: Boolean(legacy.ok && plugin.ok),
      mode,
      installed: Boolean(plugin.installed),
      migratedFromLegacy: legacy.removed,
      legacyRemoved: legacy.removed,
      plugin,
      legacy,
    };
  }

  // mode === 'auto'
  if (hadLegacy) {
    const legacy = stripLegacyFastIoAgentsMdRule(targetAgentsMd);
    const plugin = syncFastIoPlugin({ remove: false }, pluginOpts);
    return {
      ok: Boolean(legacy.ok && plugin.ok),
      mode,
      installed: Boolean(plugin.installed),
      migratedFromLegacy: legacy.removed,
      legacyRemoved: legacy.removed,
      plugin,
      legacy,
    };
  }

  if (alreadyInstalled) {
    const plugin = syncFastIoPlugin({ remove: false }, pluginOpts);
    return {
      ok: Boolean(plugin.ok),
      mode,
      installed: Boolean(plugin.installed),
      migratedFromLegacy: false,
      legacyRemoved: false,
      keptExisting: true,
      plugin,
    };
  }

  return {
    ok: true,
    mode,
    installed: false,
    skipped: true,
    reason: 'opt_in_default_off',
    migratedFromLegacy: false,
    legacyRemoved: false,
  };
}
