import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Box, Button, Chip, CircularProgress, List, ListItemButton, Paper, Stack, TextField, Typography } from "@mui/material";
import type { ChipProps } from "@mui/material";
import type { SvgIconComponent } from "@mui/icons-material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import CheckCircleOutlinedIcon from "@mui/icons-material/CheckCircleOutlined";
import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import FlagOutlinedIcon from "@mui/icons-material/FlagOutlined";
import HighlightOffOutlinedIcon from "@mui/icons-material/HighlightOffOutlined";
import PersonOutlinedIcon from "@mui/icons-material/PersonOutlined";
import PlayArrowOutlinedIcon from "@mui/icons-material/PlayArrowOutlined";
import ReplayOutlinedIcon from "@mui/icons-material/ReplayOutlined";
import SmartToyOutlinedIcon from "@mui/icons-material/SmartToyOutlined";
import SummarizeOutlinedIcon from "@mui/icons-material/SummarizeOutlined";
import { getTrajectory, listTrajectories } from "../../../shared/api";
import type { MarkerEvent, TokenSums, Trajectory, TrajectoryEvent, TrajectoryGroup, TrajectoryTotals } from "../../../shared/sessions/trajectory";
import type { PlanStep } from "../../../shared/types/index.ts";
import type { ChatError } from "../../state/chatErrors";
import ErrorBanner from "../chat/ErrorBanner";
import SectionHeader from "../shared/SectionHeader";
import { CardDetail, CardMainLine, Code, CodeBlock } from "../shared/TextRoles";
import { toolCallIcon } from "../../lib/toolCallIcon";

// The trajectory view: a dev-only debugging page of its own (opened in a new
// tab from Settings → Dev), at "#/trajectory" for the chat picker and
// "#/trajectory/<chat id>" for one chat's run. It reads the server's
// trajectories (backend/api/trajectoryRoutes.ts), which come from the pure
// reader in shared/sessions/trajectory.ts. It never guesses: an event with no
// saved time is drawn as a marker that takes no time, never a made-up one.
// Nothing on this page is a model tool or goes into a prompt.

export const TRAJECTORY_HASH = "#/trajectory";
export const trajectoryChatHash = (id: string) => `${TRAJECTORY_HASH}/${encodeURIComponent(id)}`;

// The chat a "#/trajectory/<id>" address names, or null for the picker.
export function trajectoryRoute(hash: string): { id: string } | null {
  const m = hash.match(/^#\/trajectory\/([^/?]+)/);
  if (!m) return null;
  try {
    return { id: decodeURIComponent(m[1]) };
  } catch {
    return null;
  }
}

export default function TrajectoryViewer({ hash }: { hash: string }) {
  const route = trajectoryRoute(hash);
  useEffect(() => {
    document.title = "wicho · trajectory";
  }, []);
  return (
    <Box sx={{ maxWidth: "64rem", mx: "auto", px: 2, py: 3 }}>
      {route ? <TrajectoryPage key={route.id} id={route.id} /> : <ChatList />}
    </Box>
  );
}

// A load that failed is a transient banner: Try again loads again, and a load
// that works clears it (the same shape as the wire viewer's). `load` is read
// once, at mount (the page is keyed by the chat, so another chat is a new mount).
function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ChatError | null>(null);
  const [first] = useState(() => load);
  const run = useCallback(() => {
    first()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError({ message: `Couldn't load the trajectory: ${e instanceof Error ? e.message : String(e)}`, kind: "transient" }));
  }, [first]);
  useEffect(run, [run]);
  return { data, error, retry: run, dismiss: () => setError(null) };
}

// ---- small helpers -------------------------------------------------------

// The start of a text, for a one-line row: cut with an ellipsis past n chars.
const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n)}…` : s);

// A duration in words. Saved times can carry float noise (78.08900000154972),
// so a sub-second time is shown rounded to whole ms.
const ms = (t: number) => (t < 1000 ? `${Math.round(t)} ms` : `${(t / 1000).toFixed(1)} s`);

// A longer duration for the totals line.
const humanTime = (t: number) => {
  if (t < 1000) return `${Math.round(t)} ms`;
  if (t < 60_000) return `${(t / 1000).toFixed(1)} s`;
  if (t < 3_600_000) return `${(t / 60_000).toFixed(1)} min`;
  return `${(t / 3_600_000).toFixed(1)} h`;
};

// A token count with thousands separators, the same on every machine.
const count = (n: number) => n.toLocaleString("en-US");

// Token sums as short pieces, each only where something was counted: sent
// (fresh plus reused, each also shown on its own, since a reused token is not
// a fresh one), written, their total, and how many turns the server log had
// no counts for, so nobody reads a sum as complete when it isn't. Empty when
// nothing was counted and no turn is missing counts (a step with no model
// turns); "tokens not recorded" when only turns without counts went in.
// Nothing is estimated.
export function tokenPieces(t: TokenSums): string[] {
  const without = t.turnsWithoutCounts > 0 ? `${t.turnsWithoutCounts} turn${t.turnsWithoutCounts === 1 ? "" : "s"} without counts` : null;
  if (t.total === null) return without ? ["tokens not recorded", without] : [];
  const sentParts = [t.fresh !== null ? `${count(t.fresh)} fresh` : null, t.reused !== null ? `${count(t.reused)} reused` : null].filter(Boolean);
  const sent = t.fresh !== null || t.reused !== null ? `sent ${count((t.fresh ?? 0) + (t.reused ?? 0))} (${sentParts.join(", ")})` : null;
  return [sent, t.written !== null ? `written ${count(t.written)}` : null, `${count(t.total)} tokens total`, without].filter((p): p is string => p !== null);
}

// A row's key: an event's position plus what tells same-position events apart
// (a stepEnd marker shares its position with the event before it, and one
// assistant message carries several tool calls).
const eventKey = (e: TrajectoryEvent) => {
  const tail = e.kind === "tool" ? e.callId : e.kind === "marker" ? e.marker : "";
  return tail === "" ? `${e.index}:${e.kind}` : `${e.index}:${e.kind}:${tail}`;
};

// Everything a row's search looks at, lowercased.
function eventSearchText(e: TrajectoryEvent): string {
  switch (e.kind) {
    case "user":
      return `you ${e.text}`;
    case "model":
      return `model ${e.model ?? ""} ${e.text} ${e.stopReason ?? ""}`;
    case "tool":
      return `${e.name} ${e.arguments} ${e.result ?? ""}`;
    case "marker":
      return `${markerLabel(e)} ${e.text ?? ""}`;
  }
}

function markerLabel(m: MarkerEvent): string {
  switch (m.marker) {
    case "stepStart":
      return "Step started";
    case "stepEnd":
      return `Step ended: ${m.status ?? "unknown"}`;
    case "checkIn":
      return "Check-in";
    case "retry":
      return "Retry";
    case "verification":
      return `Verification: ${m.verdict ?? "?"}`;
    case "compaction":
      return "Compaction";
  }
}

function markerIcon(m: MarkerEvent): SvgIconComponent {
  switch (m.marker) {
    case "stepStart":
      return PlayArrowOutlinedIcon;
    case "stepEnd":
      return m.status === "failed" ? HighlightOffOutlinedIcon : CheckCircleOutlinedIcon;
    case "checkIn":
      return FlagOutlinedIcon;
    case "retry":
      return ReplayOutlinedIcon;
    case "verification":
      return FactCheckOutlinedIcon;
    case "compaction":
      return SummarizeOutlinedIcon;
  }
}

function eventIcon(e: TrajectoryEvent): SvgIconComponent {
  switch (e.kind) {
    case "user":
      return PersonOutlinedIcon;
    case "model":
      return SmartToyOutlinedIcon;
    case "tool":
      return toolCallIcon(e.name);
    case "marker":
      return markerIcon(e);
  }
}

// The saved duration of an event, where one was saved: a model turn's own
// time and a tool call's whole time. Never the reply's total (`replyMs`) or
// the thinking time. Undefined for everything else, which the strip draws as
// a marker that takes no time.
const durationOf = (e: TrajectoryEvent): number | undefined => (e.kind === "model" || e.kind === "tool" ? e.timeMs : undefined);

// A tool call's time as text, for its strip block's hover. An older result's
// run time (`timeFrom: "run"`) reads the same as a call time: the difference
// is only a possible approval wait, explained in the guide, not on the page.
function toolTime(e: Extract<TrajectoryEvent, { kind: "tool" }>): string {
  return e.timeMs === undefined ? "no time saved" : ms(e.timeMs);
}

// The time a row shows at the end of its first line, the same place for a
// model turn and a tool call: the event's own saved time, or nothing.
function rowTime(e: TrajectoryEvent): string | null {
  const dur = durationOf(e);
  return dur === undefined ? null : ms(dur);
}

// A block's name for its hover title.
function blockTitle(e: TrajectoryEvent): string {
  if (e.kind === "tool") return `${e.name} · ${toolTime(e)}`;
  const dur = durationOf(e);
  const name = e.kind === "model" ? (e.model ?? "model") : e.kind === "user" ? "you" : markerLabel(e);
  return `${name} · ${dur === undefined ? "no time saved" : ms(dur)}`;
}

// Jump to the row of the event a strip block belongs to.
function jumpToEvent(key: string) {
  const el = document.querySelector(`[data-trajectory-event="${key}"]`);
  el?.scrollIntoView?.({ block: "center" });
}

// ---- filters -----------------------------------------------------------------

// The kind filters: one per event kind, coloured like its strip lane, plus the
// "Errors only" toggle. All kinds on and Errors only off is the default: every
// event shows.
const KIND_FILTERS: { kind: TrajectoryEvent["kind"]; label: string; color: ChipProps["color"] }[] = [
  { kind: "user", label: "You", color: "success" },
  { kind: "model", label: "Model", color: "secondary" },
  { kind: "tool", label: "Tools", color: "warning" },
  { kind: "marker", label: "Markers", color: "default" },
];

// An error, by the same marks the strip turns red: a tool call whose saved
// result failed, a cut-off reply, or a step that ended failed.
function isErrorEvent(e: TrajectoryEvent): boolean {
  if (e.kind === "tool") return e.ok === false;
  if (e.kind === "model") return e.cutOff === true;
  return e.kind === "marker" && e.marker === "stepEnd" && e.status === "failed";
}

// ---- the strip ------------------------------------------------------------

// The three lanes, in order: what went in, what the model did, what the tools
// did. A block's colour is its lane's; a failed tool call or a cut-off reply
// is red in its lane.
const LANES: { lane: string; label: string; color: string }[] = [
  { lane: "input", label: "Input", color: "success.main" },
  { lane: "model", label: "Model", color: "secondary.main" },
  { lane: "tools", label: "Tools", color: "warning.main" },
];

function laneEvents(events: TrajectoryEvent[], lane: string): TrajectoryEvent[] {
  if (lane === "input") return events.filter((e) => e.kind === "user" || e.kind === "marker");
  if (lane === "model") return events.filter((e) => e.kind === "model");
  return events.filter((e) => e.kind === "tool");
}

function blockColor(e: TrajectoryEvent, color: string): string {
  if (e.kind === "tool" && e.ok === false) return "error.main";
  if (e.kind === "model" && e.cutOff) return "error.main";
  return color;
}

// Where each event of a strip sits on its one time axis, shared by all three
// lanes: the events in order, each starting where the one before it ended,
// so a block's place and width are fractions of the strip's saved time
// (`axisMs`, the timed events' times added up). An event with no saved time
// takes no time: it is a marker at the point it happened, never a guessed
// width. Only when nothing in the strip has a time (`axisMs` 0) is there no
// axis to place on; then the markers stand evenly in their order, which says
// order and nothing about time.
export interface StripPlace {
  event: TrajectoryEvent;
  // Start and width as fractions (0..1) of the axis; width is null for an
  // event with no saved time.
  start: number;
  width: number | null;
}

export function stripLayout(events: TrajectoryEvent[]): { axisMs: number; places: StripPlace[] } {
  const timeOf = (e: TrajectoryEvent) => {
    const d = durationOf(e);
    return d !== undefined && d > 0 ? d : undefined;
  };
  const axisMs = events.reduce((sum, e) => sum + (timeOf(e) ?? 0), 0);
  let at = 0;
  const places = events.map((event, i): StripPlace => {
    const d = timeOf(event);
    if (axisMs === 0) return { event, start: events.length > 1 ? i / (events.length - 1) : 0, width: null };
    const place = { event, start: at / axisMs, width: d === undefined ? null : d / axisMs };
    at += d ?? 0;
    return place;
  });
  return { axisMs, places };
}

const pct = (f: number) => `${(f * 100).toFixed(4)}%`;

// One run's strip: three lanes on one time axis (`stripLayout`). Places and
// widths are percentages of the lane, so the proportions are the same at any
// screen width and a block in one lane lines up in time with the others.
// Clicking a block jumps to its row.
function RunStrip({ events, name }: { events: TrajectoryEvent[]; name: string }) {
  const { axisMs, places } = useMemo(() => stripLayout(events), [events]);
  return (
    <Box data-trajectory-strip={name} data-axis-ms={String(axisMs)} sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
      {LANES.map(({ lane, label, color }) => {
        const inLane = new Set(laneEvents(events, lane));
        return (
          <Box key={lane} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Box sx={{ width: "5.5rem", flexShrink: 0, display: "flex", alignItems: "center", gap: 0.75 }}>
              <Box sx={{ width: "0.5rem", height: "0.5rem", borderRadius: "50%", bgcolor: color, flexShrink: 0 }} />
              <CardDetail>{label}</CardDetail>
            </Box>
            {/* The lane always fits the page: its blocks are placed by
                percentage, so a long run's blocks get thinner instead of
                pushing the strip past the right edge. */}
            <Box data-trajectory-lane={lane} sx={{ position: "relative", flexGrow: 1, minWidth: 0, height: "0.75rem", overflow: "hidden" }}>
              {places
                .filter((p) => inLane.has(p.event))
                .map(({ event: e, start, width }) => {
                  const dur = durationOf(e);
                  return (
                    <Box
                      key={eventKey(e)}
                      data-trajectory-block={eventKey(e)}
                      data-duration={dur === undefined ? "none" : String(dur)}
                      data-start={start.toFixed(6)}
                      data-width={width === null ? "none" : width.toFixed(6)}
                      title={blockTitle(e)}
                      onClick={() => jumpToEvent(eventKey(e))}
                      sx={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        boxSizing: "border-box",
                        bgcolor: blockColor(e, color),
                        cursor: "pointer",
                        ...(width === null
                          ? {
                              // No saved time: a thin, faded marker at its
                              // point, kept inside the lane at the far end.
                              left: `min(${pct(start)}, calc(100% - 0.125rem))`,
                              width: "0.125rem",
                              opacity: 0.55,
                            }
                          : {
                              left: pct(start),
                              width: pct(width),
                              // A very short call still shows as a hairline.
                              minWidth: "0.0625rem",
                              // Separates neighbouring blocks without a gap
                              // that would add width.
                              borderRight: 1,
                              borderColor: "background.paper",
                              borderRadius: 0.5,
                            }),
                      }}
                    />
                  );
                })}
            </Box>
          </Box>
        );
      })}
      <Box sx={{ pl: "6.5rem" }}>
        <CardDetail>
          {axisMs > 0 ? `Time axis: ${humanTime(axisMs)} of saved turn and call times` : "No times saved here: markers in order only"}
        </CardDetail>
      </Box>
    </Box>
  );
}

// ---- the event rows ---------------------------------------------------------

// The arguments as saved, pretty-printed when they are JSON.
function prettyArguments(args: string): string {
  try {
    return JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    return args;
  }
}

// A model turn's thinking in one piece: how much and how long, each only when
// saved; nothing when it didn't think.
function thinkingFact(e: Extract<TrajectoryEvent, { kind: "model" }>): string | null {
  const chars = e.reasoningLength !== undefined && e.reasoningLength > 0 ? `${e.reasoningLength} chars` : null;
  const took = e.thinkingMs !== undefined && e.thinkingMs > 0 ? ms(e.thinkingMs) : null;
  if (!chars && !took) return null;
  return `thinking ${[chars, took].filter(Boolean).join(" in ")}`;
}

// The facts of a model turn as short pieces joined with a dot, each only when
// saved. The turn's own time is not here: it sits at the end of the row's
// first line, like a tool call's, and the reply's total is on the step header.
function modelFacts(e: Extract<TrajectoryEvent, { kind: "model" }>): string {
  return [
    thinkingFact(e),
    e.clientTps !== undefined ? `${e.clientTps.toFixed(1)} tok/s` : null,
    e.serverTps !== undefined ? `server ${e.serverTps.toFixed(1)} tok/s` : null,
    e.outputTokens !== undefined ? `${e.outputTokens} out` : null,
    e.stopReason ?? null,
    e.endedEmpty ? "ended with no text" : null,
    e.cutOff ? "cut off" : null,
    e.compaction ? "compaction" : null,
    e.planNotes ? "plan notes" : null,
    e.verification ? `verification: ${e.verification.verdict}` : null,
    e.requestId ?? null,
  ]
    .filter(Boolean)
    .join(" · ");
}

// A row's first line: what it is on the left, cut to one line, and its time
// at the right end, in the same place for every kind of row.
function RowFirstLine({ time, children }: { time: string | null; children: ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, minWidth: 0 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <CardMainLine oneLine>{children}</CardMainLine>
      </Box>
      {time !== null && (
        <Typography variant="body2" color="text.secondary" noWrap sx={{ flexShrink: 0 }} data-trajectory-time="">
          {time}
        </Typography>
      )}
    </Box>
  );
}

// One event as a row: an icon, its name and the start of what it holds; a tap
// opens the whole thing. A tool call's result starts on its own line behind an
// arrow, red with "failed:" when the result is an error.
function EventRow({ event }: { event: TrajectoryEvent }) {
  const [open, setOpen] = useState(false);
  const Icon = eventIcon(event);
  const failed = event.kind === "tool" && event.ok === false;
  return (
    <Paper variant="outlined" sx={{ borderRadius: 1 }} data-trajectory-row={event.kind}>
      <ListItemButton
        onClick={() => setOpen((o) => !o)}
        data-trajectory-event={eventKey(event)}
        data-expanded={open ? "true" : undefined}
        aria-expanded={open}
        sx={{ alignItems: "flex-start", borderRadius: 1 }}
      >
        <Icon fontSize="small" sx={{ mt: 0.25, mr: 1, flexShrink: 0, color: failed ? "error.main" : undefined }} />
        <Box sx={{ minWidth: 0, flex: 1 }}>
          {event.kind === "user" && (
            <>
              <CardMainLine oneLine>{event.text === "" ? "(empty message)" : clip(event.text)}</CardMainLine>
              {event.images !== undefined && <CardDetail>{event.images} image{event.images === 1 ? "" : "s"}</CardDetail>}
            </>
          )}
          {event.kind === "model" && (
            <>
              <RowFirstLine time={rowTime(event)}>
                <Code>{event.model ?? "model"}</Code> · {event.text === "" ? (event.endedEmpty ? "(ended with no text)" : "(no text)") : clip(event.text)}
              </RowFirstLine>
              {modelFacts(event) !== "" && <CardDetail>{modelFacts(event)}</CardDetail>}
            </>
          )}
          {event.kind === "tool" && (
            <>
              <RowFirstLine time={rowTime(event)}>
                <Code>{event.name}</Code>
              </RowFirstLine>
              <CardDetail oneLine>{event.arguments === "" ? "(no arguments)" : clip(event.arguments)}</CardDetail>
              {event.result !== undefined ? (
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
                  <ArrowForwardIcon fontSize="small" sx={{ color: failed ? "error.main" : undefined, flexShrink: 0 }} />
                  <CardDetail oneLine>{failed ? `failed: ${event.result === "" ? "(empty result)" : clip(event.result)}` : event.result === "" ? "(empty result)" : clip(event.result)}</CardDetail>
                </Box>
              ) : (
                <CardDetail>no result saved</CardDetail>
              )}
            </>
          )}
          {event.kind === "marker" && (
            <>
              <CardMainLine oneLine>{markerLabel(event)}</CardMainLine>
              {event.text !== undefined && event.text !== "" && <CardDetail oneLine>{clip(event.text)}</CardDetail>}
            </>
          )}
        </Box>
      </ListItemButton>
      {open && (
        <Box sx={{ px: 2, pb: 1.5 }} data-trajectory-detail={eventKey(event)}>
          {event.kind === "user" && <CodeBlock>{event.text}</CodeBlock>}
          {event.kind === "model" && <CodeBlock>{event.text === "" ? "(no text)" : event.text}</CodeBlock>}
          {event.kind === "tool" && (
            <Stack spacing={1}>
              <Box>
                <CardDetail>Arguments</CardDetail>
                <CodeBlock>{prettyArguments(event.arguments)}</CodeBlock>
              </Box>
              <Box>
                <CardDetail>{event.result !== undefined ? (failed ? "Result (failed)" : "Result") : "Result"}</CardDetail>
                <CodeBlock>{event.result !== undefined ? (event.result === "" ? "(empty result)" : event.result) : "No result was saved for this call."}</CodeBlock>
              </Box>
            </Stack>
          )}
          {event.kind === "marker" && event.text !== undefined && event.text !== "" && <CodeBlock>{event.text}</CodeBlock>}
        </Box>
      )}
    </Paper>
  );
}

// ---- sections ---------------------------------------------------------------

// One collapsible section: a header, its own strip of the events inside, and
// the rows. `passes` is the page's search-plus-filters predicate; events it
// does not pass are hidden here, and a section none of them passes is hidden
// entirely. The section's strip shows only what its rows show.
function EventSection({
  sectionKey,
  title,
  action,
  details,
  events,
  passes,
}: {
  sectionKey: string;
  title: string;
  action?: ReactNode;
  details?: ReactNode;
  events: TrajectoryEvent[];
  passes: (e: TrajectoryEvent) => boolean;
}) {
  const [open, setOpen] = useState(true);
  const shown = events.filter(passes);
  if (shown.length === 0) return null;
  return (
    <Box data-trajectory-section={sectionKey}>
      <SectionHeader title={title} open={open} onToggle={() => setOpen((o) => !o)} count={shown.length} action={action} />
      {open && (
        <Stack spacing={1} sx={{ pt: 1 }}>
          {details}
          <RunStrip events={shown} name={sectionKey} />
          {shown.map((e) => (
            <EventRow key={eventKey(e)} event={e} />
          ))}
        </Stack>
      )}
    </Box>
  );
}

// A step's status as the chip beside its section.
const STATUS_COLORS: Record<PlanStep["status"], ChipProps["color"]> = {
  pending: "default",
  running: "info",
  done: "success",
  failed: "error",
  disputed: "warning",
  waiting: "warning",
};

// One section of the page, in time order: a plan step, or a run of events
// that belong to no step.
type Section =
  | { kind: "step"; key: string; step: { group: TrajectoryGroup; number: number } }
  | { kind: "outside"; key: string; events: TrajectoryEvent[] };

// One plan step: its saved fields, its own strip, its events.
function StepSection({ group, number, passes }: { group: TrajectoryGroup; number: number; passes: (e: TrajectoryEvent) => boolean }) {
  const planLabel = group.plan === "current" ? "" : `Past plan ${Number(group.plan.slice("past:".length)) + 1} · `;
  const title = `${planLabel}Step ${number} · ${group.summary ?? (group.text === "" ? group.stepId : clip(group.text, 60))}`;
  const facts = [
    group.outcome ? `outcome: ${group.outcome}` : null,
    // The step's and its replies' whole times belong here, on the step,
    // never on one of its turns.
    group.ms !== undefined ? `step ${ms(group.ms)}` : null,
    group.replyMs !== undefined ? `replies ${ms(group.replyMs)}` : null,
    group.stopped ? `stopped: ${group.stopped.kind}` : null,
    group.stale ? "stale" : null,
    group.note ?? null,
  ].filter(Boolean);
  // The step's tokens, on a line of their own so they wrap as one piece.
  const tokens = tokenPieces(group.tokens);
  const details =
    facts.length > 0 || tokens.length > 0 ? (
      <Box>
        {facts.length > 0 && <CardDetail>{facts.join(" · ")}</CardDetail>}
        {tokens.length > 0 && (
          <Box data-trajectory-tokens={group.stepId}>
            <CardDetail>{`Tokens: ${tokens.join(" · ")}`}</CardDetail>
          </Box>
        )}
      </Box>
    ) : undefined;
  return (
    <EventSection
      sectionKey={group.stepId}
      title={title}
      action={<Chip size="small" label={group.status} color={STATUS_COLORS[group.status] ?? "default"} sx={{ ml: 1 }} />}
      details={details}
      events={group.events}
      passes={passes}
    />
  );
}

// ---- the pages ---------------------------------------------------------------

// The chat picker: every saved chat, newest first, linked to its trajectory.
function ChatList() {
  const { data, error, retry, dismiss } = useLoad(listTrajectories);
  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5">Trajectories</Typography>
        <CardDetail>A chat's run as an ordered list of events, for debugging: what was asked, what the model did, what the tools did.</CardDetail>
      </Box>
      {error && <ErrorBanner error={error} onTryAgain={retry} onDismiss={dismiss} />}
      {!data && !error && <CircularProgress sx={{ alignSelf: "center" }} />}
      {data && data.chats.length === 0 && <CardMainLine>No saved chats yet. Chat with a model first, then come back.</CardMainLine>}
      {data && data.chats.length > 0 && (
        <List disablePadding>
          {data.chats.map((c) => (
            <ListItemButton
              key={c.id}
              component="a"
              href={trajectoryChatHash(c.id)}
              data-trajectory-chat={c.id}
              sx={{ display: "flex", alignItems: "center", borderRadius: 1, pl: 0 }}
            >
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <CardMainLine oneLine>{c.title === "" ? `Chat ${c.id}` : c.title}</CardMainLine>
                <CardDetail>{new Date(c.updatedAt).toLocaleString()}</CardDetail>
              </Box>
              {c.hasPlan && <Chip size="small" label="plan" sx={{ ml: 1 }} />}
            </ListItemButton>
          ))}
        </List>
      )}
    </Stack>
  );
}

// The totals line: only what was saved, and "not recorded" for a total with
// nothing saved in it — never zero. The run's tokens are the reader's sums
// over every model turn (`tokenPieces`); their written count already holds
// the saved output tokens where the server log had none.
function totalsLine(t: TrajectoryTotals): string {
  const tokens = tokenPieces(t.tokens);
  return [
    `${t.userMessages} user message${t.userMessages === 1 ? "" : "s"}`,
    `${t.modelTurns} model turn${t.modelTurns === 1 ? "" : "s"}`,
    `${t.toolCalls} tool call${t.toolCalls === 1 ? "" : "s"}${t.failedToolCalls > 0 ? ` (${t.failedToolCalls} failed)` : ""}`,
    ...(tokens.length > 0 ? tokens : ["tokens not recorded"]),
    t.replyMs === null ? "total time not recorded" : `${humanTime(t.replyMs)} total`,
  ].join(" · ");
}

// The explanation under the whole-run strip: what the widths mean, so nobody
// reads a tick as "instant".
const STRIP_NOTE =
  "The lanes share one time axis: events in order, each starting where the one before ended, a block's width its own saved time. A faded thin marker means no time was saved, never a guessed one.";

function TrajectoryPage({ id }: { id: string }) {
  const { data, error, retry, dismiss } = useLoad(() => getTrajectory(id));
  const [query, setQuery] = useState("");
  // Which kinds show (all by default) and whether only errors show. The page
  // never guesses: a filter only removes rows, it never adds one.
  const [kinds, setKinds] = useState<Set<TrajectoryEvent["kind"]>>(() => new Set(KIND_FILTERS.map((k) => k.kind)));
  const [errorsOnly, setErrorsOnly] = useState(false);

  const toggleKind = (kind: TrajectoryEvent["kind"]) =>
    setKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });

  // Search and filters together: an event shows only when it passes both.
  const passes = useCallback(
    (e: TrajectoryEvent) => {
      if (!kinds.has(e.kind)) return false;
      if (errorsOnly && !isErrorEvent(e)) return false;
      const q = query.trim().toLowerCase();
      return q === "" || eventSearchText(e).toLowerCase().includes(q);
    },
    [kinds, errorsOnly, query],
  );

  // The sections in the order things happened: each step where its events
  // are, and each run of events that belong to no step (messages before,
  // between or after plans) as its own section at its place in time. A step
  // with no events draws nothing, as before.
  const sections = useMemo((): Section[] => {
    const t: Trajectory | undefined = data?.trajectory;
    if (!t) return [];
    const seen = new Map<string, number>();
    const numbered = t.groups.map((group) => {
      const n = (seen.get(group.plan) ?? 0) + 1;
      seen.set(group.plan, n);
      return { group, number: n };
    });
    const stepOf = new Map<string, (typeof numbered)[number]>();
    for (const s of numbered) for (const e of s.group.events) stepOf.set(eventKey(e), s);
    const out: Section[] = [];
    let outsideRun: TrajectoryEvent[] | null = null;
    for (const e of t.events) {
      const step = stepOf.get(eventKey(e));
      if (!step) {
        if (!outsideRun) {
          outsideRun = [];
          out.push({ kind: "outside", key: `outside-${out.length}`, events: outsideRun });
        }
        outsideRun.push(e);
        continue;
      }
      outsideRun = null;
      if (!out.some((s) => s.kind === "step" && s.step === step)) out.push({ kind: "step", key: `${step.group.plan}/${step.group.stepId}`, step });
    }
    return out;
  }, [data]);

  const q = query.trim().toLowerCase();
  // Whether anything narrows the list: a search, a kind off, or Errors only
  // on. Only then does the page count matches and say when there are none.
  const narrowing = q !== "" || kinds.size < KIND_FILTERS.length || errorsOnly;
  const matches = narrowing ? (data?.trajectory.events ?? []).filter(passes).length : -1;

  return (
    <Stack spacing={2}>
      <Box>
        <Button href={TRAJECTORY_HASH} startIcon={<ArrowBackIcon />} size="small">
          All chats
        </Button>
      </Box>
      {error && <ErrorBanner error={error} onTryAgain={retry} onDismiss={dismiss} />}
      {!data && !error && <CircularProgress sx={{ alignSelf: "center" }} />}
      {data && (
        <>
          <Box>
            <Typography variant="h5">{data.title === "" ? `Chat ${data.id}` : data.title}</Typography>
            <CardDetail>Saved {new Date(data.updatedAt).toLocaleString()}</CardDetail>
            <CardMainLine>{totalsLine(data.trajectory.totals)}</CardMainLine>
          </Box>
          <Stack spacing={1} sx={{ alignItems: "flex-start" }}>
            <TextField
              size="small"
              placeholder="Search events"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              slotProps={{ htmlInput: { "aria-label": "Search events" } }}
              sx={{ maxWidth: "24rem", width: "100%" }}
            />
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }} role="group" aria-label="Filter events by kind">
              {KIND_FILTERS.map(({ kind, label, color }) => {
                const on = kinds.has(kind);
                return (
                  <Chip
                    key={kind}
                    size="small"
                    clickable
                    label={label}
                    color={on ? color : "default"}
                    variant={on ? "filled" : "outlined"}
                    onClick={() => toggleKind(kind)}
                    aria-pressed={on}
                    data-trajectory-filter={kind}
                  />
                );
              })}
              <Chip
                size="small"
                clickable
                label="Errors only"
                color={errorsOnly ? "error" : "default"}
                variant={errorsOnly ? "filled" : "outlined"}
                onClick={() => setErrorsOnly((v) => !v)}
                aria-pressed={errorsOnly}
                data-trajectory-filter="errors"
              />
            </Stack>
          </Stack>
          {matches === 0 && (
            <CardMainLine>{q === "" ? "No events match the filters." : `No events match “${query.trim()}”.`}</CardMainLine>
          )}
          <Box>
            <CardDetail>The whole run</CardDetail>
            {/* The run strip always shows the whole run: filters narrow the
                rows and the step sections' own strips, never this overview. */}
            <RunStrip events={data.trajectory.events} name="run" />
            <CardDetail>{STRIP_NOTE}</CardDetail>
          </Box>
          {sections.map((s) =>
            s.kind === "outside" ? (
              <EventSection key={s.key} sectionKey="outside" title="Outside plan steps" events={s.events} passes={passes} />
            ) : (
              <StepSection key={s.key} group={s.step.group} number={s.step.number} passes={passes} />
            ),
          )}
        </>
      )}
    </Stack>
  );
}