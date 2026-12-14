// The build-time version stamp: read through the fake git, so no test starts
// a program (project rule). The stamp is a label; nothing here feeds staleness.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { HEAD_HASH_ARGS } from "../../shared/lib/buildVersion.ts";
import { buildStamp, readStampedVersion, VERSION_FILE, versionFileContents } from "../platform/buildStamp.ts";
import { fakeGit, type FakeGit } from "./support/fakeGit.ts";

let git: FakeGit | null = null;
afterEach(() => {
  git?.restore();
  git = null;
});

// A fixed build day: 2 January 2026, in the local zone (the stamp's date half
// is the builder's own clock, so the test pins it).
const day = new Date(2026, 0, 2);

describe("buildStamp", () => {
  it("stamps the build day and HEAD's hash when git answers", async () => {
    git = fakeGit([{ args: [...HEAD_HASH_ARGS], stdout: "a1b2c3d4\n" }]);
    expect(await buildStamp("/repo", day)).toBe("20260102-a1b2c3d4");
  });

  it("asks exactly HEAD_HASH_ARGS in the repo folder", async () => {
    git = fakeGit([{ args: [...HEAD_HASH_ARGS], stdout: "a1b2c3d4" }]);
    await buildStamp("/repo", day);
    expect(git.calls).toHaveLength(1);
    expect(git.calls[0].args).toEqual([...HEAD_HASH_ARGS]);
    expect(git.calls[0].cwd).toBe("/repo");
  });

  it("defaults the folder to the repo the build runs from", async () => {
    git = fakeGit([{ args: [...HEAD_HASH_ARGS], stdout: "a1b2c3d4" }]);
    await buildStamp(undefined, day);
    expect(git.calls[0].cwd).toBe(process.cwd());
  });

  it("answers null when git fails, as outside a repository", async () => {
    git = fakeGit([{ args: [...HEAD_HASH_ARGS], fail: { code: 128, stderr: "not a git repository" } }]);
    expect(await buildStamp("/repo", day)).toBeNull();
  });

  it("answers null for an unusable hash, whatever git printed", async () => {
    for (const printed of ["", "  \n", "zzzzzzzz", "a1b2c3d", "a1b2c3d44"]) {
      git?.restore();
      git = fakeGit([{ args: [...HEAD_HASH_ARGS], stdout: printed }]);
      expect(await buildStamp("/repo", day), `printed: ${JSON.stringify(printed)}`).toBeNull();
    }
  });

  it("lower-cases a hash git printed in upper case", async () => {
    git = fakeGit([{ args: [...HEAD_HASH_ARGS], stdout: "A1B2C3D4" }]);
    expect(await buildStamp("/repo", day)).toBe("20260102-a1b2c3d4");
  });
});

// The version file beside the bundles: what the build writes (the writer's
// exact text) and what the server reads back from the build folder it serves.
// Plain files in a temp folder — no program starts (project rule).
describe("the version file beside the bundles", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  // A fresh temp folder, for one test.
  async function tempDir(): Promise<string> {
    dir = await mkdtemp(path.join(os.tmpdir(), "wicho-version-"));
    return dir;
  }

  it("reads back what the writer writes, verbatim", async () => {
    const folder = await tempDir();
    await writeFile(path.join(folder, VERSION_FILE), versionFileContents("20260102-a1b2c3d4"));
    expect(await readStampedVersion(folder)).toBe("20260102-a1b2c3d4");
    // The file sits beside the bundles under one known name, and its text is
    // one JSON object with the single `version` key.
    expect(VERSION_FILE).toBe("version.json");
    expect(JSON.parse(await readFile(path.join(folder, VERSION_FILE), "utf8"))).toEqual({ version: "20260102-a1b2c3d4" });
  });

  it("reads a null stamp as unknown, not an error", async () => {
    const folder = await tempDir();
    await writeFile(path.join(folder, VERSION_FILE), versionFileContents(null));
    expect(await readStampedVersion(folder)).toBeNull();
  });

  it("reads a missing file, folder or unreadable name as unknown", async () => {
    const folder = await tempDir();
    expect(await readStampedVersion(folder)).toBeNull();
    expect(await readStampedVersion(path.join(folder, "no-such-folder"))).toBeNull();
  });

  it("reads corrupt or off-shape content as unknown", async () => {
    const folder = await tempDir();
    const file = path.join(folder, VERSION_FILE);
    const bad = [
      "",
      "not json at all",
      "{ broken",
      "[]",
      '"20260102-a1b2c3d4"',
      "null",
      "{}",
      '{"version":""}',
      '{"version":20260102}',
      '{"version":"20260102-a1b2c3d"}', // too short a hash
      '{"version":"20260102-A1B2C3D4"}', // upper case is not the stamped shape
    ];
    for (const text of bad) {
      await writeFile(file, text);
      expect(await readStampedVersion(folder), `content: ${JSON.stringify(text)}`).toBeNull();
    }
  });
});