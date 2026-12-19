// Uploads one migration's logs to the private S3 folder that keeps them, as "Recording a run" in
// scripts/migrations/README.md describes. What it adds, skips and refuses to replace is set by
// planUpload in scripts/lib/migration-logs.ts.
//
// Usage (from the repository root; lists what it would upload unless --upload is given):
//
//   npx --prefix scripts tsx scripts/upload-migration-logs.ts <folder>
//   npx --prefix scripts tsx scripts/upload-migration-logs.ts <folder> --upload
//
// <folder> is a local folder named `YYYY-MM-DD-<migration>` holding a README.md summary and the
// run files, usually under scripts/output/. It goes to s3://cc-alldata/clue/migrations/<name>/.
// It uses the AWS CLI and its current credentials (`aws login`, or AWS_PROFILE).
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { isMigrationFolderName, kSummaryFile, listLocalFiles, planUpload } from "./lib/migration-logs.js";

const bucket = "cc-alldata";
const prefix = "clue/migrations";

function aws(args: string[]) {
  return execFileSync("aws", args, { encoding: "utf8" });
}

/** The ETag of each file already under `keyPrefix`, by its path below the prefix. */
function listUploaded(keyPrefix: string) {
  const objects: { Key: string, ETag: string }[] | null = JSON.parse(aws(["s3api", "list-objects-v2",
    "--bucket", bucket, "--prefix", keyPrefix, "--query", "Contents[].{Key: Key, ETag: ETag}", "--output", "json"])
    || "null");
  return new Map((objects ?? []).map(object => [object.Key.slice(keyPrefix.length), object.ETag]));
}

const contentTypes: Record<string, string> = {
  ".json": "application/json",
  ".md": "text/markdown; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

function contentType(file: string) {
  return contentTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

function main() {
  const args = process.argv.slice(2);
  const folder = args.find(arg => !arg.startsWith("--"));
  const upload = args.includes("--upload");
  if (!folder || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Usage: upload-migration-logs.ts <folder> [--upload]");
  }
  const name = path.basename(path.resolve(folder));
  if (!isMigrationFolderName(name)) {
    throw new Error(`The folder name must be YYYY-MM-DD-<migration>, in lower case, not "${name}"`);
  }
  const files = listLocalFiles(folder);
  if (!files.some(file => file.path === kSummaryFile)) throw new Error(`${folder} needs a ${kSummaryFile} summary`);

  const keyPrefix = `${prefix}/${name}/`;
  const uploaded = listUploaded(keyPrefix);
  const plan = planUpload(files, uploaded);
  if (plan.conflicts.length) {
    throw new Error("Already uploaded with different contents, or with contents that can't be compared; " +
      `not replacing: ${plan.conflicts.join(", ")}`);
  }

  const toUpload = [...plan.add, ...plan.replace].sort();
  const destination = `s3://${bucket}/${keyPrefix}`;
  console.log(`${upload ? "Uploading" : "Would upload"} ${toUpload.length} files to ${destination}` +
    (plan.same.length ? ` (${plan.same.length} already there with the same contents)` : ""));
  for (const file of toUpload) console.log(`  ${file}${plan.replace.includes(file) ? " (replaces)" : ""}`);
  if (!upload) {
    if (toUpload.length) console.log("Run again with --upload to upload them.");
    return;
  }
  for (const file of toUpload) {
    // put-object uploads in one part, so the ETag is the file's MD5 and a later run can compare it.
    // Unlike `aws s3 cp` it doesn't guess the content type, so it's set here.
    aws(["s3api", "put-object", "--bucket", bucket, "--key", keyPrefix + file,
      "--body", path.join(folder, file), "--content-type", contentType(file), "--output", "json"]);
  }
  const check = planUpload(files, listUploaded(keyPrefix));
  const notUploaded = [...check.add, ...check.replace, ...check.conflicts];
  if (notUploaded.length) throw new Error(`Not uploaded as they are here: ${notUploaded.join(", ")}`);
  console.log(`Uploaded; all ${files.length} files are in ${destination}`);
}

main();
