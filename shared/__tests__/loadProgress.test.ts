import { describe, expect, it } from "vitest";
import { applyLoadEvent, loadBarFor, loadChipLabel, loadStatusOf, percentFromStages } from "../lib/loadProgress";

const loading = (model: string, progress?: unknown) => ({
  model,
  event: "model_status",
  data: { status: "loading", ...(progress === undefined ? {} : { progress }) },
});
const ended = (model: string, status: string) => ({ model, event: "model_status", data: { status } });

describe("percentFromStages", () => {
  it("one stage: the value is the percent", () => {
    expect(percentFromStages({ stages: ["text_model"], current: "text_model", value: 0.42 })).toBe(42);
  });
  it("several stages: finished stages count in full", () => {
    const stages = ["text_model", "spec_model", "mmproj_model"];
    expect(percentFromStages({ stages, current: "text_model", value: 0.5 })).toBe(16);
    expect(percentFromStages({ stages, current: "spec_model", value: 0.5 })).toBe(50);
    expect(percentFromStages({ stages, current: "mmproj_model", value: 1 })).toBe(100);
  });
  it("keeps the value inside 0..1", () => {
    expect(percentFromStages({ stages: ["a"], current: "a", value: 7 })).toBe(100);
    expect(percentFromStages({ stages: ["a"], current: "a", value: -1 })).toBe(0);
  });
  it("is null when the event doesn't say", () => {
    expect(percentFromStages(undefined)).toBeNull();
    expect(percentFromStages({})).toBeNull();
    expect(percentFromStages({ stages: [], current: "a", value: 0.5 })).toBeNull();
    expect(percentFromStages({ stages: ["a"], current: "b", value: 0.5 })).toBeNull();
    expect(percentFromStages({ stages: ["a"], current: "a", value: "0.5" })).toBeNull();
    expect(percentFromStages({ stages: ["a"], current: "a", value: NaN })).toBeNull();
  });
});

describe("applyLoadEvent", () => {
  it("loading without progress is indeterminate (null)", () => {
    expect(applyLoadEvent({}, loading("m"))).toEqual({ m: { status: "loading", percent: null } });
  });
  it("loading with progress gives the percent, and follows each model on its own", () => {
    let m = applyLoadEvent({}, loading("a", { stages: ["text_model"], current: "text_model", value: 0.25 }));
    m = applyLoadEvent(m, loading("b", { stages: ["text_model", "mmproj_model"], current: "mmproj_model", value: 0.5 }));
    expect(m).toEqual({
      a: { status: "loading", percent: 25 },
      b: { status: "loading", percent: 75 },
    });
  });
  it("a later event replaces the percent", () => {
    let m = applyLoadEvent({}, loading("a", { stages: ["t"], current: "t", value: 0.1 }));
    m = applyLoadEvent(m, loading("a", { stages: ["t"], current: "t", value: 0.9 }));
    expect(m.a.percent).toBe(90);
  });
  it("loaded, unloaded and sleeping end the entry", () => {
    for (const status of ["loaded", "unloaded", "sleeping"]) {
      const start = { a: { status: "loading" as const, percent: 50 }, b: { status: "loading" as const, percent: null } };
      expect(applyLoadEvent(start, ended("a", status))).toEqual({ b: { status: "loading", percent: null } });
    }
  });
  it("an end event for a model not loading changes nothing", () => {
    const start = {};
    expect(applyLoadEvent(start, ended("a", "loaded"))).toBe(start);
  });
  it("junk changes nothing", () => {
    const start = { a: { status: "loading" as const, percent: 5 } };
    const junk: any[] = [
      null,
      undefined,
      "text",
      42,
      {},
      { model: "a" },
      { model: "a", event: "download_progress", data: { progress: {} } },
      { model: "*", event: "model_status", data: { status: "loading" } },
      { model: "", event: "model_status", data: { status: "loading" } },
      { model: 7, event: "model_status", data: { status: "loading" } },
      { model: "a", event: "model_status" },
      { model: "a", event: "model_status", data: { status: 3 } },
      { model: "a", event: "model_status", data: { status: "exploded" } },
    ];
    for (const ev of junk) expect(applyLoadEvent(start, ev)).toBe(start);
  });
});

describe("loadBarFor", () => {
  const live = { status: "loading" as const, percent: 40 };
  it("draws the bar when the list says loading, with or without a live percent", () => {
    expect(loadBarFor("loading", undefined)).toEqual({ percent: null });
    expect(loadBarFor("loading", live)).toEqual({ percent: 40 });
  });
  it("draws the bar when only the live events say loading", () => {
    expect(loadBarFor("unloaded", live)).toEqual({ percent: 40 });
    expect(loadBarFor("unloaded", { status: "loading", percent: null })).toEqual({ percent: null });
  });
  it("draws nothing for loaded, unloaded or an unknown status", () => {
    expect(loadBarFor("loaded", undefined)).toBeNull();
    expect(loadBarFor("unloaded", undefined)).toBeNull();
    expect(loadBarFor(undefined, undefined)).toBeNull();
  });
  it("a list that says loaded wins over a stale live entry", () => {
    expect(loadBarFor("loaded", live)).toBeNull();
  });
});

describe("loadStatusOf", () => {
  it("gives the status of a model_status event, null otherwise", () => {
    expect(loadStatusOf(ended("a", "loaded"))).toBe("loaded");
    expect(loadStatusOf(loading("a"))).toBe("loading");
    expect(loadStatusOf({ model: "*", event: "model_status", data: { status: "loaded" } })).toBeNull();
    expect(loadStatusOf({ model: "a", event: "other", data: { status: "loaded" } })).toBeNull();
    expect(loadStatusOf(null as any)).toBeNull();
  });
});

describe("the model menu's drawing choice", () => {
  const live = { status: "loading" as const, percent: 42 };
  const draw = (status: string, l?: typeof live) => {
    const bar = loadBarFor(status, l);
    return { bar, chip: loadChipLabel(status, bar) };
  };
  it("loading: a bar and a chip with the percent", () => {
    expect(draw("loading", live)).toEqual({ bar: { percent: 42 }, chip: "loading 42%" });
  });
  it("loading with no percent: an indeterminate bar and a plain chip", () => {
    expect(draw("loading")).toEqual({ bar: { percent: null }, chip: "loading" });
  });
  it("loaded and unloaded: no bar, the list's own word", () => {
    expect(draw("loaded")).toEqual({ bar: null, chip: "loaded" });
    expect(draw("unloaded")).toEqual({ bar: null, chip: "unloaded" });
  });
  it("loaded wins over a stale live entry", () => {
    expect(draw("loaded", live)).toEqual({ bar: null, chip: "loaded" });
  });
});
