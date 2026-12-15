import { useEffect, useId, useState } from "react";
import { Box, Button, ButtonBase, CircularProgress, Collapse, Typography } from "@mui/material";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlineOutlined";
import type { BackgroundJob } from "../../../shared/types/index.ts";
import { failedEnd, failedLabel, isFailedJob, jobDetailLines, jobsTabLabel, unseenFailures } from "../../state/jobsTab";
import { formatDuration } from "../../state/jobList";
import { loadSeenFailures, saveSeenFailures } from "../../state/seenJobFailures";

// Marks the tab so the box's group can give it the box's focus border.
export const JOBS_TAB_ATTR = "data-jobs-tab";

// One job in the open list: its command cut to one line, which opens its
// details when tapped. A running job shows how long it has run and Stop; a
// refusal from the server shows its reason under the line. A failed job shows
// how it ended, in red, and no Stop.
function JobLine({
  job: j,
  now,
  open,
  onToggle,
  onStop,
}: {
  job: BackgroundJob;
  now: number;
  open: boolean;
  onToggle: () => void;
  onStop?: (j: BackgroundJob) => Promise<unknown>;
}) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const detailsId = useId();
  const failed = isFailedJob(j);
  const stop = () => {
    if (!onStop) return;
    setStopping(true);
    setError(null);
    onStop(j)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setStopping(false));
  };
  return (
    <Box data-job={j.id} sx={{ minWidth: 0 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <ButtonBase
          aria-expanded={open}
          aria-controls={detailsId}
          title={open ? "Hide the details" : "Show the full command and details"}
          onClick={onToggle}
          sx={{ flex: 1, minWidth: 0, justifyContent: "flex-start", gap: 1, py: 0.25, borderRadius: 1, textAlign: "left" }}
        >
          <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0, fontFamily: "monospace" }}>
            {j.command}
          </Typography>
          {failed ? (
            <Typography variant="caption" color="error" sx={{ flexShrink: 0 }}>
              {failedEnd(j)}
            </Typography>
          ) : (
            <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
              {formatDuration(now - j.startedAt)}
            </Typography>
          )}
        </ButtonBase>
        {onStop && !failed && (
          <Button size="small" color="error" disabled={stopping} onClick={stop} sx={{ flexShrink: 0 }}>
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        )}
      </Box>
      {error && (
        <Typography variant="caption" color="error" component="div" role="alert">
          {error}
        </Typography>
      )}
      <Collapse in={open} unmountOnExit>
        <Box id={detailsId} sx={{ pb: 0.5 }}>
          <Typography
            variant="body2"
            component="div"
            sx={{ fontFamily: "monospace", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}
          >
            {j.command}
          </Typography>
          <Box component="dl" sx={{ m: 0, mt: 0.5, display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 1 }}>
            {jobDetailLines(j).map(([label, value]) => (
              <Box key={label} sx={{ display: "contents" }}>
                <Typography component="dt" variant="caption" color="text.secondary">
                  {label}
                </Typography>
                <Typography component="dd" variant="caption" sx={{ m: 0, overflowWrap: "anywhere", userSelect: "text" }}>
                  {value}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
      </Collapse>
    </Box>
  );
}

// A small tab on the message box's top edge, left-aligned, sharing the box's
// border: a spinner and "N jobs running" while this chat has a background job
// running. With none it draws nothing, so the box looks as it does without it.
// It sits in the layout's strip above the box, so the strip grows by its
// height and the chat makes room instead of being covered. Its bottom overlaps
// the box's top border by the border's width, hiding that piece of the line so
// tab and box read as one outline.
//
// Tapping it opens the list of running jobs upward, inside the same outline;
// tapping it again closes it. Closed at first, and closed again once it has
// nothing to list. An ended job leaves the list (it is no longer running).
//
// A job that failed (see isFailedJob) adds a red "N failed" to the tab, also
// drawn with no job running, until the user taps the tab once: that tap marks
// the failures seen, kept per chat in this browser so a reload doesn't bring
// them back. The list opened by that tap shows them with how they ended, until
// it closes. A job stopped on request is not a failure and just leaves.
export default function JobsTab({
  chatId,
  jobs,
  onStop,
}: {
  chatId: string;
  jobs: BackgroundJob[];
  onStop?: (j: BackgroundJob) => Promise<unknown>;
}) {
  const label = jobsTabLabel(jobs);
  // The failed jobs already seen, by id; read once, as the chat keys the tab.
  const [seen, setSeen] = useState(() => loadSeenFailures(chatId));
  const unseen = unseenFailures(jobs, seen);
  const failed = failedLabel(unseen.length);
  const [open, setOpen] = useState(false);
  // The failed jobs the open list shows: the ones unseen when it opened.
  // Failures that come while it is open show too, as they are unseen.
  const [shownFailed, setShownFailed] = useState<ReadonlySet<string>>(new Set());
  const listed = jobs.filter((j) => j.status === "running" || (isFailedJob(j) && (shownFailed.has(j.id) || !seen.has(j.id))));
  // The jobs whose details are shown, by id.
  const [details, setDetails] = useState<ReadonlySet<string>>(new Set());
  const listId = useId();
  const empty = listed.length === 0;
  useEffect(() => {
    if (empty) {
      setOpen(false);
      setShownFailed(new Set());
      setDetails(new Set());
    }
  }, [empty]);
  // A tap sees every failure shown so far; the list it opens keeps them.
  const tap = () => {
    if (unseen.length > 0) {
      const ids = unseen.map((j) => j.id);
      const all = jobs.filter(isFailedJob).map((j) => j.id).filter((id) => seen.has(id) || ids.includes(id));
      saveSeenFailures(chatId, all);
      setSeen(new Set(all));
      if (!open) setShownFailed(new Set(ids));
    }
    if (open) setShownFailed(new Set());
    setOpen((o) => !o);
  };
  // The run times count up while the list is open.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [open]);
  if (!label && !failed && !(open && !empty)) return null;
  const toggleDetails = (id: string) =>
    setDetails((d) => {
      const next = new Set(d);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <Box
      {...{ [JOBS_TAB_ATTR]: "" }}
      sx={{
        position: "relative",
        zIndex: 1,
        display: "flex",
        flexDirection: "column",
        width: open ? "auto" : "fit-content",
        maxWidth: open ? "36rem" : undefined,
        // Clear of the box's rounded corner.
        mx: 2.5,
        mb: "-1px",
        bgcolor: "background.paper",
        border: "1px solid",
        borderColor: "divider",
        borderBottom: 0,
        borderRadius: "0.75rem 0.75rem 0 0",
        color: "text.secondary",
      }}
    >
      {open && (
        <Box
          id={listId}
          role="list"
          aria-label="This chat's background jobs"
          sx={{ px: 1.25, pt: 0.75, maxHeight: "16rem", overflowY: "auto", color: "text.primary" }}
        >
          {listed.map((j) => (
            <Box role="listitem" key={j.id}>
              <JobLine job={j} now={now} open={details.has(j.id)} onToggle={() => toggleDetails(j.id)} onStop={onStop} />
            </Box>
          ))}
        </Box>
      )}
      <ButtonBase
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title={open ? "Hide the jobs" : "Show the jobs"}
        onClick={tap}
        sx={{
          alignSelf: "flex-start",
          gap: 0.75,
          px: 1.25,
          pt: 0.25,
          pb: 0.375,
          borderRadius: "0.75rem 0.75rem 0 0",
        }}
      >
        <Box role="status" sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          {label && (
            <>
              <CircularProgress size="0.875rem" color="inherit" sx={{ flexShrink: 0 }} />
              <Typography variant="caption">{label}</Typography>
            </>
          )}
          {failed && (
            <Box data-failed="" sx={{ display: "flex", alignItems: "center", gap: 0.5, color: "error.main" }}>
              <ErrorOutlineIcon sx={{ fontSize: "0.875rem" }} />
              <Typography variant="caption">{failed}</Typography>
            </Box>
          )}
          {/* Open on failures already seen, with none running. */}
          {!label && !failed && <Typography variant="caption">No jobs running</Typography>}
        </Box>
      </ButtonBase>
    </Box>
  );
}
