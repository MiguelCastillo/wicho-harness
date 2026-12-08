import { dataDir } from "../platform/dataDir.ts";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../shared/types/index.ts";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

// Spy on streamChat so we can inspect what it receives without a real server.
const { streamChatSpy } = vi.hoisted(() => ({
  streamChatSpy: vi.fn().mockResolvedValue({ toolCalls: [], usage: { contextTokens: 10, promptTokens: 5 } }),
}));
vi.mock("../../shared/api.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/api.ts")>();
  return { ...actual, streamChat: streamChatSpy };
});

vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

const { INSPECT_TOOLS, findChrome } = await import("../tools/inspect.ts");
const { makeSession } = await import("../../shared/__tests__/fakeRun.ts");
const { putFile } = await import("./memorySessions.ts");
const { testHost } = await import("../../shared/__tests__/testHost.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");
const { makeReply } = await import("../../shared/harness/index.ts");
const { fakeBrowser } = await import("./support/fakeBrowser.ts");

const SESSION_ID = "test1234-5678-90ab-cdef-1234567890ab";
const IMAGES_DIR = path.join(dataDir(home.dir), "sessions", SESSION_ID, "images");

const SECRET = "sk-test-key";
const env = {
  connector: { id: "c", name: "C", url: "http://x", hasKey: true, apiKey: SECRET } as any,
  model: "m",
  models: [],
  toolContext: { definitions: [], checkCommands: {} } as any,
  host: testHost, toolsOn: false,
  modelOptions: {},
} as any;

const chrome = findChrome();

describe("inspect_page with save=true", () => {
  it("saves a screenshot the result names, into the session's images folder", async () => {
    const tool = INSPECT_TOOLS[0];
    const ctx = { chatId: SESSION_ID, connectorId: "c", model: "m", approved: null, store: { connectors: [{ id: "c", kind: "anthropic" }] } } as any;

    // Use a fake browser that returns a screenshot.
    const fake = fakeBrowser([
      {
        url: "http://127.0.0.1:9999/",
        title: "Test Page",
        screenshot: true,
        script: (source) => {
          if (source.includes("document.body")) {
            return "[h1] Hello\n  [button] Click";
          }
          return "";
        },
      },
    ]);

    try {
      const result = await tool.run(ctx, { url: "http://127.0.0.1:9999/", save: true });

      // The result says the screenshot was saved and gives its id and type.
      expect(result).toContain("Title: Test Page");
      expect(result).toMatch(/Screenshot saved to session image [a-f0-9\-]{36} \(image\/png\)/);

      // The file is on disk in the session's images folder, a real PNG.
      const match = result.match(/session image ([a-f0-9\-]{36})/)!;
      const dirContents = await readdir(IMAGES_DIR);
      const file = dirContents.find((f) => f.startsWith(match[1]));
      expect(file).toBeDefined();
      expect(file).toMatch(/\.png$/);
      const bytes = await readFile(path.join(IMAGES_DIR, file!));
      expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]); // PNG magic
    } finally {
      fake.restore();
    }
  }, 60_000);

  it("carries the saved image from a tool result into the request's image map", async () => {
    const imgId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const imgDir = path.join(dataDir(home.dir), "sessions", "turn-test", "images");
    await mkdir(imgDir, { recursive: true });
    await writeFile(path.join(imgDir, `${imgId}.png`), Buffer.from("test-image-bytes"));

    // The tool's saved screenshot: a ref on the tool message, the file on disk.
    const history: ChatMessage[] = [
      { role: "user", content: "inspect the page" },
      { role: "assistant", content: "", toolCalls: [{ id: "call1", name: "inspect_page", arguments: JSON.stringify({ url: "http://example.com/", save: true }) }] },
      {
        role: "tool",
        toolCallId: "call1",
        content: "Screenshot saved to session image aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee (image/png).",
        images: [{ id: imgId, mediaType: "image/png" }],
      },
    ];

    putFile("turn-test", { ...makeSession("turn-test", 0), plan: null, messages: history, revision: 4 });

    streamChatSpy.mockClear();
    streamChatSpy.mockResolvedValue({ toolCalls: [], usage: { contextTokens: 20, promptTokens: 10 } as any });

    const started = await runners.startTurn(
      "turn-test",
      env,
      { text: "look at it", planning: false },
      { reply: makeReply, save: (s) => hub.save(s.id, s) },
    );

    await vi.waitFor(() => expect(streamChatSpy).toHaveBeenCalled());
    await started.done;

    // The request carries the image's bytes in the map the wires read from,
    // and the tool message keeps its ref so later requests read it too.
    const callArgs = streamChatSpy.mock.calls[0][0] as any;
    expect(callArgs.images?.[imgId]).toBe(Buffer.from("test-image-bytes").toString("base64"));
    const toolMsg = callArgs.messages.find((m: ChatMessage) => m.role === "tool" && m.toolCallId === "call1");
    expect(toolMsg?.images).toEqual([{ id: imgId, mediaType: "image/png" }]);

    // The saved session holds the ref, never the bytes.
    const done = (await import("./memorySessions.ts")).fileOf("turn-test");
    expect(JSON.stringify(done)).not.toContain(Buffer.from("test-image-bytes").toString("base64"));
  }, 30_000);

  it("the Anthropic-style wire builds an image block inside the tool result", async () => {
    // The real message builder (the mock spreads the real module over it).
    const { toMessages } = await import("../../shared/api.ts");
    const imgId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const history: ChatMessage[] = [
      { role: "user", content: "inspect the page" },
      { role: "assistant", content: "", toolCalls: [{ id: "call1", name: "inspect_page", arguments: "{}" }] },
      {
        role: "tool",
        toolCallId: "call1",
        content: "Screenshot saved to session image " + imgId + " (image/png).",
        images: [{ id: imgId, mediaType: "image/png" }],
      },
    ];

    const { messages } = toMessages(history, { [imgId]: "ZmFrZS1ieXRlcw==" }, "anthropic");
    const result = messages.flatMap((m) => (m.content as any[])).find((b) => b.type === "tool_result");
    expect(result).toBeDefined();
    expect(result.tool_use_id).toBe("call1");
    const blocks = result.content;
    expect(Array.isArray(blocks)).toBe(true);
    const image = blocks.find((b: any) => b.type === "image");
    expect(image).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png", data: "ZmFrZS1ieXRlcw==" } });
    // The tool's text still rides along after the image.
    expect(blocks.at(-1)).toMatchObject({ type: "text", text: expect.stringContaining("Screenshot saved") });
  });
});