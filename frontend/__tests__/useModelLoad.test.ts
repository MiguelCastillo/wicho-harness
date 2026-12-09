import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchModelLoads } from "../hooks/useModelLoad";
import type { LoadMap } from "../../shared/lib/loadProgress";

class FakeSource {
  static all: FakeSource[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeSource.all.push(this);
  }
  emit(data: unknown) {
    this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) } as MessageEvent);
  }
  close() {
    this.closed = true;
  }
}

const status = (model: string, st: string, progress?: unknown) => ({ model, event: "model_status", data: { status: st, progress } });

beforeEach(() => {
  FakeSource.all = [];
  vi.stubGlobal("EventSource", FakeSource);
});
afterEach(() => vi.unstubAllGlobals());

describe("watchModelLoads", () => {
  it("opens the stream of the given connection", () => {
    const stop = watchModelLoads("c1", () => {});
    expect(FakeSource.all).toHaveLength(1);
    expect(FakeSource.all[0].url).toBe("/api/c/c1/models/sse");
    stop();
  });

  it("folds events into a map by model id and hands on each change", () => {
    const maps: LoadMap[] = [];
    const stop = watchModelLoads("c1", (m) => maps.push(m));
    const src = FakeSource.all[0];
    src.emit(status("a", "loading"));
    src.emit(status("a", "loading", { stages: ["text_model", "mmproj_model"], current: "mmproj_model", value: 0.5 }));
    src.emit(status("b", "loading", { stages: ["text_model"], current: "text_model", value: 0.2 }));
    expect(maps.at(-1)).toEqual({
      a: { status: "loading", percent: 75 },
      b: { status: "loading", percent: 20 },
    });
    src.emit(status("a", "loaded"));
    expect(maps.at(-1)).toEqual({ b: { status: "loading", percent: 20 } });
    stop();
  });

  it("does not hand on events that change nothing", () => {
    const onMap = vi.fn();
    const stop = watchModelLoads("c1", onMap);
    const src = FakeSource.all[0];
    src.emit({ model: "*", event: "models_reload" });
    src.emit("not json");
    src.emit(status("a", "unloaded"));
    expect(onMap).not.toHaveBeenCalled();
    stop();
  });

  it("calls onSettled when a model's status says loaded, unloaded or sleeping", () => {
    const settled = vi.fn();
    const stop = watchModelLoads("c1", () => {}, settled);
    const src = FakeSource.all[0];
    src.emit(status("a", "loading"));
    expect(settled).not.toHaveBeenCalled();
    src.emit(status("a", "loaded"));
    src.emit(status("b", "unloaded"));
    src.emit(status("c", "sleeping"));
    src.emit({ model: "*", event: "model_status", data: { status: "loaded" } });
    expect(settled.mock.calls).toEqual([
      ["a", "loaded"],
      ["b", "unloaded"],
      ["c", "sleeping"],
    ]);
    stop();
  });

  it("closes the stream and ignores later events once stopped", () => {
    const onMap = vi.fn();
    const settled = vi.fn();
    const stop = watchModelLoads("c1", onMap, settled);
    const src = FakeSource.all[0];
    stop();
    expect(src.closed).toBe(true);
    src.emit(status("a", "loading"));
    src.emit(status("a", "loaded"));
    expect(onMap).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
  });
});
