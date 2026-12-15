import { useCallback, useEffect, useRef, useState } from "react";
import { openAppEvents } from "../state/appEvents";
import { type JobListItem, listAllJobs } from "../../shared/api";

// Only a safety net for changes this server isn't told of (a job list written
// by the other server). Changes this server makes arrive as a "jobList" event.
export const JOB_LIST_REFRESH_MS = 60_000;

// Keeps `onJobs` current with every chat's background jobs: loads now, when the
// server says the list changed ("jobList" event), when the page becomes
// visible again, and every `everyMs` while the page is visible as a backup. A
// failed load keeps what was shown. Returns `load` (to ask again at once) and
// a function that stops all of it.
export function watchJobList(onJobs: (jobs: JobListItem[]) => void, everyMs = JOB_LIST_REFRESH_MS): { load: () => void; stop: () => void } {
  let stopped = false;
  let latest = 0;
  const load = () => {
    const mine = ++latest;
    listAllJobs()
      .then((jobs) => !stopped && mine === latest && onJobs(jobs))
      .catch(() => {});
  };
  const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
  const tick = () => visible() && load();
  load();
  const timer = setInterval(tick, everyMs);
  const onVisibility = () => tick();
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  const events = openAppEvents();
  const onJobList = () => load();
  events?.source.addEventListener("jobList", onJobList);
  return {
    load,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      events?.source.removeEventListener("jobList", onJobList);
      events?.release();
    },
  };
}

// Every chat's background jobs, newest first; [] until they load. `reload`
// asks again at once (a stop just answered).
export function useJobList(): { jobs: JobListItem[]; reload: () => void } {
  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const watch = useRef<{ load: () => void } | null>(null);
  useEffect(() => {
    const w = watchJobList(setJobs);
    watch.current = w;
    return () => {
      watch.current = null;
      w.stop();
    };
  }, []);
  const reload = useCallback(() => watch.current?.load(), []);
  return { jobs, reload };
}
