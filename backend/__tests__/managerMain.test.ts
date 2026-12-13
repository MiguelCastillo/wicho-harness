import { describe, expect, it } from "vitest";
import { appEnvironment, makeRestartSecret, managerPortIsInvalid, readManagerPort, RESTART_PORT_ENV, RESTART_SECRET_ENV } from "../manager/main.ts";

describe("manager entry point settings", () => {
  it("defaults to 5170", () => {
    expect(readManagerPort({})).toBe(5170);
    expect(readManagerPort({ MANAGER_PORT: "" })).toBe(5170);
  });
  it("reads MANAGER_PORT", () => {
    expect(readManagerPort({ MANAGER_PORT: "5160" })).toBe(5160);
  });
  it("falls back on a bad value and says so", () => {
    expect(readManagerPort({ MANAGER_PORT: "abc" })).toBe(5170);
    expect(readManagerPort({ MANAGER_PORT: "70000" })).toBe(5170);
    expect(managerPortIsInvalid({ MANAGER_PORT: "abc" })).toBe(true);
    expect(managerPortIsInvalid({ MANAGER_PORT: "5160" })).toBe(false);
    expect(managerPortIsInvalid({})).toBe(false);
  });
  it("passes the app's ports through and keeps MANAGER_PORT out", () => {
    const env = appEnvironment({ HTTPS_PORT: "5167", HTTP_PORT: "5166", MANAGER_PORT: "5160" });
    expect(env.HTTPS_PORT).toBe("5167");
    expect(env.HTTP_PORT).toBe("5166");
    expect(env.MANAGER_PORT).toBeUndefined();
  });
  it("makes a fresh random restart secret each start", () => {
    const a = makeRestartSecret();
    const b = makeRestartSecret();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
  it("hands the app its own restart secret, never one inherited from outside", () => {
    expect(RESTART_SECRET_ENV).toBe("WICHO_RESTART_SECRET");
    const given = appEnvironment({ HTTP_PORT: "5166" }, "abc");
    expect(given[RESTART_SECRET_ENV]).toBe("abc");
    const replaced = appEnvironment({ [RESTART_SECRET_ENV]: "from-outside" }, "mine");
    expect(replaced[RESTART_SECRET_ENV]).toBe("mine");
    const none = appEnvironment({ [RESTART_SECRET_ENV]: "from-outside" });
    expect(none).not.toHaveProperty(RESTART_SECRET_ENV);
  });
  it("hands the app its own port with the secret, never one inherited from outside", () => {
    expect(RESTART_PORT_ENV).toBe("WICHO_RESTART_PORT");
    expect(appEnvironment({ MANAGER_PORT: "5160" }, "abc", 5160)[RESTART_PORT_ENV]).toBe("5160");
    expect(appEnvironment({ [RESTART_PORT_ENV]: "1234" }, "abc", 5160)[RESTART_PORT_ENV]).toBe("5160");
    expect(appEnvironment({ [RESTART_PORT_ENV]: "1234" })).not.toHaveProperty(RESTART_PORT_ENV);
  });
});
