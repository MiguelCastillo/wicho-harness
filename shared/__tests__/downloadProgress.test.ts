import { describe, expect, it } from "vitest";
import { applyProgressEvent, elapsedText, percentFromFiles } from "../lib/downloadProgress";

describe("percentFromFiles", () => {
  it("sums bytes over files with a known size", () => {
    expect(percentFromFiles({ a: { done: 25, total: 100 }, b: { done: 25, total: 100 } })).toBe(25);
  });
  it("ignores files whose total is 0", () => {
    expect(percentFromFiles({ a: { done: 50, total: 100 }, b: { done: 0, total: 0 } })).toBe(50);
  });
  it("is null when nothing is known", () => {
    expect(percentFromFiles({})).toBeNull();
    expect(percentFromFiles(undefined)).toBeNull();
    expect(percentFromFiles({ a: { done: 0, total: 0 } })).toBeNull();
  });
  it("never goes over 100", () => {
    expect(percentFromFiles({ a: { done: 300, total: 100 } })).toBe(100);
  });
});

describe("elapsedText", () => {
  it("formats", () => {
    expect(elapsedText(7)).toBe("0:07");
    expect(elapsedText(125)).toBe("2:05");
    expect(elapsedText(3723)).toBe("1:02:03");
    expect(elapsedText(-4)).toBe("0:00");
  });
});

describe("applyProgressEvent", () => {
  it("follows each model id on its own", () => {
    let m = applyProgressEvent({}, { model: "a:Q4", event: "download_progress", data: { progress: { u: { done: 10, total: 100 } } } });
    m = applyProgressEvent(m, { model: "b:Q4", event: "download_progress", data: { progress: { u: { done: 90, total: 100 } } } });
    expect(m).toEqual({ "a:Q4": 10, "b:Q4": 90 });
  });
  it("keeps the last percent when an event doesn't know it", () => {
    const m = applyProgressEvent({ x: 40 }, { model: "x", event: "download_progress", data: { progress: {} } });
    expect(m.x).toBe(40);
  });
  it("finished means 100; other events and '*' change nothing", () => {
    expect(applyProgressEvent({}, { model: "x", event: "download_finished" })).toEqual({ x: 100 });
    const m = {};
    expect(applyProgressEvent(m, { model: "*", event: "models_reload" })).toBe(m);
    expect(applyProgressEvent(m, { model: "x", event: "model_status" })).toBe(m);
  });
});

import { applyProgressEvent as applyStop } from "../lib/downloadProgress";
describe("stopped download progress", () => {
  it("forgets the percent on a stopped failure, keeps it on a real one", () => {
    const m = { "a/x:Q8": 40 };
    expect(applyStop(m, { model: "a/x:Q8", event: "download_failed", data: { stopped: true } })).toEqual({});
    expect(applyStop(m, { model: "a/x:Q8", event: "download_failed", data: {} })).toEqual(m);
  });
});
