// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material";
import WireViewer, { SERVER_SIDE_LABEL, THIS_SIDE_LABEL, matchedLine, noPreviousNote, previousReply, wireRecordingHash, wireRoute } from "../components/wire/WireViewer";
import { type ConversationDifference, EMPTY_REPLY_NOTE, NO_REPLY_NOTE } from "../../shared/lib/conversationDiff";
import type { WireRecordingDetail } from "../../shared/api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.unstubAllGlobals();
});

const summary = (over: Record<string, unknown>) => ({
  chat: "no-chat",
  chatTitle: null,
  id: "r",
  startedAt: "2025-01-01T10:00:00.000Z",
  endedAt: "2025-01-01T10:00:02.000Z",
  connector: "llama",
  method: "POST",
  path: "/v1/messages",
  model: "qwen",
  keep: false,
  status: 200,
  outcome: "done",
  requestBytes: 10,
  responseBytes: 20,
  chunks: 3,
  droppedHeaders: { request: 2, response: 1 },
  tokens: { input: 5, cacheRead: 0, cacheWrite: 0, output: 7 },
  stopReason: "end_turn",
  ...over,
});

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

async function mount(
  hash: string,
  answer: (url: string, init?: { method?: string; body?: string }) => Response,
  opts: { narrow?: boolean } = {},
) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => answer(url, { method: init?.method, body: typeof init?.body === "string" ? init.body : undefined }));
  // The only media query the page asks is the phone breakpoint; the stub makes
  // the width each test sees explicit instead of whatever jsdom reports.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: opts.narrow === true,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ThemeProvider theme={createTheme()}>
        <WireViewer hash={hash} />
      </ThemeProvider>,
    ),
  );
  await act(async () => {});
}

describe("wire recordings viewer", () => {
  it("reads its address: the list, or one recording by chat and id", () => {
    expect(wireRoute("#/wire")).toBeNull();
    expect(wireRoute(wireRecordingHash("c-1", "r 2"))).toEqual({ chat: "c-1", id: "r 2" });
    expect(wireRoute("#/wire/%E0%A4%A/x")).toBeNull();
  });

  it("lists recordings grouped by chat, newest first, linked to each one, and filters by chat", async () => {
    const recordings = [
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r3", startedAt: "2025-01-01T12:00:00.000Z", model: "claude-x", keep: true }),
      summary({ id: "r2", startedAt: "2025-01-01T11:00:00.000Z" }),
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", startedAt: "2025-01-01T10:00:00.000Z" }),
    ];
    await mount("#/wire", () => Response.json({ recordings }));
    const groups = [...document.querySelectorAll("[data-wire-chat]")].map((g) => g.getAttribute("data-wire-chat"));
    expect(groups).toEqual(["c1", "no-chat"]);
    const ids = [...document.querySelectorAll("[data-wire-id]")].map((a) => a.getAttribute("data-wire-id"));
    expect(ids).toEqual(["r3", "r1", "r2"]);
    expect(document.querySelector('[data-wire-id="r3"]')?.getAttribute("href")).toBe("#/wire/c1/r3");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Fix the bug");
    expect(text).toContain("No chat");
    expect(text).toContain("5 in · 7 out");
    expect(text).toContain("kept");

    // The chat filter's Keep all / Delete all buttons are gone: with a chat
    // picked, "Select all" picks its recordings and the selection bar then
    // offers Keep and Delete, so both stay two taps away.
    expect(document.querySelector("[data-wire-keep-all]")).toBeNull();
    const picker = document.querySelector('[role="combobox"]') as HTMLElement;
    await act(async () => picker.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith("No chat")) as HTMLElement;
    await act(async () => option.click());
    expect([...document.querySelectorAll("[data-wire-id]")].map((a) => a.getAttribute("data-wire-id"))).toEqual(["r2"]);
    // Wide screens keep the bar up with Select all at its left end even with
    // nothing picked; with the chat's only recording unpicked it is unchecked.
    expect((document.querySelector('[data-wire-select-all] input') as HTMLInputElement).checked).toBe(false);
    await act(async () => (document.querySelector('[data-wire-select="r2"]') as HTMLElement).click());
    expect((document.querySelector('[data-wire-select="r2"] input') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('[data-wire-select-all] input') as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector("[data-wire-keep-selection]")).toBeTruthy();
    expect(document.querySelector("[data-wire-delete-selection]")).toBeTruthy();
  });

  it("says how to start recording when there are none", async () => {
    await mount("#/wire", () => Response.json({ recordings: [] }));
    expect(document.body.textContent).toContain("Turn on Record model traffic in Settings → Dev");
  });

  it("shows kept and when unkept ones will be removed, and keeps or deletes a chat's recordings through selection", async () => {
    let recordings = [
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r2", startedAt: "2025-01-01T12:00:00.000Z" }),
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", startedAt: "2025-01-01T10:00:00.000Z", keep: true }),
    ];
    const calls: { method?: string; url: string; body?: string }[] = [];
    await mount("#/wire", (url, init) => {
      calls.push({ method: init?.method, url, body: init?.body });
      if (url === "/api/wire") return Response.json({ recordings });
      const keep = url.match(/^\/api\/wire\/c1\/(r\d)\/keep$/);
      if (keep && init?.method === "PUT") {
        const value = JSON.parse(init.body ?? "{}").keep === true;
        recordings = recordings.map((r) => (r.id === keep[1] ? { ...r, keep: value } : r));
        return Response.json({ keep: value });
      }
      const del = url.match(/^\/api\/wire\/c1\/(r\d)$/);
      if (del && init?.method === "DELETE") {
        recordings = recordings.filter((r) => r.id !== del[1]);
        return Response.json({ deleted: 1 });
      }
      throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
    });
    const text = document.body.textContent ?? "";
    // The unkept one says when the cleanup will remove it (3 days after it
    // started, the rule the cleanup uses); the kept one says it is kept.
    const removal = new Date(Date.parse("2025-01-01T12:00:00.000Z") + 3 * 24 * 60 * 60 * 1000).toLocaleDateString();
    expect(text).toContain(`auto-deletes ${removal}`);
    expect(text).toContain("kept — never auto-deleted");

    // The old Keep all / Delete all buttons are gone. Select all picks the
    // chat's recordings, and the bar's Keep marks every pick: keep-all is two
    // taps away, one per recording.
    expect(document.querySelector("[data-wire-keep-all]")).toBeNull();
    expect(document.querySelector("[data-wire-delete-chat]")).toBeNull();
    // "Select all" shows once a row is picked, then picks the rest.
    await act(async () => (document.querySelector('[data-wire-select="r1"]') as HTMLElement).click());
    await act(async () => (document.querySelector("[data-wire-select-all]") as HTMLElement).click());
    expect((document.querySelector('[data-wire-select="r1"] input') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('[data-wire-select="r2"] input') as HTMLInputElement).checked).toBe(true);

    // Keep marks both picks, the list reloads, and the bar now offers to
    // unmark them; clicking again unmarks both.
    const keepSel = () => document.querySelector("[data-wire-keep-selection]") as HTMLElement;
    expect(keepSel().textContent).toBe("Keep");
    await act(async () => keepSel().click());
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r1/keep", body: JSON.stringify({ keep: true }) });
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r2/keep", body: JSON.stringify({ keep: true }) });
    expect(keepSel().textContent).toBe("Stop keeping");
    await act(async () => keepSel().click());
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r1/keep", body: JSON.stringify({ keep: false }) });
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r2/keep", body: JSON.stringify({ keep: false }) });

    // Delete asks first, in a dialog; confirming deletes the picks — which
    // are the whole chat, so delete-all is two taps away too.
    await act(async () => (document.querySelector("[data-wire-delete-selection]") as HTMLElement).click());
    expect(document.body.textContent).toContain("Delete these recordings?");
    expect(document.querySelector('[data-wire-chat="c1"]')).toBeTruthy();
    await act(async () => (document.querySelector("[data-wire-confirm-delete]") as HTMLElement).click());
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/wire/c1/r1", body: undefined });
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/wire/c1/r2", body: undefined });
    expect(document.querySelector('[data-wire-chat="c1"]')).toBeNull();
  });

  it("keeps and deletes one recording from its page", async () => {
    let kept = false;
    const calls: { method?: string; url: string; body?: string }[] = [];
    const detail = () =>
      Response.json({
        ...summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", keep: kept }),
        request: { headers: {}, droppedHeaders: 0, bytes: 1, base64: b64(JSON.stringify({ model: "claude-x", messages: [] })) },
        response: null,
        chunkTimes: [],
      });
    await mount(wireRecordingHash("c1", "r1"), (url, init) => {
      calls.push({ method: init?.method, url, body: init?.body });
      if (url === "/api/wire/c1/r1" && (init?.method === undefined || init?.method === "GET")) return detail();
      if (url === "/api/wire/c1/r1/keep" && init?.method === "PUT") {
        kept = JSON.parse(init.body ?? "{}").keep === true;
        return Response.json({ keep: kept });
      }
      if (url === "/api/wire/c1/r1" && init?.method === "DELETE") return Response.json({ deleted: 1 });
      throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
    });
    // Keep marks it, the page reloads and offers to unmark.
    const keepBtn = document.querySelector("[data-wire-keep]") as HTMLElement;
    expect(keepBtn.textContent).toBe("Keep");
    await act(async () => keepBtn.click());
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r1/keep", body: JSON.stringify({ keep: true }) });
    expect((document.querySelector("[data-wire-keep]") as HTMLElement).textContent).toBe("Stop keeping");
    expect(document.body.textContent).toContain("kept — never auto-deleted");

    // Delete asks first; confirming deletes this recording and leaves for
    // the list.
    await act(async () => (document.querySelector("[data-wire-delete]") as HTMLElement).click());
    expect(document.body.textContent).toContain("Delete this recording?");
    await act(async () => (document.querySelector("[data-wire-confirm-delete]") as HTMLElement).click());
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/wire/c1/r1", body: undefined });
    expect(window.location.hash).toBe("#/wire");
  });

  it("a failed load is a banner with Try again, which loads again", async () => {
    let fail = true;
    await mount("#/wire", () => (fail ? new Response("boom", { status: 500 }) : Response.json({ recordings: [summary({ id: "ok" })] })));
    const retry = [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again");
    expect(retry).toBeTruthy();
    fail = false;
    await act(async () => retry!.click());
    await act(async () => {});
    expect(document.querySelector('[data-wire-id="ok"]')).toBeTruthy();
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Try again")).toBe(false);
  });

  it("shows one request: model and parameters, system prompt, tools, messages in order with thinking sent back, and the raw JSON", async () => {
    const body = {
      model: "claude-x",
      max_tokens: 32768,
      system: "You are wicho.",
      tools: [{ name: "read_file", description: "Read a file", input_schema: { type: "object" } }],
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "thinking", thinking: "Pondering.", signature: "s" }, { type: "tool_use", id: "t1", name: "read_file", input: { path: "a" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "file body" }] },
      ],
    };
    const urls: string[] = [];
    await mount(wireRecordingHash("c1", "r1"), (url) => {
      urls.push(url);
      return Response.json({
        ...summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", model: "claude-x" }),
        request: { headers: { "content-type": "application/json" }, droppedHeaders: 2, bytes: 1, base64: b64(JSON.stringify(body)) },
        response: { status: 200, headers: {}, droppedHeaders: 1, bytes: 0, base64: "" },
        chunkTimes: [],
      });
    });
    expect(urls).toEqual(["/api/wire/c1/r1"]);
    const text = document.body.textContent ?? "";
    expect(text).toContain("max_tokens");
    expect(text).toContain("32768");
    expect(text).toContain("You are wicho.");
    expect(text).toContain("2 dropped (never saved)");
    expect([...document.querySelectorAll("[data-wire-message]")].map((m) => m.getAttribute("data-wire-message"))).toEqual(["user", "assistant", "user"]);
    expect([...document.querySelectorAll("[data-wire-part]")].map((p) => p.getAttribute("data-wire-part"))).toEqual(["text", "text", "thinking", "toolCall", "toolResult"]);
    expect(text).toContain("Thinking sent back (signed)");
    expect(text).toContain("Pondering.");
    expect(text).toContain("file body");

    // Tools and the raw JSON start folded; opening them shows what was sent.
    expect(document.querySelector("[data-wire-tool]")).toBeNull();
    const header = (title: string) => document.querySelector(`[data-wire-section="${title}"] [aria-expanded]`) as HTMLElement;
    await act(async () => header("Tools").click());
    expect(document.querySelector('[data-wire-tool="read_file"]')).toBeTruthy();
    await act(async () => header("Raw request").click());
    expect(document.querySelector('[data-wire-section="Raw request"]')?.textContent).toContain('"max_tokens": 32768');
  });

  it("shows a body no wire reads as raw text only", async () => {
    await mount(wireRecordingHash("no-chat", "r1"), () =>
      Response.json({
        ...summary({ path: "/v1/other", model: null }),
        request: { headers: {}, droppedHeaders: 0, bytes: 1, base64: b64("not json") },
        response: null,
        chunkTimes: [],
      }),
    );
    expect(document.body.textContent).toContain("only its raw body is shown");
    expect(document.querySelector('[data-wire-section="Raw request"]')?.textContent).toContain("not json");
    expect(document.querySelector('[data-wire-section="Messages"]')).toBeNull();
    // no-chat collects unrelated requests, so there is nothing to compare with.
    expect(document.querySelector('[data-wire-section="Compare with previous request"]')).toBeNull();
  });

  it("shows the reply in arrival order with its times, the numbers and the raw response", async () => {
    const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    const firstTwo = ev({ type: "message_start", message: { model: "claude-x" } }) + ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } });
    const sse =
      firstTwo +
      ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Ponder." } }) +
      ev({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "s" } }) +
      ev({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }) +
      ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hi there." } }) +
      ev({ type: "message_delta", delta: { stop_reason: "end_turn" } });
    const bytes = Buffer.from(sse, "utf8");
    const split = Buffer.byteLength(firstTwo);
    const body = { model: "claude-x", messages: [] };
    await mount(wireRecordingHash("c1", "r1"), () =>
      Response.json({
        ...summary({ chat: "c1", id: "r1" }),
        request: { headers: { "content-type": "application/json" }, droppedHeaders: 2, bytes: 1, base64: b64(JSON.stringify(body)) },
        response: { status: 200, headers: { "content-type": "text/event-stream" }, droppedHeaders: 3, bytes: bytes.length, base64: bytes.toString("base64") },
        chunkTimes: [
          { t: 10, offset: 0, bytes: split },
          { t: 900, offset: split, bytes: bytes.length - split },
        ],
      }),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("HTTP 200");
    expect(text).toContain("5 in · 7 out");
    expect(text).toContain("3 dropped (never saved)");
    expect(text).toContain("first at 10 ms · last at 900 ms · 1 piece");
    expect(text).toContain("first at 900 ms · last at 900 ms · 1 piece");
    expect(text).toContain("Ponder.");
    expect(text).toContain("Hi there.");
    expect(text).toContain("Thinking (signed)");
    expect(text).toContain("stopped: end_turn");
    expect([...document.querySelectorAll("[data-wire-reply-part]")].map((p) => p.getAttribute("data-wire-reply-part"))).toEqual(["thinking", "text"]);
    // The raw response is there, folded until opened, with a copy button.
    const rawHeader = document.querySelector('[data-wire-section="Raw response"] [aria-expanded]') as HTMLElement;
    await act(async () => rawHeader.click());
    const raw = document.querySelector('[data-wire-section="Raw response"]');
    expect(raw?.textContent).toContain("content_block_start");
    expect([...document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "Copy raw response")).toBe(true);
  });

  it("compares a recording with the previous one in the same chat", async () => {
    // Two turns of one chat: the second request repeats the first and adds a
    // reply, so the bodies match up to where the first one closes.
    const prevBody = JSON.stringify({ model: "claude-x", system: "You are wicho.", messages: [{ role: "user", content: "hi" }] });
    const curBody = JSON.stringify({
      model: "claude-x",
      system: "You are wicho.",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "Hello!" },
      ],
    });
    const detail = (id: string, text: string, startedAt: string) =>
      Response.json({
        ...summary({ chat: "c1", chatTitle: "Fix the bug", id, startedAt }),
        request: { headers: { "content-type": "application/json" }, droppedHeaders: 0, bytes: 1, base64: b64(text) },
        response: { status: 200, headers: {}, droppedHeaders: 0, bytes: 0, base64: "" },
        chunkTimes: [],
      });
    const urls: string[] = [];
    await mount(wireRecordingHash("c1", "r2"), (url) => {
      urls.push(url);
      if (url === "/api/wire")
        return Response.json({
          recordings: [
            summary({ chat: "c1", id: "r3", startedAt: "2025-01-01T13:00:00.000Z" }),
            summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T12:00:00.000Z" }),
            summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T11:00:00.000Z" }),
            summary({ chat: "c2", id: "rx", startedAt: "2025-01-01T12:30:00.000Z" }),
          ],
        });
      if (url === "/api/wire/c1/r2") return detail("r2", curBody, "2025-01-01T12:00:00.000Z");
      if (url === "/api/wire/c1/r1") return detail("r1", prevBody, "2025-01-01T11:00:00.000Z");
      throw new Error(`unexpected url ${url}`);
    });
    // The section is folded and fetches nothing until opened.
    expect(document.body.textContent).toContain("Compare with previous request");
    expect(urls).toEqual(["/api/wire/c1/r2"]);
    const header = document.querySelector('[data-wire-section="Compare with previous request"] [aria-expanded]') as HTMLElement;
    await act(async () => header.click());
    // The previous request loads after the section opens; wait for it.
    for (let i = 0; i < 20 && !document.querySelector("[data-wire-compare]"); i++) await act(async () => {});
    const section = document.querySelector('[data-wire-section="Compare with previous request"]');
    const text = section?.textContent ?? "";
    // The previous one is the earlier request of this chat: not the newer
    // r3, not the same chat's r2, not the other chat's rx.
    expect(section?.querySelector("a")?.getAttribute("href")).toBe("#/wire/c1/r1");
    expect(text).toContain("Previous request:");
    // Compared as conversations, not raw text: the reply's empty body can't be
    // read, so the server had the previous request alone; all of it matched
    // and the new turn is message 2.
    expect(section?.querySelector("[data-wire-compare-raw]")).toBeNull();
    expect(section?.querySelector("[data-wire-compare-location]")?.textContent).toBe("All matched; the new turn starts at message 2.");
    expect(section?.querySelector("[data-wire-compare-matched]")?.textContent).toBe("The system prompt, the tools and all 1 message the server had matched.");
    expect(section?.querySelector("[data-wire-reply-note]")?.textContent).toBe("The previous reply isn't one a wire reads, so this compares the requests only.");
    expect(text).not.toContain(EMPTY_REPLY_NOTE);
    expect(text).not.toMatch(/up to line|line 1/);
    // Nothing differs, so no sides are drawn.
    expect(section?.querySelector("[data-wire-diff-side]")).toBeNull();
    expect(urls).toEqual(["/api/wire/c1/r2", "/api/wire", "/api/wire/c1/r1"]);
  });

  it("names where the new request stops matching the previous request plus its reply, shows both sides, and lists parameters apart", async () => {
    const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    // The previous reply: long thinking, then a short answer.
    const thought = "First I will read the file, then I will fix the bug in it.";
    const sse = Buffer.from(
      [
        { type: "message_start", message: { model: "qwen" } },
        { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: thought } },
        { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Done." } },
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
      ]
        .map(ev)
        .join(""),
      "utf8",
    );
    const prevBody = { model: "qwen", temperature: 0.7, system: "You are wicho.", messages: [{ role: "user", content: "fix it" }] };
    // The new request sends the thinking back cut short, and a new temperature.
    const curBody = {
      model: "qwen",
      temperature: 0.6,
      system: "You are wicho.",
      messages: [
        { role: "user", content: "fix it" },
        { role: "assistant", content: [{ type: "thinking", thinking: thought.slice(0, 20) }, { type: "text", text: "Done." }] },
        { role: "user", content: "thanks" },
      ],
    };
    const detail = (id: string, body: unknown, startedAt: string, response: unknown) =>
      Response.json({
        ...summary({ chat: "c1", id, startedAt }),
        request: { headers: {}, droppedHeaders: 0, bytes: 1, base64: b64(JSON.stringify(body)) },
        response,
        chunkTimes: [],
      });
    const section = await openCompare("c1", "r2", (url) => {
      if (url === "/api/wire")
        return Response.json({
          recordings: [summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T12:00:00.000Z" }), summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T11:00:00.000Z" })],
        });
      if (url === "/api/wire/c1/r2") return detail("r2", curBody, "2025-01-01T12:00:00.000Z", null);
      if (url === "/api/wire/c1/r1") return detail("r1", prevBody, "2025-01-01T11:00:00.000Z", { status: 200, headers: {}, droppedHeaders: 0, bytes: sse.length, base64: sse.toString("base64") });
      throw new Error(`unexpected url ${url}`);
    });
    expect(section?.querySelector("[data-wire-compare-location]")?.textContent).toBe(
      `First difference: message 2 (assistant) · sent-back thinking · cut after character 20 of ${thought.length}`,
    );
    expect(section?.querySelector("[data-wire-compare-matched]")?.textContent).toBe("The system prompt and the tools matched, and the first 1 of the 2 messages the server had.");
    const server = section?.querySelector(`[data-wire-diff-side="${SERVER_SIDE_LABEL}"]`);
    const mine = section?.querySelector(`[data-wire-diff-side="${THIS_SIDE_LABEL}"]`);
    expect(SERVER_SIDE_LABEL).toBe("The server had (previous request + its reply)");
    // The server's side goes on past the cut; this request's side ends there.
    expect(server?.textContent).toContain(thought.slice(0, 30));
    expect(mine?.textContent).toContain("(end)");
    expect(section?.querySelector("[data-wire-reply-note]")).toBeNull();
    // The temperature is a note of its own, not the first difference.
    expect(section?.querySelector("[data-wire-compare-params]")?.textContent).toContain("temperature 0.7 → 0.6");
    expect(section?.textContent).not.toMatch(/up to line/);
  });

  it("says how much of what the server had matched, by section", () => {
    const base = { serverMessages: 3, newTurnAt: null, summary: "", params: [], notes: [] };
    const diff = (over: Pick<ConversationDifference, "section" | "message">): ConversationDifference => ({ location: "", previousBefore: "", previousAfter: "", currentBefore: "", currentAfter: "", ...over });
    expect(matchedLine({ ...base, difference: null, newTurnAt: 4 })).toBe("The system prompt, the tools and all 3 messages the server had matched.");
    expect(matchedLine({ ...base, difference: diff({ section: "system" }) })).toBe("The difference is in the system prompt, so nothing after it matched.");
    expect(matchedLine({ ...base, difference: diff({ section: "tools" }) })).toBe("The system prompt matched; the difference is in the tools, so no message matched.");
    expect(matchedLine({ ...base, difference: diff({ section: "messages", message: 1 }) })).toBe("The system prompt and the tools matched, but none of the 3 messages the server had.");
    expect(matchedLine({ ...base, difference: diff({ section: "messages", message: 3 }) })).toBe("The system prompt and the tools matched, and the first 2 of the 3 messages the server had.");
  });

  it("falls back to the raw bodies when a request isn't one a wire reads", async () => {
    const detail = (id: string, text: string, startedAt: string) =>
      Response.json({
        ...summary({ chat: "c1", id, startedAt, path: "/v1/other" }),
        request: { headers: {}, droppedHeaders: 0, bytes: 1, base64: b64(text) },
        response: null,
        chunkTimes: [],
      });
    const section = await openCompare("c1", "r2", (url) => {
      if (url === "/api/wire")
        return Response.json({
          recordings: [
            summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T12:00:00.000Z", path: "/v1/other" }),
            summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T11:00:00.000Z", path: "/v1/other" }),
          ],
        });
      if (url === "/api/wire/c1/r2") return detail("r2", "hello there", "2025-01-01T12:00:00.000Z");
      if (url === "/api/wire/c1/r1") return detail("r1", "hello world", "2025-01-01T11:00:00.000Z");
      throw new Error(`unexpected url ${url}`);
    });
    expect(section?.querySelector("[data-wire-compare-raw]")).toBeTruthy();
    expect(section?.textContent).toContain("Matched the first 6 of 11 characters");
    expect(section?.textContent).not.toMatch(/up to line/);
    expect(section?.querySelector('[data-wire-diff-side="Previous request"]')).toBeTruthy();
    expect(section?.querySelector('[data-wire-diff-side="This request"]')).toBeTruthy();
  });

  // Opens a recording's Compare section and waits for it to settle.
  async function openCompare(chat: string, id: string, answer: (url: string) => Response) {
    await mount(wireRecordingHash(chat, id), answer);
    const header = document.querySelector('[data-wire-section="Compare with previous request"] [aria-expanded]') as HTMLElement;
    await act(async () => header.click());
    for (let i = 0; i < 20 && !document.querySelector("[data-wire-compare], [data-wire-compare-note]"); i++) await act(async () => {});
    return document.querySelector('[data-wire-section="Compare with previous request"]');
  }
  const recordingDetail = (over: Record<string, unknown>, response: unknown) =>
    Response.json({
      ...summary({ chat: "c1", ...over }),
      request: { headers: {}, droppedHeaders: 0, bytes: 1, base64: b64(JSON.stringify({ model: "qwen", messages: [{ role: "user", content: "hi" }] })) },
      response,
      chunkTimes: [],
    });

  it("compares with the newest earlier request of the same chat, path and model, skipping others in between, and says when its reply is missing", async () => {
    const urls: string[] = [];
    const section = await openCompare("c1", "r4", (url) => {
      urls.push(url);
      if (url === "/api/wire")
        return Response.json({
          recordings: [
            summary({ chat: "c1", id: "r4", startedAt: "2025-01-01T14:00:00.000Z" }),
            // Earlier, same chat, but another model or another endpoint: a
            // title or a check that never filled this model's cache.
            summary({ chat: "c1", id: "r3", startedAt: "2025-01-01T13:00:00.000Z", model: "claude-x" }),
            summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T12:00:00.000Z", path: "/v1/chat/completions" }),
            summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T11:00:00.000Z" }),
            summary({ chat: "c1", id: "r0", startedAt: "2025-01-01T10:00:00.000Z" }),
          ],
        });
      if (url === "/api/wire/c1/r4") return recordingDetail({ id: "r4", startedAt: "2025-01-01T14:00:00.000Z" }, null);
      if (url === "/api/wire/c1/r1") return recordingDetail({ id: "r1", startedAt: "2025-01-01T11:00:00.000Z", status: null, outcome: "connect-failed" }, null);
      throw new Error(`unexpected url ${url}`);
    });
    expect(section?.querySelector("[data-wire-previous]")?.getAttribute("href")).toBe("#/wire/c1/r1");
    expect(urls).toEqual(["/api/wire/c1/r4", "/api/wire", "/api/wire/c1/r1"]);
    expect(section?.querySelector("[data-wire-reply-note]")?.textContent).toBe("The previous request got no answer from the model server, so this compares the requests only.");
    // The requests are still compared, and the left side says it has no reply.
    expect(section?.querySelector("[data-wire-compare-location]")?.textContent).toBe("All matched; the new request adds nothing after message 1.");
    // previousReply's note says why; the comparison's own no-reply note isn't repeated.
    expect(section?.textContent).not.toContain(NO_REPLY_NOTE);
  });

  it("says plainly when no earlier request matches the chat, path and model", async () => {
    const urls: string[] = [];
    const section = await openCompare("c1", "r2", (url) => {
      urls.push(url);
      if (url === "/api/wire")
        return Response.json({
          recordings: [
            summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T12:00:00.000Z" }),
            summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T11:00:00.000Z", model: "claude-x" }),
            summary({ chat: "c2", id: "rx", startedAt: "2025-01-01T10:00:00.000Z" }),
          ],
        });
      if (url === "/api/wire/c1/r2") return recordingDetail({ id: "r2", startedAt: "2025-01-01T12:00:00.000Z" }, null);
      throw new Error(`unexpected url ${url}`);
    });
    expect(section?.querySelector("[data-wire-compare]")).toBeNull();
    expect(section?.querySelector("[data-wire-compare-note]")?.textContent).toBe(noPreviousNote({ path: "/v1/messages", model: "qwen" }));
    expect(noPreviousNote({ path: "/v1/messages", model: "qwen" })).toBe("No earlier request in this chat went to /v1/messages with model qwen, so there is nothing to compare with.");
    expect(urls).toEqual(["/api/wire/c1/r2", "/api/wire"]);
  });

  it("uses the previous reply only when it finished and a wire reads it, and says why otherwise", () => {
    const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    const sse = (...events: unknown[]) => {
      const bytes = Buffer.from(events.map(ev).join(""), "utf8");
      return { status: 200, headers: {}, droppedHeaders: 0, bytes: bytes.length, base64: bytes.toString("base64") };
    };
    const good = sse(
      { type: "message_start", message: { model: "qwen" } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello." } },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
    );
    const rec = (over: Record<string, unknown>, response: unknown) =>
      ({ ...summary({ chat: "c1", id: "p" }), request: { headers: {}, droppedHeaders: 0, bytes: 0, base64: "" }, response, chunkTimes: [], ...over }) as unknown as WireRecordingDetail;

    const ok = previousReply(rec({}, good));
    expect(ok.note).toBeNull();
    expect(ok.view?.parts.map((p) => p.kind)).toEqual(["text"]);

    const only = "so this compares the requests only.";
    expect(previousReply(rec({ status: null }, null))).toEqual({ view: null, note: `The previous request got no answer from the model server, ${only}` });
    expect(previousReply(rec({ endedAt: null }, good))).toEqual({ view: null, note: `The previous reply is still being recorded, ${only}` });
    expect(previousReply(rec({ status: 500, outcome: "upstream-error" }, { ...good, status: 500 }))).toEqual({ view: null, note: `The previous reply failed (HTTP 500), ${only}` });
    expect(previousReply(rec({ outcome: "aborted" }, good))).toEqual({ view: null, note: `The previous reply didn't finish (aborted), ${only}` });
    expect(previousReply(rec({ path: "/v1/other" }, good))).toEqual({ view: null, note: `The previous reply isn't one a wire reads, ${only}` });
    const broken = previousReply(rec({}, sse({ type: "message_start", message: { model: "qwen" } }, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } })));
    expect(broken.view).toBeNull();
    expect(broken.note).toMatch(/^The previous reply failed \(.*Overloaded\), so this compares the requests only\.$/);
  });

  it("picks recordings with row checkboxes without following the row's link", async () => {
    const recordings = [
      summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T12:00:00.000Z" }),
      summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T11:00:00.000Z" }),
    ];
    await mount("#/wire", () => Response.json({ recordings }));
    const prevented: boolean[] = [];
    const note = (e: Event) => prevented.push(e.defaultPrevented);
    document.addEventListener("click", note);
    const box = (id: string) => document.querySelector(`[data-wire-select="${id}"] input`) as HTMLInputElement;
    const pick = (id: string) => act(async () => (document.querySelector(`[data-wire-select="${id}"]`) as HTMLElement).click());

    expect(box("r1").checked).toBe(false);
    // Picking a row selects that row only, and the click never followed the
    // row's link (its default was prevented).
    await pick("r1");
    expect(box("r1").checked).toBe(true);
    expect(box("r2").checked).toBe(false);
    expect(prevented.at(-1)).toBe(true);
    // Picking it again clears only that row.
    await pick("r1");
    expect(box("r1").checked).toBe(false);
    await pick("r2");
    expect(box("r2").checked).toBe(true);
    expect(box("r1").checked).toBe(false);
    document.removeEventListener("click", note);
  });

  it("the row link still works when clicking away from the checkbox", async () => {
    await mount("#/wire", () => Response.json({ recordings: [summary({ chat: "c1", id: "r1" }), summary({ chat: "c1", id: "r2" })] }));
    const prevented: boolean[] = [];
    const note = (e: Event) => prevented.push(e.defaultPrevented);
    document.addEventListener("click", note);
    // Click the row itself, away from its checkbox: nothing is prevented, so
    // the link goes to the recording, and nothing gets selected.
    const row = document.querySelector('[data-wire-id="r1"]') as HTMLElement;
    await act(async () => row.click());
    expect(prevented.at(-1)).toBe(false);
    expect(row.getAttribute("href")).toBe("#/wire/c1/r1");
    expect((document.querySelector('[data-wire-select="r1"] input') as HTMLInputElement).checked).toBe(false);
    document.removeEventListener("click", note);
  });

  it("keeps the selection when the list loads again", async () => {
    let recordings = [
      summary({ chat: "c1", id: "r2", startedAt: "2025-01-01T12:00:00.000Z" }),
      summary({ chat: "c1", id: "r1", startedAt: "2025-01-01T11:00:00.000Z" }),
    ];
    await mount("#/wire", (url, init) => {
      if (url === "/api/wire") return Response.json({ recordings });
      if (url === "/api/wire/c1/r1/keep" && init?.method === "PUT") {
        const keep = JSON.parse(init.body ?? "{}").keep === true;
        recordings = recordings.map((r) => (r.id === "r1" ? { ...r, keep } : r));
        return Response.json({ keep });
      }
      throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
    });
    const box = (id: string) => document.querySelector(`[data-wire-select="${id}"] input`) as HTMLInputElement;
    await act(async () => (document.querySelector('[data-wire-select="r1"]') as HTMLElement).click());
    expect(box("r1").checked).toBe(true);
    // Keeping the pick reloads the list; the pick survives the reload.
    await act(async () => (document.querySelector("[data-wire-keep-selection]") as HTMLElement).click());
    expect(box("r1").checked).toBe(true);
    expect(box("r2").checked).toBe(false);
  });

  it("Select all picks what the filter shows, and a new filter never keeps stale picks", async () => {
    const recordings = [
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", startedAt: "2025-01-01T12:00:00.000Z" }),
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r2", startedAt: "2025-01-01T11:00:00.000Z" }),
      summary({ id: "r3", startedAt: "2025-01-01T10:00:00.000Z" }),
    ];
    await mount("#/wire", () => Response.json({ recordings }));
    const box = (id: string) => document.querySelector(`[data-wire-select="${id}"] input`) as HTMLInputElement;
    const allBox = () => document.querySelector('[data-wire-select-all]') as HTMLElement;
    const pick = (id: string) => act(async () => (document.querySelector(`[data-wire-select="${id}"]`) as HTMLElement).click());
    const filterTo = async (startsWith: string) => {
      const picker = document.querySelector('[role="combobox"]') as HTMLElement;
      await act(async () => picker.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
      const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith(startsWith)) as HTMLElement;
      await act(async () => option.click());
    };

    // The wide bar keeps Select all up even with nothing picked, unchecked.
    expect((allBox().querySelector("input") as HTMLInputElement).checked).toBe(false);

    // One pick makes Select all half-checked.
    await pick("r1");
    expect((allBox().querySelector("input") as HTMLInputElement).indeterminate).toBe(true);

    // Select all under "All chats" picks every recording shown.
    await act(async () => allBox().click());
    expect(box("r1").checked).toBe(true);
    expect(box("r2").checked).toBe(true);
    expect(box("r3").checked).toBe(true);
    expect((allBox().querySelector("input") as HTMLInputElement).checked).toBe(true);
    // Clicking it again clears them; the wide bar stays up with Select all
    // unchecked and no count.
    await act(async () => allBox().click());
    expect(box("r1").checked).toBe(false);
    expect((allBox().querySelector("input") as HTMLInputElement).checked).toBe(false);
    expect(document.querySelector("[data-selection-bar]")?.textContent).not.toContain("selected");

    // Filtering to another chat drops a hidden pick instead of keeping it
    // selected.
    await pick("r1");
    await filterTo("No chat");
    expect(document.querySelector('[data-wire-select="r1"]')).toBeNull();
    expect((allBox().querySelector("input") as HTMLInputElement).checked).toBe(false);
    await act(async () => (document.querySelector('[data-wire-select="r3"]') as HTMLElement).click());
    expect(box("r3").checked).toBe(true);
    // Back to the first chat: nothing is silently selected there.
    await filterTo("Fix the bug");
    expect(box("r1").checked).toBe(false);
    expect(box("r2").checked).toBe(false);
  });

  it("the selection bar shows the count, and Keep applies to every picked recording", async () => {
    let recordings = [
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", startedAt: "2025-01-01T12:00:00.000Z" }),
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r2", startedAt: "2025-01-01T11:00:00.000Z" }),
      summary({ id: "r3", startedAt: "2025-01-01T10:00:00.000Z" }),
    ];
    const calls: { method?: string; url: string; body?: string }[] = [];
    await mount("#/wire", (url, init) => {
      calls.push({ method: init?.method, url, body: init?.body });
      if (url === "/api/wire") return Response.json({ recordings });
      const keep = url.match(/^\/api\/wire\/([^/]+)\/([^/]+)\/keep$/);
      if (keep && init?.method === "PUT") {
        const mark = JSON.parse(init.body ?? "{}").keep === true;
        recordings = recordings.map((r) => (r.chat === decodeURIComponent(keep[1]) && r.id === decodeURIComponent(keep[2]) ? { ...r, keep: mark } : r));
        return Response.json({ keep: mark });
      }
      throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
    });
    const pick = (id: string) => act(async () => (document.querySelector(`[data-wire-select="${id}"]`) as HTMLElement).click());
    const bar = () => document.querySelector("[data-selection-bar]");

    // The wide bar is up even with nothing picked: no count, and the actions
    // wait disabled until something is picked.
    expect(bar()).toBeTruthy();
    expect(bar()?.textContent).not.toContain("selected");
    expect((document.querySelector("[data-wire-keep-selection]") as HTMLButtonElement).disabled).toBe(true);
    await pick("r1");
    await pick("r2");
    expect(bar()?.textContent).toContain("2 selected");
    expect((document.querySelector("[data-wire-keep-selection]") as HTMLElement).textContent).toBe("Keep");

    // Keep marks every pick — and only the picks: r3 is untouched.
    await act(async () => (document.querySelector("[data-wire-keep-selection]") as HTMLElement).click());
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r1/keep", body: JSON.stringify({ keep: true }) });
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r2/keep", body: JSON.stringify({ keep: true }) });
    expect(calls.some((c) => c.url.includes("/r3/"))).toBe(false);
    // The list reloads with the picks kept and now all kept, so the button
    // offers to unmark them.
    expect((document.querySelector('[data-wire-select="r1"] input') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector("[data-wire-keep-selection]") as HTMLElement).textContent).toBe("Stop keeping");
    await act(async () => (document.querySelector("[data-wire-keep-selection]") as HTMLElement).click());
    expect(calls).toContainEqual({ method: "PUT", url: "/api/wire/c1/r2/keep", body: JSON.stringify({ keep: false }) });
  });

  it("the selection bar's Delete confirms, deletes each picked recording kept ones included, and clears the picks", async () => {
    let recordings = [
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r1", startedAt: "2025-01-01T12:00:00.000Z", keep: true }),
      summary({ chat: "c1", chatTitle: "Fix the bug", id: "r2", startedAt: "2025-01-01T11:00:00.000Z" }),
      summary({ id: "r3", startedAt: "2025-01-01T10:00:00.000Z" }),
    ];
    const calls: { method?: string; url: string }[] = [];
    await mount("#/wire", (url, init) => {
      calls.push({ method: init?.method, url });
      if (url === "/api/wire") return Response.json({ recordings });
      const del = url.match(/^\/api\/wire\/([^/]+)\/([^/]+)$/);
      if (del && init?.method === "DELETE") {
        const n = recordings.length;
        recordings = recordings.filter((r) => !(r.chat === decodeURIComponent(del[1]) && r.id === decodeURIComponent(del[2])));
        return Response.json({ deleted: n - recordings.length });
      }
      throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
    });
    const pick = (id: string) => act(async () => (document.querySelector(`[data-wire-select="${id}"]`) as HTMLElement).click());
    await pick("r1");
    await pick("r2");

    // Delete asks first; confirming deletes each pick, the kept one included,
    // and the picks go with it: the wide bar stays up with no count and no row
    // is checked.
    await act(async () => (document.querySelector("[data-wire-delete-selection]") as HTMLElement).click());
    expect(document.body.textContent).toContain("Delete these recordings?");
    expect(document.querySelector('[data-wire-id="r1"]')).toBeTruthy();
    await act(async () => (document.querySelector("[data-wire-confirm-delete]") as HTMLElement).click());
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/wire/c1/r1" });
    expect(calls).toContainEqual({ method: "DELETE", url: "/api/wire/c1/r2" });
    expect(calls.some((c) => c.url.includes("/r3") && c.method === "DELETE")).toBe(false);
    expect(document.querySelector('[data-wire-id="r1"]')).toBeNull();
    expect(document.querySelector('[data-wire-id="r2"]')).toBeNull();
    expect(document.querySelector('[data-wire-id="r3"]')).toBeTruthy();
    expect(document.querySelector("[data-selection-bar]")?.textContent).not.toContain("selected");
    expect((document.querySelector('[data-wire-select="r3"] input') as HTMLInputElement).checked).toBe(false);
  });

  it("Clear on the selection bar puts the picking down", async () => {
    await mount("#/wire", () => Response.json({ recordings: [summary({ chat: "c1", id: "r1" }), summary({ chat: "c1", id: "r2" })] }));
    await act(async () => (document.querySelector('[data-wire-select="r1"]') as HTMLElement).click());
    expect(document.querySelector("[data-selection-bar]")?.textContent).toContain("1 selected");
    await act(async () => (document.querySelector("[data-selection-clear]") as HTMLElement).click());
    // The wide bar stays up; it only loses its count, and the picks go.
    expect(document.querySelector("[data-selection-bar]")).toBeTruthy();
    expect(document.querySelector("[data-selection-bar]")?.textContent).not.toContain("selected");
    expect((document.querySelector('[data-wire-select="r1"] input') as HTMLInputElement).checked).toBe(false);
  });

  it("on phones the bar is permanent with Select all in it, like wide screens", async () => {
    await mount("#/wire", () => Response.json({ recordings: [summary({ chat: "c1", id: "r1" }), summary({ chat: "c1", id: "r2" })] }), { narrow: true });
    // Nothing picked: the bar is still up with Select all at its left end,
    // so Select all is reachable before the first pick; no count is drawn.
    const bar = () => document.querySelector("[data-selection-bar]");
    expect(bar()).toBeTruthy();
    expect(bar()?.textContent).not.toContain("selected");
    expect((bar() as HTMLElement).querySelector("[data-wire-select-all]")).toBeTruthy();
    // The page's only Select all is the bar's; nothing floats over the list.
    expect(document.querySelectorAll("[data-wire-select-all]")).toHaveLength(1);
    await act(async () => (document.querySelector('[data-wire-select="r1"]') as HTMLElement).click());
    expect(bar()?.textContent).toContain("1 selected");
    // Select all in the bar picks every shown recording.
    await act(async () => (document.querySelector("[data-wire-select-all]") as HTMLElement).click());
    expect(bar()?.textContent).toContain("2 selected");
  });
});
