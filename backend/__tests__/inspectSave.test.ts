import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { dataDir } from "../platform/dataDir.ts";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi, beforeAll } from "vitest";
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
// Spy on getCapabilities: read_image asks it per call (the call's connector
// and model) to decide whether the picture can be sent. The default answers
// undefined (unknown, counts as cannot-receive); each test sets what it needs.
const { getCapabilitiesSpy } = vi.hoisted(() => ({
  getCapabilitiesSpy: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../shared/api.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/api.ts")>();
  return { ...actual, streamChat: streamChatSpy, getCapabilities: getCapabilitiesSpy };
});

vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

const { INSPECT_TOOLS, IMAGE_TOOLS } = await import("../tools/inspect.ts");
// The tools: index 0 opens and reads pages (text only), index 1 takes the
// screenshot and returns where the saved picture lives. read_image is generic
// (any picture the chat's image store holds), so it lives in IMAGE_TOOLS.
const inspectPage = INSPECT_TOOLS[0];
const pageScreenshot = INSPECT_TOOLS[1];
const readImage = IMAGE_TOOLS[0];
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

// The tool's call context: the session's connector and model, and the
// connector in the store decides which answer shape serves the capability ask.
const makeCtx = (model: string, kind: "anthropic" | "llama" = "anthropic") => {
  const connector = { id: "c", name: "C", url: "http://x", hasKey: true, apiKey: SECRET, kind };
  return {
    chatId: SESSION_ID,
    connectorId: "c",
    model,
    approved: null,
    store: { connectors: [connector], getConnector: async () => connector },
  } as any;
};

describe("inspect_page never takes a picture", () => {
  it("saves no image and offers no save argument", async () => {
    const fake = fakeBrowser([
      { url: "http://127.0.0.1:9999/", title: "Test Page", script: () => "[h1] Hello" },
    ]);
    try {
      const result = (await inspectPage.run(makeCtx("m"), { url: "http://127.0.0.1:9999/" })) as string;
      expect(result).toContain("Title: Test Page");
      expect(result).not.toContain("Screenshot");
      // The visit asked for no screenshot, so none is saved.
      expect(fake.calls[0].screenshot).toBeFalsy();
    } finally {
      fake.restore();
    }
  }, 60_000);
});

describe("page_screenshot: the picture is saved and its location returned", () => {
  it("the picture is saved and the result names its id and file, with no attachment", async () => {
    const fake = fakeBrowser([{ url: "http://127.0.0.1:9999/", title: "Test Page", screenshot: true }]);
    try {
      // The tool no longer asks whether the model can read images, so the
      // result is the same for every model: the saved picture's ref rides with
      // it (for the page to draw), and the text still names the id and file.
      const outcome = (await pageScreenshot.run(makeCtx("claude-sonnet-5-5"), { url: "http://127.0.0.1:9999/" })) as any;
      expect(typeof outcome.text).toBe("string");
      const result = outcome.text;
      expect(result).toContain("Screenshot of http://127.0.0.1:9999/");
      expect(result).toContain("was saved");
      expect(result).toMatch(/Image id: [a-f0-9-]{36}/);
      expect(result).toContain("read_image");
      // The result carries the saved picture as a ref, so the turn loop
      // records it on the tool message and the page can draw it.
      expect(outcome.images).toEqual([{ id: expect.stringMatching(/^[a-f0-9-]{36}$/), mediaType: "image/png" }]);
      // The bytes are on disk in the session's images folder, a real PNG.
      const dirContents = await readdir(IMAGES_DIR);
      const file = dirContents.find((f) => f.endsWith(".png"));
      expect(file).toBeDefined();
      const { readFile } = await import("node:fs/promises");
      const bytes = await readFile(path.join(IMAGES_DIR, file!));
      expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]); // PNG magic
      // The named file is the saved one.
      const namedId = /Image id: ([a-f0-9-]{36})/.exec(result)![1];
      expect(file).toBe(`${namedId}.png`);
      expect(result).toContain(path.join(IMAGES_DIR, `${namedId}.png`));
    } finally {
      fake.restore();
    }
  }, 60_000);

  it("a script runs before the capture and its result rides in the answer", async () => {
    const fake = fakeBrowser([
      {
        url: "http://127.0.0.1:9999/",
        title: "Test Page",
        screenshot: true,
        script: (source) => (source.includes("document.body.style.background") ? "background set to red" : ""),
      },
    ]);
    try {
      const outcome = (await pageScreenshot.run(makeCtx("claude-sonnet-5-5"), {
        url: "http://127.0.0.1:9999/",
        script: "document.body.style.background = 'red'; return 'background set to red';",
      })) as any;
      const result = outcome.text as string;
      expect(typeof result).toBe("string");
      expect(result).toContain("Script result:");
      expect(result).toContain("background set to red");
      expect(result).toMatch(/Image id: [a-f0-9-]{36}/);
      expect(outcome.images).toHaveLength(1);
    } finally {
      fake.restore();
    }
  }, 60_000);

  it("fullPage reaches the browser call", async () => {
    const fake = fakeBrowser([{ url: "http://127.0.0.1:9999/", title: "Test Page", screenshot: true }]);
    try {
      await pageScreenshot.run(makeCtx("claude-sonnet-5-5"), { url: "http://127.0.0.1:9999/", fullPage: true });
      expect(fake.fullPageFlags).toEqual([true]);
      await pageScreenshot.run(makeCtx("claude-sonnet-5-5"), { url: "http://127.0.0.1:9999/" });
      expect(fake.fullPageFlags).toEqual([true, false]);
    } finally {
      fake.restore();
    }
  }, 60_000);

  it("a request after a screenshot carries the image only when the model can read images", async () => {
    const imgId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const imgDir = path.join(dataDir(home.dir), "sessions", "turn-test", "images");
    await mkdir(imgDir, { recursive: true });
    await writeFile(path.join(imgDir, `${imgId}.png`), Buffer.from("test-image-bytes"));

    // The history after a screenshot the model saw: the tool result carries
    // the image ref, so the wire builder attaches the bytes to the request.
    const history: ChatMessage[] = [
      { role: "user", content: "screenshot the page" },
      { role: "assistant", content: "", toolCalls: [{ id: "call1", name: "page_screenshot", arguments: JSON.stringify({ url: "http://example.com/" }) }] },
      {
        role: "tool",
        toolCallId: "call1",
        content: "Screenshot of http://example.com/ (image/png, 1234 bytes).",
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

    // The request carries the image bytes for the ref; the saved session
    // holds no bytes, only the ref.
    const callArgs = streamChatSpy.mock.calls[0][0] as any;
    expect(callArgs.images?.[imgId]).toBe(Buffer.from("test-image-bytes").toString("base64"));
    const done = (await import("./memorySessions.ts")).fileOf("turn-test");
    expect(JSON.stringify(done)).not.toContain(Buffer.from("test-image-bytes").toString("base64"));
  }, 30_000);

  it("the Anthropic-style wire builds an image block inside a tool result that holds a ref", async () => {
    // The real message builder (the mock spreads the real module over it).
    const { toMessages } = await import("../../shared/api.ts");
    const imgId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const history: ChatMessage[] = [
      { role: "user", content: "screenshot the page" },
      { role: "assistant", content: "", toolCalls: [{ id: "call2", name: "page_screenshot", arguments: JSON.stringify({ url: "http://example.com/" }) }] },
      {
        role: "tool",
        toolCallId: "call2",
        content: "Screenshot of http://example.com/ (image/png, 1234 bytes).",
        images: [{ id: imgId, mediaType: "image/png" }],
      },
    ];

    const { messages } = toMessages(history, { [imgId]: "ZmFrZS1ieXRlcw==" }, "anthropic");
    const result = messages.flatMap((m) => (m.content as any[])).find((b) => b.type === "tool_result");
    expect(result).toBeDefined();
    expect(result.tool_use_id).toBe("call2");
    const blocks = result.content;
    expect(Array.isArray(blocks)).toBe(true);
    const image = blocks.find((b: any) => b.type === "image");
    expect(image).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png", data: "ZmFrZS1ieXRlcw==" } });
    // The tool's text still rides along after the image.
    expect(blocks.at(-1)).toMatchObject({ type: "text", text: expect.stringContaining("Screenshot") });
  });
});

describe("read_image: a saved picture goes to the model in the same call", () => {
  const imgId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const imgDir = path.join(dataDir(home.dir), "sessions", SESSION_ID, "images");

  // A picture the chat already holds, so the capable model's call has bytes
  // to carry and the not-found case stays a genuinely missing id.
  beforeAll(async () => {
    await mkdir(imgDir, { recursive: true });
    await writeFile(path.join(imgDir, `${imgId}.png`), Buffer.from("test-image-bytes"));
  });

  it("carries the image reference when the call's model can read images", async () => {
    getCapabilitiesSpy.mockResolvedValue({ images: true } as any);
    const result = await readImage.run(makeCtx("vision-test"), { id: imgId });
    expect(result).toMatchObject({ images: [{ id: imgId, mediaType: "image/png" }] });
    expect((result as any).text).toContain(imgId);
    // The ask was per call, from the call's connector and model.
    expect(getCapabilitiesSpy).toHaveBeenCalledWith("c", "vision-test", "anthropic");
  }, 30_000);

  it("says the picture was not sent, with no reference, when the model can't read images", async () => {
    getCapabilitiesSpy.mockResolvedValue({ images: false } as any);
    const result = await readImage.run(makeCtx("text-only"), { id: imgId });
    expect(typeof result).toBe("string");
    expect(result).toContain("was not sent");
    expect(result).not.toContain(imgId);
    expect(result).not.toContain(IMAGES_DIR);
  }, 30_000);

  it("says the picture was not sent when the server has no answer either way", async () => {
    // The default spy answer is undefined: unknown counts as cannot-receive.
    getCapabilitiesSpy.mockResolvedValue(undefined);
    const result = await readImage.run(makeCtx("unknown-model"), { id: imgId });
    expect(typeof result).toBe("string");
    expect(result).toContain("was not sent");
    expect(result).not.toContain(imgId);
  }, 30_000);

  it("errors when the id is malformed or unknown", async () => {
    getCapabilitiesSpy.mockResolvedValue({ images: true } as any);
    await expect(readImage.run(makeCtx("vision-test"), {})).rejects.toThrow(/Call read_image with id/);
    await expect(readImage.run(makeCtx("vision-test"), { id: "../../etc/passwd" })).rejects.toThrow(/isn't an image id/);
    await expect(readImage.run(makeCtx("vision-test"), { id: "not-a-uuid-at-all!!!!" })).rejects.toThrow(/isn't an image id/);
    // A well-formed id the chat never saved is an error naming the id.
    await expect(readImage.run(makeCtx("vision-test"), { id: "11111111-2222-3333-4444-555555555555" })).rejects.toThrow(/No picture with id/);
  }, 30_000);
});

// The contract of the image store and the read_image tool (AGENTS.md: "The
// image store is the only door"). The store holds pictures the chat owns;
// read_image reads them by id alone. These tests fail when that drifts.
describe("the image store's contract: ids in, ids out, never paths", () => {
  it("read_image takes no argument but the id", () => {
    const params = (readImage.definition as any).function.parameters;
    expect(Object.keys(params.properties)).toEqual(["id"]);
    expect(params.required).toEqual(["id"]);
  });

  it("the store refuses path-shaped ids, wherever they come from", async () => {
    const { readImage } = await import("../tools/images.ts");
    for (const bad of ["../../settings.json", "/etc/passwd", "id/../../x", "aaaa"]) {
      await expect(readImage(SESSION_ID, bad)).rejects.toThrow();
    }
  });
});

describe("the offered tool list", () => {
  // All three tools are listed for the model like any other: the page-inspector
  // list is offered as-is (whether a model may receive images is decided per
  // call, not per listing), and each tool's own Settings switch takes it out.
  it("offers the web tools, each with its own label, summary and switch", async () => {
    const { toolRoutes } = await import("../tools/tools.ts");
    const get = async (parts: string[], method: string, body?: unknown) => {
      const req = (body === undefined ? Readable.from([]) : Readable.from([Buffer.from(JSON.stringify(body))])) as unknown as IncomingMessage;
      let out = "";
      const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (out = t) } as unknown as ServerResponse;
      await toolRoutes({ req, res, parts, method, search: "" });
      return out ? JSON.parse(out) : null;
    };
    const web = (await get(["tools"], "GET")).groups.find((g: any) => g.id === "web");
    expect(web.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining(["inspect_page", "page_screenshot"]),
    );
    expect(web.tools.map((t: any) => t.name)).not.toContain("read_image");
    const inspectListed = web.tools.find((t: any) => t.name === "inspect_page");
    expect(inspectListed.label).toBe("Inspect pages in a browser");
    expect(inspectListed.summary).toContain("script");
    expect(inspectListed.enabled).toBe(true);
    const shotListed = web.tools.find((t: any) => t.name === "page_screenshot");
    expect(shotListed.label).toBe("Screenshot a page");
    expect(shotListed.summary).toContain("screenshot");
    expect(shotListed.summary).toContain("location");
    expect(shotListed.enabled).toBe(true);
    const readListed = (await get(["tools"], "GET")).groups.find((g: any) => g.id === "images").tools.find((t: any) => t.name === "read_image");
    expect(readListed.label).toBe("Send a saved image to the model");
    expect(readListed.summary).toContain("picture");
    expect(readListed.enabled).toBe(true);

    // Each tool's own Settings switch removes it from the offered list, and
    // putting it back offers it again — the same absent-when-off behavior as
    // any tool.
    await get(["tools", "page_screenshot"], "PUT", { enabled: false });
    const shotOff = await post("context", { attachments: [], promptDir: "/work" });
    expect(shotOff.offered).not.toContain("page_screenshot");
    expect(shotOff.offered).toContain("inspect_page");
    await get(["tools", "page_screenshot"], "PUT", { enabled: true });
    await get(["tools", "inspect_page"], "PUT", { enabled: false });
    const inspectOff = await post("context", { attachments: [], promptDir: "/work" });
    expect(inspectOff.offered).not.toContain("inspect_page");
    await get(["tools", "inspect_page"], "PUT", { enabled: true });
    await get(["tools", "read_image"], "PUT", { enabled: false });
    const readOff = await post("context", { attachments: [], promptDir: "/work" });
    expect(readOff.offered).not.toContain("read_image");
    expect(readOff.offered).toContain("page_screenshot");
    await get(["tools", "read_image"], "PUT", { enabled: true });
    const allOn = await post("context", { attachments: [], promptDir: "/work" });
    expect(allOn.offered).toContain("inspect_page");
    expect(allOn.offered).toContain("page_screenshot");
    expect(allOn.offered).toContain("read_image");
  });

  const post = async (name: string, body: object) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
    let out = "";
    const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (out = t) } as unknown as ServerResponse;
    const { toolRoutes } = await import("../tools/tools.ts");
    await toolRoutes({ req, res, parts: ["tools", name], method: "POST", search: "" });
    return JSON.parse(out);
  };
});