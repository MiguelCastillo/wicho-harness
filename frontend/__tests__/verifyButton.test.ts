// The Verify button on a model reply: it shows only on replies (never a user
// message or a side question's answer), it shows a spinner and stays disabled
// while its verification runs, and clicking it asks the server to verify that
// reply through the shared client.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const chat = readFileSync(new URL("../components/chat/Chat.tsx", import.meta.url), "utf8");

describe("the Verify button in the chat", () => {
  it("sits in the reply's button row, next to Copy and Reply", () => {
    const tools = chat.slice(chat.indexOf("const replyTools"), chat.indexOf("// What goes inside the card"));
    expect(tools).toContain('label="Copy"');
    expect(tools).toContain('label="Reply"');
    expect(tools).toContain('label={verifying ? "Verifying" : "Verify"}');
    // The row is only drawn for a reply: it starts with !isUser.
    expect(chat).toMatch(/const replyTools =\s*\n\s*!isUser && !streaming && replyText \? \(/);
  });

  it("is not drawn for a side question's answer", () => {
    expect(chat).toMatch(/\{onVerify && !isAside && \(/);
  });

  it("shows a spinner and stays disabled while its verification runs", () => {
    expect(chat).toMatch(/icon=\{verifying \? <CircularProgress size="0\.875rem" \/> : <FactCheckOutlinedIcon \/>\}/);
    expect(chat).toMatch(/disabled=\{verifying\}/);
  });

  it("is absent while a plan runs, like Reply", () => {
    expect(chat).toMatch(/onReply=\{planRunning \? undefined : bubbleActions\.reply\}/);
    expect(chat).toMatch(/onVerify=\{planRunning \? undefined : bubbleActions\.verify\}/);
  });

  it("tracks one reply being verified and clears it when the server answers", () => {
    expect(chat).toMatch(/const \[verifying, setVerifying\] = useState<number \| null>\(null\)/);
    expect(chat).toMatch(/setVerifying\(start\)/);
    expect(chat).toMatch(/\.finally\(\(\) => setVerifying\(\(now\) => \(now === start \? null : now\)\)\)/);
  });

  it("refuses to start when one is already running or a reply is being written", () => {
    expect(chat).toMatch(/if \(verifying !== null \|\| runActive\) return;/);
  });
});

// The client call itself: verifyReply posts to the session's verify route with
// the reply's message index, the way the page's button asks for it.
const { verifyReply } = await import("../../shared/api");

describe("the verify button's server call", () => {
  const sent: { method: string; url: string; body: any }[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
        return { ok: true, status: 200, statusText: "", json: async () => ({ ok: true, verdict: "ok" }) } as Response;
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("posts the reply's index to the session's verify route", async () => {
    const r = await verifyReply("a", 3);
    expect(sent.map((x) => `${x.method} ${x.url}`)).toEqual(["POST /api/sessions/a/verify"]);
    expect(sent[0].body).toEqual({ messageIndex: 3 });
    expect(r).toEqual({ ok: true, verdict: "ok" });
  });
});