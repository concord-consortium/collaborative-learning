// Uploads one migration's logs to the private S3 folder that keeps them, as "Recording a run" in
// scripts/migrations/README.md describes. It never overwrites a file already uploaded, so it can
// add a later run's files to the same folder.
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

const bucket = "cc-alldata";
const prefix = "clue/migrations";

function aws(args: string[]) {
  return execFileSync("aws", args, { encoding: "utf8" });
}

function localFiles(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? localFiles(full, base) : [path.relative(base, full)];
  });
}

function main() {
  const args = process.argv.slice(2);
  const folder = args.find(arg => !arg.startsWith("--"));
  const upload = args.includes("--upload");
  if (!folder || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Usage: upload-migration-logs.ts <folder> [--upload]");
  }
  const name = path.basename(path.resolve(folder));
  if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/.test(name)) {
    throw new Error(`The folder name must be YYYY-MM-DD-<migration>, in lower case, not "${name}"`);
  }
  const files = localFiles(folder).sort();
  if (!files.includes("README.md")) throw new Error(`${folder} needs a README.md summary`);

  const keyPrefix = `${prefix}/${name}/`;
  const existing = new Set<string>(JSON.parse(aws(["s3api", "list-objects-v2", "--bucket", bucket,
    "--prefix", keyPrefix, "--query", "Contents[].Key", "--output", "json"]) || "null") ?? []);
  const clashes = files.filter(file => existing.has(keyPrefix + file));
  // The summary is rewritten when a later run is added, so it alone may replace the uploaded copy.
  const blocked = clashes.filter(file => file !== "README.md");
  if (blocked.length) throw new Error(`Already uploaded, not replacing: ${blocked.join(", ")}`);

  const destination = `s3://${bucket}/${keyPrefix}`;
  console.log(`${upload ? "Uploading" : "Would upload"} ${files.length} files to ${destination}` +
    (existing.size ? ` (${existing.size} already there)` : ""));
  for (const file of files) console.log(`  ${file}${clashes.includes(file) ? " (replaces)" : ""}`);
  if (!upload) {
    console.log("Run again with --upload to upload them.");
    return;
  }
  for (const file of files) {
    aws(["s3", "cp", "--only-show-errors", path.join(folder, file), destination + file]);
  }
  const uploaded = JSON.parse(aws(["s3api", "list-objects-v2", "--bucket", bucket, "--prefix", keyPrefix,
    "--query", "Contents[].Key", "--output", "json"]));
  const missing = files.filter(file => !uploaded.includes(keyPrefix + file));
  if (missing.length) throw new Error(`Not found after upload: ${missing.join(", ")}`);
  console.log(`Uploaded; ${uploaded.length} files in ${destination}`);
}

main();
