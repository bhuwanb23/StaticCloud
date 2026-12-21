# Backup & Export Formats (Phase 11.6–11.8)

Formats are versioned and treated as **untrusted input** on restore:
extraction enforces path containment, entry-count/total/single-file/
depth caps, declared-vs-actual size checks, symlink rejection, and
per-file SHA-256 checksums where the format provides them.
Implementation: `apps/api/src/reliability/{archive,crypto,backup,export,restore}.ts`.

## Encryption framing (platform backups)

AES-256-GCM over the ZIP archive:

```
[ "SCBK" magic ][ 0x01 version ][ 12-byte IV ][ ciphertext ... ][ 16-byte GCM tag ]
```

- Key: `BACKUP_ENCRYPTION_KEY` — canonical base64 decoding to exactly
  32 bytes. Validated at boot (fail-closed); the value never appears in
  logs or `configSummary` (only `backupEncryptionKeyConfigured: bool`).
- Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
- **Custody**: the key lives outside `DATA_ROOT` (environment/secret
  store). A backup whose key is lost is unrecoverable by design.
- **Rotation**: there is no key-id in the framing. To rotate, decrypt
  old backups with the old key and re-encrypt under the new key
  (RB-08), then retire the old key. Changing the env var without
  rotating makes existing backups unrestorable — staging fails closed
  with a decryption error and stages nothing.
- Authenticity note: the GCM tag authenticates the archive to anyone
  holding the key. There is no separate signature; key custody _is_
  backup authenticity. Internal ZIP checksums detect corruption, not
  forgery by a key holder.

## Platform backup archive (REL-07)

ZIP (streaming writer; ZIP64 central directory when sizes/counts
require) encrypted as above. Entries, in order:

```
metadata/projects/<id>.json
metadata/releases/<id>.json
metadata/deployments/<id>.json
metadata/ownership/<projectId>.json
metadata/users/<id>.json
metadata/audit-events/<id>.json
system/schema-version.json
projects/<projectId>/releases/<releaseId>/<files…>
checksums.json          (per-file sha256 for content entries)
manifest.json           (last; see below)
```

- `manifest.json`: `{ format: "staticcloud-platform-backup", version: 1, schemaVersion: 1, counts, createdAt, excluded: ["metadata/sessions", "staging", "transactions", "quarantine", "observability"], skippedMissingReleaseDirs }`.
- **Snapshot consistency**: metadata is re-listed until stable (≤3
  passes, `.tmp-` files skipped). Sessions, staging, transactions,
  quarantine, and observability are excluded — sessions are therefore
  invalid after a full restore (AC-12, by design, not by revocation list).
- Releases whose directory is missing at backup time are **counted**
  (`skippedMissingReleaseDirs`) and skipped; the backup still succeeds
  and the count is recorded in the manifest. The boot integrity verifier
  will flag such releases afterwards (RB-05).
- Release directories included in the snapshot are **pinned** against
  cleanup for the duration of the backup (protection registry), and
  pins are released in a `finally` path.
- Delivery: streamed admin download (`backup.create` permission,
  audited), optionally also retained locally in `BACKUP_DIR`
  (default `<DATA_ROOT>/backups`) as `staticcloud-backup-<stamp>-<rand>.enc`
  with a `.enc.json` sidecar, pruned to `BACKUP_LOCAL_RETENTION`
  (default 3). **A download alone is not a backup (blueprint §8): an
  externally retained copy must survive source-filesystem loss (AC-08,
  DR Test E).**
- Every created backup is decrypt-verified against its plaintext
  SHA-256 before being handed out.

## Project export archive (REL-06)

Plain ZIP (not encrypted — treat as sensitive):

```
project-export/manifest.json
project-export/project.json       (sanitized project record)
project-export/releases.json
project-export/deployments.json   (minus requestFingerprint)
project-export/checksums.json     (per-file sha256, last covering release set)
project-export/releases/<releaseId>/<files…>
```

- `project.json` excludes secret-bearing/operational fields (creation
  fingerprint, idempotency keys); memberships are emitted as
  `memberships[{userId, role}]` from ownership collaborators.
- Modes: `active` (current release), `selected` (explicit ids),
  `complete` (all retained releases). Every included release is
  full-manifest-verified before streaming; a failed verification aborts
  the export with a conflict error rather than shipping bad content.
- Included releases are pinned (kind `export`, 2 h TTL) during export.
- Owner/co-owner access via `POST /api/v1/projects/:projectId/export`
  (`project.export` permission, CSRF, audited; outsiders 403, anon 401).

## Restore policies (REL-08)

### Project restore (hot, no restart)

- Owner must be an existing user (chosen explicitly by the restoring
  admin); memberships referencing unknown users are dropped; release-id
  collisions mint fresh ids and rewrite the staged manifest hash.
- Create-new: slug conflict rejects without touching the incumbent.
- `intoOriginal`: live (non-deleted) project rejects ("still exists");
  a tombstone is revived in place; a purged project is recreated under
  its original id via a journaled path mirroring normal creation.
- Non-terminal deployments in the export import as `failed`
  (`restore_imported_incomplete`); `ready` releases import as
  `superseded` with a note; integrity states are stripped and
  re-verified (`verifyReleaseManifest`) before and after import.
- Existing release directories are never overwritten (conflict wins).

### Full-platform restore (staged, restart-based)

1. `POST /api/v1/admin/reliability/restore/full` (or service
   `stageFullRestore`) decrypts and extracts into
   `restore-pending/tree.new-<opId>` — the live tree is untouched.
2. Staged tree is validated: manifest literal + schema version,
   metadata-integrity pass (critical/irrecoverable reject; ambiguous/
   recoverable become warnings), every release manifest verified,
   platform quota checked.
3. Tree is promoted and `restore-pending/marker.json` written; the
   process must restart. At boot, before anything serves, the previous
   tree is moved aside to `.pre-restore-<timestamp>` and the staged
   tree swapped in (`applyPendingRestore`, idempotent). The aside tree
   is the rollback path (RB-10) until an operator removes it.
4. Sessions do not come back (excluded from backups); everyone logs in
   again. Optional `onProjectsChanged` rebuilds the hosting index.

## Residual risks / notes

- ZIP64 (>4 GiB single file / >64k entries) is implemented per spec but
  has **no behavioral test at that scale**; archives that large are
  untested territory (see validation report).
- Project purge (pre-existing behavior) removes records but not
  release/deployment records; the integrity verifier flags the orphans
  as ambiguous and cleanup stays fail-closed around unknowns.
- Zero-RPO claims depend on hosted filesystem durability (fsync
  semantics); see blueprint §11.1.2.
