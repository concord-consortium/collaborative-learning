# Migration scripts

Scripts that change data in Firestore or the Realtime Database go in this folder. They are run by
hand around a release, so a PR that adds or changes one needs a Deploy timing entry saying whether
to run it before, with or after the client release, or that it needn't run (`none`), and the
`Deploy Timing` check enforces that. See "Deploy timing" in [docs/deploy.md](../../docs/deploy.md).

Scripts that only read or report stay in `scripts/`, and so do older scripts that change data, such
as `backfill-group-document-axes.ts` and those in `metadata-repair/`.

## Writing one

- Make a dry run the default, and give it a flag (`--apply`) that makes it write.
- Write a JSON report to `scripts/output/` for every run, dry runs included.
- Put in the report the project, the commit it ran from and the run's times, and refuse a run that
  writes from a commit that breaks "Push first" below. `scripts/lib/migration-run.ts` has the
  helpers; `fix-out-of-order-history.ts` shows how to use them.
- Give the commands, options and skip cases in the script's header.

## Running one

- **Push first.** Commit and push the script before a run that writes, and run it from that
  commit with no uncommitted changes under `scripts/`, so the sha in its report names code anyone
  can check out.
- **Staging, then production.** On each, a dry run first, then, once its report looks right, the
  run that writes. Scripts read `scripts/serviceAccountKey.json`; "Local Setup" in
  [scripts/README.md](../README.md) says how to target staging.
- **Size it first** on a large project: count what the run will read, and split a long run into
  batches with `--doc` where the script takes it. The CLUE release skill's
  `.claude/skills/releasing-clue/shipping.md` has the details from running
  `fix-out-of-order-history.ts` on production.

## Recording a run

Record every run that writes on production. Recording runs on staging is optional. Dry runs made
while testing a script aren't recorded.

1. **Upload the logs** to the migration's folder in the private S3 bucket,
   `s3://cc-alldata/clue/migrations/YYYY-MM-DD-<migration>/`, named for the day of the first
   recorded run. Put in it:
   - `README.md`, a summary: the script, the commit, who ran it, and for each project the roots,
     flags, times and counts, the documents changed, and any decisions about what wasn't run;
   - the reports of the runs that write, by project (`production/`, `staging/`);
   - the dry runs that sized or planned them and the dry run that checked them afterward, with any
     batch lists and logs.

   Lay the folder out under `scripts/output/` and upload it with
   `scripts/upload-migration-logs.ts`, which shows what it would upload first. It skips files
   already uploaded with the same contents, so a later run's files can be added to the folder, and
   never replaces an uploaded file other than the summary.
2. **Add a row to [runs.md](runs.md)** for each project's run that writes. A row gives counts and
   roots, never document ids, since the repository is public; it's an index, so the lists of
   documents and demo spaces stay in the S3 folder.

**Follow-up runs**, such as a retry of a document skipped because it was being edited, belong to
the same migration:
- Their files go in the same S3 folder, under `<project>/retry-YYYY-MM-DD/`, and the summary gets a
  section for them.
- A follow-up that writes gets its own row in `runs.md`, with its own date and commit, and its
  result names the run it follows up. Add a short pointer to it in the earlier row's result
  ("1 recently edited, repaired 2026-12-16").
- A follow-up dry run that writes nothing gets no row. Add a dated note to the earlier row's result
  instead ("retried 2026-12-16: nothing left to repair").

The S3 folder holds the detail, and `runs.md` is how to find it: search `runs.md` for a script,
date or project, then download that one folder. The bucket moves objects to Deep Archive after
1,000 days, so a folder older than that needs a restore, which takes up to two days, before it
can be read.

## The scripts

### Repairing history entries stored out of order

`fix-out-of-order-history.ts` moves history entries stored ahead of the entry that creates their
tile, which make history playback fail at the start of a document. Its header has the commands and
options, and the cases it skips. For a full repair, run it with `--any-tile-type`, trying it first
on a subset with `--limit` or `--doc`.

### Moving Ada chats onto ForeverLearning's Learn protocol

`move-fl-chats-to-learn.ts` moves chats that started on ForeverLearning's original tutor protocol onto
Learn, by removing their session fields so their next message opens a Learn session. Run it after the
client release whose Functions open Learn sessions, once `settings/chatTutor.learnNewSessions` is true;
a run that writes is refused otherwise. With `--notice` each moved chat also gets the "A new
conversation has started" line, since Ada no longer has its earlier messages. Its header has the
commands, options (`--project` names the project and uses your gcloud login) and skip cases. Try it on one chat with `--chat` first, and rerun until nothing is
skipped for a pending reason.
