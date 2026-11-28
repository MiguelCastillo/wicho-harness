import { describe, expect, it } from "vitest";
import {
  appliedStopEvent,
  downloadFailure,
  failedDownload,
  finishedDownload,
  isDownloading,
  startedDownload,
  type DownloadStates,
} from "../lib/downloadStates";

describe("download states", () => {
  it("tracks two downloads independently: start two, finish one, fail one", () => {
    let s: DownloadStates = {};
    s = startedDownload(s, "a/x");
    s = startedDownload(s, "b/y");
    expect(isDownloading(s, "a/x")).toBe(true);
    expect(isDownloading(s, "b/y")).toBe(true);
    s = finishedDownload(s, "a/x");
    expect(isDownloading(s, "a/x")).toBe(false);
    expect(isDownloading(s, "b/y")).toBe(true);
    s = failedDownload(s, "b/y", "no space");
    expect(isDownloading(s, "b/y")).toBe(false);
    expect(downloadFailure(s, "b/y")).toBe("no space");
    expect(downloadFailure(s, "a/x")).toBeNull();
  });

  it("an unknown id is idle and has no failure", () => {
    expect(isDownloading({}, "z")).toBe(false);
    expect(downloadFailure({}, "z")).toBeNull();
  });

  it("a failed result can be started again", () => {
    let s = failedDownload({}, "a/x", "boom");
    s = startedDownload(s, "a/x");
    expect(isDownloading(s, "a/x")).toBe(true);
    expect(downloadFailure(s, "a/x")).toBeNull();
  });

  it("does not change the object it was given", () => {
    const before: DownloadStates = {};
    startedDownload(before, "a/x");
    expect(before).toEqual({});
  });

  it("a stopped failure returns to idle with no failure message", () => {
    let s: DownloadStates = startedDownload({}, "a/x:Q8");
    s = appliedStopEvent(s, { model: "a/x:Q8", event: "download_failed", data: { stopped: true } });
    expect(s["a/x:Q8"]).toBeUndefined();
    expect(isDownloading(s, "a/x:Q8")).toBe(false);
    expect(downloadFailure(s, "a/x:Q8")).toBeNull();
  });

  it("a real failure keeps its message", () => {
    let s: DownloadStates = failedDownload(startedDownload({}, "a/x"), "a/x", "disk full");
    s = appliedStopEvent(s, { model: "a/x", event: "download_failed", data: { error: "disk full" } });
    expect(downloadFailure(s, "a/x")).toBe("disk full");
    const t = appliedStopEvent(startedDownload({}, "a/x"), { model: "a/x", event: "download_failed", data: {} });
    expect(isDownloading(t, "a/x")).toBe(true);
  });
});
