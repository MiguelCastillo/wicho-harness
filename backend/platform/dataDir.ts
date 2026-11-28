// Where the app keeps its data (~/.wicho) and its secret key (~/.config/wicho):
// the only place in the server that builds those two paths.
//
// The app used to be called llama-mui and kept both folders under that name.
// `migrateDataFolders` moves an old folder to the new name once, and leaves a
// symlink at the old name so anything still using it keeps working. It never
// copies or deletes data: it renames, or it does nothing and says so.
//
// It runs when this module is first imported, so every module that imports
// `dataDir` or `configDir` sees the new folders already in place, before a
// session lock, the audit log or the key code touches them. It uses plain
// node:fs and console, not backend/io or the log: those write into the data
// folder, which would create the new folder before the old one is moved.

import { lstatSync, renameSync, symlinkSync, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";

import { CONFIG_NAME, CONFIG_PARENT, DATA_NAME, OLD_CONFIG_NAME, OLD_DATA_NAME, WINDOWS_CONFIG_PARENT } from "../../shared/lib/dataNames.ts";

// Functions, not constants, so tests that point os.homedir elsewhere are respected.
export const dataDir = (home = os.homedir()) => path.join(home, DATA_NAME);
export const oldDataDir = (home = os.homedir()) => path.join(home, OLD_DATA_NAME);

const win = () => process.platform === "win32";
const configIn = (home: string, name: string) =>
  win() ? path.join(home, ...WINDOWS_CONFIG_PARENT, name) : path.join(home, CONFIG_PARENT, name);
export const configDir = (home = os.homedir()) => configIn(home, CONFIG_NAME);
export const oldConfigDir = (home = os.homedir()) => configIn(home, OLD_CONFIG_NAME);

export type MigrationResult = {
  from: string;
  to: string;
  // moved: renamed and linked; linked-only is not a case (a failed link is "moved" with a note);
  // nothing: no old folder; left: something at the old name or both exist, so nothing was touched;
  // failed: the rename didn't work, nothing was changed.
  outcome: "moved" | "nothing" | "left" | "failed";
  line: string | null;
};

const look = (p: string): Stats | null => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

function migrateOne(from: string, to: string): MigrationResult {
  const result = (outcome: MigrationResult["outcome"], line: string | null): MigrationResult => ({ from, to, outcome, line });
  const old = look(from);
  if (!old) return result("nothing", null);
  if (old.isSymbolicLink()) return result("left", `${from} is already a link; left as it is.`);
  if (!old.isDirectory()) return result("left", `${from} is not a folder; left as it is.`);
  if (look(to)) return result("left", `Both ${from} and ${to} exist; nothing moved. Merge them by hand.`);
  try {
    renameSync(from, to);
  } catch (e) {
    return result("failed", `Could not move ${from} to ${to} (${(e as NodeJS.ErrnoException).code ?? "error"}); nothing changed.`);
  }
  try {
    symlinkSync(to, from, "dir");
  } catch (e) {
    return result("moved", `Moved ${from} to ${to}, but could not leave a link at the old name (${(e as NodeJS.ErrnoException).code ?? "error"}).`);
  }
  return result("moved", `Moved ${from} to ${to} and left a link at the old name.`);
}

// Both folders, given a home folder. Prints one plain line per folder that had something to say.
export function migrateDataFolders(home = os.homedir()): MigrationResult[] {
  const results = [migrateOne(oldDataDir(home), dataDir(home)), migrateOne(oldConfigDir(home), configDir(home))];
  for (const r of results) if (r.line) console.log(`wicho: ${r.line}`);
  return results;
}

// Under the test runner a test's own temp home is used and the real home must
// never be moved, so tests call migrateDataFolders with a home they made.
if (!process.env.VITEST) migrateDataFolders();
