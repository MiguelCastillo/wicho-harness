// The guard that watches the settings, keys and secret key files must say
// plainly what changed, and nothing when nothing did. Every case here uses its
// own temp home folder; the real home is never looked at.

import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { compareSnapshots, protectedFiles, snapshotHome } from "./support/realHomeGuard.ts";

let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "wicho-guard-test-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

// Make one protected file (and the folder above it) with the given text.
function put(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

describe("real home guard", () => {
  it("watches the settings, keys and secret key files", () => {
    const names = protectedFiles(home).map((f) => path.basename(f));
    expect(names).toEqual(["settings.json", ".keys", "secret.key"]);
    for (const f of protectedFiles(home)) expect(f.startsWith(home)).toBe(true);
  });

  it("says nothing when nothing changed", () => {
    for (const f of protectedFiles(home)) put(f, "same");
    expect(compareSnapshots(snapshotHome(home), snapshotHome(home))).toEqual([]);
  });

  it("says nothing for a home with no folders at all, on both sides", () => {
    const missing = path.join(home, "does", "not", "exist");
    const before = snapshotHome(missing);
    expect(Object.values(before).every((s) => !s.exists)).toBe(true);
    expect(compareSnapshots(before, snapshotHome(missing))).toEqual([]);
  });

  it("names a file that was created", () => {
    const [settings] = protectedFiles(home);
    const before = snapshotHome(home);
    put(settings, "{}");
    const found = compareSnapshots(before, snapshotHome(home));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(settings);
    expect(found[0]).toContain("created");
  });

  it("names a file whose size changed", () => {
    const [settings] = protectedFiles(home);
    put(settings, "{}");
    const before = snapshotHome(home);
    writeFileSync(settings, '{"a":1}');
    const found = compareSnapshots(before, snapshotHome(home));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(settings);
    expect(found[0]).toContain("changed");
    expect(found[0]).toContain("size 2 to 7");
  });

  it("names a file whose modified time changed but not its size", () => {
    const keys = protectedFiles(home)[1];
    put(keys, "abcd");
    utimesSync(keys, new Date(2020, 0, 1), new Date(2020, 0, 1));
    const before = snapshotHome(home);
    utimesSync(keys, new Date(2021, 0, 1), new Date(2021, 0, 1));
    const found = compareSnapshots(before, snapshotHome(home));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(keys);
    expect(found[0]).toContain("modified time");
  });

  it("names a file that was deleted", () => {
    const secret = protectedFiles(home)[2];
    put(secret, "x");
    const before = snapshotHome(home);
    unlinkSync(secret);
    const found = compareSnapshots(before, snapshotHome(home));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(secret);
    expect(found[0]).toContain("deleted");
  });

  it("gives one sentence per file when several change", () => {
    const [settings, keys, secret] = protectedFiles(home);
    put(keys, "k");
    put(secret, "s");
    const before = snapshotHome(home);
    put(settings, "{}");
    unlinkSync(secret);
    expect(compareSnapshots(before, snapshotHome(home))).toHaveLength(2);
  });
});
