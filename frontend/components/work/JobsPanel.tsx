import { useEffect, useState } from "react";
import { Box, Button, Chip, Collapse, Typography } from "@mui/material";
import type { JobListItem } from "../../../shared/api";
import { PANEL_VARIANTS } from "../shared/Panel";
import { sessionHash } from "../../../shared/state/sessionRoute";
import { type JobBucket, type JobState, canStop, jobDuration, jobEnd, jobState, matchesBuckets } from "../../state/jobList";

// The chip's wording and look for each state. A lost job looks orphaned: no
// server watches it and how it ended is unknown; only its tooltip, its details
// and the missing Stop tell it apart.
const ORPHANED_CHIP = { label: "Orphaned", color: "warning", variant: "filled" } as const;
const STATE_CHIP: Record<JobState, { label: string; color: "info" | "warning" | "success" | "error" | "default"; variant: "filled" | "outlined" }> = {
  running: { label: "Running", color: "info", variant: "filled" },
  orphaned: ORPHANED_CHIP,
  failed: { label: "Failed", color: "error", variant: "outlined" },
  done: { label: "Done", color: "success", variant: "outlined" },
  stopped: { label: "Stopped", color: "default", variant: "outlined" },
  lost: ORPHANED_CHIP,
};

// What the chip's tooltip says each state means.
const STATE_MEANING: Record<JobState, string> = {
  running: "Running, watched by a wicho server",
  orphaned: "Still running, but no wicho server watches it",
  failed: "Ended by itself with an error or a signal",
  done: "Ended by itself",
  stopped: "Stopped on request",
  lost: "Its process is gone and left no word of how it ended",
};

// What the details say of a lost job's process.
const LOST_DETAIL = "Gone; how it ended is unknown";

const time = (t: number) => new Date(t).toLocaleString();

// The job's recorded details, one "label: value" line each; a value left out
// is not known.
function detailLines(j: JobListItem): [string, string][] {
  const s = j.startedBy;
  const lost = jobState(j) === "lost";
  const lines: [string, string | null | undefined][] = [
    ["Folder", j.cwd],
    ["Job id", j.id],
    ["Process", `pid ${j.process.pid}, group ${j.process.pgid}`],
    ["Process start", j.process.osStartTime],
    ["Process now", lost ? LOST_DETAIL : null],
    ["Started", time(j.startedAt)],
    // A lost job's end time is when it was found gone, not when it ended.
    [lost ? "Found gone" : "Ended", j.endedAt ? `${time(j.endedAt)}${jobEnd(j) ? ` (${jobEnd(j)})` : ""}` : null],
    ["Plan step", j.origin.stepNumber ? `Step ${j.origin.stepNumber}` : null],
    ["Started by", `server ${s.serverId}, pid ${s.pid}`],
    ["Port", s.port ? String(s.port) : null],
    ["Host", s.hostname],
    ["Version", [s.version, s.commit].filter(Boolean).join(" ") || null],
    ["Checkout", s.checkout],
    ["Owner now", `server ${j.owner.serverId}, pid ${j.owner.pid}`],
    ["Handed over", j.handedOver ? `${time(j.handedOver.at)} by server ${j.handedOver.serverId}` : null],
    ["Taken over", j.takenOver ? `${time(j.takenOver.at)} from server ${j.takenOver.from}` : null],
  ];
  return lines.filter((l): l is [string, string] => !!l[1]);
}

function JobRow({ job: j, now, onStop }: { job: JobListItem; now: number; onStop?: (j: JobListItem) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = jobState(j);
  const chip = STATE_CHIP[state];
  const end = jobEnd(j);
  const stop = () => {
    if (!onStop) return;
    setStopping(true);
    setError(null);
    onStop(j)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setStopping(false));
  };
  return (
    // A flowing entry (Panel.tsx's flowEntry): no fill, no left bar, a hairline
    // under each entry but the last, so rows read as one list, not as boxes.
    <Box sx={PANEL_VARIANTS.flowEntry} data-job={`${j.sessionId}/${j.id}`}>
      <Box sx={{ width: "100%", minWidth: 0 }}>
        <Typography
          variant="body2"
          title={j.command}
          sx={{
            fontFamily: "monospace",
            fontWeight: 500,
            overflowWrap: "anywhere",
            display: "-webkit-box",
            WebkitLineClamp: 3,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {j.command}
        </Typography>
        {/* The chat it belongs to, right under the title like the work entries'
            branch line, so both kinds of entry read the same way down. */}
        <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: "anywhere" }}>
          {j.title === null ? "Its chat was deleted" : `In ${j.title || "an untitled chat"}`}
        </Typography>
        {/* Every block after the title pair carries the same 12px top margin,
            so the gaps inside a card match its own padding and read evenly. */}
        <Box sx={{ mt: 1.5, display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1 }}>
          <Chip size="small" label={chip.label} color={chip.color} variant={chip.variant} title={STATE_MEANING[state]} />
          <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
            {[jobDuration(j, now), state === "failed" ? end : ""].filter(Boolean).join(" · ")}
          </Typography>
        </Box>
        <Collapse in={open} unmountOnExit>
          <Box component="dl" sx={{ m: 0, mt: 1.5, display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 1 }}>
            {detailLines(j).map(([label, value]) => (
              <Box key={label} sx={{ display: "contents" }}>
                <Typography component="dt" variant="caption" color="text.secondary">
                  {label}
                </Typography>
                <Typography component="dd" variant="caption" sx={{ m: 0, overflowWrap: "anywhere" }}>
                  {value}
                </Typography>
              </Box>
            ))}
          </Box>
        </Collapse>
        {error && (
          <Typography variant="caption" color="error" component="div" role="alert" sx={{ mt: 1.5 }}>
            {error}
          </Typography>
        )}
        <Box sx={{ mt: 1.5, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
          {j.title !== null && (
            <Button size="small" variant="outlined" component="a" href={sessionHash(j.sessionId)}>
              Open chat
            </Button>
          )}
          <Button size="small" variant="outlined" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide details" : "Details"}
          </Button>
          {onStop && canStop(j) && (
            <Button size="small" variant="outlined" color="error" disabled={stopping} onClick={stop}>
              {stopping ? "Stopping…" : "Stop"}
            </Button>
          )}
        </Box>
      </Box>
    </Box>
  );
}

// Every chat's background jobs, newest first, filtered to the checked
// buckets: the command, its state, how long it ran, the chat it belongs to,
// and on request where it came from (process, server, port, host, version,
// folder). Running ones can be stopped. Rendered inside the sessions panel,
// under a collapsible section header; the filter dropdown sits in that
// header, so the checked buckets come in from the sessions panel.
export default function JobsPanel({
  jobs: allJobs,
  onStop,
  checked,
}: {
  jobs: JobListItem[];
  onStop?: (j: JobListItem) => Promise<void>;
  // Which buckets to show (see jobList.ts). None checked shows none; all
  // checked shows every job.
  checked: JobBucket[];
}) {
  const jobs = allJobs.filter((j) => matchesBuckets(j, checked));
  const running = jobs.some((j) => j.status === "running");
  // The run time of running jobs counts up while one is shown.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [running]);
  return (
    <Box sx={{ width: "100%" }}>
      {jobs.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ px: 2, pb: 1 }}>
          {checked.length === 0 ? "Nothing is checked; pick which jobs to show with the filter." : "No jobs match."}
        </Typography>
      ) : (
        <Box sx={{ pb: 1, display: "flex", flexDirection: "column", gap: 1 }}>
          {jobs.map((j) => (
            <JobRow key={`${j.sessionId}/${j.id}`} job={j} now={now} onStop={onStop} />
          ))}
        </Box>
      )}
    </Box>
  );
}
