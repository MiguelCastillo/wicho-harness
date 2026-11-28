// Reading the llama server's download events (shape recorded in shared/api.ts,
// next to getDownloadProgressStream). Pure, so it can be tested.

export type ProgressEvent = { model: string; event: string; data?: any };

// Bytes per file -> whole percent over the files whose size is known.
// null when nothing is known yet: the page then shows an indeterminate bar.
export function percentFromFiles(progress: unknown): number | null {
  if (!progress || typeof progress !== "object") return null;
  let done = 0;
  let total = 0;
  for (const f of Object.values(progress as Record<string, any>)) {
    const t = Number(f?.total);
    const d = Number(f?.done);
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(d)) continue;
    total += t;
    done += Math.min(d, t);
  }
  if (total <= 0) return null;
  return Math.min(100, Math.floor((done / total) * 100));
}

// "0:07", "2:05", "1:02:03".
export function elapsedText(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export type ProgressMap = Record<string, number | null>;

// What one event does to the per-model percentages. Events of other kinds,
// or without a model id, change nothing.
export function applyProgressEvent(map: ProgressMap, ev: ProgressEvent): ProgressMap {
  if (!ev || typeof ev.model !== "string" || ev.model === "*") return map;
  if (ev.event === "download_progress") {
    const p = percentFromFiles(ev.data?.progress);
    // Keep the last known percent if this event doesn't know it yet.
    return { ...map, [ev.model]: p ?? map[ev.model] ?? null };
  }
  if (ev.event === "download_finished") return { ...map, [ev.model]: 100 };
  // Cancelled by the user: forget the percentage.
  if (ev.event === "download_failed" && ev.data?.stopped === true) {
    const { [ev.model]: _gone, ...rest } = map;
    return rest;
  }
  return map;
}
