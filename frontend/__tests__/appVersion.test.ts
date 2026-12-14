// The page's version label: the injected stamp, checked for shape, or null.
// The test build injects no stamp (the config skips git under VITEST), so the
// injected value here is the literal null — unknown answers null.
import { describe, expect, it } from "vitest";

import { appVersion, asAppVersion } from "../lib/appVersion";

describe("asAppVersion", () => {
  it("keeps a value shaped like a build version", () => {
    expect(asAppVersion("20260102-a1b2c3d4")).toBe("20260102-a1b2c3d4");
  });

  it("answers null for anything else", () => {
    expect(asAppVersion(null)).toBeNull();
    expect(asAppVersion(undefined)).toBeNull();
    expect(asAppVersion(42)).toBeNull();
    expect(asAppVersion("")).toBeNull();
    expect(asAppVersion("20260102-a1b2c3d")).toBeNull(); // hash too short
    expect(asAppVersion("2026-01-02-a1b2c3d4")).toBeNull(); // date not compact
    expect(asAppVersion("20260102-A1B2C3D4")).toBeNull(); // not lower-case hex
    expect(asAppVersion("20260102-zzzzzzzz")).toBeNull(); // not hex
  });
});

describe("appVersion", () => {
  it("answers null when no build stamped the bundle (the test build injects none)", () => {
    expect(appVersion()).toBeNull();
  });
});