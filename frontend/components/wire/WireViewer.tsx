import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, List, ListItemButton, MenuItem, Paper, Stack, TextField, Typography, useMediaQuery } from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import {
  type WireRecordingDetail,
  type WireRecordingSummary,
  deleteWireRecording,
  getWireRecording,
  listWireRecordings,
  setWireKeep,
} from "../../../shared/api";
import { type RequestView, type ViewPart, requestViewForPath } from "../../../shared/connections/requestView";
import { type ReplyPart, type ReplyView, replyChunks, replyViewForPath } from "../../../shared/connections/replyView";
import { compareRequests } from "../../../shared/lib/textDiff";
import { type ConversationComparison, NO_REPLY_NOTE, compareConversations } from "../../../shared/lib/conversationDiff";
import { WIRE_RETENTION_MS } from "../../../shared/lib/wireRetention";
import type { ChatError } from "../../state/chatErrors";
import ErrorBanner from "../chat/ErrorBanner";
import SectionHeader from "../shared/SectionHeader";
import { CardDetail, CardMainLine, Code, CodeBlock } from "../shared/TextRoles";
import { PanelButton } from "../shared/Panel";
import SelectionBar from "../shared/SelectionBar";
import { copyText } from "../../lib/clipboard";

// The wire recordings viewer: a dev-only page of its own (opened in a new tab
// from Settings → Dev), at "#/wire" for the list and "#/wire/<chat>/<id>" for
// one request. It reads the server's recordings (backend/api/wireRoutes.ts)
// and draws a request through its wire's own reader
// (shared/connections/requestView.ts) and a reply through its wire's own
// stream reader (shared/connections/replyView.ts), so nothing here reads a
// vendor field. Nothing on this page is a model tool or goes into a prompt.

export const WIRE_HASH = "#/wire";
export const wireRecordingHash = (chat: string, id: string) => `${WIRE_HASH}/${encodeURIComponent(chat)}/${encodeURIComponent(id)}`;

// The recording a "#/wire/<chat>/<id>" address names, or null for the list.
export function wireRoute(hash: string): { chat: string; id: string } | null {
  const m = hash.match(/^#\/wire\/([^/?]+)\/([^/?]+)/);
  if (!m) return null;
  try {
    return { chat: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}

export default function WireViewer({ hash }: { hash: string }) {
  const route = wireRoute(hash);
  useEffect(() => {
    document.title = "wicho · wire recordings";
  }, []);
  return (
    <Box sx={{ maxWidth: "64rem", mx: "auto", px: 2, py: 3 }}>
      {route ? <RecordingPage key={`${route.chat}/${route.id}`} chat={route.chat} id={route.id} /> : <RecordingList />}
    </Box>
  );
}

// A load that failed is a transient banner: Try again loads again, and a load
// that works clears it. `load` is read once, at mount (each page is keyed by
// what it shows, so a new recording is a new mount). `fail` is for a keep or
// delete call that failed: the same banner, so nothing fails silently.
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
      .catch((e) => setError({ message: `Couldn't load the recordings: ${e instanceof Error ? e.message : String(e)}`, kind: "transient" }));
  }, [first]);
  useEffect(run, [run]);
  const fail = useCallback((message: string) => setError({ message, kind: "transient" }), []);
  return { data, error, retry: run, dismiss: () => setError(null), fail };
}

const time = (iso: string) => new Date(iso).toLocaleString();
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);
const chatName = (r: Pick<WireRecordingSummary, "chat" | "chatTitle">) => (r.chat === "no-chat" ? "No chat" : (r.chatTitle ?? `Chat ${r.chat}`));
// When the cleanup will remove an unkept recording: it goes once it started
// more than WIRE_RETENTION_MS ago — the same rule pruneRecordings uses, from
// the same constant, so the page never guesses when something will be deleted.
const removalDay = (startedAt: string) => new Date(Date.parse(startedAt) + WIRE_RETENTION_MS).toLocaleDateString();

function tokenLine(t: WireRecordingSummary["tokens"]): string | null {
  if (!t) return null;
  const cache = [t.cacheRead ? `${t.cacheRead} cached` : "", t.cacheWrite ? `${t.cacheWrite} cache write` : ""].filter(Boolean).join(", ");
  return `${t.input} in${cache ? ` (${cache})` : ""} · ${t.output} out`;
}

// The facts of one recording, as short pieces joined with a dot.
function facts(r: WireRecordingSummary): string {
  return [
    r.connector,
    `${r.method} ${r.path}`,
    r.status === null ? "no answer" : String(r.status),
    r.endedAt === null ? "still recording" : r.outcome,
    r.stopReason ? `stopped: ${r.stopReason}` : null,
    tokenLine(r.tokens),
    `${kb(r.requestBytes)} sent, ${kb(r.responseBytes)} back`,
    r.keep ? "kept — never auto-deleted" : `auto-deletes ${removalDay(r.startedAt)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

// The filter's "every chat" value: not a folder name a chat can have, and not
// empty, which MUI's select would draw as blank.
const ALL = "*";

function RecordingList() {
  const { data, error, retry, dismiss, fail } = useLoad(listWireRecordings);
  const [chat, setChat] = useState(ALL);
  const [busy, setBusy] = useState(false);
  // The picked recordings' Delete was asked for; its own dialog confirms.
  const [confirmSelection, setConfirmSelection] = useState(false);
  // Select-then-act (an experiment, email-client style): a row's checkbox
  // picks that recording for the actions a later step adds; the row itself
  // stays a plain link to the recording. Selection is a set of recording ids
  // in list state, so it survives a reload of the list data; changing the
  // chat filter drops the ids the new filter no longer shows, so nothing
  // hidden is ever silently kept selected.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // One keep or delete call, then the list loads again so the page shows what
  // the server now has. A failed call is a banner with Try again (which loads
  // again), never a silent nothing.
  const mutate = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn()
      .then(() => retry())
      .catch((e) => fail(`Couldn't update the recordings: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setBusy(false));
  };

  // Groups by chat, in the order of each chat's newest recording; the server
  // sends them newest first, and each group keeps that order.
  const groups = useMemo(() => {
    const out = new Map<string, WireRecordingSummary[]>();
    for (const r of data?.recordings ?? []) out.set(r.chat, [...(out.get(r.chat) ?? []), r]);
    return [...out.entries()];
  }, [data]);
  const shown = chat === ALL ? groups : groups.filter(([c]) => c === chat);

  // The recordings the filter shows now, and the Select all state over them:
  // checked when every shown recording is picked, half-checked when some are.
  const shownIds = useMemo(() => shown.flatMap(([, rs]) => rs.map((r) => r.id)), [shown]);
  const allShownSelected = shownIds.length > 0 && shownIds.every((id) => selectedIds.has(id));
  const someShownSelected = shownIds.some((id) => selectedIds.has(id));
  const toggleSelectAll = () =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of shownIds) {
        if (allShownSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  // A new filter shows different recordings, so the selection is cut down to
  // what the new filter shows: ids no longer on screen never stay selected.
  const changeChat = (next: string) => {
    setChat(next);
    setSelectedIds((prev) => {
      const visible = new Set((data?.recordings ?? []).filter((r) => next === ALL || r.chat === next).map((r) => r.id));
      return new Set([...prev].filter((id) => visible.has(id)));
    });
  };

  // The recordings the selection picks, read from the list data (never from
  // the ids alone), so a keep or delete call always names real recordings.
  const selectedRecs = useMemo(() => (data?.recordings ?? []).filter((r) => selectedIds.has(r.id)), [data, selectedIds]);
  // The bar offers "Stop keeping" only when every picked recording is already
  // kept, and "Keep" otherwise.
  const allSelectedKept = selectedRecs.length > 0 && selectedRecs.every((r) => r.keep);
  const keepSelection = () => mutate(() => Promise.all(selectedRecs.map((r) => setWireKeep(r.chat, r.id, !allSelectedKept))));
  // Deleting the selection deletes kept ones too, after the dialog confirms;
  // the picks go with it, so the bar disappears with what it counted.
  const deleteSelection = () => {
    setConfirmSelection(false);
    setSelectedIds(new Set());
    mutate(() => Promise.all(selectedRecs.map((r) => deleteWireRecording(r.chat, r.id))));
  };

  // The bar pins to the bottom on phones; the list leaves room for it there
  // so its last rows are never hidden under the bar.
  const narrow = useMediaQuery((t) => t.breakpoints.down("sm"));

  // The Select all control lives at the selection bar's left end at both
  // widths, next to the count, so nothing floats over the list. The bar is
  // therefore permanent: the control must be reachable before the first pick.
  const selectAllControl = (
    <FormControlLabel
      control={
        <Checkbox
          data-wire-select-all
          size="small"
          checked={allShownSelected}
          indeterminate={someShownSelected && !allShownSelected}
          onClick={toggleSelectAll}
          slotProps={{ input: { "aria-label": "Select all shown recordings" } }}
        />
      }
      label={<Typography>Select all</Typography>}
      sx={{ m: 0 }}
    />
  );

  return (
    <Stack spacing={2} sx={{ pb: narrow && groups.length > 0 ? 7 : 0 }}>
      <Box>
        <Typography variant="h5">Wire recordings</Typography>
        <CardDetail>What wicho sent to model servers and what came back, newest first. Recordings are deleted after 3 days unless kept.</CardDetail>
      </Box>
      {error && <ErrorBanner error={error} onTryAgain={retry} onDismiss={dismiss} />}
      {!data && !error && <CircularProgress sx={{ alignSelf: "center" }} />}
      {data && data.recordings.length === 0 && (
        <CardMainLine>No recordings yet. Turn on Record model traffic in Settings → Dev, then send a message.</CardMainLine>
      )}
      {groups.length > 0 && (
        <TextField select size="small" label="Chat" value={chat} onChange={(e) => changeChat(e.target.value)} sx={{ maxWidth: "24rem" }}>
          <MenuItem value={ALL}>All chats</MenuItem>
          {groups.map(([c, rs]) => (
            <MenuItem key={c} value={c}>
              {chatName(rs[0])} ({rs.length})
            </MenuItem>
          ))}
        </TextField>
      )}
      {/* The picked recordings' actions, select-then-act. The bar is permanent
          at both widths with Select all at its left end, so picking never
          shifts the list and nothing floats over it; the actions wait disabled
          until something is picked. Phones pin the bar to the bottom.
          Keep follows the recording page's shape (filled for Keep, outlined
          once every pick is kept); Delete is plain red and its dialog confirms,
          kept picks included. */}
      <SelectionBar
        count={selectedIds.size}
        busy={busy}
        onClear={() => setSelectedIds(new Set())}
        persistent={groups.length > 0}
        leading={selectAllControl}
      >
        <Button size="small" variant={allSelectedKept ? "outlined" : "contained"} disabled={busy || selectedIds.size === 0} data-wire-keep-selection onClick={keepSelection}>
          {allSelectedKept ? "Stop keeping" : "Keep"}
        </Button>
        <Button size="small" color="error" disabled={busy || selectedIds.size === 0} data-wire-delete-selection onClick={() => setConfirmSelection(true)}>
          Delete
        </Button>
      </SelectionBar>
      <Box>
        {shown.map(([c, rs]) => (
        <Box key={c} data-wire-chat={c}>
          <List disablePadding>
            {rs.map((r) => (
              <ListItemButton
                key={r.id}
                component="a"
                href={wireRecordingHash(r.chat, r.id)}
                data-wire-id={r.id}
                selected={selectedIds.has(r.id)}
                sx={{ display: "flex", alignItems: "center", borderRadius: 1, pl: 0 }}
              >
                {/* The checkbox picks the recording; preventing the click's
                    default keeps the row's link from following, so the row
                    itself stays a plain link. */}
                <Checkbox
                  data-wire-select={r.id}
                  size="small"
                  checked={selectedIds.has(r.id)}
                  onClick={(e) => {
                    e.preventDefault();
                    toggleSelect(r.id);
                  }}
                  slotProps={{ input: { "aria-label": `Select the recording from ${time(r.startedAt)}` }}}
                  sx={{ flexShrink: 0 }}
                />
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <CardMainLine oneLine>
                    {time(r.startedAt)} · {r.model ?? r.path}
                  </CardMainLine>
                  {/* With several chats in one list the row says which chat it
                      belongs to; with one picked, the filter already says. */}
                  <CardDetail>
                    {chat === ALL && groups.length > 1 ? `${chatName(rs[0])} · ` : ""}
                    {facts(r)}
                  </CardDetail>
                </Box>
              </ListItemButton>
            ))}
          </List>
        </Box>
      ))}
      </Box>

      {/* The picked recordings' delete: the bar's Delete opens this —
          Cancel, and a contained error Delete that names what goes. */}
      <Dialog open={confirmSelection} onClose={() => setConfirmSelection(false)} maxWidth="xs">
        <DialogTitle>Delete these recordings?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {selectedRecs.length} recording{selectedRecs.length === 1 ? "" : "s"}, kept ones included, will be deleted. This can't be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmSelection(false)}>Cancel</Button>
          <Button color="error" variant="contained" data-wire-confirm-delete onClick={deleteSelection}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

// The body's exact bytes, read as UTF-8 text (bad bytes show as U+FFFD).
function bodyText(base64: string): string {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// The request as its wire reads it, or null when the body isn't JSON or no
// wire reads this path; the raw text is there either way.
function readRequest(rec: WireRecordingDetail): { text: string; json: unknown; view: RequestView | null } {
  const text = bodyText(rec.request.base64);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { text, json: undefined, view: null };
  }
  const reader = requestViewForPath(rec.path);
  return { text, json, view: reader ? reader(json) : null };
}

// The reply as its wire reads it, in the order it arrived; the view is null
// when the server never answered, no wire reads this path, or the body isn't a
// stream or JSON the wire knows. The raw text is there either way.
function readReply(rec: WireRecordingDetail): { text: string; view: ReplyView | null } {
  if (!rec.response) return { text: "", view: null };
  const text = bodyText(rec.response.base64);
  const reader = replyViewForPath(rec.path);
  return { text, view: reader ? reader(replyChunks(rec.response.base64, rec.chunkTimes)) : null };
}

// An arrival time in ms, in words for the page.
const ms = (t: number | null) => (t === null ? "—" : t < 1000 ? `${t} ms` : `${(t / 1000).toFixed(1)} s`);

function RecordingPage({ chat, id }: { chat: string; id: string }) {
  const { data, error, retry, dismiss, fail } = useLoad(() => getWireRecording(chat, id));
  const request = useMemo(() => (data ? readRequest(data) : null), [data]);
  const reply = useMemo(() => (data ? readReply(data) : null), [data]);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // A keep call reloads the page so it shows the new mark. A failed call is a
  // banner with Try again (which loads again), never a silent nothing.
  const mutate = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn()
      .then(() => retry())
      .catch((e) => fail(`Couldn't update the recording: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setBusy(false));
  };

  // Deleting leaves for the list, which loads what is left; the recording's
  // own page would only 404 on a reload.
  const remove = () => {
    setBusy(true);
    deleteWireRecording(chat, id)
      .then(() => {
        window.location.hash = WIRE_HASH;
      })
      .catch((e) => fail(`Couldn't delete the recording: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setBusy(false));
  };

  return (
    <Stack spacing={2}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Button href={WIRE_HASH} startIcon={<ArrowBackIcon />} size="small">
          All recordings
        </Button>
        {data && (
          <>
            <Box sx={{ flexGrow: 1 }} />
            <Button size="small" variant={data.keep ? "outlined" : "contained"} disabled={busy} data-wire-keep onClick={() => mutate(() => setWireKeep(chat, id, !data.keep))}>
              {data.keep ? "Stop keeping" : "Keep"}
            </Button>
            <Button size="small" color="error" disabled={busy} data-wire-delete onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          </>
        )}
      </Box>
      {error && <ErrorBanner error={error} onTryAgain={retry} onDismiss={dismiss} />}
      {!data && !error && <CircularProgress sx={{ alignSelf: "center" }} />}
      {data && request && (
        <>
          <Box>
            <Typography variant="h5">{data.model ?? data.path}</Typography>
            <CardDetail>
              {chatName(data)} · {time(data.startedAt)}
              {data.endedAt ? ` · ${((Date.parse(data.endedAt) - Date.parse(data.startedAt)) / 1000).toFixed(1)} s` : ""}
            </CardDetail>
            <CardDetail>{facts(data)}</CardDetail>
            <CardDetail>
              Headers kept: {Object.keys(data.request.headers).join(", ") || "none"}; {data.request.droppedHeaders} dropped (never saved)
            </CardDetail>
          </Box>
          {request.view ? <RequestSections view={request.view} /> : <CardMainLine>This request isn't one a wire reads, so only its raw body is shown.</CardMainLine>}
          {data.response === null ? (
            <CardMainLine>The model server never answered.</CardMainLine>
          ) : reply?.view ? (
            <ReplySections rec={data} view={reply.view} />
          ) : (
            <CardMainLine>This reply isn't one a wire reads, so only its raw body is shown.</CardMainLine>
          )}
          <Section title="Raw request" startOpen={!request.view} tools={<PanelButton label="Copy raw request" icon={<ContentCopyOutlinedIcon />} onClick={() => copyText(request.text)} />}>
            <CodeBlock>{request.json === undefined ? request.text : JSON.stringify(request.json, null, 2)}</CodeBlock>
          </Section>
          {data.response !== null && reply && (
            <Section title="Raw response" startOpen={reply.view === null} tools={<PanelButton label="Copy raw response" icon={<ContentCopyOutlinedIcon />} onClick={() => copyText(reply.text)} />}>
              <CodeBlock>{reply.text}</CodeBlock>
            </Section>
          )}
          {data.chat !== "no-chat" && (
            <Section title="Compare with previous request" startOpen={false}>
              <CompareBody rec={data} />
            </Section>
          )}
        </>
      )}

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} maxWidth="xs">
        <DialogTitle>Delete this recording?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            The recording for {data ? time(data.startedAt) : "this request"}
            {data?.keep ? " (kept)" : ""} will be deleted. This can't be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button color="error" variant="contained" data-wire-confirm-delete onClick={() => { setConfirmDelete(false); remove(); }}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

// The recording whose request (plus its reply) a server would still hold when
// `rec` arrived: the newest earlier recording in the same chat that went to
// the same path with the same model. A request to another model or endpoint in
// between (a title, a verification on another model) never filled that cache,
// so it is skipped. The list arrives newest first, so the first match is it.
export function previousRecording(rec: WireRecordingSummary, recordings: WireRecordingSummary[]): WireRecordingSummary | null {
  return recordings.find((r) => r.chat === rec.chat && r.startedAt < rec.startedAt && r.path === rec.path && r.model === rec.model) ?? null;
}

export const noPreviousNote = (rec: Pick<WireRecordingSummary, "path" | "model">) =>
  `No earlier request in this chat went to ${rec.path}${rec.model ? ` with model ${rec.model}` : ""}, so there is nothing to compare with.`;

// The previous recording's reply as the server wrote it, or, when it can't be
// used, null and a note saying why; the compare then uses the requests only.
// Missing: the server never answered or the recording isn't finished. Failed:
// an HTTP error, an outcome other than "done", or an error in the stream.
// Can't be read: no wire reads this path or the body.
export function previousReply(prev: WireRecordingDetail): { view: ReplyView | null; note: string | null } {
  const only = "so this compares the requests only.";
  if (prev.response === null) return { view: null, note: `The previous request got no answer from the model server, ${only}` };
  if (prev.endedAt === null) return { view: null, note: `The previous reply is still being recorded, ${only}` };
  if (prev.response.status < 200 || prev.response.status >= 300) return { view: null, note: `The previous reply failed (HTTP ${prev.response.status}), ${only}` };
  if (prev.outcome !== null && prev.outcome !== "done") return { view: null, note: `The previous reply didn't finish (${prev.outcome}), ${only}` };
  const view = readReply(prev).view;
  if (!view) return { view: null, note: `The previous reply isn't one a wire reads, ${only}` };
  if (view.streamError) return { view: null, note: `The previous reply failed (${view.streamError.type}: ${view.streamError.message}), ${only}` };
  return { view, note: null };
}

// The previous recording (see previousRecording), loaded when the section is
// opened. no-chat collects requests that belong to no chat, so it never has one.
function usePreviousRequest(rec: WireRecordingDetail): { prev: WireRecordingDetail | null; note: string | null } {
  const [state, setState] = useState<{ prev: WireRecordingDetail | null; note: string | null }>({ prev: null, note: null });
  useEffect(() => {
    let live = true;
    listWireRecordings()
      .then(({ recordings }) => {
        const match = previousRecording(rec, recordings);
        if (!match) {
          if (live) setState({ prev: null, note: noPreviousNote(rec) });
          return;
        }
        return getWireRecording(rec.chat, match.id).then((prev) => {
          if (live) setState({ prev, note: null });
        });
      })
      .catch((e) => {
        if (live) setState({ prev: null, note: `Couldn't load the previous request: ${e instanceof Error ? e.message : String(e)}` });
      });
    return () => {
      live = false;
    };
  }, [rec]);
  return state;
}

function CompareBody({ rec }: { rec: WireRecordingDetail }) {
  const { prev, note } = usePreviousRequest(rec);
  if (note)
    return (
      <Box data-wire-compare-note>
        <CardDetail>{note}</CardDetail>
      </Box>
    );
  if (!prev) return <CardDetail>Looking for the previous request…</CardDetail>;
  return <Compare current={rec} previous={prev} />;
}

// The labels of the two sides. A server with a prompt cache holds the previous
// request plus the reply it wrote, so that is the left side; when the reply
// can't be used (previousReply says why) the left side is the request alone.
export const SERVER_SIDE_LABEL = "The server had (previous request + its reply)";
export const SERVER_SIDE_NO_REPLY_LABEL = "The server had (previous request only)";
export const THIS_SIDE_LABEL = "This request";

// How much of what the server had the new request repeated, in words.
export function matchedLine(c: ConversationComparison): string {
  const d = c.difference;
  const had = `${c.serverMessages} ${c.serverMessages === 1 ? "message" : "messages"}`;
  if (!d) return `The system prompt, the tools and all ${had} the server had matched.`;
  if (d.section === "system") return "The difference is in the system prompt, so nothing after it matched.";
  if (d.section === "tools") return "The system prompt matched; the difference is in the tools, so no message matched.";
  const before = (d.message ?? 1) - 1;
  if (before === 0) return `The system prompt and the tools matched, but none of the ${had} the server had.`;
  return `The system prompt and the tools matched, and the first ${before} of the ${had} the server had.`;
}

// The first letter in capitals, for a summary that opens a sentence.
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const paramValue = (v: string | null) => (v === null ? "(none)" : v);

// Where this request stops matching what the server had after the previous
// one (that request plus its reply, compared through the wires' views by
// compareConversations): the place in words, each side's text around it, how
// much matched, then parameter changes and notes apart. When either request
// isn't one a wire reads, the raw bodies are compared instead.
function Compare({ current, previous }: { current: WireRecordingDetail; previous: WireRecordingDetail }) {
  const currentRequest = readRequest(current);
  const previousRequest = readRequest(previous);
  const reply = previousReply(previous);
  const link = (
    <CardMainLine>
      Previous request:{" "}
      <a href={wireRecordingHash(previous.chat, previous.id)} data-wire-previous={previous.id}>
        {time(previous.startedAt)} · {previous.model ?? previous.path}
      </a>
    </CardMainLine>
  );
  if (!currentRequest.view || !previousRequest.view) return <RawCompare link={link} previousText={previousRequest.text} currentText={currentRequest.text} />;

  const c = compareConversations(previousRequest.view, reply.view, currentRequest.view);
  // previousReply already said why the reply isn't used, in its own words.
  const notes = [reply.note, ...c.notes.filter((n) => !(reply.note && n === NO_REPLY_NOTE))].filter((n): n is string => !!n);
  const d = c.difference;
  return (
    <Stack spacing={1} sx={{ px: 1 }} data-wire-compare>
      {link}
      {notes.map((n) => (
        <Box key={n} data-wire-reply-note>
          <CardDetail>{n}</CardDetail>
        </Box>
      ))}
      <Box data-wire-compare-location>
        <CardMainLine>{d ? `First difference: ${d.location}` : `${sentence(c.summary)}.`}</CardMainLine>
      </Box>
      <Box data-wire-compare-matched>
        <CardDetail>{matchedLine(c)}</CardDetail>
      </Box>
      {d && (
        <>
          <DiffSide label={reply.view ? SERVER_SIDE_LABEL : SERVER_SIDE_NO_REPLY_LABEL} before={d.previousBefore} after={d.previousAfter} />
          <DiffSide label={THIS_SIDE_LABEL} before={d.currentBefore} after={d.currentAfter} />
        </>
      )}
      {c.params.length > 0 && (
        <Box data-wire-compare-params>
          <CardDetail>Parameters that differ (they don't change the conversation, so they aren't the first difference):</CardDetail>
          {c.params.map((p) => (
            <CardDetail key={p.name}>
              {p.name} <Code>{paramValue(p.previous)}</Code> → <Code>{paramValue(p.current)}</Code>
            </CardDetail>
          ))}
        </Box>
      )}
    </Stack>
  );
}

// The fallback when either request isn't one a wire reads: the first
// differing character of the raw bodies, how much matched, and each side.
function RawCompare({ link, previousText, currentText }: { link: ReactNode; previousText: string; currentText: string }) {
  const diff = compareRequests(previousText, currentText);
  const identical = diff.common === previousText.length && diff.common === currentText.length;
  const percent = currentText.length === 0 ? 100 : (diff.common / currentText.length) * 100;
  const note = identical
    ? "The two request bodies are identical."
    : diff.common === previousText.length
      ? `The previous request ends here; this one goes on for ${diff.currentLength - previousText.length} more characters.`
      : diff.common === currentText.length
        ? `This request ends ${previousText.length - diff.common} characters before the previous one does: its last part never went out again.`
        : "This is where the two requests stop matching.";
  return (
    <Stack spacing={1} sx={{ px: 1 }} data-wire-compare data-wire-compare-raw>
      {link}
      <CardDetail>One of the requests isn't one a wire reads, so this compares their raw bodies, without the previous reply.</CardDetail>
      <CardMainLine>
        Matched the first {diff.common} of {currentText.length} characters ({percent.toFixed(1)}% of this request) — {note}
      </CardMainLine>
      <DiffSide label="Previous request" before={diff.previousBefore} after={diff.previousAfter} />
      <DiffSide label={THIS_SIDE_LABEL} before={diff.currentBefore} after={diff.currentAfter} />
    </Stack>
  );
}

// One side of the difference: the text before the first difference, then the
// differing piece lit up; "(end)" when this side ran out after some text,
// "(nothing)" when this side has no piece there at all.
function DiffSide({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <Box data-wire-diff-side={label}>
      <CardDetail>{label}</CardDetail>
      <CodeBlock>
        {before}
        {after !== "" ? (
          <Box component="span" sx={{ bgcolor: "action.selected" }}>
            {after}
          </Box>
        ) : (
          <Box component="span" sx={{ opacity: 0.55 }}>
            {before === "" ? "(nothing)" : "(end)"}
          </Box>
        )}
      </CodeBlock>
    </Box>
  );
}

// One collapsible part of the request page.
function Section({ title, count, startOpen = true, tools, children }: { title: string; count?: number; startOpen?: boolean; tools?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <Box data-wire-section={title}>
      <SectionHeader title={title} count={count} open={open} onToggle={() => setOpen((o) => !o)} />
      {open && (
        <Box sx={{ pt: 1 }}>
          {tools && <Box sx={{ display: "flex", justifyContent: "flex-end" }}>{tools}</Box>}
          {children}
        </Box>
      )}
    </Box>
  );
}

function RequestSections({ view }: { view: RequestView }) {
  return (
    <>
      <Section title="Model and parameters">
        <Stack spacing={0.5} sx={{ px: 1 }}>
          <CardMainLine>
            Model <Code>{view.model ?? "none"}</Code> · {view.wire}
          </CardMainLine>
          {view.params.map((p) => (
            <CardMainLine key={p.name}>
              {p.name} <Code>{p.value}</Code>
            </CardMainLine>
          ))}
        </Stack>
      </Section>
      <Section title="System prompt" count={view.system.length}>
        {view.system.length === 0 ? <CardDetail>No system prompt.</CardDetail> : <Parts parts={view.system} />}
      </Section>
      <Section title="Tools" count={view.tools.length} startOpen={false}>
        <Stack spacing={1}>
          {view.tools.length === 0 && <CardDetail>No tools.</CardDetail>}
          {view.tools.map((t, i) => (
            <Paper key={`${t.name}-${i}`} variant="outlined" sx={{ p: 1.5 }} data-wire-tool={t.name}>
              <CardMainLine>
                <Code>{t.name}</Code>
              </CardMainLine>
              {t.description && <CardDetail>{t.description}</CardDetail>}
              <Shown label="input schema">
                <CodeBlock>{t.schema}</CodeBlock>
              </Shown>
            </Paper>
          ))}
        </Stack>
      </Section>
      <Section title="Messages" count={view.messages.length}>
        <Stack spacing={1}>
          {view.messages.map((m, i) => (
            <Paper key={i} variant="outlined" sx={{ p: 1.5 }} data-wire-message={m.role}>
              <CardMainLine>
                {i + 1}. {m.role}
              </CardMainLine>
              <Parts parts={m.parts} />
            </Paper>
          ))}
        </Stack>
      </Section>
    </>
  );
}

// A long piece hidden behind a small Show/Hide button.
function Shown({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Box>
      <Button size="small" onClick={() => setOpen((o) => !o)}>
        {open ? `Hide ${label}` : `Show ${label}`}
      </Button>
      {open && children}
    </Box>
  );
}

function partLabel(p: ViewPart): string {
  const label = (() => {
    switch (p.kind) {
      case "text":
        return "Text";
      case "thinking":
        return p.signed ? "Thinking sent back (signed)" : "Thinking sent back";
      case "redactedThinking":
        return "Redacted thinking sent back (no words to show)";
      case "toolCall":
        return `Tool call ${p.name} · ${p.id}`;
      case "toolResult":
        return `Tool result for ${p.id}${p.isError ? " (error)" : ""}${p.images ? ` · ${p.images} image${p.images > 1 ? "s" : ""}` : ""}`;
      case "image":
        return `Image (${p.mediaType})`;
      case "other":
        return `Block "${p.type}"`;
    }
  })();
  return p.cached ? `${label} · cache mark` : label;
}

function partBody(p: ViewPart): string | null {
  switch (p.kind) {
    case "text":
    case "thinking":
    case "toolResult":
      return p.text;
    case "toolCall":
      return p.input;
    case "other":
      return p.json;
    default:
      return null;
  }
}

// The reply as its wire read it: the numbers first, then the pieces in the
// order they arrived. Thinking carries the same bar as thinking sent back in a
// request, so a reply reads like the conversation around it.
function ReplySections({ rec, view }: { rec: WireRecordingDetail; view: ReplyView }) {
  const kept = Object.keys(rec.response?.headers ?? {}).join(", ") || "none";
  return (
    <Section title="Reply">
      <Stack spacing={0.5} sx={{ px: 1 }}>
        <CardMainLine>
          HTTP {rec.response?.status ?? "—"} · {view.wire}
          {view.streamed ? "" : " · not streamed, one body"}
        </CardMainLine>
        <CardMainLine>{tokenLine(rec.tokens) ?? "No token counts recorded."}</CardMainLine>
        <CardDetail>
          First byte {ms(view.firstByteMs)} · first token {ms(view.firstTokenMs)} · last event {ms(view.lastEventMs)} · {rec.chunks} {rec.chunks === 1 ? "chunk" : "chunks"}
          {view.stopReason ? ` · stopped: ${view.stopReason}` : ""}
        </CardDetail>
        <CardDetail>
          Response headers kept: {kept}; {rec.response?.droppedHeaders ?? 0} dropped (never saved)
        </CardDetail>
        {view.timings && (
          <CardDetail>
            Server timings <Code>{JSON.stringify(view.timings)}</Code>
          </CardDetail>
        )}
        {view.streamError && (
          <CardDetail>
            Stream error ({view.streamError.type}): {view.streamError.message}
          </CardDetail>
        )}
        {view.unparsedLines > 0 && <CardDetail>{view.unparsedLines} {view.unparsedLines === 1 ? "line" : "lines"} of the stream didn't parse.</CardDetail>}
      </Stack>
      <ReplyParts parts={view.parts} />
    </Section>
  );
}

function replyPartLabel(p: ReplyPart): string {
  switch (p.kind) {
    case "text":
      return "Text";
    case "thinking":
      return p.signed ? "Thinking (signed)" : "Thinking";
    case "redactedThinking":
      return "Redacted thinking (no words to show)";
    case "toolCall":
      return `Tool call ${p.name || "unnamed"}${p.id ? ` · ${p.id}` : ""}`;
    case "other":
      return "Unknown block";
  }
}

// The reply's pieces in arrival order, each with when its first and last piece
// arrived and how many pieces it took, so a reply that stalls or loses a piece
// reads at a glance.
function ReplyParts({ parts }: { parts: ReplyPart[] }) {
  return (
    <Stack spacing={1} sx={{ mt: 1 }}>
      {parts.length === 0 && <CardDetail>The stream carried no content.</CardDetail>}
      {parts.map((p, i) => {
        const body = p.kind === "redactedThinking" ? null : p.text;
        const thinking = p.kind === "thinking" || p.kind === "redactedThinking";
        return (
          <Paper key={i} variant="outlined" sx={{ p: 1.5, ...(thinking ? { borderLeft: 3, borderColor: "info.main" } : {}) }} data-wire-reply-part={p.kind}>
            <CardMainLine>
              {i + 1}. {replyPartLabel(p)}
            </CardMainLine>
            <CardDetail>
              first at {ms(p.firstAtMs)} · last at {ms(p.lastAtMs)} · {p.deltas} {p.deltas === 1 ? "piece" : "pieces"}
            </CardDetail>
            {body !== null && body !== "" && <CodeBlock>{body}</CodeBlock>}
          </Paper>
        );
      })}
    </Stack>
  );
}

// A message's pieces in order. Thinking sent back is set apart by a bar at its
// left, so it reads apart from the text around it.
function Parts({ parts }: { parts: ViewPart[] }) {
  return (
    <Stack spacing={1} sx={{ mt: 0.5 }}>
      {parts.map((p, i) => {
        const body = partBody(p);
        const thinking = p.kind === "thinking" || p.kind === "redactedThinking";
        return (
          <Box key={i} data-wire-part={p.kind} sx={thinking ? { borderLeft: 3, borderColor: "info.main", pl: 1 } : undefined}>
            <CardDetail>{partLabel(p)}</CardDetail>
            {body !== null && <CodeBlock>{body}</CodeBlock>}
          </Box>
        );
      })}
    </Stack>
  );
}
