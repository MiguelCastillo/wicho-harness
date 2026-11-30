// Watches the three files a test must never touch: the app's settings, its
// saved keys and its secret key, all under a home folder.
//
// It only ever asks the file system about each file (does it exist, how big,
// when last changed, which inode) with stat. It never opens a file, so it can
// not read a key and can not change anything.
//
// The paths come from dataDir() and configDir(), the one place the server
// builds them, so a rename of the folders is followed here. Importing
// dataDir.ts moves old folders only outside the test runner; the guard is
// meant to run inside it (process.env.VITEST is set).

import { statSync } from "node:fs";
import path from "node:path";

import { configDir, dataDir } from "../../platform/dataDir.ts";

// What stat says about one file. A file that is not there has exists false and zeros.
export type FileState = { exists: boolean; size: number; mtimeMs: number; inode: number };

// The state of each protected file, by its full path.
export type HomeSnapshot = Record<string, FileState>;

// The full paths of the protected files under a home folder.
export function protectedFiles(home: string): string[] {
  return [path.join(dataDir(home), "settings.json"), path.join(dataDir(home), ".keys"), path.join(configDir(home), "secret.key")];
}

const MISSING: FileState = { exists: false, size: 0, mtimeMs: 0, inode: 0 };

function look(file: string): FileState {
  try {
    const s = statSync(file);
    return { exists: true, size: s.size, mtimeMs: s.mtimeMs, inode: s.ino };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // A missing file, or a missing folder above it, is a plain "not there".
    // Anything else (no permission, for one) is not known, so it is an error
    // and not a quiet "not there".
    if (code === "ENOENT" || code === "ENOTDIR") return MISSING;
    throw e;
  }
}

// Take the state of the three protected files under a home folder.
export function snapshotHome(home: string): HomeSnapshot {
  const out: HomeSnapshot = {};
  for (const file of protectedFiles(home)) out[file] = look(file);
  return out;
}

// One plain sentence for each file that was created, changed or deleted between
// two snapshots; an empty list when nothing differs.
export function compareSnapshots(before: HomeSnapshot, after: HomeSnapshot): string[] {
  const out: string[] = [];
  const files = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const file of files) {
    const was = before[file] ?? MISSING;
    const now = after[file] ?? MISSING;
    if (!was.exists && now.exists) {
      out.push(`${file} was created.`);
    } else if (was.exists && !now.exists) {
      out.push(`${file} was deleted.`);
    } else if (was.exists && now.exists) {
      const what: string[] = [];
      if (was.size !== now.size) what.push(`size ${was.size} to ${now.size}`);
      if (was.mtimeMs !== now.mtimeMs) what.push("modified time");
      if (was.inode !== now.inode) what.push("file replaced (inode)");
      if (what.length) out.push(`${file} was changed (${what.join(", ")}).`);
    }
  }
  return out;
}
