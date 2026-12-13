// The dev-only restart tool (dev/tools/restart.ts), through the real registry
// and tool route, with the manager's answer faked at the audited fetch.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, runKind } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  runKind: { value: null as "plan" | "turn" | null },
}));
vi.mock("../io/fetch.ts", () => ({ auditedFetch: fetchMock }));
vi.mock("../sessions/runners.ts", async (original) => ({
  ...(await original<object>()),
  runKindOf: () => runKind.value,
}));

const { loadExtraTools, toolRoutes, toolSpecs } = await import("../tools/tools.ts");
const { takeRestartSecret } = await import("../platform/restartSecret.ts");
const { RESTART_PORT_ENV, RESTART_SECRET_ENV } = await import("../manager/main.ts");
const { RESTART_SECRET_HEADER } = await import("../manager/http.ts");
const { countBuckets } = await import("../../shared/harness/index.ts");

await loadExtraTools();

const call = async (body: object) => {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts: ["tools", "call"], method: "POST", search: "" });
  return JSON.parse(text);
};

const restart = (approved?: unknown) =>
  call({ name: "restart_wicho", arguments: { reason: "The server code changed." }, chatId: "chat-1", attachments: [], approved });

// Asks, then answers the approval the tool asked for, as the user would.
const approvedRestart = async () => {
  const asked = await restart();
  expect(asked.needsApproval).toBeDefined();
  return restart(asked.needsApproval);
};

const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  fetchMock.mockReset();
  runKind.value = null;
  takeRestartSecret({ [RESTART_SECRET_ENV]: "s3cret", [RESTART_PORT_ENV]: "5160" });
});

describe("the restart tool", () => {
  it("is in the registry, in an existing group, marked to end the reply", () => {
    const tool = toolSpecs().find((t) => t.name === "restart_wicho");
    expect(tool).toMatchObject({ group: "terminal", effect: "change", endsReply: true });
  });

  it("asks the user first, with the reason, and sends nothing before the answer", async () => {
    const asked = await restart();
    expect(asked.needsApproval).toMatchObject({ type: "command", reason: "The server code changed." });
    expect(asked.needsApproval.command).toContain("http://127.0.0.1:5160/restart");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("on 202 sends the secret to the manager's port and ends the reply", async () => {
    fetchMock.mockResolvedValue(answer(202, { restarting: true, inSeconds: 2 }));
    const done = await approvedRestart();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init, why] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:5160/restart");
    expect(init).toMatchObject({ method: "POST", headers: { [RESTART_SECRET_HEADER]: "s3cret" } });
    expect(why).toEqual({ why: "manager.restart" });
    expect(done.result).toMatch(/^wicho is restarting/);
    expect(done.result).toContain("This reply ends now");
    expect(done.endsReply).toBe(true);
  });

  it("on 409 says a restart is already under way, and the reply goes on", async () => {
    fetchMock.mockResolvedValue(answer(409, { error: "already restarting" }));
    const done = await approvedRestart();
    expect(done.result).toMatch(/^Error: a restart is already under way/);
    expect(done.endsReply).toBeUndefined();
  });

  it("on 403 says the secret was refused and the user restarts it", async () => {
    fetchMock.mockResolvedValue(answer(403, { error: "Restarts go through wicho's restart tool" }));
    const done = await approvedRestart();
    expect(done.result).toMatch(/^Error: the restart manager refused/);
    expect(done.result).toContain("restart it themselves");
    expect(done.endsReply).toBeUndefined();
  });

  it("with a refused connection says the manager didn't answer", async () => {
    fetchMock.mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    const done = await approvedRestart();
    expect(done.result).toMatch(/^Error: the restart manager on 127\.0\.0\.1:5160 didn't answer \(ECONNREFUSED\)/);
    expect(done.endsReply).toBeUndefined();
  });

  it("with any other answer passes on the manager's words", async () => {
    fetchMock.mockResolvedValue(answer(500, { error: "boom" }));
    const done = await approvedRestart();
    expect(done.result).toMatch(/^Error: the restart manager answered 500: boom\./);
  });

  it("without a manager's secret refuses before asking the user", async () => {
    takeRestartSecret({});
    const done = await restart();
    expect(done.needsApproval).toBeUndefined();
    expect(done.result).toMatch(/^Error: this wicho wasn't started by the restart manager/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("in a plan step refuses before asking the user: a restart belongs to the chat", async () => {
    runKind.value = "plan";
    const done = await restart();
    expect(done.needsApproval).toBeUndefined();
    expect(done.result).toMatch(/^Error: a restart belongs to the chat/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("in a chat reply goes ahead", async () => {
    runKind.value = "turn";
    expect((await restart()).needsApproval).toBeDefined();
  });

  it("counts its definition in the tools bucket and its result in the conversation bucket", () => {
    const tool = toolSpecs().find((t) => t.name === "restart_wicho")!;
    const empty = countBuckets("", undefined, []);
    const defined = countBuckets("", [tool.definition], []);
    expect(defined.tools).toBeGreaterThan(empty.tools);
    expect({ ...defined, tools: empty.tools }).toEqual(empty);
    const result = countBuckets("", undefined, [
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "restart_wicho", arguments: "{}" }] },
      { role: "tool", content: "wicho is restarting".repeat(20), toolCallId: "c1" },
    ]);
    expect(result.conversation).toBeGreaterThan(0);
    expect(result.skills).toBe(0);
  });
});
