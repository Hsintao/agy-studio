import crypto from 'node:crypto';
import { validateMediaItems } from '../shared/protocol.mjs';

const MAX_WRITE_TEXT_CHARS = 16384;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9._:-]{8,128}$/;
const WAITING_HASH_RE = /^[0-9a-f]{16}$/i;
const PROPOSAL_ID_RE = /^[A-Za-z0-9._:-]{4,128}$/;
const ARTIFACT_NAME_RE = /^[A-Za-z0-9._-]{1,128}\.md$/i;
const COMMIT_HASH_RE = /^[0-9a-f]{7,40}$/i;
const PROJECT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const READ_METHODS = new Set([
  'convo.list',
  'convo.snapshot',
  'convo.watch',
  'convo.resumeState',
  'convo.artifacts',
  'convo.artifactRead',
  'convo.receipt',
  'project.gitStatus',
  'project.gitDiff',
  'studio.overview',
  'studio.inbox',
  'models.list',
  'fs.listDirs',
  'file.downloadTicket',
  'file.uploadTicket',
]);
export const READ_PASSTHROUGH_SPECS = Object.freeze({
  'convo.artifacts': {
    timeoutMs: 6500,
    build(params) {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      return { params: { cascadeId } };
    },
  },
  'convo.artifactRead': {
    timeoutMs: 8000,
    build(params) {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      const fileName = typeof params.fileName === 'string' ? params.fileName.trim() : '';
      if (!ARTIFACT_NAME_RE.test(fileName) || fileName.includes('..')) return { error: 'invalid_artifact_name' };
      return { params: { cascadeId, fileName } };
    },
  },
  'convo.receipt': {
    timeoutMs: 10_000,
    build(params) {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      const lang = typeof params.lang === 'string' && /^(?:zh|en)/i.test(params.lang.trim()) ? params.lang.trim().slice(0, 12) : '';
      return {
        params: {
          cascadeId,
          ...(projectId ? { projectId } : {}),
          ...(lang ? { lang } : {}),
        },
      };
    },
  },
  'project.gitStatus': {
    timeoutMs: 8000,
    build(params) {
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      if (cascadeId && !UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      if (!projectId && !cascadeId) return { error: 'project_or_cascade_required' };
      return { params: { ...(projectId ? { projectId } : {}), ...(cascadeId ? { cascadeId } : {}) } };
    },
  },
  'project.gitDiff': {
    timeoutMs: 10_000,
    build(params) {
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      const commitHash = typeof params.commitHash === 'string' ? params.commitHash.trim() : '';
      const filePath = typeof params.filePath === 'string' ? params.filePath.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      if (cascadeId && !UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      if (!projectId && !cascadeId) return { error: 'project_or_cascade_required' };
      if (commitHash && !COMMIT_HASH_RE.test(commitHash)) return { error: 'invalid_commit_hash' };
      if (filePath && (filePath.length > 512 || filePath.startsWith('-') || filePath.includes('\0'))) {
        return { error: 'invalid_file_path' };
      }
      if (!commitHash && !filePath) return { error: 'invalid_file_path' };
      return {
        params: {
          ...(projectId ? { projectId } : {}),
          ...(cascadeId ? { cascadeId } : {}),
          ...(commitHash ? { commitHash } : {}),
          ...(filePath ? { filePath } : {}),
        },
      };
    },
  },
  'studio.inbox': {
    timeoutMs: 10_000,
    build(params) {
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      // Never forward `force: true` from Remote clients to protect the 20s Git Layer cache (P1-1)
      return {
        params: {
          ...(projectId ? { projectId } : {}),
        },
      };
    },
  },
  'fs.listDirs': {
    timeoutMs: 6500,
    minRole: 'steer',
    build(params) {
      const dirPath = typeof params.dirPath === 'string' ? params.dirPath.trim() : '';
      if (dirPath.length > 512 || dirPath.includes('\0')) return { error: 'invalid_dir_path' };
      return { params: { ...(dirPath ? { dirPath } : {}) } };
    },
  },
});

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function validateGatewayMedia(rawMedia) {
  const checked = validateMediaItems(rawMedia);
  if (!checked.ok) return checked;
  return {
    ok: true,
    media: checked.items,
    hashes: checked.items.map(({ mimeType, name, dataBase64 }) => sha256Hex(`${mimeType}:${name}:${dataBase64}`)),
  };
}

export function validateAndBuildWriteSpec(method, params) {
  const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
  if (method === 'models.select' || method === 'convo.create' || method === 'project.create') {
    if (cascadeId && !UUID_RE.test(cascadeId)) {
      return { ok: false, error: 'invalid_cascade_id' };
    }
  } else if (!UUID_RE.test(cascadeId)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }
  const rawKey = typeof params.idempotencyKey === 'string' ? params.idempotencyKey.trim() : '';
  if (
    method === 'convo.create' ||
    method === 'convo.send' ||
    method === 'convo.approve' ||
    method === 'convo.resume' ||
    method === 'convo.compact' ||
    method === 'convo.annotate' ||
    method === 'opus.dismiss' ||
    method === 'models.select' ||
    method === 'project.create'
  ) {
    if (!rawKey || !IDEMPOTENCY_KEY_RE.test(rawKey)) {
      return { ok: false, error: 'invalid_idempotency_key' };
    }
  } else if (rawKey && !IDEMPOTENCY_KEY_RE.test(rawKey)) {
    return { ok: false, error: 'invalid_idempotency_key' };
  }

  if (method === 'project.create') {
    const name = typeof params.name === 'string' ? params.name.replace(/[\r\n\0]+/g, ' ').trim() : '';
    const folderPath = typeof params.folderPath === 'string' ? params.folderPath.trim() : '';
    const createSubdir = typeof params.createSubdir === 'string' ? params.createSubdir.trim() : '';
    if (!name || name.length > 80) return { ok: false, error: 'invalid_project_name' };
    if (!folderPath || folderPath.length > 512 || folderPath.includes('\0')) return { ok: false, error: 'invalid_folder_path' };
    if (createSubdir.length > 80 || /[<>:"/\\|?*\x00-\x1f]/.test(createSubdir)) return { ok: false, error: 'invalid_subdir_name' };
    return {
      ok: true,
      cascadeId: '',
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['project.create', name, folderPath, createSubdir])),
      rpcParams: { name, folderPath, ...(createSubdir ? { createSubdir } : {}) },
      auditMeta: { name, folderPath, createSubdir },
    };
  }

  if (method === 'convo.create') {
    if (typeof params.text !== 'string') return { ok: false, error: 'invalid_text' };
    const text = params.text;
    if (!text.trim() || text.length > MAX_WRITE_TEXT_CHARS) {
      return { ok: false, error: 'invalid_text_length' };
    }
    const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
    if (projectId && !PROPOSAL_ID_RE.test(projectId) && !/^[A-Za-z0-9._:-]{1,128}$/.test(projectId)) {
      return { ok: false, error: 'invalid_project_id' };
    }
    return {
      ok: true,
      cascadeId: '',
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.create', projectId, text])),
      rpcParams: {
        text,
        ...(projectId ? { projectId } : {}),
        turboWriteConfirmed: Boolean(params.turboWriteConfirmed),
      },
      auditMeta: {
        projectId,
        textSha256: sha256Hex(text),
        textLen: text.length,
      },
    };
  }

  if (method === 'convo.send') {
    if (typeof params.text !== 'string') return { ok: false, error: 'invalid_text' };
    const text = params.text;
    const mediaCheck = validateGatewayMedia(params.media);
    if (!mediaCheck.ok) return { ok: false, error: mediaCheck.error };
    if ((!text.trim() && mediaCheck.media.length === 0) || text.length > MAX_WRITE_TEXT_CHARS) {
      return { ok: false, error: 'invalid_text_length' };
    }
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.send', cascadeId, text, mediaCheck.hashes])),
      rpcParams: {
        cascadeId,
        text,
        ...(mediaCheck.media.length ? { media: mediaCheck.media } : {}),
        turboWriteConfirmed: Boolean(params.turboWriteConfirmed),
      },
      auditMeta: {
        cascadeId,
        textSha256: sha256Hex(text),
        textLen: text.length,
        mediaCount: mediaCheck.media.length,
      },
    };
  }

  if (method === 'models.select') {
    const model = params.model;
    const validModel =
      (typeof model === 'number' && Number.isFinite(model)) ||
      (typeof model === 'string' && model.trim().length > 0 && model.trim().length <= 128);
    if (!validModel) return { ok: false, error: 'invalid_model' };

    const hasPlanner =
      params.plannerModel !== undefined && params.plannerModel !== null && params.plannerModel !== '';
    const plannerModel = hasPlanner ? params.plannerModel : null;
    if (hasPlanner) {
      const validPlanner =
        (typeof plannerModel === 'number' && Number.isFinite(plannerModel)) ||
        (typeof plannerModel === 'string' && plannerModel.trim().length > 0 && plannerModel.trim().length <= 128);
      if (!validPlanner) return { ok: false, error: 'invalid_planner_model' };
    }
    const customLabel = typeof params.customLabel === 'string' ? params.customLabel.trim().slice(0, 128) : '';
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['models.select', cascadeId, model, plannerModel, customLabel])),
      rpcParams: {
        ...(cascadeId ? { cascadeId } : {}),
        model,
        ...(hasPlanner ? { plannerModel } : {}),
        ...(customLabel ? { customLabel } : {}),
      },
      auditMeta: {
        ...(cascadeId ? { cascadeId } : {}),
        model: String(model),
      },
    };
  }

  if (method === 'convo.approve') {
    const decision = params.decision;
    const validDecision =
      decision === 'allow_once' ||
      decision === 'deny' ||
      decision === 'answer_question' ||
      decision === 'cancel_question';
    if (!validDecision) {
      return { ok: false, error: 'invalid_decision' };
    }
    const stepIndex = params.stepIndex;
    if (!Number.isInteger(stepIndex) || stepIndex < 0) {
      return { ok: false, error: 'invalid_step_index' };
    }
    const waitingStepHash = typeof params.waitingStepHash === 'string' ? params.waitingStepHash.trim().toLowerCase() : '';
    if (!WAITING_HASH_RE.test(waitingStepHash)) {
      return { ok: false, error: 'invalid_waiting_step_hash' };
    }
    let answers;
    if (decision === 'answer_question') {
      if (!Array.isArray(params.answers) || params.answers.length === 0 || params.answers.length > 12) {
        return { ok: false, error: 'invalid_answers' };
      }
      answers = [];
      for (const item of params.answers) {
        if (!item || typeof item !== 'object') return { ok: false, error: 'invalid_answers' };
        const sel = Array.isArray(item.selectedOptionIds)
          ? item.selectedOptionIds.slice(0, 20).map((x) => String(x || '').trim()).filter(Boolean)
          : [];
        const writeIn = typeof item.writeInResponse === 'string' ? item.writeInResponse.trim().slice(0, 2000) : '';
        answers.push({ selectedOptionIds: sel, writeInResponse: writeIn, skipped: Boolean(item.skipped) });
      }
    }
    const rpcParams = { cascadeId, stepIndex, waitingStepHash, decision };
    if (answers) rpcParams.answers = answers;
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.approve', cascadeId, stepIndex, waitingStepHash, decision, answers || null])),
      rpcParams,
      auditMeta: { cascadeId, stepIndex, waitingStepHash, decision, answerCount: answers ? answers.length : 0 },
    };
  }

  if (method === 'convo.resume') {
    const expectedLastIdx = params.expectedLastIdx;
    if (!Number.isInteger(expectedLastIdx) || expectedLastIdx < 0) {
      return { ok: false, error: 'invalid_expected_last_idx' };
    }
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.resume', cascadeId, expectedLastIdx])),
      rpcParams: {
        cascadeId,
        expectedLastIdx,
        turboWriteConfirmed: Boolean(params.turboWriteConfirmed),
      },
      auditMeta: { cascadeId, expectedLastIdx },
    };
  }

  if (method === 'convo.compact') {
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.compact', cascadeId])),
      rpcParams: { cascadeId },
      auditMeta: { cascadeId },
    };
  }

  if (method === 'convo.annotate') {
    const rawPatch = params.patch && typeof params.patch === 'object' && !Array.isArray(params.patch) ? params.patch : null;
    if (!rawPatch) return { ok: false, error: 'invalid_annotation_patch' };
    const patch = {};
    if (typeof rawPatch.pinned === 'boolean') patch.pinned = rawPatch.pinned;
    if (typeof rawPatch.archived === 'boolean') patch.archived = rawPatch.archived;
    if (typeof rawPatch.title === 'string') {
      const clean = rawPatch.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
      if (!clean) return { ok: false, error: 'invalid_title' };
      patch.title = clean;
    }
    if (Object.keys(patch).length === 0) return { ok: false, error: 'invalid_annotation_patch' };
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.annotate', cascadeId, patch])),
      rpcParams: { cascadeId, patch },
      auditMeta: { cascadeId, fields: Object.keys(patch) },
    };
  }

  if (method === 'opus.dismiss') {
    const proposalId = typeof params.proposalId === 'string' ? params.proposalId.trim() : '';
    if (!PROPOSAL_ID_RE.test(proposalId)) {
      return { ok: false, error: 'invalid_proposal_id' };
    }
    const ts = Number.isFinite(Number(params.ts)) && Number(params.ts) > 0 ? Number(params.ts) : undefined;
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['opus.dismiss', cascadeId, proposalId, ts ?? 0])),
      rpcParams: { cascadeId, proposalId, ...(ts ? { ts } : {}) },
      auditMeta: { cascadeId, proposalId },
    };
  }

  const killBackgroundTasks = Boolean(params.killBackgroundTasks);
  return {
    ok: true,
    cascadeId,
    idempotencyKey: rawKey,
    payloadHash: sha256Hex(JSON.stringify(['convo.cancel', cascadeId, killBackgroundTasks])),
    rpcParams: { cascadeId, killBackgroundTasks },
    auditMeta: { cascadeId, killBackgroundTasks },
  };
}
