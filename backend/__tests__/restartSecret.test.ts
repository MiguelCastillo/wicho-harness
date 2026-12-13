import { describe, expect, it } from "vitest";
import { RESTART_PORT_ENV, RESTART_SECRET_ENV } from "../manager/main.ts";
import { restartManagerPort, restartSecret, takeRestartSecret } from "../platform/restartSecret.ts";

describe("the restart secret", () => {
  it("is kept in memory and removed from the environment", () => {
    const env: NodeJS.ProcessEnv = { [RESTART_SECRET_ENV]: "abc", [RESTART_PORT_ENV]: "5160", HTTP_PORT: "5166" };
    takeRestartSecret(env);
    expect(restartSecret()).toBe("abc");
    expect(restartManagerPort()).toBe(5160);
    expect(env).not.toHaveProperty(RESTART_SECRET_ENV);
    expect(env).not.toHaveProperty(RESTART_PORT_ENV);
    expect(env.HTTP_PORT).toBe("5166");
  });
  it("is nothing with no manager", () => {
    takeRestartSecret({ [RESTART_SECRET_ENV]: "abc" });
    const env: NodeJS.ProcessEnv = { [RESTART_PORT_ENV]: "5160" };
    takeRestartSecret(env);
    expect(restartSecret()).toBeUndefined();
    expect(restartManagerPort()).toBeUndefined();
    expect(env).not.toHaveProperty(RESTART_PORT_ENV);
  });
  it("is nothing when the variable is empty", () => {
    const env: NodeJS.ProcessEnv = { [RESTART_SECRET_ENV]: "" };
    takeRestartSecret(env);
    expect(restartSecret()).toBeUndefined();
    expect(env).not.toHaveProperty(RESTART_SECRET_ENV);
  });
  it("goes to the manager's default port when none or a bad one was given", () => {
    takeRestartSecret({ [RESTART_SECRET_ENV]: "abc" });
    expect(restartManagerPort()).toBe(5170);
    takeRestartSecret({ [RESTART_SECRET_ENV]: "abc", [RESTART_PORT_ENV]: "nope" });
    expect(restartManagerPort()).toBe(5170);
  });
});
