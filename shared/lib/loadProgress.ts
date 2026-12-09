// Reading the llama server's model-load events (GET /models/sse, handed on
// raw by getDownloadProgressStream in shared/api.ts). Pure, so it can be tested.
//
// {"model":"<id>","event":"model_status","data":{"status":"loading",
//   "progress":{"stages":["text_model","mmproj_model"],"current":"text_model","value":0.5}}}
//
// "progress" only comes from newer llama.cpp builds; without it the page shows
// an indeterminate bar. Events are keyed by model id, so other states
// (downloads, unloading) can be added to the same map later.

import type { ProgressEvent } from "./downloadProgress";

export type LoadState = { status: "loading"; percent: number | null };
export type LoadMap = Record<string, LoadState>;

// Statuses that end a load (the entry is dropped from the map).
export const FINISHED = ["loaded", "unloaded", "sleeping"];

// Whole percent over all listed stages, in order: (index of the current
// stage + its value) / number of stages. null when the event doesn't say.
export function percentFromStages(progress: unknown): number | null {
  if (!progress || typeof progress !== "object") return null;
  const { stages, current, value } = progress as Record<string, unknown>;
  if (!Array.isArray(stages) || stages.length === 0) return null;
  const index = stages.indexOf(current);
  const v = Number(value);
  if (index < 0 || typeof value !== "number" || !Number.isFinite(v)) return null;
  const within = Math.min(1, Math.max(0, v));
  return Math.min(100, Math.floor(((index + within) / stages.length) * 100));
}

// What a model_status event says about one model, or null for any other
// event, the "*" model, or a shape we don't know.
export function loadStatusOf(ev: ProgressEvent): string | null {
  if (!ev || typeof ev !== "object") return null;
  if (ev.event !== "model_status" || typeof ev.model !== "string" || !ev.model || ev.model === "*") return null;
  const status = ev.data?.status;
  return typeof status === "string" ? status : null;
}

// Whether a model's row draws the loading bar, and with what percent. Either
// the model list says "loading" or the live events do; a list that says
// "loaded" wins over a live entry that may be stale (a missed event). The
// percent is only known from the live events, else null (indeterminate).
export function loadBarFor(listStatus: string | undefined, live: LoadState | undefined): { percent: number | null } | null {
  if (listStatus === "loaded") return null;
  if (listStatus === "loading" || live) return { percent: live?.percent ?? null };
  return null;
}

// The word on a model's status chip: "loading" or "loading 42%" while the bar
// is drawn, else the list's own status.
export function loadChipLabel(listStatus: string, bar: { percent: number | null } | null): string {
  if (!bar) return listStatus;
  return bar.percent == null ? "loading" : `loading ${bar.percent}%`;
}

// What one event does to the per-model load map. Anything that isn't a
// model_status for a named model changes nothing.
export function applyLoadEvent(map: LoadMap, ev: ProgressEvent): LoadMap {
  const status = loadStatusOf(ev);
  if (status === null) return map;
  if (status === "loading") {
    return { ...map, [ev.model]: { status: "loading", percent: percentFromStages(ev.data?.progress) } };
  }
  if (FINISHED.includes(status) && ev.model in map) {
    const { [ev.model]: _gone, ...rest } = map;
    return rest;
  }
  return map;
}
