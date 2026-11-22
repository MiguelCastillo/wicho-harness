import { describe, expect, it } from "vitest";
import {
  downloadFailure,
  failedDownload,
  finishedDownload,
  isDownloading,
  startedDownload,
  type DownloadStates,
} from "../downloadStates";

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
});
