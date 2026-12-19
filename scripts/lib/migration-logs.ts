import crypto from "crypto";
import fs from "fs";
import path from "path";

/** A migration's log folder is named for the day of its first recorded run: `YYYY-MM-DD-<migration>`. */
export function isMigrationFolderName(name: string) {
  return /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/.test(name);
}

/** The summary, which is rewritten when a later run is added, so it alone may replace an uploaded copy. */
export const kSummaryFile = "README.md";

export interface ILocalFile {
  /** The file's path relative to the migration's folder, which is also its key under the S3 prefix. */
  path: string;
  /** Hex MD5 of the file's contents. */
  md5: string;
}

/** What to do with each local file, given what's already uploaded. */
export interface IUploadPlan {
  /** Not uploaded yet. */
  add: string[];
  /** Already uploaded with the same contents; skipped. */
  same: string[];
  /** The summary, uploaded with different contents; replaced. */
  replace: string[];
  /** Uploaded with different contents, or with contents that can't be compared; refused. */
  conflicts: string[];
}

/**
 * Plans an upload so it can add a later run's files, or finish a partial upload, without replacing
 * a file already uploaded other than the summary. `uploaded` maps each uploaded path to its S3
 * ETag. A file put in one part has its MD5 as its ETag; a multipart ETag (with a `-`) can't be
 * compared, so for any file but the summary it's a conflict.
 */
export function planUpload(local: ILocalFile[], uploaded: Map<string, string>): IUploadPlan {
  const plan: IUploadPlan = { add: [], same: [], replace: [], conflicts: [] };
  for (const file of local) {
    const etag = uploaded.get(file.path)?.replace(/"/g, "");
    if (etag === undefined) {
      plan.add.push(file.path);
    } else if (etag === file.md5) {
      plan.same.push(file.path);
    } else if (file.path === kSummaryFile) {
      plan.replace.push(file.path);
    } else {
      plan.conflicts.push(file.path);
    }
  }
  return plan;
}

/**
 * Lists the files under `dir`, with paths relative to it and their MD5s, sorted by path. Files and
 * folders whose names start with a dot are left out: the system writes some, such as macOS
 * Finder's `.DS_Store`, and rewrites them later, which would block the next upload.
 */
export function listLocalFiles(dir: string): ILocalFile[] {
  const walk = (current: string): string[] => fs.readdirSync(current, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith(".")) return [];
    const full = path.join(current, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
  return walk(dir).map(full => ({
    path: path.relative(dir, full).split(path.sep).join("/"),
    md5: crypto.createHash("md5").update(new Uint8Array(fs.readFileSync(full))).digest("hex")
  })).sort((a, b) => a.path.localeCompare(b.path));
}
