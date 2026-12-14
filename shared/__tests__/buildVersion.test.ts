import { describe, expect, it } from "vitest";

import { HEAD_HASH_ARGS, buildVersion, compactDate, isBuildVersion } from "../lib/buildVersion.ts";

// The hash reader is injected, so these tests fake git with a plain function:
// no test starts a program (project rule). A wiring that goes through
// runGit is exercised by its own tests with fakeGit.

const REPO = "/somewhere/repo";

function reader(answer: string | null | Error) {
  return async (repoDir: string): Promise<string | null> => {
    expect(repoDir).toBe(REPO); // the reader is asked in the repo folder
    if (answer instanceof Error) throw answer;
    return answer;
  };
}

// A fixed clock, so the date half is exact: 14 December 2026, local time.
const BUILD_DAY = new Date(2026, 11, 14, 9, 30);

describe("buildVersion", () => {
  it("makes <YYYYMMDD>-<8-char-hash> from the day and HEAD's hash", async () => {
    const version = await buildVersion({ repoDir: REPO, readHeadHash: reader("a1b2c3d4\n"), now: BUILD_DAY });
    expect(version).toBe("20261214-a1b2c3d4");
  });

  it("accepts the hash with or without git's trailing newline, any case", async () => {
    for (const raw of ["a1b2c3d4", "a1b2c3d4\n", "  A1B2C3D4  "]) {
      const version = await buildVersion({ repoDir: REPO, readHeadHash: reader(raw), now: BUILD_DAY });
      expect(version).toBe("20261214-a1b2c3d4");
    }
  });

  it("is null when git answers null (not a repository)", async () => {
    const version = await buildVersion({ repoDir: REPO, readHeadHash: reader(null), now: BUILD_DAY });
    expect(version).toBe(null);
  });

  it("is null when git fails (throws)", async () => {
    const version = await buildVersion({ repoDir: REPO, readHeadHash: reader(new Error("git: not found")), now: BUILD_DAY });
    expect(version).toBe(null);
  });

  it("is null when git prints nothing usable", async () => {
    for (const raw of ["", "   ", "abc", "a1b2c3d", "a1b2c3d4e", "zzzzzzzz"]) {
      const version = await buildVersion({ repoDir: REPO, readHeadHash: reader(raw), now: BUILD_DAY });
      expect(version).toBe(null);
    }
  });

  it("never invents a version: the answer is either the pair or null", async () => {
    const withGit = await buildVersion({ repoDir: REPO, readHeadHash: reader("deadbeef"), now: BUILD_DAY });
    const withoutGit = await buildVersion({ repoDir: REPO, readHeadHash: reader(null), now: BUILD_DAY });
    expect(withGit).toMatch(/^20261214-deadbeef$/);
    expect(withoutGit).toBe(null);
  });

  it("defaults the clock to now when the caller gives none", async () => {
    const version = await buildVersion({ repoDir: REPO, readHeadHash: reader("a1b2c3d4") });
    expect(version).toMatch(new RegExp(`^${compactDate(new Date())}-a1b2c3d4$`));
  });
});

describe("compactDate", () => {
  it("pads month and day to two digits", () => {
    expect(compactDate(new Date(2026, 0, 5, 0, 0))).toBe("20260105");
  });

  it("reads the date in the builder's local time", () => {
    // 23:30 on 14 December local stays the 14th, whatever the zone.
    expect(compactDate(new Date(2026, 11, 14, 23, 30))).toBe("20261214");
  });
});

describe("isBuildVersion", () => {
  it("recognises the shape the generator makes", () => {
    expect(isBuildVersion("20261214-a1b2c3d4")).toBe(true);
    expect(isBuildVersion("20261214-abcdef01")).toBe(true);
  });

  it("refuses anything else", () => {
    for (const bad of ["", "2026-12-14-a1b2c3d4", "20261214-a1b2c3d", "20261214-a1b2c3d45", "20261214-z1b2c3d4", "a1b2c3d4-20261214"]) {
      expect(isBuildVersion(bad)).toBe(false);
    }
  });
});

describe("HEAD_HASH_ARGS", () => {
  it("is the one question every wiring asks: rev-parse --short=8 HEAD", () => {
    expect(HEAD_HASH_ARGS).toEqual(["rev-parse", "--short=8", "HEAD"]);
  });
});