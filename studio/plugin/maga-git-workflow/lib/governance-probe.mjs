/**
 * Universal Project Neighborhood Probe, User Governance Persona & 2D Policy Composition Engine.
 * Self-contained inside `studio/plugin/maga-git-workflow/lib/` (Node built-ins + sibling libs only).
 * Pure-FS / zero-subprocess design safe for both interactive CLI and daemon RPCs across macOS & Windows.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CASE_INSENSITIVE_FS,
  getRealPathPreserveCase,
  normalizePolicyKey,
  withFileLock,
  writeAtomicUtf8,
} from './worktree-core.mjs';
import {
  VALID_PROJECT_ARCHETYPES,
  findGitRootsNoSpawn,
  findMatchingProjectEntry,
  inferRepoProfileFromMode,
  isValidProjectArchetype,
  sanitizeExcludeList,
} from './repo-profile.mjs';

export const VALID_GIT_EXPERIENCES = Object.freeze(['lightweight', 'standard', 'advanced']);
export const VALID_AUTONOMY_POSTURES = Object.freeze(['high-autonomy', 'balanced', 'cautious']);
export const VALID_REVIEW_PREFS = Object.freeze(['off', 'semi', 'auto']);

const GIT_EXPERIENCE_SET = new Set(VALID_GIT_EXPERIENCES);
const AUTONOMY_POSTURE_SET = new Set(VALID_AUTONOMY_POSTURES);
const REVIEW_PREF_SET = new Set(VALID_REVIEW_PREFS);
const MODE_RANK = Object.freeze({ observe: 0, 'protect-main': 1, 'worktree-only': 2 });

function resolveStateDir(explicit = '') {
  return path.resolve(
    explicit || process.env.ANTI_CLAUDE_STATE_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
  );
}

export function getUserPersonaPath({ stateDir = '' } = {}) {
  return path.join(resolveStateDir(stateDir), 'user-governance-profile.json');
}

export function defaultReviewPrefForAutonomy(autonomyPosture) {
  if (autonomyPosture === 'high-autonomy') return 'off';
  if (autonomyPosture === 'cautious') return 'auto';
  return 'semi';
}

function readJsonSafe(filePath, fallback = null, readFileSyncFn = fs.readFileSync, existsSyncFn = fs.existsSync) {
  try {
    if (!filePath || !existsSyncFn(filePath)) return fallback;
    return JSON.parse(readFileSyncFn(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readUserGovernancePersona({ stateDir = '' } = {}) {
  const personaFile = getUserPersonaPath({ stateDir });
  const raw = readJsonSafe(personaFile, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { exists: false, path: personaFile, profile: null };
  }
  const gitExperience = GIT_EXPERIENCE_SET.has(String(raw.gitExperience || '').trim())
    ? String(raw.gitExperience).trim()
    : 'standard';
  const autonomyPosture = AUTONOMY_POSTURE_SET.has(String(raw.autonomyPosture || '').trim())
    ? String(raw.autonomyPosture).trim()
    : 'balanced';
  const reviewGatePref = REVIEW_PREF_SET.has(String(raw.reviewGatePref || '').trim())
    ? String(raw.reviewGatePref).trim()
    : defaultReviewPrefForAutonomy(autonomyPosture);
  const rawSources = raw.fieldSources && typeof raw.fieldSources === 'object' ? raw.fieldSources : {};
  const fieldSources = {
    gitExperience: rawSources.gitExperience === 'inferred' ? 'inferred' : 'answered',
    autonomyPosture: rawSources.autonomyPosture === 'inferred' ? 'inferred' : 'answered',
    reviewGatePref: rawSources.reviewGatePref === 'inferred' ? 'inferred' : 'answered',
  };
  return {
    exists: true,
    path: personaFile,
    profile: {
      schema: 1,
      gitExperience,
      autonomyPosture,
      reviewGatePref,
      fieldSources,
      updatedAt: Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : Date.now(),
    },
  };
}

export function inferPassiveUserPrior(opts = {}) {
  const homeDir = opts.homeDir || os.homedir();
  const stateDir = resolveStateDir(opts.stateDir || '');
  const existsSyncFn = opts.existsSync || fs.existsSync;
  const readFileSyncFn = opts.readFileSync || fs.readFileSync;
  const readdirSyncFn = opts.readdirSync || fs.readdirSync;

  const policy =
    opts.policy && typeof opts.policy === 'object'
      ? opts.policy
      : readJsonSafe(path.join(stateDir, 'git-workflow-policy.json'), { projects: {} }, readFileSyncFn, existsSyncFn);
  const projects = policy?.projects && typeof policy.projects === 'object' ? Object.values(policy.projects) : [];

  let wtOnlyCount = 0;
  let protectMainCount = 0;
  let observeCount = 0;
  for (const entry of projects) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.mode === 'worktree-only') wtOnlyCount += 1;
    else if (entry.mode === 'protect-main') protectMainCount += 1;
    else if (entry.mode === 'observe') observeCount += 1;
  }

  let convWorktreeCount = 0;
  const convWtDir = path.join(stateDir, 'conv-worktrees');
  try {
    if (existsSyncFn(convWtDir)) {
      convWorktreeCount = readdirSyncFn(convWtDir).filter((n) => n.endsWith('.json')).length;
    }
  } catch {}

  let recentFatigueCount = 0;
  const fatigueDoc = readJsonSafe(
    path.join(stateDir, 'guard-fatigue-events.json'),
    null,
    readFileSyncFn,
    existsSyncFn
  );
  const events = Array.isArray(fatigueDoc?.events) ? fatigueDoc.events : Array.isArray(fatigueDoc) ? fatigueDoc : [];
  if (events.length > 0) {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    recentFatigueCount = events.filter((ev) => Number(ev?.ts || 0) >= cutoff).length;
  }

  const evidence = [];
  let gitExperience = 'lightweight';
  let confidence = 'low';

  if (wtOnlyCount >= 1 || convWorktreeCount >= 3) {
    gitExperience = 'advanced';
    confidence = 'medium';
    evidence.push(
      wtOnlyCount >= 1
        ? `${wtOnlyCount} registered worktree-only repo(s)`
        : `${convWorktreeCount} active worktree-bound session(s)`
    );
  } else if (protectMainCount >= 1) {
    gitExperience = 'standard';
    confidence = 'medium';
    evidence.push(`${protectMainCount} registered protect-main repo(s)`);
  } else if (observeCount >= 1) {
    gitExperience = 'standard';
    confidence = 'low';
    evidence.push(`${observeCount} existing registered project(s)`);
  } else if (existsSyncFn(path.join(homeDir, '.gitconfig'))) {
    gitExperience = 'standard';
    confidence = 'low';
    evidence.push('Global .gitconfig present');
  } else {
    evidence.push('No prior project registry signals yet');
  }

  let autonomyPosture = 'balanced';
  let reviewGatePref = 'semi';
  if (recentFatigueCount >= 5) {
    autonomyPosture = 'high-autonomy';
    reviewGatePref = 'off';
    evidence.push(`${recentFatigueCount} recent force_ask events in 7d suggest lower interruption`);
  }

  return {
    gitExperience,
    autonomyPosture,
    reviewGatePref,
    confidence,
    evidence,
  };
}

export function writeUserGovernancePersona(patch = {}, { stateDir = '', lockMaxWaitMs = 400 } = {}) {
  const effectiveStateDir = resolveStateDir(stateDir);
  const personaFile = getUserPersonaPath({ stateDir: effectiveStateDir });
  fs.mkdirSync(effectiveStateDir, { recursive: true });

  if (patch && patch.reset === true) {
    const lockRes = withFileLock(
      personaFile,
      () => {
        try {
          fs.rmSync(personaFile, { force: true });
        } catch {}
        return { reset: true };
      },
      { maxWaitMs: lockMaxWaitMs, staleMs: 5000, busyError: 'persona_locked' }
    );
    if (!lockRes?.ok) return { ok: false, error: lockRes?.error || 'persona_locked', path: personaFile };
    return { ok: true, reset: true, path: personaFile, profile: null };
  }

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'invalid_persona_patch' };
  }
  if (patch.gitExperience !== undefined && !GIT_EXPERIENCE_SET.has(String(patch.gitExperience).trim())) {
    return { ok: false, error: 'invalid_git_experience' };
  }
  if (patch.autonomyPosture !== undefined && !AUTONOMY_POSTURE_SET.has(String(patch.autonomyPosture).trim())) {
    return { ok: false, error: 'invalid_autonomy_posture' };
  }
  if (patch.reviewGatePref !== undefined && !REVIEW_PREF_SET.has(String(patch.reviewGatePref).trim())) {
    return { ok: false, error: 'invalid_review_gate_pref' };
  }

  const lockRes = withFileLock(
    personaFile,
    () => {
      const existing = readUserGovernancePersona({ stateDir: effectiveStateDir }).profile;
      const defaultSrc = patch.source === 'inferred' ? 'inferred' : 'answered';
      const nextGit =
        patch.gitExperience !== undefined
          ? String(patch.gitExperience).trim()
          : existing?.gitExperience || 'standard';
      const nextAutonomy =
        patch.autonomyPosture !== undefined
          ? String(patch.autonomyPosture).trim()
          : existing?.autonomyPosture || 'balanced';
      const nextReview =
        patch.reviewGatePref !== undefined
          ? String(patch.reviewGatePref).trim()
          : patch.autonomyPosture !== undefined
            ? defaultReviewPrefForAutonomy(nextAutonomy)
            : existing?.reviewGatePref || defaultReviewPrefForAutonomy(nextAutonomy);

      const prevSources = existing?.fieldSources || {};
      const patchSources = patch.fieldSources && typeof patch.fieldSources === 'object' ? patch.fieldSources : {};
      const pickSource = (field, wasSet) => {
        if (patchSources[field] === 'inferred' || patchSources[field] === 'answered') {
          return patchSources[field];
        }
        return wasSet ? defaultSrc : prevSources[field] || defaultSrc;
      };

      const nextDoc = {
        schema: 1,
        gitExperience: nextGit,
        autonomyPosture: nextAutonomy,
        reviewGatePref: nextReview,
        fieldSources: {
          gitExperience: pickSource('gitExperience', patch.gitExperience !== undefined),
          autonomyPosture: pickSource('autonomyPosture', patch.autonomyPosture !== undefined),
          reviewGatePref: pickSource(
            'reviewGatePref',
            patch.reviewGatePref !== undefined || patch.autonomyPosture !== undefined
          ),
        },
        updatedAt: Date.now(),
      };
      writeAtomicUtf8(personaFile, `${JSON.stringify(nextDoc, null, 2)}\n`);
      return nextDoc;
    },
    { maxWaitMs: lockMaxWaitMs, staleMs: 5000, busyError: 'persona_locked' }
  );

  if (!lockRes?.ok) {
    return { ok: false, error: lockRes?.error || 'persona_locked', path: personaFile };
  }
  return { ok: true, path: personaFile, profile: lockRes.value };
}

function resolveBestEffortPath(rawPath) {
  const abs = path.resolve(String(rawPath || process.cwd()));
  if (fs.existsSync(abs)) return getRealPathPreserveCase(abs);
  const parts = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  const realBase = fs.existsSync(cur) ? getRealPathPreserveCase(cur) : cur;
  return parts.length > 0 ? path.join(realBase, ...parts) : realBase;
}

function resolveEntryDisplayRoot(key, entry) {
  if (entry && typeof entry.displayRoot === 'string' && entry.displayRoot.trim()) {
    return resolveBestEffortPath(entry.displayRoot.trim());
  }
  const cleanKey = String(key || '').replace(/\\/g, '/');
  return cleanKey.endsWith('/.git') ? cleanKey.slice(0, -'/.git'.length) : cleanKey;
}

function readTextHeadSafe(filePath, maxBytes = 16_384) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return '';
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(filePath, 'r');
    try {
      const read = fs.readSync(fd, buf, 0, len, 0);
      return buf.subarray(0, read).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function collectTopDirManifest(rootDir) {
  const files = new Set();
  const dirs = new Set();
  const fileNamesLower = new Map();
  let totalEntries = 0;
  try {
    const entries = fs.readdirSync(rootDir, { withFileTypes: true });
    for (const ent of entries) {
      totalEntries += 1;
      if (totalEntries > 250) break;
      if (ent.name === 'node_modules' || ent.name === '.git' && !ent.isDirectory()) continue;
      if (ent.isDirectory()) {
        dirs.add(ent.name);
      } else if (ent.isFile()) {
        files.add(ent.name);
        fileNamesLower.set(ent.name.toLowerCase(), ent.name);
      }
    }
  } catch {}
  return { files, dirs, fileNamesLower, totalEntries };
}

function detectSshHostAliases(sshConfigPath) {
  if (!sshConfigPath) return [];
  const raw = readTextHeadSafe(sshConfigPath, 32_768);
  if (!raw) return [];
  const aliases = [];
  const seen = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line.replace(/#.*$/, '').trim();
    if (!cleaned) continue;
    const m = cleaned.match(/^Host\s+(.+)$/i);
    if (!m) continue;
    for (const tok of m[1].trim().split(/\s+/)) {
      if (!tok || /[*?!]/.test(tok) || !/^[A-Za-z0-9._-]+$/.test(tok)) continue;
      const lower = tok.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        aliases.push(tok);
        if (aliases.length >= 16) return aliases;
      }
    }
  }
  return aliases;
}

function detectLaunchAgentHit(launchAgentsDir, rootNormKey) {
  if (!launchAgentsDir || !rootNormKey || !fs.existsSync(launchAgentsDir)) return '';
  try {
    const plists = fs.readdirSync(launchAgentsDir).filter((n) => n.endsWith('.plist')).slice(0, 60);
    for (const name of plists) {
      const full = path.join(launchAgentsDir, name);
      const body = readTextHeadSafe(full, 32_768);
      if (!body) continue;
      const normBody = CASE_INSENSITIVE_FS ? body.replace(/\\/g, '/').toLowerCase() : body.replace(/\\/g, '/');
      if (normBody.includes(rootNormKey)) {
        return name;
      }
    }
  } catch {}
  return '';
}

function detectSystemdHit(rootDir, rootNormKey) {
  const candidates = [path.join(rootDir, 'deploy'), path.join(rootDir, 'systemd'), rootDir];
  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir).slice(0, 40)) {
        if (!name.endsWith('.service')) continue;
        const body = readTextHeadSafe(path.join(dir, name), 8192);
        const normBody = CASE_INSENSITIVE_FS ? body.replace(/\\/g, '/').toLowerCase() : body.replace(/\\/g, '/');
        if (!rootNormKey || normBody.includes(rootNormKey) || normBody.includes('workingdirectory=')) {
          return name;
        }
      }
    } catch {}
  }
  return '';
}

function parseIntentSignals(intentRaw) {
  const intent = String(intentRaw || '').trim();
  const scores = { app: 0, infra: 0, exploration: 0, prototype: 0, docs: 0 };
  const traits = { liveCheckout: false, shared: false, remoteBlast: false };
  const reasons = [];
  if (!intent) return { scores, traits, reasons, hasExplicitArchetype: false };

  const low = intent.toLowerCase();
  if (/(?:\bapp\b|\bweb\b|\bapi\b|\bsdk\b|\bcli\b|\bfrontend\b|\bbackend\b|\bfullstack\b|\bnext\.?js\b|\breact\b|应用|网站|全栈|后端|前端|插件|客户端|系统|工具库)/i.test(intent)) {
    scores.app += 4;
    reasons.push('Intent describes software/app engineering');
  }
  if (/(?:\binfra\b|\bops\b|\bk8s\b|\bkubernetes\b|\bterraform\b|\bansible\b|\bdocker\b|\bhelm\b|\bdeploy\b|\bcluster\b|\bops\b|运维|集群|部署|生产环境|基础设施|服务器)/i.test(low)) {
    scores.infra += 4;
    traits.remoteBlast = true;
    reasons.push('Intent describes infra/ops or deployment');
  }
  if (/(?:\btrain(?:ing)?\b|\bbenchmark\b|\beval(?:uation)?\b|\bresearch\b|\bml\b|\bexperiment\b|\bpytorch\b|\bjupyter\b|科研|实验|训练|模型评测|算法探索|消融)/i.test(low)) {
    scores.exploration += 4;
    reasons.push('Intent describes iterative experiments/research');
  }
  if (/(?:\bproto(?:type)?\b|\bdemo\b|\bscratch\b|\bplayground\b|\bpoc\b|原型|试水|小工具|一次性|随手写)/i.test(low)) {
    scores.prototype += 4;
    reasons.push('Intent indicates lightweight prototype/demo');
  }
  if (/(?:\bdocs?\b|\bblog\b|\bobsidian\b|\blatex\b|\bmarkdown\b|\bwiki\b|\bbook\b|文档|博客|论文|写作|知识库|笔记|书稿)/i.test(low)) {
    scores.docs += 4;
    reasons.push('Intent focuses on docs/writing/knowledge base');
  }
  if (/(?:\bteam\b|\bcollab(?:orate|oration)?\b|\borg\b|\bpr\b|团队|多人|协作|开源维护|拉人)/i.test(low)) {
    traits.shared = true;
    reasons.push('Intent mentions multi-person collaboration');
  }
  if (/(?:\bdaemon\b|\bservice\b|\bbackground\b|\blaunchd\b|\bsystemd\b|\bprod(?:uction)?\b|常驻|守护|后台服务|线上服务)/i.test(low)) {
    traits.liveCheckout = true;
    reasons.push('Intent mentions live/resident daemon in checkout');
  }
  if (/(?:\bssh\b|\bremote\b|\bsbatch\b|\bslurm\b|\bcluster\b|\bprod(?:uction)?\b|远端|集群|生产|远程主机)/i.test(low)) {
    traits.remoteBlast = true;
  }

  const maxScore = Math.max(...Object.values(scores));
  return { scores, traits, reasons, hasExplicitArchetype: maxScore > 0 };
}

export function probeProjectNeighborhood(targetDir, opts = {}) {
  const homeDir = opts.homeDir || os.homedir();
  const stateDir = resolveStateDir(opts.stateDir || '');
  const platform = opts.platform || process.platform;
  const resolvedTarget = resolveBestEffortPath(targetDir || process.cwd());
  const exists = fs.existsSync(resolvedTarget);
  const gitRoots = exists ? findGitRootsNoSpawn(resolvedTarget) : null;
  const probeRoot = gitRoots?.mainRoot || resolvedTarget;
  const probeRootKey = normalizePolicyKey(probeRoot);

  const policy =
    opts.policy && typeof opts.policy === 'object'
      ? opts.policy
      : readJsonSafe(path.join(stateDir, 'git-workflow-policy.json'), { defaultMode: 'observe', projects: {} });
  const projects = policy?.projects && typeof policy.projects === 'object' ? policy.projects : {};

  const existingMatch = gitRoots
    ? findMatchingProjectEntry(projects, { commonDirKey: gitRoots.commonDirKey, mainRoot: gitRoots.mainRoot })
    : findMatchingProjectEntry(projects, { mainRoot: probeRoot });

  // Neighborhood: scan registered sibling repos under the same parent directory
  const parentKey = normalizePolicyKey(path.dirname(probeRoot));
  let matchedSibling = null;
  for (const [k, entry] of Object.entries(projects)) {
    if (!entry || typeof entry !== 'object') continue;
    const siblingRoot = resolveEntryDisplayRoot(k, entry);
    const siblingKey = normalizePolicyKey(siblingRoot);
    if (!siblingKey || siblingKey === probeRootKey) continue;
    if (normalizePolicyKey(path.dirname(siblingRoot)) === parentKey) {
      if (!matchedSibling || Number(entry.updatedAt || 0) > matchedSibling.updatedAt) {
        const siblingArchetype = isValidProjectArchetype(entry.archetype)
          ? entry.archetype
          : entry.profile === 'research-cluster'
            ? 'exploration'
            : entry.profile === 'app-repo' || entry.mode === 'protect-main'
              ? 'app'
              : entry.mode === 'worktree-only'
                ? 'app'
                : '';
        matchedSibling = {
          name: path.basename(siblingRoot) || siblingKey,
          mode: entry.mode || 'observe',
          profile: entry.profile || '',
          archetype: siblingArchetype,
          localOnlyPaths: Array.isArray(entry.localOnlyPaths) ? entry.localOnlyPaths.slice(0, 12) : [],
          updatedAt: Number(entry.updatedAt || 0),
        };
      }
    }
  }

  const manifest = exists ? collectTopDirManifest(probeRoot) : { files: new Set(), dirs: new Set(), fileNamesLower: new Map(), totalEntries: 0 };
  const isEmptyDir = !exists || manifest.totalEntries === 0 || (manifest.totalEntries === 1 && manifest.dirs.has('.git'));

  const scores = { app: 0, infra: 0, exploration: 0, prototype: 0, docs: 0 };
  const traits = { liveCheckout: false, shared: false, remoteBlast: false };
  const signalList = [];
  const verifyCommands = [];
  const suggestedLocksHint = [];

  const intentInfo = parseIntentSignals(opts.intent || '');
  for (const arch of VALID_PROJECT_ARCHETYPES) {
    scores[arch] += intentInfo.scores[arch];
  }
  if (intentInfo.traits.liveCheckout) traits.liveCheckout = true;
  if (intentInfo.traits.shared) traits.shared = true;
  if (intentInfo.traits.remoteBlast) traits.remoteBlast = true;
  signalList.push(...intentInfo.reasons);

  if (exists) {
    // 1. Package & language manifests (app vs exploration)
    const pkgText = manifest.files.has('package.json') ? readTextHeadSafe(path.join(probeRoot, 'package.json')) : '';
    if (pkgText) {
      scores.app += 3;
      signalList.push('package.json detected');
      try {
        const pkg = JSON.parse(pkgText);
        const testScript = String(pkg?.scripts?.test || '').trim();
        if (testScript && !/no test specified/i.test(testScript)) {
          verifyCommands.push('npm test');
        }
        if (pkg?.scripts?.build) {
          verifyCommands.push('npm run build');
        }
      } catch {}
    }

    const pyProject = manifest.files.has('pyproject.toml') ? readTextHeadSafe(path.join(probeRoot, 'pyproject.toml')) : '';
    const reqText = manifest.files.has('requirements.txt') ? readTextHeadSafe(path.join(probeRoot, 'requirements.txt')) : '';
    const pyDepsText = `${pyProject}\n${reqText}`;
    const hasMlStack = /\b(?:torch|pytorch|transformers|deepspeed|vllm|accelerate|scikit-learn|jupyter|jax|wandb)\b/i.test(
      pyDepsText
    );
    if (hasMlStack) {
      scores.exploration += 4;
      signalList.push('ML/experiment dependencies detected');
    } else if (pyProject || reqText) {
      scores.app += 2;
      signalList.push('Python project manifest detected');
    }
    if ((pyProject || manifest.files.has('pytest.ini')) && (manifest.dirs.has('tests') || /pytest/i.test(pyProject))) {
      verifyCommands.push('pytest');
    }

    if (manifest.files.has('Cargo.toml')) {
      scores.app += 3;
      verifyCommands.push('cargo test');
      signalList.push('Cargo.toml detected');
    }
    if (manifest.files.has('go.mod')) {
      scores.app += 3;
      verifyCommands.push('go test ./...');
      signalList.push('go.mod detected');
    }
    if (manifest.files.has('pom.xml') || manifest.files.has('build.gradle') || manifest.files.has('tsconfig.json')) {
      scores.app += 2;
    }
    if (manifest.dirs.has('src') || manifest.dirs.has('app')) {
      scores.app += 1;
    }

    // App lock hints
    if (fs.existsSync(path.join(probeRoot, 'prisma', 'migrations')) || manifest.dirs.has('migrations')) {
      suggestedLocksHint.push('migrations/');
    }
    if (manifest.files.has('.env.example') || manifest.files.has('.env.production')) {
      suggestedLocksHint.push('.env* / production secrets');
    }

    // 2. Infra / Ops signals
    const hasTfFiles = Array.from(manifest.files).some((f) => /\.tf$/i.test(f));
    const hasCompose = Array.from(manifest.files).some((f) => /^docker-compose.*\.ya?ml$/i.test(f));
    const hasInfraMarker =
      hasTfFiles ||
      manifest.dirs.has('terraform') ||
      manifest.dirs.has('k8s') ||
      manifest.dirs.has('helm') ||
      manifest.files.has('Chart.yaml') ||
      manifest.files.has('ansible.cfg') ||
      manifest.files.has('pulumi.yaml') ||
      manifest.files.has('Vagrantfile') ||
      manifest.files.has('Dockerfile') ||
      hasCompose;
    if (hasInfraMarker) {
      scores.infra += 4;
      signalList.push('Container/IaC manifests detected');
    }
    if (
      hasTfFiles ||
      manifest.dirs.has('terraform') ||
      manifest.dirs.has('k8s') ||
      manifest.files.has('ansible.cfg') ||
      manifest.files.has('kubeconfig') ||
      manifest.files.has('terraform.tfstate') ||
      manifest.dirs.has('deploy')
    ) {
      traits.remoteBlast = true;
      suggestedLocksHint.push('terraform / k8s prod manifests');
    }
    if (manifest.files.has('Makefile')) {
      const makeHead = readTextHeadSafe(path.join(probeRoot, 'Makefile'), 8192);
      if (/^(?:deploy|apply|plan|k8s|cluster|docker|release):/im.test(makeHead)) {
        scores.infra += 2;
      }
      if (/^test:/im.test(makeHead)) verifyCommands.push('make test');
    }

    // 3. Exploration / Experiment signals
    const hasNotebooks = Array.from(manifest.files).some((f) => /\.ipynb$/i.test(f));
    const hasExpDirs =
      manifest.dirs.has('configs') &&
      (manifest.dirs.has('checkpoints') ||
        manifest.dirs.has('work_dirs') ||
        manifest.dirs.has('experiments') ||
        manifest.dirs.has('runs'));
    const hasSlurm = Array.from(manifest.files).some((f) => /\.(?:sbatch|slurm)$/i.test(f));
    if (hasNotebooks || hasExpDirs || hasSlurm) {
      scores.exploration += 4;
      signalList.push('Experiment/notebook structure detected');
    }
    if (hasSlurm || manifest.dirs.has('checkpoints')) {
      traits.remoteBlast = true;
    }
    if (manifest.dirs.has('scripts')) {
      try {
        for (const sName of fs.readdirSync(path.join(probeRoot, 'scripts')).slice(0, 30)) {
          if (/(?:deploy|cluster|provision|k8s)/i.test(sName)) {
            scores.infra += 2;
            traits.remoteBlast = true;
            break;
          }
          if (/(?:sbatch|train|eval)/i.test(sName)) {
            const head = readTextHeadSafe(path.join(probeRoot, 'scripts', sName), 4096);
            if (/\b(?:sbatch|rsync|ssh)\b/.test(head)) {
              scores.exploration += 2;
              traits.remoteBlast = true;
              break;
            }
          }
        }
      } catch {}
    }

    // 4. Docs / Writing signals
    const hasTex = Array.from(manifest.files).some((f) => /\.tex$/i.test(f));
    const mdFilesCount = Array.from(manifest.files).filter((f) => /\.md$/i.test(f)).length;
    if (
      hasTex ||
      manifest.files.has('latexmkrc') ||
      manifest.dirs.has('.obsidian') ||
      manifest.files.has('mkdocs.yml') ||
      manifest.files.has('hugo.toml') ||
      manifest.files.has('_config.yml') ||
      Array.from(manifest.files).some((f) => /^docusaurus\.config\./i.test(f))
    ) {
      scores.docs += 4;
      signalList.push('Documentation/manuscript structure detected');
    } else if (mdFilesCount >= 2 && manifest.dirs.has('docs') && scores.app === 0 && scores.infra === 0) {
      scores.docs += 3;
      signalList.push('Markdown/docs repository detected');
    }
    if (hasTex || manifest.files.has('latexmkrc')) {
      verifyCommands.push('latexmk');
      suggestedLocksHint.push('published sections / *.bib references');
    }

    // 5. Shared / Collaboration signals (pure FS, zero git spawn)
    if (
      fs.existsSync(path.join(probeRoot, '.github', 'CODEOWNERS')) ||
      fs.existsSync(path.join(probeRoot, '.github', 'workflows')) ||
      manifest.files.has('.gitlab-ci.yml') ||
      manifest.files.has('CONTRIBUTING.md')
    ) {
      traits.shared = true;
      signalList.push('CI or team collaboration markers (.github/workflows / CODEOWNERS)');
    } else if (gitRoots) {
      const gitCfg = readTextHeadSafe(path.join(gitRoots.commonDir, 'config'), 16_384);
      if (/\[remote\s+"origin"\]/i.test(gitCfg) && /(?:github\.com|gitlab\.com|bitbucket\.org)[:/][^/\s]+\/[^/\s]+/i.test(gitCfg)) {
        // Presence of origin alone does not enforce shared unless workflows/org markers exist,
        // or intent asks for team workflow.
        signalList.push('Git origin remote configured');
      }
    }

    // 6. Live Checkout trait signals
    const localHooksCfg = readTextHeadSafe(path.join(probeRoot, '.agents', 'hooks.json'), 8192);
    if (localHooksCfg && /guard-main-branch\.mjs/.test(localHooksCfg)) {
      traits.liveCheckout = true;
      signalList.push('Repo-local primary-checkout guardrail (.agents/hooks.json)');
    } else if (
      fs.existsSync(path.join(probeRoot, 'core', 'daemon.mjs')) &&
      fs.existsSync(path.join(probeRoot, 'install.mjs'))
    ) {
      traits.liveCheckout = true;
      signalList.push('Live daemon & installer layout in checkout');
    } else if (manifest.files.has('daemon.mjs') && manifest.files.has('install.mjs')) {
      traits.liveCheckout = true;
      signalList.push('Daemon & installer scripts in checkout');
    } else {
      const launchDir =
        opts.launchAgentsDir !== undefined
          ? opts.launchAgentsDir
          : platform === 'darwin'
            ? path.join(homeDir, 'Library', 'LaunchAgents')
            : '';
      const plistHit = detectLaunchAgentHit(launchDir, probeRootKey);
      if (plistHit) {
        traits.liveCheckout = true;
        signalList.push(`LaunchAgent (${plistHit}) targets this checkout`);
      } else {
        const systemdHit = detectSystemdHit(probeRoot, probeRootKey);
        if (systemdHit) {
          traits.liveCheckout = true;
          signalList.push(`Systemd service (${systemdHit}) targets this checkout`);
        }
      }
    }
  }

  // Pick winning archetype
  const sortedArchetypes = VALID_PROJECT_ARCHETYPES.slice().sort((a, b) => scores[b] - scores[a]);
  const topArchetype = sortedArchetypes[0];
  const topScore = scores[topArchetype];

  let archetype = 'prototype';
  let confidence = 'low';

  if (topScore >= 4) {
    archetype = topArchetype;
    confidence = 'high';
  } else if (topScore >= 2) {
    archetype = topArchetype;
    confidence = 'medium';
  } else if (isEmptyDir) {
    if (matchedSibling?.archetype) {
      archetype = matchedSibling.archetype;
      confidence = 'medium';
      signalList.push(`Sibling project '${matchedSibling.name}' shares parent directory`);
    } else {
      archetype = 'prototype';
      confidence = intentInfo.hasExplicitArchetype ? 'medium' : 'low';
      signalList.push(exists ? 'Empty directory (greenfield start)' : 'New directory path (greenfield start)');
    }
  } else if (matchedSibling?.archetype) {
    archetype = matchedSibling.archetype;
    confidence = 'medium';
    signalList.push(`Sibling project '${matchedSibling.name}' suggests '${matchedSibling.archetype}'`);
  }

  // Optional SSH host alias count ONLY for infra/exploration or explicit sshConfigPath
  const sshPath =
    opts.sshConfigPath !== undefined
      ? opts.sshConfigPath
      : archetype === 'infra' || archetype === 'exploration'
        ? path.join(homeDir, '.ssh', 'config')
        : '';
  const sshAliases = sshPath ? detectSshHostAliases(sshPath) : [];
  if (sshAliases.length > 0) {
    signalList.push(`${sshAliases.length} SSH host alias(es) available (${sshAliases.slice(0, 3).join(', ')})`);
    if (archetype === 'infra' || archetype === 'exploration') {
      traits.remoteBlast = true;
    }
  }

  if (archetype === 'exploration' && !suggestedLocksHint.includes('configs/ & locked hyperparameters')) {
    suggestedLocksHint.push('configs/ & locked hyperparameters');
  }

  return {
    targetDir: resolvedTarget,
    probeRoot,
    exists,
    isGreenfield: isEmptyDir,
    hasGit: Boolean(gitRoots),
    commonDirKey: gitRoots?.commonDirKey || '',
    mainRoot: gitRoots?.mainRoot || probeRoot,
    registeredEntry: existingMatch?.entry || null,
    registeredSource: existingMatch?.source || 'default',
    matchedSibling,
    archetype,
    archetypeScores: scores,
    traits,
    confidence,
    signals: Array.from(new Set(signalList)).slice(0, 8),
    verifyCommands: Array.from(new Set(verifyCommands)),
    suggestedLocksHint: Array.from(new Set(suggestedLocksHint)).slice(0, 5),
    sshHostAliases: sshAliases,
  };
}

function getTraitFloorMode(traits) {
  if (traits?.liveCheckout) return 'worktree-only';
  if (traits?.shared) return 'protect-main';
  return 'observe';
}

function getArchetypeDefaultMode(archetype) {
  if (archetype === 'app' || archetype === 'infra') return 'protect-main';
  return 'observe';
}

function maxMode(a, b) {
  return (MODE_RANK[a] || 0) >= (MODE_RANK[b] || 0) ? a : b;
}

export function composeGovernanceRecommendation({
  archetype = 'prototype',
  traits = {},
  userPersona = null,
  matchedSibling = null,
  detectedSignals = [],
  confidence = 'medium',
} = {}) {
  const cleanArch = isValidProjectArchetype(archetype) ? archetype : 'prototype';
  const cleanTraits = {
    liveCheckout: traits?.liveCheckout === true,
    shared: traits?.shared === true,
    remoteBlast: traits?.remoteBlast === true,
  };

  const gitExperience = GIT_EXPERIENCE_SET.has(userPersona?.gitExperience)
    ? userPersona.gitExperience
    : 'standard';
  const autonomyPosture = AUTONOMY_POSTURE_SET.has(userPersona?.autonomyPosture)
    ? userPersona.autonomyPosture
    : 'balanced';
  const reviewGatePref = REVIEW_PREF_SET.has(userPersona?.reviewGatePref)
    ? userPersona.reviewGatePref
    : defaultReviewPrefForAutonomy(autonomyPosture);

  const floorMode = getTraitFloorMode(cleanTraits);
  const archDefault = getArchetypeDefaultMode(cleanArch);
  const plainLanguageMode = gitExperience === 'lightweight';
  let agentManagedIsolation = false;
  let mode = floorMode;

  if (cleanArch === 'prototype') {
    // Prototypes stay observe unless elevated by liveCheckout/shared floor (advanced adds zero ceremony).
    mode = floorMode;
  } else if (gitExperience === 'lightweight') {
    if (floorMode !== 'observe') {
      mode = floorMode;
      agentManagedIsolation = true;
    } else if (cleanArch === 'app' && !cleanTraits.shared && autonomyPosture !== 'cautious') {
      mode = 'observe';
    } else {
      mode = maxMode(floorMode, archDefault);
      if (mode !== 'observe') agentManagedIsolation = true;
    }
  } else {
    mode = maxMode(floorMode, archDefault);
  }

  let reviewGate = reviewGatePref;
  if ((cleanArch === 'prototype' || cleanArch === 'docs' || cleanArch === 'exploration') && autonomyPosture !== 'cautious') {
    reviewGate = 'off';
  }
  const shellLocksGate = cleanArch === 'exploration' ? 'launcher' : 'hook';

  const gates = {
    review: reviewGate,
    shellLocks: shellLocksGate,
  };
  const profile = inferRepoProfileFromMode(mode);

  let suggestedLocalOnlyPaths = [];
  if (Array.isArray(matchedSibling?.localOnlyPaths) && matchedSibling.localOnlyPaths.length > 0) {
    suggestedLocalOnlyPaths = sanitizeExcludeList(matchedSibling.localOnlyPaths);
  } else if (cleanArch === 'exploration') {
    suggestedLocalOnlyPaths = ['scratch', 'analysis', 'ENV.md'];
  } else if (cleanArch === 'docs') {
    suggestedLocalOnlyPaths = ['drafts', 'scratch'];
  }

  const evidence = [];
  if (cleanTraits.liveCheckout) evidence.push('Live process/daemon in primary checkout requires worktree-only isolation');
  else if (cleanTraits.shared) evidence.push('Shared repo/CI signals recommend protecting main branch');
  else evidence.push(`Archetype '${cleanArch}' maps safely to '${mode}'`);

  for (const sig of Array.isArray(detectedSignals) ? detectedSignals : []) {
    if (evidence.length >= 3) break;
    if (typeof sig === 'string' && sig.trim() && !evidence.includes(sig.trim())) {
      evidence.push(sig.trim());
    }
  }
  if (evidence.length < 3 && gitExperience === 'lightweight' && agentManagedIsolation) {
    evidence.push('Agent manages branch/worktree mechanics automatically with plain-language prompts');
  }

  return {
    archetype: cleanArch,
    traits: cleanTraits,
    mode,
    floorMode,
    profile,
    gates,
    gitExperience,
    autonomyPosture,
    agentManagedIsolation,
    plainLanguageMode,
    copyTone: plainLanguageMode ? 'plain' : 'technical',
    suggestedLocalOnlyPaths,
    matchedSibling: matchedSibling?.name || '',
    confidence,
    evidence: evidence.slice(0, 3),
  };
}
