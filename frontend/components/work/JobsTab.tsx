import { useEffect, useId, useState, type ReactNode } from "react";
import { Box, Button, ButtonBase, Collapse, Typography } from "@mui/material";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlineOutlined";
import type { BackgroundJob } from "../../../shared/types/index.ts";
import {
  failedEnd,
  failedLabel,
  isFailedJob,
  jobDetailGroups,
  jobMark,
  jobRowLine,
  jobsTabLabel,
  unseenFailures,
  type JobDetailGroup,
} from "../../state/jobsTab";
import { loadSeenFailures, saveSeenFailures } from "../../state/seenJobFailures";
import { CardDetail, CardMainLine, Code } from "../shared/TextRoles";

// Marks the tab so the box's group can give it the box's focus border.
export const JOBS_TAB_ATTR = "data-jobs-tab";

// Red text the size of a card detail, for how a failed job ended. The text
// roles have no red, and a detail is always grey, so this one stays caption
// (the size cardDetail copies) in the error color.
function FailedText({ children, line }: { children: ReactNode; line?: boolean }) {
  return (
    <Typography variant="caption" component="div" color="error" sx={line ? { flexShrink: 0, lineHeight: ROW_LINE } : undefined}>
      {children}
    </Typography>
  );
}

// One group of an opened job's details, with no heading (the labels say enough),
// all card details: label/value lines, a failure's state in red, the cwd, job
// id and process as code. Its rows join the details box's one grid, so the
// label column is as wide as the longest label in any group and values line
// up across groups; a group after the first starts with a small gap.
function DetailGroup({ group: g, first }: { group: JobDetailGroup; first: boolean }) {
  return (
    <Box component="dl" data-group={g.title} aria-label={g.title} sx={{ m: 0, display: "contents" }}>
      {g.lines.map((d, i) => {
        const gap = !first && i === 0 ? { pt: 0.75 } : {};
        return (
          <Box key={d.label} sx={{ display: "contents" }}>
            <Box component="dt" sx={gap}>
              <CardDetail>{d.label}</CardDetail>
            </Box>
            <Box component="dd" sx={{ m: 0, minWidth: 0, ...gap }}>
              {d.failed ? <FailedText>{d.value}</FailedText> : <CardDetail>{d.mono ? <Code>{d.value}</Code> : d.value}</CardDetail>}
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

// The height of the command's first line (body2's line height), so the mark
// and the red end sit level with it.
const ROW_LINE = "1.25rem";

// A row's mark on its left, level with the command's first line: a red mark
// when the job failed, an empty space of the same width otherwise so the
// commands line up. Drawn only while the list holds a failed job; otherwise
// no row has a mark and none keeps the space. The red mark is one main line
// tall: the box takes the main-line role's size and the icon inherits it.
function StatusMark({ mark }: { mark: "failed" | null }) {
  return (
    <Box
      data-mark={mark ?? ""}
      role={mark ? "img" : undefined}
      aria-label={mark === "failed" ? "Failed" : undefined}
      sx={{
        flexShrink: 0,
        width: "0.875rem",
        height: ROW_LINE,
        display: "flex",
        alignItems: "center",
        typography: "cardMain",
        color: mark === "failed" ? "error.main" : "text.secondary",
      }}
    >
      {mark === "failed" && <ErrorOutlineIcon fontSize="inherit" />}
    </Box>
  );
}

// One job in the open list: its mark column when the list holds a failure
// (`marks`), its command cut to one line, and a grey second line with the
// folder's last part, start time and run time (counting up while it runs).
// Tapping it opens its details. Opened, the same command wraps to its full
// length in place, selectable, so it is shown once; closed, it is cut again. A
// running job shows Stop; a refusal from the server shows its reason under the
// line. A failed job shows how it ended, in red, and no Stop.
function JobLine({
  job: j,
  now,
  open,
  marks,
  onToggle,
  onStop,
}: {
  job: BackgroundJob;
  now: number;
  open: boolean;
  marks: boolean;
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
  // A click that ends a text selection in the opened command keeps it open.
  const toggle = () => {
    if (open && !(window.getSelection()?.isCollapsed ?? true)) return;
    onToggle();
  };
  return (
    <Box data-job={j.id} sx={{ minWidth: 0 }}>
      {/* Stop stays centred on the row, opened or not. */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        {/* A div, not a button, so the opened command's text can be selected. */}
        <ButtonBase
          component="div"
          aria-expanded={open}
          aria-controls={detailsId}
          title={open ? "Hide the details" : "Show the full command and details"}
          onClick={toggle}
          sx={{
            flex: 1,
            minWidth: 0,
            justifyContent: "flex-start",
            alignItems: "flex-start",
            gap: 1,
            py: 0.25,
            borderRadius: 1,
            textAlign: "left",
          }}
        >
          {marks && <StatusMark mark={jobMark(j)} />}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            {/* The command as code in the card's main line. Opened, it keeps
                its own line breaks too, and its text can be selected. */}
            <Box data-command="" sx={open ? { whiteSpace: "pre-wrap", userSelect: "text", cursor: "text" } : undefined}>
              <CardMainLine oneLine={!open}>
                <Code>{j.command}</Code>
              </CardMainLine>
            </Box>
            <Box data-row-line="">
              <CardDetail oneLine>{jobRowLine(j, now)}</CardDetail>
            </Box>
          </Box>
          {failed && <FailedText line>{failedEnd(j)}</FailedText>}
        </ButtonBase>
        {onStop && !failed && (
          <Button size="small" color="error" disabled={stopping} onClick={stop} sx={{ flexShrink: 0 }}>
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        )}
      </Box>
      {error && (
        <Box role="alert">
          <FailedText>{error}</FailedText>
        </Box>
      )}
      <Collapse in={open} unmountOnExit>
        {/* A shaded box under the command, flush with the row's left edge,
            with only what the row doesn't show: one grid of label/value lines,
            labels as wide as the longest, values on the labels' baseline. */}
        <Box
          id={detailsId}
          sx={{
            mt: 0.25,
            mb: 0.75,
            px: 1,
            py: 0.5,
            bgcolor: "action.hover",
            borderRadius: 1,
            display: "grid",
            gridTemplateColumns: "max-content minmax(0, 1fr)",
            columnGap: 1.5,
            alignItems: "baseline",
            userSelect: "text",
          }}
        >
          {jobDetailGroups(j).map((g, i) => (
            <DetailGroup key={g.title} group={g} first={i === 0} />
          ))}
        </Box>
      </Collapse>
    </Box>
  );
}

// A small tab on the message box's top edge, left-aligned, sharing the box's
// border: "Job" (or "Jobs" for more than one) while this chat has a background
// job running. With none it draws nothing, so the box looks as it does without it.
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
  // The rows' mark column, only while a listed job failed and needs its mark.
  const marks = listed.some(isFailedJob);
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
          {/* A faint line between jobs, none above the first or after the last. */}
          {listed.map((j, i) => (
            <Box role="listitem" key={j.id} sx={i > 0 ? { borderTop: "1px solid", borderColor: "divider" } : undefined}>
              <JobLine job={j} now={now} open={details.has(j.id)} marks={marks} onToggle={() => toggleDetails(j.id)} onStop={onStop} />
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
          {label && <CardDetail oneLine>{label}</CardDetail>}
          {failed && (
            // The icon takes the main-line role's size, as the row's red mark does.
            <Box data-failed="" sx={{ display: "flex", alignItems: "center", gap: 0.5, typography: "cardMain", color: "error.main" }}>
              <ErrorOutlineIcon fontSize="inherit" />
              <FailedText>{failed}</FailedText>
            </Box>
          )}
          {/* Open on failures already seen, with none running. */}
          {!label && !failed && <CardDetail oneLine>No jobs running</CardDetail>}
        </Box>
      </ButtonBase>
    </Box>
  );
}
