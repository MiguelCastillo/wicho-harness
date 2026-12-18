import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AddCommentIcon from "@mui/icons-material/AddComment";
import CheckIcon from "@mui/icons-material/Check";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import DriveFileMoveOutlinedIcon from "@mui/icons-material/DriveFileMoveOutlined";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import SubdirectoryArrowRightIcon from "@mui/icons-material/SubdirectoryArrowRight";
import type { JobListItem, WorkEntry } from "../../../shared/api";
import type { SessionSummary } from "../../../shared/types/index";
import { StatusIcon } from "../plan/StatusMark";
import WorkPanel from "./WorkPanel";
import WorkFilterMenu from "./WorkFilterMenu";
import JobsPanel from "./JobsPanel";
import JobsFilterMenu from "./JobsFilterMenu";
import { readSectionOpen, setSectionOpen } from "../../state/panelSections";
import { DEFAULT_JOB_BUCKETS, type JobBucket } from "../../state/jobList";
import { defaultBuckets, type WorkBucket } from "../../state/workList";
import { buildSessionTree, deleteLockedIds, groupNames, groupTree, type SessionNode } from "../../../shared/state/sessionTree";
import { ARROW_SLOT } from "../shared/SectionHeader";
import SectionHeader from "../shared/SectionHeader";
import { useMemo, useState } from "react";

const DEFAULT_WIDTH = 260;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
// How far each level of nesting moves a row to the right (MUI spacing units).
const INDENT = 1.5;
// The least height each section keeps when both are open and the panel is
// short; each scrolls on its own beyond that.
const WORK_MIN_HEIGHT = "8rem";
const SESSIONS_MIN_HEIGHT = "6rem";
const JOBS_MIN_HEIGHT = "8rem";

// Load the saved width, or default to 260.
function loadWidth(): number {
  try {
    const v = localStorage.getItem("wicho:sessionsWidth");
    const n = Number(v);
    if (!Number.isNaN(n) && n >= MIN_WIDTH && n <= MAX_WIDTH) return n;
  } catch {
    // Storage unavailable; use default.
  }
  return DEFAULT_WIDTH;
}
// Save the width, clamped to the valid range.
function saveWidth(width: number) {
  try {
    localStorage.setItem("wicho:sessionsWidth", String(width));
  } catch {
    // Storage unavailable; that's okay.
  }
}

// When a chat was last used: "just now", "5m ago", "3h ago", or a date.
export function ago(t: number): string {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// The display title for a session: userName wins, then (for a draft) the start
// of its text, then modelName, then title.
function displayTitle(s: SessionSummary): string {
  if (s.draft && s.userName == null) return s.draft.trim().replace(/\s+/g, " ").slice(0, 60);
  return s.userName ?? s.modelName ?? s.title;
}

// What every row needs from the panel; passed down instead of a long list of
// props per row.
type RowContext = {
  currentId: string;
  narrow: boolean;
  busy: boolean;
  // Ids of sessions whose plan is waiting on the user (see needsYou).
  attention: ReadonlySet<string>;
  // Ids of sessions whose delete button is off: the whole family of a session
  // with a run in progress (see deleteLockedIds).
  deleteLocked: ReadonlySet<string>;
  // Which session is being renamed: { id, value }.
  editing: { id: string; value: string } | null;
  setEditing: (e: { id: string; value: string } | null) => void;
  saveEdit: (id: string, value: string) => void;
  // Ids of rows whose nested sessions are hidden.
  collapsed: ReadonlySet<string>;
  toggleCollapsed: (id: string) => void;
  onSelect: (id: string) => void;
  onNewNested: (id: string) => void;
  onDelete: (id: string) => void;
  // Open the "move to group" menu for a top-level session, at its button.
  onMove: (id: string, anchor: HTMLElement) => void;
};

// One session row, then (unless hidden) its nested sessions, one level deeper.
// Works for any depth; how deep the tree goes is decided in sessionTree.ts.
function SessionRow({ node, depth, ctx }: { node: SessionNode; depth: number; ctx: RowContext }) {
  const { currentId, narrow, busy, attention, editing, setEditing, saveEdit, collapsed } = ctx;
  const s = node.session;
  const isEditing = editing?.id === s.id;
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const closeMenu = () => setMenuAnchor(null);
  const title = displayTitle(s);
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsed.has(s.id);
  return (
    <>
      <ListItem
        disablePadding
        // The row spans the whole list, so its hover and selected background do
        // too; nesting is padding inside it. The action buttons take their own
        // room on hover (the title shortens to make it), except on phones (no
        // hover), where they always show.
        sx={{
          position: "relative",
          pl: depth * INDENT,
          pr: 0.5,
          borderRadius: 1,
          bgcolor: s.id === currentId ? "action.selected" : undefined,
          "&:hover": { bgcolor: s.id === currentId ? "action.selected" : "action.hover" },
          // A thin line down the left edge ties a nested row to its parent.
          ...(depth > 0 && {
            "&::before": {
              content: '""',
              position: "absolute",
              top: 0,
              bottom: 0,
              left: `${depth * INDENT * 0.5 - 0.25}rem`,
              borderLeft: 1,
              borderColor: "divider",
            },
          }),
          "& .row-actions": { display: narrow || menuAnchor ? "flex" : "none" },
          "&:hover .row-actions, &:focus-within .row-actions": { display: "flex" },
        }}
      >
        {hasChildren ? (
          <Tooltip title={isCollapsed ? "Show nested sessions" : "Hide nested sessions"}>
            <IconButton
              size="small"
              aria-label={`${isCollapsed ? "Show" : "Hide"} nested sessions of ${title}`}
              aria-expanded={!isCollapsed}
              onClick={() => ctx.toggleCollapsed(s.id)}
              sx={{ width: ARROW_SLOT, height: ARROW_SLOT, flexShrink: 0 }}
            >
              {isCollapsed ? <ChevronRightIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
        ) : (
          <Box sx={{ width: ARROW_SLOT, flexShrink: 0 }} />
        )}
        <ListItemButton
          selected={s.id === currentId}
          disabled={busy && s.id !== currentId}
          onClick={() => ctx.onSelect(s.id)}
          sx={{ borderRadius: 1, pl: 0.5, py: 0.5, flex: 1, minWidth: 0, "&:hover, &.Mui-selected, &.Mui-selected:hover": { bgcolor: "transparent" } }}
        >
          {isEditing ? (
            <TextField
              autoFocus
              size="small"
              fullWidth
              value={editing.value}
              placeholder={s.modelName ?? "Session name"}
              onChange={(e) => setEditing({ id: s.id, value: e.target.value })}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  saveEdit(s.id, (e.target as HTMLInputElement).value);
                }
                if (e.key === "Escape") setEditing(null);
              }}
              onBlur={() => saveEdit(s.id, editing.value)}
              slotProps={{
                input: {
                  endAdornment: (
                    // Keeps focus in the field, so its blur (which saves)
                    // doesn't fire before Cancel's click.
                    <Box
                      sx={{ display: "flex", alignItems: "center", pr: 0.5 }}
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      <Tooltip title="Save">
                        <IconButton size="small" onClick={(e) => { e.stopPropagation(); saveEdit(s.id, editing.value); }}>
                          ✓
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Cancel">
                        <IconButton size="small" onClick={(e) => { e.stopPropagation(); setEditing(null); }}>
                          ✕
                        </IconButton>
                      </Tooltip>
                    </Box>
                  ),
                },
              }}
            />
          ) : (
            <>
              <ListItemText primary={title} slotProps={{ primary: { noWrap: true, variant: "body1" } }} />
              {/* Words typed here and not yet sent (see the session's draft). */}
              {s.draft && (
                <Typography variant="caption" color="text.secondary" sx={{ mx: 0.5, flexShrink: 0 }}>
                  Draft
                </Typography>
              )}
              {/* A plan here is waiting on you; the open session shows its own prompt. */}
              {s.id !== currentId && attention.has(s.id) && (
                <StatusIcon
                  kind="needsYou"
                  role="img"
                  aria-label="Needs you"
                  titleAccess="Needs you"
                  sx={{ fontSize: "1rem", ml: 1, flexShrink: 0 }}
                />
              )}
            </>
          )}
        </ListItemButton>
        <Box className="row-actions" sx={{ gap: 0.5, flexShrink: 0, alignItems: "center" }}>
          <IconButton
            size="small"
            aria-label={`Actions for ${title}`}
            aria-haspopup="menu"
            aria-expanded={menuAnchor ? true : undefined}
            onClick={(e) => setMenuAnchor(e.currentTarget)}
          >
            <MoreHorizIcon fontSize="small" />
          </IconButton>
          <Menu
            anchorEl={menuAnchor}
            open={Boolean(menuAnchor)}
            onClose={closeMenu}
            // Every Modal (and so every Menu) ends with a FocusTrap that,
            // when it closes, puts focus back on whatever was focused before
            // it opened (FocusTrap's cleanup, keyed on `open`). That runs
            // after this commit's autoFocus on the rename field below, so
            // the field blurs, the blur handler saves, and the field is
            // gone — the Rename tap looks like it did nothing. This prop is
            // the trap's own switch for that return (Modal's
            // `disableRestoreFocus`, forwarded through Popover to Modal);
            // nothing else suppresses it, and no later re-focus can beat it
            // without racing the cleanup.
            disableRestoreFocus
            // The trap's enforce listener is a second steal: it watches every
            // document focus event while the menu is open, and its removal
            // happens in the same late effect cleanup as the restore above.
            // The rename field's autoFocus fires before that cleanup, so the
            // still-attached listener sees focus "leave" the menu and drags
            // it back. This prop is the trap's own switch for that pull-back
            // (FocusTrap's `disableEnforceFocus`, forwarded like the one
            // above). Trade-off: Tab can now leave an open menu; Escape and
            // backdrop close still work.
            disableEnforceFocus
          >
            <MenuItem
              disabled={busy}
              onClick={() => {
                closeMenu();
                ctx.onNewNested(s.id);
              }}
            >
              <ListItemIcon>
                <SubdirectoryArrowRightIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>New nested session</ListItemText>
            </MenuItem>
            {depth === 0 && (
              <MenuItem
                onClick={() => {
                  const anchor = menuAnchor;
                  closeMenu();
                  if (anchor) ctx.onMove(s.id, anchor);
                }}
              >
                <ListItemIcon>
                  <DriveFileMoveOutlinedIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>Move to a group</ListItemText>
              </MenuItem>
            )}
            <MenuItem
              disabled={busy}
              onClick={() => {
                closeMenu();
                setEditing({ id: s.id, value: title });
              }}
            >
              <ListItemIcon>
                <EditOutlinedIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>Rename</ListItemText>
            </MenuItem>
            <Divider />
            <MenuItem
              disabled={(busy && s.id === currentId) || ctx.deleteLocked.has(s.id)}
              onClick={() => {
                closeMenu();
                ctx.onDelete(s.id);
              }}
              sx={{ color: "error.main" }}
            >
              <ListItemIcon sx={{ color: "inherit" }}>
                <DeleteOutlinedIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                secondary={
                  ctx.deleteLocked.has(s.id)
                    ? "Can't delete while a plan is running in this session or one nested with it"
                    : undefined
                }
                slotProps={{ secondary: { sx: { whiteSpace: "normal", maxWidth: 240 } } }}
              >
                Delete
              </ListItemText>
            </MenuItem>
          </Menu>
        </Box>
      </ListItem>
      {hasChildren &&
        !isCollapsed &&
        node.children.map((c) => <SessionRow key={c.session.id} node={c} depth={depth + 1} ctx={ctx} />)}
    </>
  );
}

// The saved chats, newest first, with nested sessions under their parent.
// Beside the chat on wide screens; on phones it slides in over it.
export default function SessionsPanel({
  sessions,
  currentId,
  open,
  narrow,
  busy,
  attention,
  inProgress,
  onSelect,
  onNew,
  onNewNested,
  onDelete,
  onRename,
  onGroup,
  onClose,
  workEntries,
  onFollowUp,
  jobs,
  onStopJob,
}: {
  sessions: SessionSummary[];
  currentId: string;
  open: boolean;
  narrow: boolean;
  // Work started but not yet in the main branch: shown under a collapsible
  // section below the sessions list (see WorkPanel).
  workEntries?: WorkEntry[];
  onFollowUp?: (entry: WorkEntry) => void;
  // Every chat's background jobs: shown under their own collapsible section
  // below the work (see JobsPanel). Without onStopJob there is no Stop.
  jobs?: JobListItem[];
  onStopJob?: (job: JobListItem) => Promise<void>;
  // A reply is running: switching chats would cut it off, so only the
  // current one stays clickable.
  busy: boolean;
  // Sessions with a plan waiting on the user: they get a small dot.
  attention: ReadonlySet<string>;
  // Sessions with a run in progress: their family can't be deleted meanwhile.
  inProgress: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onNew: () => void;
  // Make an empty session under `parentId`.
  onNewNested: (parentId: string) => void;
  onDelete: (id: string) => void;
  // `name`: what the user typed, trimmed; empty goes back to the model's name.
  onRename: (id: string, name: string) => void;
  // Put a top-level session in the group named `group`, or in none (null).
  onGroup: (id: string, group: string | null) => void;
  onClose: () => void;
}) {
  const [width, setWidth] = useState(loadWidth);
  // Which session is being renamed: { id, value }.
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  // Rows whose nested sessions are hidden. Kept here only, not saved.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  // The work-in-progress section, open unless folded in this browser.
  const [workOpen, setWorkOpen] = useState(() => readSectionOpen("work"));
  // The background jobs section, open unless folded in this browser.
  const [jobsOpen, setJobsOpen] = useState(() => readSectionOpen("jobs"));
  // Which work buckets the list shows; the filter dropdown sits above the
  // work list. Kept here only, not saved. `null` means "every bucket": a
  // bucket the entries only grow into (a new kind of work card) is checked
  // from the moment it appears, without the filter being touched.
  const [workBucketsChecked, setWorkBucketsChecked] = useState<WorkBucket[] | null>(null);
  // Which job buckets the list shows; the filter dropdown sits in the jobs
  // section's header. Kept here only, not saved; In progress to start.
  const [jobBuckets, setJobBuckets] = useState<JobBucket[]>(DEFAULT_JOB_BUCKETS);
  // The sessions section (search + list), open unless folded in this browser,
  // like the panel's width and the other sections.
  const [sessionsOpen, setSessionsOpen] = useState(() => readSectionOpen("sessions"));
  // The checked work buckets, with "every bucket" (null state) resolved
  // against the entries the server sent.
  const checkedWork = workBucketsChecked ?? defaultBuckets(workEntries ?? []);
  const tree = useMemo(() => buildSessionTree(sessions), [sessions]);
  const groups = useMemo(() => groupTree(tree), [tree]);
  const names = useMemo(() => groupNames(sessions), [sessions]);
  // The "move to group" menu, and the box that names a new group.
  const [moveMenu, setMoveMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [newGroupFor, setNewGroupFor] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");
  const movingFrom = moveMenu ? (sessions.find((x) => x.id === moveMenu.id)?.group ?? null) : null;
  const submitNewGroup = () => {
    const name = newGroupName.trim();
    if (newGroupFor && name) onGroup(newGroupFor, name);
    setNewGroupFor(null);
  };

  const saveEdit = (id: string, value: string) => {
    onRename(id, value.trim());
    setEditing(null);
  };

  const toggleCollapsed = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // Make the nested session, and show it: open the parent's nested sessions.
  const newNested = (parentId: string) => {
    setCollapsed((prev) => {
      if (!prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.delete(parentId);
      return next;
    });
    onNewNested(parentId);
  };

  const ctx: RowContext = {
    currentId,
    narrow,
    busy,
    attention,
    deleteLocked: deleteLockedIds(tree, inProgress),
    editing,
    setEditing,
    saveEdit,
    collapsed,
    toggleCollapsed,
    onSelect,
    onNewNested: newNested,
    onDelete,
    onMove: (id, anchor) => setMoveMenu({ id, anchor }),
  };

  const list = (
    <Box
      sx={{
        width: width,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        // The column owns the panel's one horizontal inset; the sections below
        // carry none of their own, so everything lines up by construction.
        // The section bands are the exception: they run edge to edge past this
        // inset (their mx: -1), like a table's header rows.
        px: 1,
        // The drawer takes three quarters of the screen, so titles have room
        // beside their action buttons.
        ...(narrow && { width: "75vw" }),
      }}
    >
      {/* The sessions section's header: a tinted band like the group and work
          headers, so the whole list collapses as one block. */}
      <SectionHeader
        title="Sessions"
        open={sessionsOpen}
        onToggle={() => {
          const next = !sessionsOpen;
          setSessionsOpen(next);
          setSectionOpen("sessions", next);
        }}
        count={sessions.length}
        action={
          <Tooltip title="New session">
            <span>
              <IconButton
                size="small"
                // The header band is itself the collapse button, so stop the
                // click from reaching it: new session must not fold the list.
                onClick={(e) => {
                  e.stopPropagation();
                  onNew();
                }}
                disabled={busy}
                aria-label="New session"
                sx={{ mr: 0.5 }}
              >
                <AddCommentIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        }
        sx={{ mt: 1, mx: -1 }}
      />
      {sessionsOpen &&
        (sessions.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Your sessions show up here once you send a message.
          </Typography>
        ) : (
          <List dense sx={{ overflowY: "auto", flex: "0 1 auto", minHeight: SESSIONS_MIN_HEIGHT, display: "flex", flexDirection: "column", gap: 0.25 }}>
            {groups.map((g, i) => {
              const key = `group:${g.name}`;
              // The sessions in no group get a header only beside named groups.
              const titled = g.name !== null || groups.length > 1;
              const open = !titled || !collapsed.has(key);
              return (
                <Box key={g.name ?? "(none)"} sx={{ display: "flex", flexDirection: "column", gap: 0.25, mt: i > 0 ? 3 : 0 }}>
                  {titled && (
                    <SectionHeader
                      title={g.name ?? "Ungrouped"}
                      open={open}
                      onToggle={() => toggleCollapsed(key)}
                      count={g.nodes.length}
                    />
                  )}
                  {open && g.nodes.map((node) => <SessionRow key={node.session.id} node={node} depth={0} ctx={ctx} />)}
                </Box>
              );
            })}
          </List>
        ))}
      {/* Work started but not yet in the main branch, under its own header. */}
      <SectionHeader
        title="Work in progress"
        open={workOpen}
        onToggle={() => {
          const next = !workOpen;
          setWorkOpen(next);
          setSectionOpen("work", next);
        }}
        count={(workEntries ?? []).length}
        sx={{ mt: 1, mx: -1 }}
      />
      {/* The filter select sits at the top of the section, above the list's
          own scroll, like the jobs filter. The rows come from the entries'
          own buckets (workList.ts), so a new kind of work card gets one. */}
      {workOpen && (
        <Box sx={{ pt: 0.5, pb: 1 }}>
          <WorkFilterMenu entries={workEntries ?? []} checked={checkedWork} onChange={setWorkBucketsChecked} />
        </Box>
      )}
      {workOpen && (
        // Its own scroll, so a long list never pushes the panel's resize
        // handle out of reach. It runs the panel's full width (mx: -1), like
        // the section bands: the entries inside carry their own side padding.
        <Box sx={{ overflowY: "auto", flex: "1 1 0", minHeight: WORK_MIN_HEIGHT, mx: -1 }}>
          <WorkPanel entries={workEntries ?? []} onFollowUp={onFollowUp} checked={checkedWork} />
        </Box>
      )}
      {/* Every chat's background jobs, under their own header. The filter
          select sits at the top of the section, above the list's own scroll. */}
      <SectionHeader
        title="Background jobs"
        open={jobsOpen}
        onToggle={() => {
          const next = !jobsOpen;
          setJobsOpen(next);
          setSectionOpen("jobs", next);
        }}
        count={(jobs ?? []).length}
        sx={{ mt: 1, mx: -1 }}
      />
      {jobsOpen && (
        <Box sx={{ pt: 0.5, pb: 1 }}>
          <JobsFilterMenu jobs={jobs ?? []} checked={jobBuckets} onChange={setJobBuckets} />
        </Box>
      )}
      {jobsOpen && (
        // Full width like the work list: the entries inside carry their own
        // side padding.
        <Box sx={{ overflowY: "auto", flex: "1 1 0", minHeight: JOBS_MIN_HEIGHT, mx: -1 }}>
          <JobsPanel jobs={jobs ?? []} onStop={onStopJob} checked={jobBuckets} />
        </Box>
      )}
    </Box>
  );
  const groupMenus = (
    <>
      <Menu anchorEl={moveMenu?.anchor} open={moveMenu !== null} onClose={() => setMoveMenu(null)}>
        {names.map((n) => (
          <MenuItem
            key={n}
            selected={n === movingFrom}
            onClick={() => {
              if (moveMenu && n !== movingFrom) onGroup(moveMenu.id, n);
              setMoveMenu(null);
            }}
          >
            {n}
            {n === movingFrom && <CheckIcon fontSize="small" sx={{ ml: 1 }} />}
          </MenuItem>
        ))}
        {names.length > 0 && <Divider />}
        <MenuItem
          onClick={() => {
            setNewGroupFor(moveMenu?.id ?? null);
            setNewGroupName("");
            setMoveMenu(null);
          }}
        >
          New group…
        </MenuItem>
        {movingFrom !== null && (
          <MenuItem
            onClick={() => {
              if (moveMenu) onGroup(moveMenu.id, null);
              setMoveMenu(null);
            }}
          >
            Remove from group
          </MenuItem>
        )}
      </Menu>
      <Dialog open={newGroupFor !== null} onClose={() => setNewGroupFor(null)} fullWidth maxWidth="xs">
        <DialogTitle>New group</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            margin="dense"
            label="Group name"
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submitNewGroup()}
            slotProps={{ htmlInput: { maxLength: 60 } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewGroupFor(null)}>Cancel</Button>
          <Button variant="contained" disabled={!newGroupName.trim()} onClick={submitNewGroup}>
            Create
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
  if (narrow) {
    return (
      <Drawer open={open} onClose={onClose}>
        {list}
        {groupMenus}
      </Drawer>
    );
  }
  if (!open) return null;
  return (
    <Box
      sx={{
        flexShrink: 0,
        height: "100dvh",
        borderRight: 1,
        borderColor: "divider",
        position: "relative",
        minWidth: MIN_WIDTH,
        maxWidth: MAX_WIDTH,
      }}
    >
      <Box
        sx={{
          position: "absolute",
          top: 0,
          bottom: 0,
          right: 0,
          width: 6,
          cursor: "col-resize",
          zIndex: 1,
          "&:hover": { bgcolor: "action.hover" },
          userSelect: "none",
        }}
        onDoubleClick={() => {
          setWidth(DEFAULT_WIDTH);
          saveWidth(DEFAULT_WIDTH);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          let latestWidth = width;
          const onMove = (ev: MouseEvent) => {
            latestWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, ev.clientX));
            setWidth(latestWidth);
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            setWidth(latestWidth);
            saveWidth(latestWidth);
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        }}
      />
      {list}
      {groupMenus}
    </Box>
  );
}
