// Each search result tracks its own download. An id with no entry is idle.
export type DownloadState =
  | { state: "downloading" }
  | { state: "done" }
  | { state: "failed"; message: string };

export type DownloadStates = Record<string, DownloadState>;

export function startedDownload(states: DownloadStates, id: string): DownloadStates {
  return { ...states, [id]: { state: "downloading" } };
}

export function finishedDownload(states: DownloadStates, id: string): DownloadStates {
  return { ...states, [id]: { state: "done" } };
}

export function failedDownload(states: DownloadStates, id: string, message: string): DownloadStates {
  return { ...states, [id]: { state: "failed", message } };
}

export function isDownloading(states: DownloadStates, id: string): boolean {
  return states[id]?.state === "downloading";
}

export function downloadFailure(states: DownloadStates, id: string): string | null {
  const s = states[id];
  return s && s.state === "failed" ? s.message : null;
}

// Forget a result's state (back to idle).
export function clearedDownload(states: DownloadStates, id: string): DownloadStates {
  const { [id]: _gone, ...rest } = states;
  return rest;
}

// The llama server's download_failed event with stopped: true means the user
// cancelled: the download goes back to idle, with no failure message. Any other
// event (or a real failure) leaves the states as they are.
export function isStoppedEvent(ev: { model?: unknown; event?: string; data?: any }): boolean {
  return ev?.event === "download_failed" && ev.data?.stopped === true && typeof ev.model === "string";
}

export function appliedStopEvent(
  states: DownloadStates,
  ev: { model?: unknown; event?: string; data?: any },
): DownloadStates {
  if (!isStoppedEvent(ev)) return states;
  const id = ev.model as string;
  return states[id]?.state === "downloading" ? clearedDownload(states, id) : states;
}
