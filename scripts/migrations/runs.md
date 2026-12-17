# Migration runs

Each row is one project's runs of a migration on one date that wrote data, newest first.
"Recording a run" in [README.md](README.md) says when to add one. The logs, the documents changed and the dry runs around each run are in the S3
folder, under `s3://cc-alldata/clue/migrations/`.

| Date (UTC) | Script | Commit | Project | Roots and flags | Result | S3 folder |
|---|---|---|---|---|---|---|
| 2026-12-16 | `scripts/migrations/fix-out-of-order-history.ts` | cc4ef6a16 | production | 1 demo space, 1 document by `--doc` (unfiltered: `--doc` skips the tile-type filter); `--apply` | Retry of the document the 2026-11-25 run skipped as recently edited: 1 document repaired; a later dry run of it found 0 to repair | `2026-11-25-fix-out-of-order-history/` |
| 2026-11-25 | `scripts/migrations/fix-out-of-order-history.ts` | 60f3a9188 (v7.9.0's `scripts/`) | production | `authed/learn_concord_org`'s DataFlow documents in 4 `--doc` batches; 11 demo spaces' flagged documents by `--doc`, from dry runs with the default DataFlow filter; `--apply` | 263 documents repaired; 8 refused, as the script can't repair them; 1 skipped as recently edited, repaired 2026-12-16; a later dry run of the 263 found 0 to repair. Documents without a DataFlow tile weren't checked | `2026-11-25-fix-out-of-order-history/` |
| 2026-11-25 | `scripts/migrations/fix-out-of-order-history.ts` | 60f3a9188 (v7.9.0's `scripts/`) | staging | `authed/learn_portal_staging_concord_org` and 2 demo spaces; `--apply`, default DataFlow filter | 4 documents repaired; a later dry run found 0 to repair | `2026-11-25-fix-out-of-order-history/` |
| 2025-08-28 to 2025-09-22 | `scripts/consolidate-metadata-docs.ts` | varied; see the doc | production | portal roots, then recent demo spaces | merged each document's Firestore metadata documents into one; see [firestore-migration.md](../../docs/document-metadata/firestore-migration.md) | `s3://cc-alldata/clue/firestore-metadata-migration/` (before this layout) |
| 2018-11-01 22:03 | `migrations/migrate.js` (since deleted; a copy is in the S3 folder) | a1e71a6d4, with `FIREBASE_ROOT` edited to `authed` | production (Realtime Database) | `authed` | Copied each user into each of their classes, `portals/<portal>/classes/<classHash>/users/<user>`, and set `classHash` in their documents' `self` fields; counts weren't recorded. Recorded in 2026 from the plan, Slack and git, with the time and commit inferred | `2018-11-01-move-users-into-classes/` |
