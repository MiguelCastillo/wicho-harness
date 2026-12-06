// The verify route (POST /api/sessions/:id/verify) and the flow behind the
// page's Verify button: it checks one saved reply with the same check the turn
// loop runs, stamps the verdict on the message, and when the verdict says FIX
// sends the correction prompt so a new reply streams in. The model's answers
// are faked, so no model is needed.
import { beforeEach, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real data folder. The session
// files themselves are held in memory (see memorySessions.ts).
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

const { mockStream, mockStartTurn, mockGetToolContext, mockWithholds } = vi.hoisted(() => ({
  mockStream: vi.fn(),
  mockStartTurn: vi.fn(),
  mockGetToolContext: vi.fn(),
  mockWithholds: vi.fn(),
}));

vi.mock("../../shared/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/api")>();
  return {
    ...actual,
    streamChat: mockStream,
    getConnectors: async () => ({ connectors: [{ id: "c-1", name: "C", url: "http://x", hasKey: true, kind: "llama", api: "openai" }] }),
    getToolContext: mockGetToolContext,
    modelWithholdsTools: mockWithholds,
  };
});
vi.mock("../sessions/runStart.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sessions/runStart.ts")>();
  return { ...actual, startTurnFromOptions: mockStartTurn };
});

import { fileOf, putFile } from "./memorySessions.ts";
import { sessionCall } from "./createChat.ts";

// A saved chat with one question and one reply. The reply sits at index 1.
function chat(extra: Record<string, unknown> = {}) {
  putFile("a", {
    id: "a",
    title: "T",
    connectorId: "c-1",
    model: "m-1",
    messages: [
      { role: "user", content: "What is 2 + 2?" },
      { role: "assistant", content: "It is 4." },
    ],
    contextStart: 0,
    attachments: [],
    workingDir: "/work",
    revision: 1,
    ...extra,
  });
}

// What the verification model answers: one round, no tool calls, this text.
const answerWith = (text: string) => mockStream.mockImplementation(async (_req: any, onDelta: any) => {
  onDelta({ content: text });
  return { toolCalls: [], usage: undefined };
});

beforeEach(() => {
  mockStream.mockReset();
  mockStartTurn.mockReset();
  mockGetToolContext.mockReset();
  mockWithholds.mockReset();
  mockGetToolContext.mockResolvedValue({ definitions: [{ function: { name: "read_file" } }, { function: { name: "write_file" } }] });
  mockWithholds.mockResolvedValue(false);
});

describe("the verify route", () => {
  it("refuses a chat that doesn't exist", async () => {
    const r = await sessionCall("POST", ["gone", "verify"], { messageIndex: 0 });
    expect(r.status).toBe(404);
  });

  it("refuses a message index that isn't a whole number of 0 or more", async () => {
    chat();
    expect((await sessionCall("POST", ["a", "verify"], { messageIndex: -1 })).status).toBe(400);
    expect((await sessionCall("POST", ["a", "verify"], { messageIndex: 1.5 })).status).toBe(400);
    expect((await sessionCall("POST", ["a", "verify"], {})).status).toBe(400);
  });

  it("refuses a message that isn't a reply", async () => {
    chat();
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 0 });
    expect(r.status).toBe(400);
    expect(r.body.reason).toBe("not a reply");
  });

  it("re-verifies a reply that was already verified", async () => {
    chat({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a", answerCheck: { verdict: "ok" } }] });
    answerWith("FIX: something changed");
    mockStartTurn.mockResolvedValue({ ok: true });
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: "a", verdict: "fix" });
    const saved = fileOf("a");
    expect(saved.messages[1].answerCheck.verdict).toBe("fix");
    expect(mockStartTurn).toHaveBeenCalledTimes(1);
  });

  it("refuses when the chat has no stored model", async () => {
    chat({ connectorId: undefined, model: undefined });
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("no model");
  });

  it("refuses when the stored connection is gone from the list", async () => {
    chat({ connectorId: "gone" });
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("no connector");
  });

  it("refuses when the reply has no question before it", async () => {
    putFile("a", {
      id: "a", connectorId: "c-1", model: "m-1", revision: 1,
      messages: [{ role: "assistant", content: "a" }],
    });
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 0 });
    expect(r.status).toBe(400);
    expect(r.body.reason).toBe("no question");
  });
});

describe("the verification flow", () => {
  it("an OK verdict is stamped on the reply and starts no new turn", async () => {
    chat();
    answerWith("OK");
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: "a", verdict: "ok" });
    const saved = fileOf("a");
    expect(saved.messages[1].answerCheck.verdict).toBe("ok");
    expect(saved.messages[1].answerChecking).toBeUndefined();
    expect(mockStartTurn).not.toHaveBeenCalled();
  });

  it("an unclear verdict is stamped and starts no new turn", async () => {
    chat();
    answerWith("Maybe, not sure.");
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.body.verdict).toBe("unclear");
    expect(fileOf("a").messages[1].answerCheck.verdict).toBe("unclear");
    expect(mockStartTurn).not.toHaveBeenCalled();
  });

  it("a FIX verdict is stamped and sends the correction prompt", async () => {
    chat();
    answerWith("FIX: the number is wrong");
    mockStartTurn.mockResolvedValue({ ok: true });
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.body.verdict).toBe("fix");
    expect(fileOf("a").messages[1].answerCheck.verdict).toBe("fix");
    expect(mockStartTurn).toHaveBeenCalledTimes(1);
    const [id, prompt, options] = mockStartTurn.mock.calls[0];
    expect(id).toBe("a");
    expect(prompt).toContain("the number is wrong");
    expect(prompt).toContain("What is 2 + 2?");
    expect(prompt).toContain("answer that question fully first");
    expect(options).toMatchObject({ connectorId: "c-1", model: "m-1" });
  });

  it("the check reads with the read-only tools only", async () => {
    chat();
    answerWith("OK");
    await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    const sent = mockStream.mock.calls[0][0];
    expect(sent.tools.map((t: any) => t.function.name)).toEqual(["read_file"]);
  });

  it("a failed check clears the checking flag and reports the error", async () => {
    chat();
    mockStream.mockRejectedValue(new Error("model unreachable"));
    const r = await sessionCall("POST", ["a", "verify"], { messageIndex: 1 });
    expect(r.status).toBe(500);
    expect(r.body.error).toContain("model unreachable");
    expect(fileOf("a").messages[1].answerChecking).toBeUndefined();
    expect(fileOf("a").messages[1].answerCheck).toBeUndefined();
  });
});