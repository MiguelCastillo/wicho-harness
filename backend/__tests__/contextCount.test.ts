import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The exact count of the system prompt and tools for the context popover. The
// provider is mocked: its counting call answers from the request's own parts.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { load, save } = await import("../sessions/store.ts");
const { contextCountRoutes, forgetCounts } = await import("../models/contextCount.ts");
const { mkdirSync, writeFileSync } = await import("node:fs");

const KEY = "sk-test-count-0123456789";

async function ask(id: string) {
  const req = Object.assign(Readable.from([]), { method: "POST", headers: { host: "127.0.0.1:1" } }) as unknown as IncomingMessage;
  const out = new PassThrough();
  let text = "";
  out.on("data", (d) => (text += d));
  const res = Object.assign(out, { statusCode: 200, setHeader() {} }) as unknown as ServerResponse;
  let status = 0;
  try {
    await contextCountRoutes({ req, res, parts: ["sessions", id, "context-count"], method: "POST", search: "" } as any);
    status = res.statusCode;
  } catch (e: any) {
    status = e.status;
  }
  return { status, body: text ? JSON.parse(text) : null, text };
}

function chat(id: string, over: Record<string, unknown> = {}) {
  const dir = `${dataDir(home.dir)}/sessions/${id}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    `${dir}/session.json`,
    JSON.stringify({
      id,
      title: "t",
      messages: [],
      connectorId: "c1",
      model: "m1",
      workingDir: null,
      persona: "Builder",
      personaText: "Be brief.",
      projectInstructions: null,
      usage: { contextTokens: 5000, outputTokens: 200, toolsInRequest: true, buckets: { system: 1000, tools: 1000, skills: 600, conversation: 2200 } },
      ...over,
    }),
  );
}

// The mocked provider: tokens = 10 for the baseline, plus 1 per 10 characters
// of system, plus 1 per 10 characters of the tools' JSON.
let calls: any[] = [];
let mode: "ok" | "fail" | "rate" | "nobody" = "ok";
function provider() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, headers: init.headers, body });
      if (mode === "fail") throw new Error("down");
      if (mode === "rate") return new Response("{}", { status: 429 });
      if (mode === "nobody") return new Response(JSON.stringify({ error: {} }), { status: 200 });
      const n = 10 + Math.round((body.system?.length ?? 0) / 10) + Math.round((body.tools ? JSON.stringify(body.tools).length : 0) / 10);
      return new Response(JSON.stringify({ input_tokens: n }), { headers: { "content-type": "application/json" } });
    }),
  );
}

beforeAll(async () => {
  await save({ ...(await load()), connectors: [{ id: "c1", name: "t", url: "http://127.0.0.1:1", apiKey: KEY, kind: "anthropic" }] });
});
beforeEach(() => {
  calls = [];
  mode = "ok";
  forgetCounts();
  provider();
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/sessions/<id>/context-count", () => {
  it("answers exact system and tools, and the rest of the real prompt split by the stored ratio", async () => {
    chat("a1");
    const { status, body, text } = await ask("a1");
    expect(status).toBe(200);
    expect(body.source).toBe("counted");
    expect(body.system).toBeGreaterThan(0);
    expect(body.tools).toBeGreaterThan(0);
    // real prompt = 5000 - 200; all four rows add up to it
    expect(body.system + body.tools + body.skills + body.conversation).toBe(4800);
    expect(body.skills / (body.skills + body.conversation)).toBeCloseTo(600 / 2800, 2);
    expect(text).not.toContain(KEY);
  });

  it("uses the stored connection and sends no conversation, with the key only in the request headers", async () => {
    chat("a2");
    await ask("a2");
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.url).toBe("http://127.0.0.1:1/v1/messages/count_tokens");
      expect(c.headers["x-api-key"]).toBe(KEY);
      expect(c.body.model).toBe("m1");
      expect(c.body.messages).toEqual([{ role: "user", content: "hi" }]);
    }
  });

  it("makes no second call when asked again, and asks again when the system prompt changes", async () => {
    chat("a3");
    await ask("a3");
    expect(calls).toHaveLength(3);
    const again = await ask("a3");
    expect(again.body.source).toBe("counted");
    expect(calls).toHaveLength(3);
    chat("a3", { personaText: "Be very very very brief, and answer in verse." });
    await ask("a3");
    expect(calls).toHaveLength(6);
  });

  it("works the rows out again from the current stored usage when the counts are cached", async () => {
    chat("a4");
    const first = await ask("a4");
    chat("a4", { usage: { contextTokens: 9000, outputTokens: 0, toolsInRequest: true, buckets: { system: 1000, tools: 1000, skills: 0, conversation: 7000 } } });
    const second = await ask("a4");
    expect(calls).toHaveLength(3);
    expect(second.body.system).toBe(first.body.system);
    expect(second.body.system + second.body.tools + second.body.skills + second.body.conversation).toBe(9000);
  });

  it("does not take tools off the prompt when the last request carried none", async () => {
    chat("a5", { usage: { contextTokens: 5000, outputTokens: 0, toolsInRequest: false, buckets: { system: 1000, tools: 1000, skills: 0, conversation: 3000 } } });
    const { body } = await ask("a5");
    expect(body.skills + body.conversation).toBe(5000 - body.system);
    expect(body.tools).toBeGreaterThan(0);
  });

  it("never goes below zero when the counts are larger than the prompt", async () => {
    chat("a6", { usage: { contextTokens: 10, outputTokens: 0, toolsInRequest: true, buckets: { system: 1, tools: 1, skills: 1, conversation: 1 } } });
    const { body } = await ask("a6");
    expect(body.skills).toBe(0);
    expect(body.conversation).toBe(0);
  });

  it("answers unavailable, never an error, when the provider is down, rate limited or answers nothing usable", async () => {
    for (const m of ["fail", "rate", "nobody"] as const) {
      chat(`b-${m}`);
      mode = m;
      forgetCounts();
      const { status, body } = await ask(`b-${m}`);
      expect(status).toBe(200);
      expect(body).toEqual({ source: "unavailable" });
    }
  });

  it("does not keep a failed count: the next open asks again", async () => {
    chat("a7");
    mode = "fail";
    await ask("a7");
    mode = "ok";
    expect((await ask("a7")).body.source).toBe("counted");
  });

  it("answers unavailable for a connection that can't count, and makes no call", async () => {
    await save({ ...(await load()), connectors: [...(await load()).connectors, { id: "c2", name: "l", url: "http://127.0.0.1:2", apiKey: "", kind: "llama", api: "openai" }] });
    chat("a8", { connectorId: "c2" });
    expect((await ask("a8")).body).toEqual({ source: "unavailable" });
    expect(calls).toHaveLength(0);
  });

  it("answers unavailable for a chat with no stored usage or no breakdown", async () => {
    chat("a9", { usage: null });
    chat("a10", { usage: { contextTokens: 5000, outputTokens: 0 } });
    expect((await ask("a9")).body).toEqual({ source: "unavailable" });
    expect((await ask("a10")).body).toEqual({ source: "unavailable" });
    expect(calls).toHaveLength(0);
  });

  it("is a 404 for a chat that doesn't exist", async () => {
    expect((await ask("nope")).status).toBe(404);
  });
});
