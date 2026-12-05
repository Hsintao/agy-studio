/**
 * Canonical Read-Only Protobuf Wire & Safe-Read Primitives (`studio/daemon/lib/proto-wire.mjs`).
 *
 * Re-exports canonical implementations from `core/shared/proto-wire.mjs` to keep
 * `core/` -> `studio/` strictly acyclic while preserving existing `studio/daemon/` import paths.
 */
export {
  SAFE_CID_RE,
  getSafeCid,
  readJsonSafe,
  readUtf8,
  readVarintAt,
  parsePbMap,
  parseProtoFields,
  parseProtoFieldsLast,
} from '../../../core/shared/proto-wire.mjs';
