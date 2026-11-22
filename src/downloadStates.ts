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
