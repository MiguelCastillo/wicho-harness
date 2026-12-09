import { useEffect, useRef, useState } from "react";
import { getDownloadProgressStream } from "../../shared/api";
import { FINISHED, applyLoadEvent, loadStatusOf, type LoadMap } from "../../shared/lib/loadProgress";

// Follows the llama server's live model events for one connection. `onMap` gets
// the per-model load map each time it changes; `onSettled` is called with a
// model's id and status when that model ends a load (loaded, unloaded or
// sleeping), so a screen can read its list again. Returns a function that
// closes the stream. The server sends the last event to a new listener, so a
// load already under way shows up at once.
export function watchModelLoads(
  connectorId: string,
  onMap: (map: LoadMap) => void,
  onSettled: (model: string, status: string) => void = () => {},
): () => void {
  let map: LoadMap = {};
  let stopped = false;
  const close = getDownloadProgressStream(connectorId, (ev) => {
    if (stopped) return;
    const next = applyLoadEvent(map, ev);
    if (next !== map) {
      map = next;
      onMap(map);
    }
    const status = loadStatusOf(ev);
    if (status !== null && FINISHED.includes(status)) onSettled(ev.model, status);
  });
  return () => {
    stopped = true;
    close();
  };
}

const NONE: LoadMap = {};

// The models loading right now on one connection, by model id: `{status:
// "loading", percent}`, with percent null when the server doesn't say.
// Nothing (and no stream) without a connection id or while `enabled` is false;
// pass the id only for a llama connection. `onSettled` may change on every
// render; the latest one is used.
export function useModelLoad(
  connectorId: string | undefined,
  onSettled?: (model: string, status: string) => void,
  enabled = true,
): LoadMap {
  const [map, setMap] = useState<LoadMap>(NONE);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  useEffect(() => {
    setMap(NONE);
    if (!connectorId || !enabled) return;
    return watchModelLoads(connectorId, setMap, (model, status) => settled.current?.(model, status));
  }, [connectorId, enabled]);
  return map;
}
