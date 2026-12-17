import fs from "fs";
import os from "os";
import path from "path";
import { isMigrationFolderName, listLocalFiles, planUpload } from "./migration-logs";

describe("isMigrationFolderName", () => {
  it("takes a date and a lower-case migration name", () => {
    expect(isMigrationFolderName("2026-11-25-fix-out-of-order-history")).toBe(true);
  });

  it("refuses a name without a date, or in upper case", () => {
    expect(isMigrationFolderName("fix-out-of-order-history")).toBe(false);
    expect(isMigrationFolderName("2026-11-25-Fix")).toBe(false);
  });
});

describe("planUpload", () => {
  const md5 = { a: "0cc175b9c0f1b6a831c399e269772661", b: "92eb5ffee6ae2fec3ad71c777531578f" };

  it("adds files that aren't uploaded", () => {
    expect(planUpload([{ path: "README.md", md5: md5.a }, { path: "run.json", md5: md5.b }], new Map()))
      .toEqual({ add: ["README.md", "run.json"], same: [], replace: [], conflicts: [] });
  });

  it("skips files uploaded with the same contents, comparing the quoted ETag", () => {
    const uploaded = new Map([["run.json", `"${md5.b}"`]]);
    expect(planUpload([{ path: "run.json", md5: md5.b }, { path: "later.json", md5: md5.a }], uploaded))
      .toEqual({ add: ["later.json"], same: ["run.json"], replace: [], conflicts: [] });
  });

  it("replaces only the summary when its contents changed", () => {
    const uploaded = new Map([["README.md", `"${md5.a}"`], ["run.json", `"${md5.a}"`]]);
    expect(planUpload([{ path: "README.md", md5: md5.b }, { path: "run.json", md5: md5.b }], uploaded))
      .toEqual({ add: [], same: [], replace: ["README.md"], conflicts: ["run.json"] });
  });

  it("treats a multipart ETag, which isn't an MD5, as a conflict", () => {
    const uploaded = new Map([["big.log", `"${md5.b}-2"`]]);
    expect(planUpload([{ path: "big.log", md5: md5.b }], uploaded).conflicts).toEqual(["big.log"]);
  });
});

describe("listLocalFiles", () => {
  it("lists nested files by their slash-separated paths, sorted, with their MD5s", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migration-logs-"));
    try {
      fs.mkdirSync(path.join(dir, "production", "apply"), { recursive: true });
      fs.writeFileSync(path.join(dir, "README.md"), "a");
      fs.writeFileSync(path.join(dir, "production", "apply", "run.json"), "b");
      expect(listLocalFiles(dir)).toEqual([
        { path: "production/apply/run.json", md5: "92eb5ffee6ae2fec3ad71c777531578f" },
        { path: "README.md", md5: "0cc175b9c0f1b6a831c399e269772661" }
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves out files and folders whose names start with a dot", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migration-logs-"));
    try {
      fs.mkdirSync(path.join(dir, ".hidden"));
      fs.writeFileSync(path.join(dir, ".hidden", "run.json"), "b");
      fs.writeFileSync(path.join(dir, ".DS_Store"), "b");
      fs.writeFileSync(path.join(dir, "README.md"), "a");
      expect(listLocalFiles(dir).map(file => file.path)).toEqual(["README.md"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
