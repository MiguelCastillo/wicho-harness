import { afterEach, describe, expect, it, vi } from "vitest";
import { modelAnswer } from "./capabilityFixtures";
import { streamChat } from "../api";
import type { ChatMessage } from "../types/index";
import { STEP_REPORTS_INTRO } from "../harness/index";

// A request after a finished plan sends one report per step in place of the
// steps' messages (planReports.ts), and the turn's tool-result cut, counted on
// the full history, still lands on the same results.

function serve() {
  const requests: any[] = [];
  vi.stubGlobal("location", { origin: "http://test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const asked = modelAnswer(String(url instanceof Request ? url.url : url), init?.method);
      if (asked) return asked;
      requests.push(JSON.parse(String(init?.body ?? "{}")));
      const chunks = [{ choices: [{ delta: { content: "ok" } }] }, { choices: [{ delta: {} }], timings: { cache_n: 0, prompt_n: 10, predicted_n: 1 } }];
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }),
  );
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

const base = { connectorId: "c1", model: "qwen", api: "openai" as const, kind: "llama" as const, purpose: { kind: "reply" as const, round: 0 } };
const run = (req: object) => streamChat({ ...base, ...req } as any, () => {}, new AbortController().signal);

const call = (id: string, planStep?: string): ChatMessage => ({ role: "assistant", content: "", toolCalls: [{ id, name: "read_file", arguments: `{"path":"${id}"}` }], ...(planStep ? { planStep } : {}) });
const result = (id: string, fill: string, planStep?: string): ChatMessage => ({ role: "tool", toolCallId: id, content: fill.repeat(2000), ...(planStep ? { planStep } : {}) });

// Results in order: a1 (before the plan), s1 (step 1), s2 (step 2), b1 (after).
const history: ChatMessage[] = [
  { role: "system", content: "S" },
  { role: "user", content: "make a plan" },
  call("a1"),
  result("a1", "A"),
  { role: "assistant", content: "planned" },
  { role: "user", content: "Do step 1", planStep: "st1" },
  call("s1", "st1"),
  result("s1", "X", "st1"),
  { role: "assistant", content: "step 1 done", planStep: "st1" },
  { role: "user", content: "Do step 2", planStep: "st2" },
  call("s2", "st2"),
  result("s2", "Y", "st2"),
  { role: "assistant", content: "step 2 done", planStep: "st2" },
  { role: "user", content: "what now?" },
  call("b1"),
  result("b1", "B"),
  { role: "user", content: "and then?" },
];
const reports = [
  { stepId: "st1", text: "Step 1 (done): read it\nLast words: step 1 done" },
  { stepId: "st2", text: "Step 2 (done): read more\nLast words: step 2 done" },
];

describe("streamChat with step reports", () => {
  it("sends one report message and none of the steps' calls or results", async () => {
    const requests = serve();
    await run({ messages: history, stepReports: reports });
    const sent: any[] = requests[0].messages;
    const report = sent.filter((m) => typeof m.content === "string" && m.content.startsWith(STEP_REPORTS_INTRO));
    expect(report).toHaveLength(1);
    expect(report[0].role).toBe("user");
    expect(report[0].content).toContain("Step 1 (done): read it");
    expect(report[0].content).toContain("Step 2 (done): read more");
    const ids = JSON.stringify(sent);
    expect(ids).not.toContain('"s1"');
    expect(ids).not.toContain('"s2"');
    expect(ids).not.toContain("Do step 1");
    expect(ids).not.toContain("X".repeat(100));
    // The messages around the plan stay, in order.
    const texts = sent.map((m) => m.content).filter((c) => typeof c === "string");
    expect(texts.indexOf("planned")).toBeLessThan(texts.indexOf(report[0].content));
    expect(texts.indexOf(report[0].content)).toBeLessThan(texts.indexOf("what now?"));
  });

  it("moves the turn's cut so it still leaves out the same surviving results", async () => {
    const requests = serve();
    // Counted on the full history, 3 = a1, s1 and s2: the steps' two go with
    // the reports, so only a1 is left out and b1 is still sent whole.
    const reply = await run({ messages: history, stepReports: reports, clearCount: 3 });
    const results: any[] = requests[0].messages.filter((m: any) => m.role === "tool");
    expect(results.map((m) => m.tool_call_id)).toEqual(["a1", "b1"]);
    expect(results[0].content).not.toContain("A".repeat(100));
    expect(results[1].content).toBe("B".repeat(2000));
    expect(reply.usage!.clearedResults).toBe(1);
  });

  it("sends the messages as they are without reports", async () => {
    const requests = serve();
    await run({ messages: history, clearCount: 1 });
    const results: any[] = requests[0].messages.filter((m: any) => m.role === "tool");
    expect(results.map((m) => m.tool_call_id)).toEqual(["a1", "s1", "s2", "b1"]);
    expect(JSON.stringify(requests[0].messages)).not.toContain(STEP_REPORTS_INTRO);
  });
});
