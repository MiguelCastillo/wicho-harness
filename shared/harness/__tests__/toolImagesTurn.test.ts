import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

// A tool's saved picture (a screenshot, say): the turn loop records the ref on
// the tool message so the page can draw it, and sends the bytes to the model
// only when the connection's own answer says the model can read images.

const { mockStream, mockRunTool, mockCaps } = vi.hoisted(() => ({
  mockStream: vi.fn(),
  mockRunTool: vi.fn(),
  mockCaps: vi.fn(),
}));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool, getCapabilities: mockCaps };
});

import { runTurn } from "../agent";

const shot = { id: "call1", name: "page_screenshot", arguments: JSON.stringify({ url: "http://x/" }) };
const ref = { id: "img1", mediaType: "image/png" };
const PNG = Buffer.from("png-bytes").toString("base64");

function setup(readImage?: (chatId: string, id: string) => Promise<Buffer>) {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", kind: "llama", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "look",
    ...(readImage ? { imagesBase64: {}, readImage } : {}),
  };
  return { config, cb: cb as RunTurnCallbacks };
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
  mockCaps.mockReset().mockResolvedValue(undefined);
  mockStream
    .mockResolvedValueOnce({ toolCalls: [shot], usage: undefined })
    .mockResolvedValue({ toolCalls: [], usage: undefined });
  mockRunTool.mockResolvedValue({ result: "Screenshot saved.", images: [ref] });
});

describe("a tool's saved picture in a turn", () => {
  it("records the ref on the tool message for the page, with no image map", async () => {
    // No readImage: the browser harness, or a caller that never passes one.
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m) => m.role === "tool");
    expect(tool?.images).toEqual([ref]);
    // The model was asked nothing about images; no bytes anywhere.
    expect(mockCaps).not.toHaveBeenCalled();
    expect(mockStream.mock.calls.every((c) => !c[0].images)).toBe(true);
  });

  it("keeps the ref on the message but sends no bytes to a model that can't read images", async () => {
    const readImage = vi.fn(async () => Buffer.from("png-bytes"));
    mockCaps.mockResolvedValue({ images: false });
    const t = setup(readImage);
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m) => m.role === "tool");
    expect(tool?.images).toEqual([ref]);
    expect(readImage).not.toHaveBeenCalled();
    // The request after the tool round carries no image data: the image map
    // is the same object, and it stays empty.
    const second = mockStream.mock.calls[1][0] as any;
    expect(Object.keys(second.images ?? {})).toHaveLength(0);
  });

  it("sends no bytes when the server has no answer about the model", async () => {
    const readImage = vi.fn(async () => Buffer.from("png-bytes"));
    mockCaps.mockResolvedValue(undefined);
    const t = setup(readImage);
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m) => m.role === "tool");
    expect(tool?.images).toEqual([ref]);
    expect(readImage).not.toHaveBeenCalled();
  });

  it("attaches the bytes to the next request when the model can read images", async () => {
    const readImage = vi.fn(async () => Buffer.from("png-bytes"));
    mockCaps.mockResolvedValue({ images: true });
    const t = setup(readImage);
    const r = await runTurn(t.config, t.cb);
    const tool = r.messages.find((m) => m.role === "tool");
    expect(tool?.images).toEqual([ref]);
    expect(readImage).toHaveBeenCalledWith("a", "img1");
    const second = mockStream.mock.calls[1][0] as any;
    expect(second.images).toEqual({ img1: PNG });
  });
});