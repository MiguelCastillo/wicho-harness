import { Fragment, memo, useCallback, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import ChatUsageButton from "./ChatUsageButton";
import ContextBreakdown from "./ContextBreakdown";
import ProjectInstructionsLine from "../settings/ProjectInstructionsLine";
import { projectLineTurnStart } from "../../state/projectLineTurn";
import { groupTurns, stepCompactionDone } from "../../state/messageTurns";
import type { WorkEntry } from "../../../shared/api";
import type { ProjectInstructionsFixed, ChatMessage, ToolCall, Attachment, AccessRequest, AttachmentTarget, Picked, Approval, ToolContext, PlanStep, AutoKind, Todo, ImageRef, QueuedMessage, Session, SessionSummary, Usage, Connector, Model, FolderProblem, EndKind, BackgroundJob } from "../../../shared/types/index";
import { StopButton } from "./StopButton";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import { isImageFile, prepareImage, revokePreview } from "../../lib/images";
import { attachButton, refusedImages, unsentImages } from "../../lib/imageRule";
import { NoToolsNote } from "../settings/toolsRule";
import { lifecycleNote } from "../../models/modelBadges";
import ModelBadgeIcons from "../models/ModelBadgeIcons";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
   Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  Collapse,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Checkbox,
  FormControlLabel,
  Divider,
  Fab,
  IconButton,
  LinearProgress,
  MenuItem,
  Paper,
  Popover,
  Stack,
  TextField,
  Tooltip,
  Typography,
  type SxProps,
  type Theme,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import AddCommentIcon from "@mui/icons-material/AddComment";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import SendIcon from "@mui/icons-material/Send";
import StopIcon from "@mui/icons-material/Stop";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import SearchOffIcon from "@mui/icons-material/SearchOff";
import TravelExploreIcon from "@mui/icons-material/TravelExplore";
import CodeOutlinedIcon from "@mui/icons-material/CodeOutlined";
import CompressOutlinedIcon from "@mui/icons-material/CompressOutlined";
import StickyNote2OutlinedIcon from "@mui/icons-material/StickyNote2Outlined";
import LightbulbOutlinedIcon from "@mui/icons-material/LightbulbOutlined";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import CloseIcon from "@mui/icons-material/Close";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import ReplyOutlinedIcon from "@mui/icons-material/ReplyOutlined";
import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import MicIcon from "@mui/icons-material/Mic";
import { keyframes } from "@mui/material/styles";
import { type Experiments, type ModelSettings, type Preferences, rememberFolder, setCheckCommand, getConnectors, getExperiments, getModelSettings, getPreferences, getToolContext, getPersonas, type PersonaList, listModels, loadModel, unloadModel, pickAttachments, getRecentFolders, deleteSession, deleteImage, getSession, getWorktreeStatuses, listSessions, renameSession, saveSession, createSession, changeEnvironment, noteRevision, setOpenSession, sessionHeaders, ApiError, fieldProblemsOf, MAX_REPLY_QUOTE, verifyReply, stopListedJob, type JobListItem } from "../../../shared/api";
import { clearField, noFieldMarks, pickerMarks, recordRefusal, type FieldMarks } from "../../lib/fieldMarks";
import UsageWarning from "./UsageWarning";
import PersonaPicker, { PERSONA_PICKER_IN_CHAT } from "../settings/PersonaPicker";
import { personaIsFixed, withChosenPersona } from "../../../shared/state/persona";
import { useShowSteps } from "../../state/showSteps";
import { connection, optionsFor } from "../../../shared/connections/index";
import { removeRow, upsertRow, watchSessionList } from "../../state/sessionRows";
import { createEnvironmentOf, holdForSend, saveIfHeld } from "../../state/chatOnServer";
import { folderNotice } from "../../state/folderNotice";
import { afterModelList, choiceFromSession, connectionForChat, connectionProblem, defaultIfListed, menuValue, shownModel, unlistedModel } from "../../models/modelChoice";
import { getSavedModelsConnectorId, setSavedModelsConnectorId } from "../../models/modelsConnector";
import { autoApproves } from "../../../shared/state/autoApprove";
import { copyText } from "../../lib/clipboard";
import { flatAccordionSx, formatSeconds } from "../../lib/stepFormat";
import StepsRow from "./StepsRow";
import ReasoningRow from "./ReasoningRow";
import StepTime from "./StepTime";
import TypingDots from "./TypingDots";
import { FOLD_AT } from "../../lib/fold";
import LiveLine from "./LiveLineRow";
import { liveLine } from "../../state/liveLine";
import Elapsed, { type StreamRate } from "./Elapsed";
import { stepSummary } from "../../state/stepSummary";
import { toolCallTitle } from "../../lib/toolCallTitle";
import { toolCallIcon } from "../../lib/toolCallIcon";
import { groupRounds } from "../../state/stepGroups";
import { approvalWhy, canMakePlan, readOnlyLabel } from "../../state/approvalWhy";
import CutOffNote from "./CutOffNote";
import ChoiceToggle from "../shared/ChoiceToggle";
import EndedEmptyNote from "./EndedEmptyNote";
import JobWakeLine from "./JobWakeLine";
import VerificationLine from "./VerificationLine";
import { isAppWritten, isCheckIn, isCheckInResume, isRetryNote } from "../../state/verificationCorrection";
import { createMessageBox, type MessageBox, type PendingDocument, type PendingImage } from "../../state/messageBox";
import { useVoiceRecorder } from "../../hooks/useVoiceRecorder";
import { useModelLoad } from "../../hooks/useModelLoad";
import { loadBarFor, loadChipLabel } from "../../../shared/lib/loadProgress";
import { LoadingBar } from "../models/LoadingBar";
import { ChatLayout } from "./ChatLayout";
import JobsTab, { JOBS_TAB_ATTR } from "../work/JobsTab";
import { holdPin, pinSpacer } from "../../scroll/pinSent";
import { pinsOnSend, readScrollMode } from "../../scroll/scrollMode";
import { endsPin, type PinInput } from "../../scroll/pinRelease";
import {
  GLIDE_START_REM,
  USE_BROWSER_SMOOTH_SCROLL,
  glideDone,
  glideScrollTop,
  glideShift,
  glideStart,
  slideArrived,
  stopMoved,
  withGlideHeadroom,
} from "../../scroll/pinGlide";
import { SCROLL_TRACE_ON } from "../../../shared/scroll/scrollTrace";
import { type Recorder, startRecorder } from "../../scroll/scrollRecorder";
import { sendScrollTrace } from "../../../shared/api";
import { reuseMessages } from "../../state/reuseMessages";
import { findPinned, pinKeyFor, type PinKey } from "../../scroll/pinTarget";
import { hasArrived, isOwnScroll, nextScrollTop } from "../../scroll/smoothScroll";
import { composeMessage, isDocumentFile, prepareDocument, splitMessage } from "../../lib/documents";
import EditButton from "../shared/EditButton";
import { submitDraft } from "../../state/submitDraft";
import { optimisticSend } from "../../state/optimisticSend";
import { keepOrTake, type SentMessage } from "../../state/keepSent";
import { lastEditable } from "../../state/editLast";
import { newId } from "../../../shared/lib/uuid";
import FolderChip, { AttachmentIcon } from "./FolderChip";
import ApprovalsMarker from "./ApprovalsMarker";
import DangerousNote, { offersSessionWide } from "../settings/DangerousNote";
import { ATTACHMENTS_LOCKED_NOTE, folderChangeUnfreezes, folderForNewChat, folderIsFrozen } from "../../state/sessionFolder";
import { reuseOrNew } from "../../state/newSessionId";
import SessionsPanel from "../work/SessionsPanel";
import { useWorkInProgress } from "../../hooks/useWorkInProgress";
import { useJobList } from "../../hooks/useJobList";
import { followUpMessage } from "../../state/followUpMessage";
import Panel, { PanelAction, PanelButton } from "../shared/Panel";
import QueuedMessages from "./QueuedMessages";
import { pausedReason } from "../../../shared/state/queue";
import EmptyChatCreature from "../emptyChat/EmptyChatCreature";
import EmptyChatSuggestions from "../emptyChat/EmptyChatSuggestions";
import { settleStart, startAction, type Start } from "../../state/todos";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import MarkdownRenderer from "./MarkdownRenderer";
import RecentFolders from "./RecentFolders";
import ReplyEndRow from "./ReplyEndRow";
import { refusedPlan } from "../../state/planRefusal";
import {
  doItMessage,
  doItDisabled,
 doItPress,
  hasDoIt,
  hasDone,
  ideaTodo,
  noteBoxes,
  noteLabel,
  offersOf,
  planMessage,
  setNoteDone,
  shownCalls,
  todoAdded,
  type NoteBox,
} from "../../../shared/harness/index";
import type { NoteKindId } from "../../../shared/harness/index";
import HeldElsewhereLine from "./HeldElsewhereLine";
import RestartNotice from "./RestartNotice";
import BundleNotice from "./BundleNotice";
import { NoticeAlert } from "../shared/NoticeAlert";
import ErrorBanner from "./ErrorBanner";
import { drawnActions, pastPlanActions, type Action } from "../../state/actions";
import { PlanView } from "../plan/Plan";
import { applyThreadEvent, isJobWakeEntry, noteAskKind, noteView, onlyVerdict, planResult, runningStep, shownText, threadStatus, worktreeLines, type RunningStep, type ThreadStatus } from "../../../shared/harness/index";
import {
  allViews,
  askAside,
  dismiss,
  getView,
  isLive,
  needsYou,
  queueClear,
  queueRemove,
  queueSend,
  sendChat,
  sendMessage as sendToRun,
  setAutoApprove as sendAutoApprove,
  startRun as startRemoteRun,
  stop as stopRunner,
  stopAside,
  subscribe,
  subscribeAll,
  type RunOptions,
  type RunnerView,
  uploadImage,
} from "../../state/runClient";
import ThreadNote from "../work/ThreadNote";
import { StatusIcon } from "../plan/StatusMark";
import {
  clearOnShow,
  clearRecheck,
  hasTransient,
  clearSendRefusal,
  dismissVisible,
  dropSession,
  emptyChatErrors,
  leaveSession,
  mirrorRun,
  setGlobal,
  setSession as setSessionError,
  visibleEntry,
  type ChatErrors,
} from "../../state/chatErrors";
import { LOADS, loadFailure, type LoadName } from "../../state/loadFailure";
import { withSessionDefaults } from "../../../shared/state/sessionDefaults";
import { CONTEXT_FULL_AT, CONTEXT_WARN_AT, contextShare } from "../../../shared/harness/index";
import { emptySessionState, fromSession, stateKey, toSession } from "../../state/sessionState";
import { createSessionStore, type SessionChange } from "../../state/sessionStore";
import { SESSION_KEY, sessionFromHash, setSessionAddress } from "../../../shared/state/sessionRoute";
import { descendantIds, nestedHeldBy, nestedSessionFrom } from "../../../shared/state/sessionTree";

// Per-browser choices kept in localStorage: whether the toolbar is expanded,
// and whether the sessions panel is open. Storage can be unavailable (private
// windows), so failures fall back to the default.
const TOOLBAR_KEY = "wicho:toolbarOpen";
// Whether the chats panel is open (wide screens; on phones and small windows it's a drawer).
const SESSIONS_OPEN_KEY = "wicho:sessionsOpen";
function loadSessionId(): string {
  try {
    const id = localStorage.getItem(SESSION_KEY);
    if (id) return id;
  } catch {
    // Falls through to a new chat.
  }
  return newId();
}
function saveSessionId(id: string) {
  try {
    localStorage.setItem(SESSION_KEY, id);
  } catch {
    // Not remembered; a reload starts a new chat.
  }
}

// The id of the unsent new chat the last "New session" opened, so pressing it
// again brings back the same box (its draft text; its attachments are already
// in the box store). Only an empty, never-saved chat keeps one: once the chat
// has messages, or is deleted, the next press starts a fresh one.
const LAST_NEW_KEY = "wicho:lastNewSessionId";
function loadLastNewId(): string {
  try {
    return localStorage.getItem(LAST_NEW_KEY) ?? "";
  } catch {
    return "";
  }
}
function saveLastNewId(id: string) {
  try {
    localStorage.setItem(LAST_NEW_KEY, id);
  } catch {
    // Not remembered; the next press starts a fresh chat.
  }
}
function clearLastNewId() {
  try {
    localStorage.removeItem(LAST_NEW_KEY);
  } catch {
    // Nothing depends on it.
  }
}


function loadFlag(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "true";
  } catch {
    return fallback;
  }
}
function saveFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Not remembered this time; nothing else depends on it.
  }
}

// Splits the tokens a turn read fresh among the previous round's tool results,
// by length. The total is exact (it includes a little chat-template framing);
// the split is an estimate.
// What a tool call can wait on the user for, and their answer: allow or deny,
// or, for a path, the files or folders they picked in its place.
type Ask =
  | { needsAccess: AccessRequest }
  | { needsLocation: { description: string; kind: AttachmentTarget["kind"]; canSetWorkingDir?: boolean } }
  | { needsApproval: Approval };
type Answer = boolean | "plan" | Picked[];

// A model stuck in a loop repeats itself: the third identical call (same tool,
// same arguments) in one reply isn't run, and the model answers with what it
// has. ProgressWatch (shared/harness/progress.ts) notices the loops whose
// arguments keep changing: the same failure coming back, or rounds that bring
// nothing new, and gives the model feedback. MAX_TOOL_ROUNDS is only the last
// backstop.

// The model menu's "Manage models" item: its value opens Settings → Models
// instead of picking a model.
const MANAGE_MODELS = "__manage_models__";
// The same for the connection menu's "Manage connections" item.
const MANAGE_CONNECTIONS = "__manage_connections__";

// How the connection and model menus open: a long list scrolls inside the menu
// instead of running down the window. No padding under the list: the last item's
// hover highlight then runs to the menu's edge, and its text is centered in all
// the space below its line (the padding read as part of it, so the text looked high).
const MENU_PROPS = { slotProps: { paper: { sx: { maxHeight: "min(26rem, 60vh)" } }, list: { sx: { pb: 0 } } } };

// The last item of each menu ("Manage models", "Manage connections"). It stays
// at the bottom while the list scrolls, under a thin line with a small gap above.
// The line is a border, not a Divider: Select makes every child an option. The gap
// is margin, outside the hover highlight, and the padding is even, so the text
// stays centered. Anything scrolling under it must not show through: the item,
// the gap (the ::before) and its hover and focus colours are all opaque, painted
// over the menu's own background (and its dark-mode lightening).
const manageItemSx: SxProps<Theme> = (t) => {
  const p = (t.vars ?? t).palette;
  const opaque = { backgroundColor: p.background.paper, backgroundImage: "var(--Paper-overlay)" };
  const over = (c: string) => ({
    backgroundColor: p.background.paper,
    backgroundImage: `linear-gradient(${c}, ${c}), var(--Paper-overlay)`,
  });
  return {
    position: "sticky",
    bottom: 0,
    zIndex: 1,
    borderTop: 1,
    borderColor: "divider",
    mt: 1,
    py: 1.25,
    ...opaque,
    // Positioned from the padding edge, which is under the 1px line: the strip
    // ends at the line's top edge so it doesn't paint over the line.
    "&::before": { content: '""', position: "absolute", left: 0, right: 0, top: "calc(-0.5rem - 1px)", height: "0.5rem", ...opaque },
    "&:hover": over(p.action.hover),
    "&.Mui-focusVisible": over(p.action.focus),
  };
};

// One bubble's turn (see `turns` in Chat).
type Turn = { parts: ChatMessage[]; start: number; results: Map<string, ChatMessage>; hasNotes: boolean };
// What a bubble's buttons call (see bubbleActions in Chat).
type BubbleActions = {
  edit: (start: number) => void;
  retry: () => void;
  doIt: (parts: ChatMessage[], box: NoteBox) => void;
  noteDone: (parts: ChatMessage[], box: NoteBox, done: boolean) => void;
  addTodo: (text: string, context?: string) => void;
  makePlan: (text: string, context?: string) => void;
  reply: (text: string) => void;
  // Verify a reply: runs the verification flow on the turn that starts at
  // `start`. Wired up in step 3 of the verify-button plan.
  verify: (start: number) => void;
};
const sameItems = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameEntries = <K, V>(a: Map<K, V>, b: Map<K, V>) => a.size === b.size && [...b].every(([k, v]) => a.get(k) === v);

// What happened to a failed reply, in the user's terms. Our server answers 502
// when it can't reach the llama server; a TypeError means the request never
// got an answer at all.
export default function Chat({ visible, onOpenSettings }: { visible: boolean; onOpenSettings: () => void }) {
  // Every connection set up in Settings (undefined until the first load), and
  // the one this chat saved (null: none yet, so it follows the last used one
  // until its first run). `connector` is the chat's own connection: undefined
  // until the list has loaded, null when there is none or the one this chat
  // saved has been deleted.
  const [connectors, setConnectors] = useState<Connector[] | undefined>(undefined);
  const [connectorId, setConnectorId] = useState<string | null>(null);
  const connector =
    connectors === undefined ? undefined : connectionForChat(connectors, connectorId, getSavedModelsConnectorId());
  // Bumped each time the list is read again, so the models are too.
  const [connectorsRead, setConnectorsRead] = useState(0);
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState("");
  // Everything about the open chat that is saved with it, in one object (see
  // sessionState.ts for what each field is), held in the session store
  // (sessionStore.ts). Rendering reads it through a subscription; the store's
  // get() is always the latest one, so a change made right after another,
  // before a render, starts from the first; code that runs between awaits
  // reads store.get().
  // The scroll recorder's mark function, set further down; the store reports
  // each change of the message list to it as msgs:<source>:<before>><after>.
  const traceHook = useRef<((name: string) => void) | null>(null);
  const [store] = useState(() => {
    const s = createSessionStore();
    s.onMessages((mark) => traceHook.current?.(mark));
    return s;
  });
  const session = useSyncExternalStore(store.subscribe, store.get);
  // The message just sent, until the server's copy holds it (keepSent.ts).
  const sentRef = useRef<SentMessage | null>(null);
  // The one way to change it: a partial change, or a function from the current
  // state to one (see sessionStore.ts; a change that alters nothing is
  // dropped). `source` says where a new message list came from, for the
  // scroll recorder.
  const updateSession = (change: SessionChange, source = "page") => store.update(change, source);
  // The fields by name, so reads stay as they were.
  const {
    messages,
    contextStart,
    attachments,
    workingDir,
    promptDir: fixedPromptDir,
    persona,
    personaText,
    projectInstructions,
    usage,
    failed,
    endedBy,
    plan,
    planProposal,
    planProposalNote,
    planContext,
    planSummary,
    planId,
    planAnchor,
    pastPlans,
    todos,
    threads,
    autoApprove,
    planMovedIn,
    queue,
    queuePaused,
  } = session;
  // Per-model options from Settings → Models, plus the server's defaults for
  // models nobody changed.
  const [modelSettings, setModelSettings] = useState<{
    defaults: ModelSettings;
    models: Record<string, ModelSettings>;
  } | null>(null);
  // The Experimental switches (Settings → Models). Read again each time the
  // chat shows, and added to each message's settings when it is sent.
  const [experiments, setExperiments] = useState<Experiments | null>(null);
  // Attachments are extra files and folders this chat's disk tools may read,
  // besides the working directory; New chat clears them. The working directory
  // is where relative paths and commands start; it is chosen in Session
  // settings, not one of the attachments, and New chat clears it.
  const attachedPaths = (as: Attachment[]) => as.map((a) => a.path);
  // The working directory the system prompt names. Fixed by the session's
  // first message: after that a change goes in a chat update, so the system
  // prompt stays the same. Until then (undefined) it follows workingDir.
  const promptDir = fixedPromptDir === undefined ? workingDir : fixedPromptDir;
  // What to offer the model given those attachments and Settings → Tools.
  const [toolContext, setToolContext] = useState<ToolContext>({
    definitions: [],
    systemPrompt: null,
    offered: [],
    update: "",
    checkCommands: {},
  });
  // Error banners: global ones show in every session, the others only in the
  // session they belong to (see frontend/state/chatErrors.ts). The owner of a message is
  // kept in the same state as the message, so the banner follows the open session.
  const [errors, setErrors] = useState<ChatErrors>(emptyChatErrors);
  // A plain message is dismissible; a failed load goes through showLoadFailure,
  // which decides its kind (frontend/state/loadFailure.ts).
  const showGlobalError = (message: string | null) =>
    setErrors((s) => setGlobal(s, message === null ? null : { message, kind: "dismissible" }));
  const showLoadFailure = (load: LoadName, e: unknown) => setErrors((s) => setGlobal(s, loadFailure(load, e)));
  // Always pass the id of the session the action started in, so a failure that
  // comes late lands in its own session.
  const showSessionError = (id: string, message: string | null) =>
    setErrors((s) => setSessionError(s, id, message === null ? null : { message, kind: "dismissible" }));
  // The field problems of the open chat's last refusal (a create, a run or a
  // message the server refused for its connection or model), drawn as a mark on
  // the picker for each field (frontend/lib/fieldMarks.ts). The plain message still
  // shows as the error above.
  const [fieldMarks, setFieldMarks] = useState<FieldMarks>(noFieldMarks);
  // The plan's context (requirements, notes the model wrote alongside it) is
  // cleared when the plan is cancelled, moved into pastPlans when a plan is
  // archived, and kept when a plan is cloned; the plan's one-sentence summary
  // (create_plan's top-level summary) goes where it goes. The plan's id is set
  // when it moved into this thread (see Session.planId); Chat only keeps it, so
  // a save doesn't lose it, and the agent archives it with the plan. A plan
  // shows after the turn whose create_plan call wrote it (planAnchor), so it
  // stays in place in the history; a finished plan stays there when a new one
  // is written, and the new one shows after its own turn.
  // A finished plan never runs again; Clone starts a new one with its steps,
  // all pending, at the end of the chat. Not while another plan is unfinished,
  // which the clone would replace (see canClone).
  const clonePlan = (steps: PlanStep[], context?: string | null, summary?: string | null) => {
    updateSession((s) => ({
      pastPlans: s.plan
        ? [...s.pastPlans, { steps: s.plan, anchor: s.planAnchor, context: s.planContext, summary: s.planSummary, ...(s.planId ? { planId: s.planId } : {}) }]
        : s.pastPlans,
      planId: null,
      planAnchor: `at:${s.messages.length}`,
      plan: steps.map((st) => ({
        id: newId(),
        text: st.text,
        ...(st.summary ? { summary: st.summary } : {}),
        status: "pending" as const,
      })),
      planContext: context ?? null,
      planSummary: summary ?? null,
    }));
    toBottom();
  };
  // A change the model suggested to a plan that's under way; see makeReply in shared/harness/runnerReply.ts.
  const answerProposal = (accept: boolean) => {
    // Matched again by text: the user may have changed the plan since. A step
    // kept from an older plan, with no summary, takes the proposal's. The plan's
    // own summary stays: a proposal changes steps, not what the plan is for.
    const old = store.get().plan ?? [];
    const keep = (p: PlanStep) => {
      const o = old.find((x) => x.text === p.text);
      return o ? (o.summary || !p.summary ? o : { ...o, summary: p.summary }) : p;
    };
    updateSession({ planProposal: null, planProposalNote: null, ...(accept && planProposal ? { plan: planProposal.map(keep) } : {}) });
  };
  // Plans and chat replies run on the server, not here (see frontend/state/runClient.ts):
  // every session has one owner. `runnerView` is what this open session's run
  // last reported (null when it has none). A run is a plan's, or one reply's
  // (`turnRunning`: a message was sent and the server is streaming the answer).
  // It is running until the run ends.
  const [runnerView, setRunnerView] = useState<RunnerView | null>(null);
  // The port of another server that holds the floor of this session, or null
  // (no one, or this server). Read with the session, then kept by the run's view.
  const [heldPort, setHeldPort] = useState<number | null>(null);
  const runActive = !!runnerView && runnerView.status !== "stopped";
  const turnRunning = runActive && runnerView?.kind === "turn";
  const planRunning = runActive && !turnRunning;
  // Bumped each time a run ends, so the usage button loads its numbers again.
  const [usageKey, setUsageKey] = useState(0);
  const wasRunActive = useRef(false);
  useEffect(() => {
    if (wasRunActive.current && !runActive) setUsageKey((k) => k + 1);
    wasRunActive.current = runActive;
  }, [runActive]);
  // While a plan runs, the message box either asks a side question (the
  // default: answered beside the plan, which never sees it) or tells the plan
  // (a note the next step sees). `asideRunning`: one is being answered.
  const [tellPlan, setTellPlan] = useState(false);
  const asideRunning = planRunning && !!runnerView?.aside;
  // What the run of the open session is waiting on the user for, if
  // anything: a path the model asked for that isn't attached, or a change to
  // approve. It shows here, and the answer is a command to the server.
  const runnerAsk = runnerView?.ask ?? null;
  // Whether the open session has a run that hasn't ended, read from the
  // client, so a guard in a handler sees a run that started a moment ago.
  const runnerActive = (id: string) => {
    const v = getView(id);
    return !!v && v.status !== "stopped";
  };
  // When the current task started, for the counter beside the waiting dots
  // (and on the plan card while a plan runs): the run's own start while one
  // runs, so a plan's steps and checks count as one task.
  const [busySince, setBusySince] = useState<number | null>(null);
  // Pieces streamed in the current round and when the first one came, for
  // the live tokens per second beside the counter. llama.cpp streams about
  // one token per piece. A ref, since it changes on every piece.
  const streamRate = useRef<StreamRate>({ pieces: 0, first: 0 });
  // contextStart is where what the model sees begins: only compaction moves
  // it (earlier messages stay on screen but aren't sent any more).
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  // Kept in this browser, so it is known before the first draw (see showSteps.ts).
  const showSteps = useShowSteps();
  // Expanded on a wide screen the first time; on a phone it starts folded, so
  // the chat is what you see (the model was most likely chosen already). What
  // you choose after that is kept (see setToolbarOpen). Read from the window
  // here, not from useMediaQuery, which answers "no" on the first render.
  const theme = useTheme();
  const [toolbarOpen, setToolbarOpenState] = useState(() =>
    loadFlag(TOOLBAR_KEY, !window.matchMedia(theme.breakpoints.down("sm").replace(/^@media\s*/, "")).matches),
  );
  const narrow = useMediaQuery((t) => t.breakpoints.down("sm"));
  // The sessions panel is a drawer below this width: beside the panel (and its
  // drag handle) the chat gets too narrow for its toolbar and message box.
  const drawerMode = useMediaQuery((t) => t.breakpoints.down("md"));
  const setToolbarOpen = (open: boolean) => {
    setToolbarOpenState(open);
    saveFlag(TOOLBAR_KEY, open);
  };
  const scrollRef = useRef<HTMLDivElement>(null);
  // Whether the chat follows new output: while you're at the bottom. Scrolling
  // up stops it, so you can read back while a reply streams (it used to pull
  // you down on every token); scrolling back down or the arrow starts it
  // again. Sending pins the message under the toolbar instead (see pinRef). Only a ref: it is read by the scroll effect, which runs
  // per token, and nothing on screen depends on it.
  const followingRef = useRef(true);
  const setFollowing = (on: boolean) => {
    followingRef.current = on;
  };
  // Whether there is more below what is in view, which is all the arrow means.
  // It is read from the box itself, never from what the chat was doing (see
  // measure), so it shows as soon as there is something below, not only after
  // scrolling up from the bottom, and it can't go stale.
  const [moreBelow, setMoreBelow] = useState(false);
  const lastScrollTop = useRef(0);
  const fromBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
  // Called on every scroll and every change in the size of the box or what is
  // in it, which is every way the answer can change.
  const measure = () => {
    const el = scrollRef.current;
    if (el) setMoreBelow(fromBottom(el) > 80);
  };
  // A message just sent (or Resent) is pinned: scrolled to just below the
  // toolbar, with the reply flowing in below it while the view stays put.
  // `key` says which of the user's messages it is, in a way the server's copy
  // of the session doesn't change (pinTarget.ts); its index is found again in
  // the messages shown now, and its bubble by that index (data-turn-start).
  // `scrolled` once it has been moved there; `held` while the pin lasts.
  // Following is off while it is held. A scroll by the user or the arrow ends
  // it, and the usual following takes over. Plan messages and queued ones never pin.
  const pinRef = useRef<{ key: PinKey; scrolled: boolean; held: boolean } | null>(null);
  // The messages shown now, for the observers set up once, which would
  // otherwise see the list of their first render.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // The room drawn after the messages so the pinned message can reach the top
  // in a chat whose end is near: measured, so in px. It only shrinks as the
  // reply grows (nothing on screen moves), and starts again at the next send or
  // another session. spacerRef is the last height worked out (null: none yet).
  const [spacer, setSpacer] = useState(0);
  const spacerRef = useRef<number | null>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const pinSent = (key: PinKey) => {
    // The choice is read at each send, so changing it mid-chat applies from
    // the next send. "Keep newest text in view" pins nothing: it follows the
    // bottom (smoothly) as the reply grows.
    if (!pinsOnSend(readScrollMode())) {
      if (pinRef.current || spacerRef.current !== null) unpin();
      toBottom();
      return;
    }
    setFollowing(false);
    stopGlide();
    pinRef.current = { key, scrolled: false, held: true };
    spacerRef.current = null;
    setSpacer(0);
    startTrace();
  };
  // The scroll recorder (scrollRecorder.ts): from each pinned send, for a few
  // seconds, every frame and every change in the message list, sent to the
  // server log as scroll.trace. Numbers and labels only. A new send or another
  // session ends the one before (it is sent with what it has).
  const recorder = useRef<Recorder | null>(null);
  const traceMark = (name: string) => recorder.current?.mark(name);
  traceHook.current = traceMark;
  // Each time a new message list is drawn: how many messages the page has and
  // how many turns are on the page (drawn:<messages>:<turns>), so a recording
  // shows the moment a message leaves the page and what list caused it.
  useLayoutEffect(() => {
    if (!recorder.current) return;
    const drawn = stackRef.current?.querySelectorAll("[data-turn-start]").length ?? 0;
    traceMark(`drawn:${messages.length}:${drawn}`);
  }, [messages]);
  const startTrace = () => {
    recorder.current?.stop();
    recorder.current = null;
    if (!SCROLL_TRACE_ON) return;
    const session = sessionId;
    recorder.current = startRecorder(
      () => {
        const p = pinPlace();
        return {
          box: scrollRef.current,
          stack: stackRef.current,
          msg: p?.msg ?? null,
          topRoom: p?.topRoom ?? 0,
          msgTop: p?.msgTop ?? null,
          spacer: spacerRef.current,
          held: !!pinRef.current?.held,
          scrolled: !!pinRef.current?.scrolled,
          gliding: !!glide.current,
          following: followingRef.current,
        };
      },
      (trace, summary) => sendScrollTrace({ session, summary, ...trace }),
    );
  };
  const unpin = () => {
    traceMark("unpin");
    stopGlide();
    pinRef.current = null;
    spacerRef.current = null;
    setSpacer(0);
  };
  // Where the pinned message and the end of the messages are, from the top of
  // the scroll content (the spacer not included), and the box's rooms.
  const pinPlace = () => {
    const box = scrollRef.current;
    const stack = stackRef.current;
    const pin = pinRef.current;
    if (!box || !stack || !pin) return null;
    // Not drawn yet: nothing now, and the next render tries again (see pinToTop).
    const start = findPinned(messagesRef.current, pin.key);
    if (start === null) return null;
    const msg = box.querySelector<HTMLElement>(`[data-turn-start="${start}"]`);
    if (!msg) return null;
    const style = getComputedStyle(box);
    const boxTop = box.getBoundingClientRect().top;
    const msgView = msg.getBoundingClientRect().top;
    return {
      box,
      msg,
      boxTop,
      msgView,
      topRoom: parseFloat(style.paddingTop) || 0,
      endRoom: parseFloat(style.paddingBottom) || 0,
      msgTop: msgView - boxTop + box.scrollTop,
      contentBottom: stack.getBoundingClientRect().bottom - boxTop + box.scrollTop,
    };
  };
  // Sets the spacer's height on the element at once, as well as in state. A
  // resize observer runs after layout and before the screen is drawn, so a
  // spacer written here is in place before that frame shows; through state
  // alone it would only be drawn on the next render, a frame later. Path 9.
  const spacerEl = useRef<HTMLDivElement>(null);
  const applySpacer = (h: number) => {
    spacerRef.current = h;
    if (spacerEl.current) spacerEl.current.style.height = `${h}px`;
    setSpacer(h);
  };
  const fitSpacer = (p: NonNullable<ReturnType<typeof pinPlace>>) => {
    applySpacer(pinSpacer(p.box.clientHeight, p.topRoom, p.endRoom, p.msgTop, p.contentBottom, spacerRef.current));
  };
  // The spacer worked out afresh (it may grow), as holdPin does: while the
  // glide runs, so a box that grew (the keyboard closing) still has the room
  // to reach the stop. Paths 7 and 8 below.
  // It is only used while a glide starts or runs, so it always includes the
  // glide's headroom: room for the chat area growing a frame or two later when
  // the message box empties on a send. Without it the browser clamps scrollTop
  // and pushes the chat away from the stop (125px on a phone). It must last
  // the whole glide: a resize check about 100 ms in used to work the spacer
  // out without the headroom just before the box grew. See GLIDE_HEADROOM_REM.
  const freshSpacer = (p: NonNullable<ReturnType<typeof pinPlace>>) => {
    const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    applySpacer(
      withGlideHeadroom(pinSpacer(p.box.clientHeight, p.topRoom, p.endRoom, p.msgTop, p.contentBottom, null), rootPx),
    );
  };
  // Every path that ends a pin or keeps it from taking hold (read from the
  // code, not measured). [user] = real user input; [layout] = layout or
  // timing, with no input from the user; [rule] = a deliberate release.
  // Ends the pin:
  // 1. Real input on the scroll box (releasePin, below): a wheel, a finger
  //    dragging, a scroll key, a press on the scrollbar. [user] The rule is
  //    endsPin in pinRelease.ts. onScroll no longer ends it: it used to, on
  //    any scrollTop change of more than 1 that the chat didn't write, which
  //    also caught these, with no input from the user [layout]:
  //    a. the browser clamping scrollTop when the spacer shrinks (fitSpacer
  //       from the resize observer) while the box is at its end;
  //    b. the box growing when the phone keyboard closes (or the toolbar,
  //       usage warning or message box changing height), clamping the same way;
  //    c. a scroll event that fires after pinToTop wrote A and lastScrollTop
  //       = A, but after a later layout moved the box to B: moved = B - A;
  //    d. a steps line or re-rendered markdown above the pinned message
  //       changing height while the browser's scroll anchoring adjusts
  //       scrollTop to keep the view steady.
  //    Once held is false, onScroll and the resize observer below turn
  //    following on as soon as the box is within 80 of its end, which is
  //    the reported "pin mode still follows the bottom".
  // 2. toBottom(), which unpins:
  //    a. the jump arrow. [user]
  //    b. the effect on [messages, shownPending] when a question or approval
  //       shows at the bottom (not in the plan card). [rule]
  //    c. a send that was refused, through settle() in send and in retry
  //       (Resend), if the pin is still the one it made. [rule]
  //    d. a message queued while a reply streams (queueReply). [user]
  //    e. a side question or a note to a running plan, and Clone of a plan. [user]
  // 3. pinSent with the "Keep newest text in view" choice: unpins and
  //    follows instead. [rule]
  // 4. A new send or Resend replaces the pin with a new one. [user]
  // 5. Switching session (the effect on [sessionId]). [user]
  // Skips the pin (it never reaches the top, or is moved off it):
  // 6. pinPlace used to find the message by the index it had at send time,
  //    which the server's copy of the session can move to another bubble or
  //    none. It now finds the index again from the pin's key in the messages
  //    shown now (pinTarget.ts); while the bubble isn't drawn, pinToTop does
  //    nothing and is tried again after every render. [layout]
  // 7. pinToTop moves the message only once (pin.scrolled). pin.scrolled used
  //    to be set only if the glide reached the stop, and holdPinInPlace runs
  //    only once it is set, so a glide that ended short (keyboard closing,
  //    spacer not drawn yet) stayed short with nothing retrying. Now the
  //    glide's end always sets pin.scrolled and calls holdPinInPlace, which
  //    puts the message at the top and keeps it there after a change above
  //    the message or in the box's height. [layout, fixed]
  // 8. The spacer used to only shrink while pinned: sized at send for the
  //    short box (keyboard open), so the box that grew when the keyboard
  //    closed lacked the room to reach the top, and the browser clamped (path
  //    1b). While held it is now worked out afresh: at glide start and on each
  //    resize while the glide runs (freshSpacer), and once at the top on each
  //    resize (holdPin). After release it only shrinks. [layout, fixed]
  // 9. Even sized afresh, the spacer went through state, so it was drawn a
  //    frame after the box grew (the keyboard closing). In that frame the
  //    browser clamped scrollTop and the message dropped ~200px, then the
  //    glide jumped it back up (seen in a scroll.trace: chat area 434 to 745px
  //    at 108 ms). Now the spacer is set on its element at once
  //    (applySpacer) and the glide's position restored, in the resize
  //    observer, before the frame is drawn. [layout, fixed]
  // Moves the pinned message to the top room, once. The stop is worked out
  // once in content coordinates (the message's offset in the content minus
  // the top room, as holdPin uses), so the keyboard closing doesn't move it.
  // The box jumps to a fixed GLIDE_START_REM short of the stop, or stays where
  // it is if closer (glideStart in pinGlide.ts), the same on phone and
  // desktop; then one animation-frame loop glides up to the stop. Each frame
  // re-reads only the message's offset in the content: if content above it
  // changed height, stop and start move by that amount (glideShift). No
  // per-frame reading of screen positions for the target. The
  // glide's scrolls are the chat's own and never end the pin (onScroll ignores
  // scrolls while a pin holds); real input ends the pin (releasePin), which
  // also stops the glide, and so do a new send, unpin and switching session.
  // With reduced motion it jumps straight to the top, as before. If the spacer
  // isn't drawn tall enough yet the box can't scroll that far; it is tried
  // again when the spacer has its height (the layout effect below), and from
  // wherever the box is then.
  // `want` is where the glide means the box to be: what it last asked for, not
  // what the box ended up at. The browser can cut the box short (content
  // below shrinking, the box growing), and a scroll event then records the
  // cut-short value; the resize check puts the box back to `want` (path 9).
  const glide = useRef<{
    frame: number;
    pin: NonNullable<typeof pinRef.current>;
    want: number;
    smooth: boolean;
    // Where the box was at the last frame while the browser animates the
    // slide, so a clamp that pushes it away from the stop can be undone.
    pos: number;
  } | null>(null);
  const stopGlide = () => {
    const g = glide.current;
    if (g) {
      cancelAnimationFrame(g.frame);
      // Cancel the browser's own scroll by scrolling to where the box is now.
      const box = scrollRef.current;
      if (g.smooth && box) box.scrollTo({ top: box.scrollTop, behavior: "instant" });
    }
    glide.current = null;
  };
  const pinToTop = () => {
    const pin = pinRef.current;
    if (!pin?.held || pin.scrolled) return;
    if (glide.current?.pin === pin) return;
    stopGlide();
    const p = pinPlace();
    if (!p) return;
    freshSpacer(p);
    // The stop, in content coordinates (as holdPin uses): the message's offset
    // in the content minus the top room. It doesn't move when the box's place
    // on screen does (the keyboard opening or closing).
    let stop = p.msgTop - p.topRoom;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      p.box.scrollTop = stop;
      // A scroll the chat makes itself never counts as the user's (see onScroll).
      lastScrollTop.current = p.box.scrollTop;
      if (Math.abs(p.box.scrollTop - stop) <= 1) pin.scrolled = true;
      traceMark("jump");
      measure();
      return;
    }
    // A fixed GLIDE_START_REM short of the stop, the same on phone and desktop.
    const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    let start = glideStart(p.box.scrollTop, stop, GLIDE_START_REM * rootPx);
    let msgTop = p.msgTop;
    // The browser animates the slide when it can; the frame loop then only
    // reads. Without smooth scrolling the loop below writes each frame.
    // !!! The browser's own smooth scroll is SWITCHED OFF on purpose: see the
    // big note at USE_BROWSER_SMOOTH_SCROLL in pinGlide.ts before changing this.
    // Everything below that branches on `smooth` (the scrollTo request, the
    // stall check, the push-back, the restore for g.smooth) is dormant while the
    // switch is false; the per-frame glide runs.
    let smooth = USE_BROWSER_SMOOTH_SCROLL && "scrollBehavior" in document.documentElement.style;
    if (smooth) p.box.scrollTo({ top: start, behavior: "instant" });
    else p.box.scrollTop = start;
    lastScrollTop.current = p.box.scrollTop;
    traceMark("glide-start");
    measure();
    let began = performance.now();
    let requestedStop = stop;
    let lastPos = p.box.scrollTop;
    let still = 0;
    if (smooth) p.box.scrollTo({ top: stop, behavior: "smooth" });
    const step = (now: number) => {
      const g = glide.current;
      if (!g || g.pin !== pin) return;
      // Ended (real input), replaced by a new send, or unpinned: stop here.
      if (pinRef.current !== pin || !pin.held) {
        glide.current = null;
        return;
      }
      const q = pinPlace();
      if (!q) {
        // The bubble isn't drawn this frame: try again on the next one.
        g.frame = requestAnimationFrame(step);
        return;
      }
      // Only content above the message changing height moves the stop; then
      // start and stop move together (glideShift), so the distance stays.
      if (Math.abs(q.msgTop - msgTop) > 1) {
        const moved = stop + (q.msgTop - msgTop);
        traceMark(`glide-shift:${Math.round(q.msgTop - msgTop)}`);
        start = glideShift(start, stop, moved);
        stop = moved;
        msgTop = q.msgTop;
      }
      let elapsed = now - began;
      if (smooth) {
        let pos = q.box.scrollTop;
        // Pushed away from the stop since the last frame: a clamp, as the box
        // grows when the message box empties on a send (125px on the phone).
        // Put it back now and take over with the per-frame glide from there,
        // so the slide doesn't start that much further from the stop.
        const pushed = Math.abs(stop - pos) > Math.abs(stop - lastPos) + 1;
        if (pushed) {
          traceMark(`pushed:${Math.round(lastPos - pos)}`);
          q.box.scrollTo({ top: lastPos, behavior: "instant" });
          pos = q.box.scrollTop;
        }
        lastScrollTop.current = pos;
        g.pos = pos;
        still = pushed ? 4 : Math.abs(pos - lastPos) < 0.01 ? still + 1 : 0;
        lastPos = pos;
        if (still >= 4 && !slideArrived(pos, stop)) {
          // The box has stood still for four frames short of the stop: the
          // browser ignored the smooth scroll (seen on Chrome for iPhone), or
          // started it and a layout change cancelled it (the box growing
          // clamps scrollTop). Cancel its request and glide by writing each
          // frame, from where the box is, instead of ending with one jump.
          traceMark("slide-fallback");
          smooth = false;
          g.smooth = false;
          q.box.scrollTo({ top: pos, behavior: "instant" });
          start = pos;
          began = now;
          elapsed = 0;
        }
      }
      if (smooth) {
        const pos = q.box.scrollTop;
        g.want = stop;
        // The stop moved: ask the browser again, from where it is.
        if (stopMoved(requestedStop, stop)) {
          requestedStop = stop;
          q.box.scrollTo({ top: stop, behavior: "smooth" });
        }
        // Arrived (or far too long): end as the per-frame glide does, and let
        // holdPinInPlace finish the job. A stall short of the stop was handed
        // to the per-frame glide above.
        if (slideArrived(pos, stop) || elapsed > 3000) {
          glide.current = null;
          traceMark(`glide-end:${Math.round(pos - stop)}`);
          pin.scrolled = true;
          holdPinInPlace();
          return;
        }
        g.frame = requestAnimationFrame(step);
        return;
      }
      g.want = glideScrollTop(start, stop, elapsed);
      q.box.scrollTop = g.want;
      lastScrollTop.current = q.box.scrollTop;
      if (glideDone(q.box.scrollTop, stop, elapsed)) {
        glide.current = null;
        traceMark(`glide-end:${Math.round(q.box.scrollTop - stop)}`);
        // Done, whether or not it reached the stop: from here holdPinInPlace
        // keeps the message at the top, and puts it there if the glide ended
        // short (the spacer not drawn tall enough yet, the keyboard closing).
        pin.scrolled = true;
        holdPinInPlace();
        return;
      }
      g.frame = requestAnimationFrame(step);
    };
    glide.current = { frame: requestAnimationFrame(step), pin, want: smooth ? stop : start, smooth, pos: p.box.scrollTop };
  };
  // Once the message is at the top and until the user's first real input, a
  // change in layout (the box growing when the keyboard closes, content above
  // the message changing height, the reply growing) puts it back there: the
  // spacer is worked out afresh (so a taller box still has room) and scrollTop
  // is written, instead of the box drifting or following the bottom. Paths 7
  // and 8 above. If the new spacer isn't drawn yet the browser clamps; the
  // layout effect on [spacer] runs this again once it is.
  const holdPinInPlace = () => {
    const pin = pinRef.current;
    if (!pin?.held || !pin.scrolled) return;
    const p = pinPlace();
    if (!p) return;
    const h = holdPin(p.box.clientHeight, p.topRoom, p.endRoom, p.msgTop, p.contentBottom, p.box.scrollTop);
    // At once, so the scrollTop written below isn't clamped by an old spacer.
    applySpacer(h.spacer);
    if (h.scrollTop !== null) {
      // How far the hold moves the box: the size of a correction (a snap back).
      const d = Math.round(h.scrollTop - p.box.scrollTop);
      if (d !== 0) traceMark(`hold:${d}`);
      p.box.scrollTop = h.scrollTop;
      // A scroll the chat makes itself never counts as the user's (see onScroll).
      lastScrollTop.current = p.box.scrollTop;
    }
    measure();
  };
  useLayoutEffect(() => {
    pinToTop();
    holdPinInPlace();
  }, [spacer]);
  // A pin whose message isn't drawn yet (or couldn't be reached) is tried
  // again after every render, not only when the messages change. Cheap: it
  // returns at once when nothing is waiting.
  useLayoutEffect(() => {
    if (pinRef.current?.held && !pinRef.current.scrolled) pinToTop();
  });
  // Only a scroll up stops following. Output landing and the trackpad's bounce
  // at the end change the distance from the bottom too, and judging by that
  // alone flipped following off and on while you scrolled down.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    measure();
    const moved = el.scrollTop - lastScrollTop.current;
    lastScrollTop.current = el.scrollTop;
    // While a pin holds, a scroll alone changes nothing: a phone moves the box
    // on its own (keyboard, spacer, clamping), and following stays off. Only
    // real input ends the pin (releasePin), and from then on following works
    // as usual.
    if (pinRef.current?.held) return;
    const up = moved < -1;
    if (up && fromBottom(el) > 80) {
      if (followingRef.current) setFollowing(false);
    } else if (fromBottom(el) < 80 && !followingRef.current) setFollowing(true);
  };
  // Why following the bottom is jumpy today (found by reading the code, not
  // measured; the smooth-follow work removes each one):
  // 1. Every jump is instant (scrollTop = scrollHeight) and as big as what
  //    just arrived. Text lands in bursts (a line wrapping, a code block, a
  //    steps line), so the view moves in uneven steps instead of gliding.
  // 2. The scroll runs in the effect on [messages, shownPending], which runs
  //    after the browser may already have painted the new content, so a frame
  //    shows the text below the view and the next frame jumps down to it.
  // 3. The height can change after the scroll with nothing to follow it: a
  //    message re-rendering (markdown, code, a steps line appearing when a
  //    round ends) grows the content, but the observer that keeps the end only
  //    watches the box, not the content, so the view stays short until the
  //    next token and then jumps by both amounts at once.
  // 4. The scroll is a one-off write, not a loop: nothing re-reads the target
  //    while it moves, so any growth in the same frame is missed (see 3).
  // 5. measure() sets state on every scroll and every resize, so the whole chat
  //    renders again during streaming, which adds work to the same frames.
  // 6. While a message is pinned, the spacer's height is set from the resize
  //    observer on each change of the reply, another render per change.
  // Moves only the chat box (scrollIntoView moved the page too), and only when
  // it isn't at the bottom yet: reasoning tokens update the messages dozens of
  // times a second with nothing new on screen, and each scroll was a jitter.
  // Now one animation-frame loop eases toward the bottom (see smoothScroll.ts).
  // At most one loop runs; the target is read again each frame, so growing
  // content is followed. The loop ends on arrival, when following is switched
  // off, or when the box is not where the loop left it (the user moved it).
  // Each write sets lastScrollTop first, so onScroll sees our own scroll as no
  // movement. With reduced motion the jump is instant, as before.
  const followFrame = useRef(0);
  const followSet = useRef<number | null>(null);
  const followTime = useRef(0);
  const stickToBottom = () => {
    const el = scrollRef.current;
    if (!el || fromBottom(el) <= 1 || followFrame.current) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      el.scrollTop = el.scrollHeight;
      lastScrollTop.current = el.scrollTop;
      return;
    }
    followSet.current = el.scrollTop;
    followTime.current = performance.now();
    const step = (now: number) => {
      followFrame.current = 0;
      const box = scrollRef.current;
      if (!box || !followingRef.current) return;
      // Moved by someone else since our last write: the user's, so stop.
      if (followSet.current !== null && !isOwnScroll(box.scrollTop, followSet.current)) return;
      const target = box.scrollHeight - box.clientHeight;
      const next = nextScrollTop(box.scrollTop, target, now - followTime.current);
      followTime.current = now;
      box.scrollTop = next;
      followSet.current = box.scrollTop;
      lastScrollTop.current = box.scrollTop;
      if (!hasArrived(box.scrollTop, box.scrollHeight - box.clientHeight)) {
        followFrame.current = requestAnimationFrame(step);
      }
    };
    followFrame.current = requestAnimationFrame(step);
  };
  // Ends a pin too, and drops its spacer, so the bottom is the end of the messages.
  const toBottom = () => {
    traceMark("toBottom");
    if (pinRef.current) unpin();
    setFollowing(true);
    stickToBottom();
  };
  // The content's size changing (a step folded, a message arriving) moves what
  // is below the view without any scroll event, so it is measured the same way
  // a scroll is. A chat that now fits follows new output again.
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scrollRef.current;
    const content = contentRef.current;
    if (!box || !content) return;
    const recheck = () => {
      measure();
      // The reply growing (or the box's size changing) shrinks the spacer by
      // as much, so nothing moves. A held pin keeps following off, and once
      // at the top it is kept there (holdPinInPlace).
      // While its glide runs, the spacer is worked out afresh (it may grow), so
      // the keyboard closing mid-glide leaves room to reach the stop.
      // Path 9: the box growing (the keyboard closing) or content below the
      // message shrinking lets the browser clamp scrollTop at layout, before
      // this runs, because the old spacer is too short. During a glide the
      // spacer is set at once and the box put back to where the glide wants
      // it (glide.want; lastScrollTop may already hold the clamped value from
      // a scroll event), all before the frame is drawn, so the message
      // doesn't drop and jump back.
      const pin = pinRef.current;
      if (pin?.held && pin.scrolled) holdPinInPlace();
      else if (pin) {
        const p = pinPlace();
        const g = glide.current;
        if (p && pin.held && g?.pin === pin) {
          freshSpacer(p);
          // The browser's own animation is left alone; the frame loop asks it
          // again if the stop moved. But a clamp that pushes the box away from
          // the stop (the box growing as the message box empties) is undone at
          // once, before the frame is drawn, as for the per-frame glide: it
          // used to stay, a 125px drop on the phone, until the loop noticed.
          const pushedAway = g.smooth && Math.abs(g.want - box.scrollTop) > Math.abs(g.want - g.pos) + 1;
          if (pushedAway) {
            traceMark(`restore:${Math.round(g.pos - box.scrollTop)}`);
            box.scrollTo({ top: g.pos, behavior: "instant" });
            lastScrollTop.current = box.scrollTop;
          } else if (!g.smooth && Math.abs(box.scrollTop - g.want) > 1) {
            traceMark(`restore:${Math.round(g.want - box.scrollTop)}`);
            box.scrollTop = g.want;
            lastScrollTop.current = box.scrollTop;
          }
        } else if (p) fitSpacer(p);
      }
      if (!followingRef.current && !pinRef.current?.held && fromBottom(box) < 80) setFollowing(true);
    };
    const observer = new ResizeObserver(recheck);
    observer.observe(content);
    observer.observe(box);
    // The box itself getting shorter (the phone keyboard opening) would leave
    // the last messages below the view: a chat that is following stays at the end.
    const keepEnd = new ResizeObserver(() => {
      if (followingRef.current) stickToBottom();
    });
    keepEnd.observe(box);
    // Content growing after the loop arrived (a message re-rendering) is
    // followed too, instead of waiting for the next token.
    keepEnd.observe(content);
    return () => {
      observer.disconnect();
      keepEnd.disconnect();
      cancelAnimationFrame(followFrame.current);
      followFrame.current = 0;
      stopGlide();
      recorder.current?.stop();
      recorder.current = null;
    };
  }, []);
  // Ends a held pin when the user really scrolls (pinRelease.ts says which
  // input does). The pin's spacer stays; following works as usual from here
  // (onScroll and the resize observer above).
  const releasePin = (input: PinInput) => {
    const pin = pinRef.current;
    if (pin?.held && endsPin(input)) {
      traceMark(`release:${input.kind}`);
      pin.held = false;
      // A glide still bringing the message up stops where it is.
      stopGlide();
    }
  };
  useEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => releasePin({ kind: "wheel", deltaY: e.deltaY });
    const onTouchStart = () => releasePin({ kind: "touchstart" });
    const onTouchMove = () => releasePin({ kind: "touchmove" });
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const editable = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      releasePin({ kind: "key", key: e.key, editable });
    };
    // A press on the box itself (not a message) at its right edge is on the
    // scrollbar: past clientWidth for a classic one, or within the last rem
    // for an overlay one, which takes no width.
    const onPointer = (e: PointerEvent) => {
      if (e.target !== box) return;
      const x = e.clientX - box.getBoundingClientRect().left;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const edge = box.clientLeft + box.clientWidth;
      if (x >= edge || x >= box.offsetWidth - rem) releasePin({ kind: "scrollbar" });
    };
    box.addEventListener("wheel", onWheel, { passive: true });
    box.addEventListener("touchstart", onTouchStart, { passive: true });
    box.addEventListener("touchmove", onTouchMove, { passive: true });
    box.addEventListener("keydown", onKey);
    box.addEventListener("pointerdown", onPointer);
    return () => {
      box.removeEventListener("wheel", onWheel);
      box.removeEventListener("touchstart", onTouchStart);
      box.removeEventListener("touchmove", onTouchMove);
      box.removeEventListener("keydown", onKey);
      box.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  // The saved chat this is, and the list for the chats panel. Nothing is
  // saved until the open session has loaded, so an empty screen can't
  // overwrite it.
  const [sessionId, setSessionId] = useState(loadSessionId);
  // The page's API requests name the open chat, so the server's audit log can
  // say which chat a check of its folder was for. Only a label.
  useEffect(() => {
    setOpenSession(sessionId);
    return () => setOpenSession(undefined);
  }, [sessionId]);
  // A pin and its spacer belong to the chat they were made in.
  useEffect(() => {
    if (pinRef.current || spacerRef.current !== null) unpin();
  }, [sessionId]);
  // First load: the address takes the open chat's id, replacing the current
  // entry so it isn't an extra step back. A Settings or pairing address stays.
  useEffect(() => {
    if (location.hash === "" || location.hash === "#" || location.hash.startsWith("#/session/")) {
      setSessionAddress(sessionId, "replace");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The banner under the chat: the open session's own message, else a global one.
  const error = visibleEntry(errors, sessionId);
  // What is in the message box (text and images), kept outside React state so
  // typing doesn't redraw the chat: only the box and the Edit buttons on
  // screen read it (see messageBox.ts). The chat puts text in the box with
  // box.fill. Each chat's unsent text is kept in the browser per chat (see
  // drafts.ts), so a new chat's draft survives switching to another chat and
  // coming back, and a refresh brings it back too.
  const [box] = useState(() => createMessageBox(sessionId));
  // The position of the user message being edited: sending then replaces it and
  // everything after it. Null when the box is for a new message.
  const [editing, setEditing] = useState<number | null>(null);
  // The response the next message replies to (Reply under a response): kept per
  // chat, cleared when the message is sent or the card is closed.
  const [replyTarget, setReplyTarget] = useState<{ id: string; text: string; n: number } | null>(null);
  // The message index of the reply being verified right now (the Verify
  // button): while it is set, that reply's button shows a spinner and stays
  // disabled. One reply at a time; the server's answer clears it.
  const [verifying, setVerifying] = useState<number | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  // What the server lets this chat offer (see actions.ts). Empty until it has
  // answered, and again whenever a chat is opened or read anew.
  const [serverActions, setServerActions] = useState<readonly string[]>([]);
  // The folders of this chat the server found gone or unreadable. The page
  // only says them (see folderNotice); the server's answer sets and clears it.
  const [folderProblems, setFolderProblems] = useState<readonly FolderProblem[]>([]);
  // Whether the last loadSession read its session (false: it opened as a new chat).
  const loadedOk = useRef(false);
  const [sessionsOpen, setSessionsOpenState] = useState(() => loadFlag(SESSIONS_OPEN_KEY, true));
  const setSessionsOpen = (open: boolean) => {
    setSessionsOpenState(open);
    saveFlag(SESSIONS_OPEN_KEY, open);
  };
  // On phones the panel is a drawer that starts closed every time.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const workEntries = useWorkInProgress(workingDir);
  // Every chat's background jobs, for their section in the sessions panel.
  const jobList = useJobList();
  const stopJobFromList = useCallback(
    (j: JobListItem) => stopListedJob(j.sessionId, j.id).then(() => jobList.reload()),
    [jobList.reload],
  );
  // Stops one of this chat's jobs from the jobs tab on the box. The chat's job
  // list follows the server's jobs event; the panel's list is reloaded too.
  const stopChatJob = useCallback(
    (j: BackgroundJob) => stopListedJob(sessionId, j.id).then(() => jobList.reload()),
    [sessionId, jobList.reload],
  );
  // What was last saved or loaded, so opening a chat doesn't save it again
  // (which would move it to the top of the list).
  const savedKey = useRef("");

  // Whether the server holds this chat: true only once it said so (it read the
  // chat, created it, or saved it); see chatOnServer.ts. Otherwise the chat is
  // a draft, kept in this browser only and never saved: it becomes a chat
  // through the server's create step when its first message is sent. A save
  // the server answers "not on the server" (deleted while open) makes it a
  // draft again, and nothing recreates it.
  const held = useRef(false);
  // The environment a draft of this chat is created with: what the page shows.
  const createEnvironment = (s: Session, options: { connectorId?: string; model: string }) =>
    createEnvironmentOf(s, options);
  // Makes sure the server holds `s` before a command for it, then notes that it does.
  const holdChat = async (s: Session, options: { connectorId?: string; model: string }, inSync: boolean) => {
    const r = await holdForSend(s, { held: held.current, inSync, environment: createEnvironment(s, options) });
    if (openId.current === s.id) held.current = true;
    return r;
  };

  // `live`: the session is a run's, as it is now (see mirrorView). A step that
  // is running there really is, so it isn't reset to pending. `running`: that run has not ended, so the
  // "interrupted" mark it keeps while a request is in flight is not shown as
  // a failure (see shownFailure).
  const applySession = (s: Session, live = false, running = live, source = "server") => {
    // fromSession fills the gaps of shared or older sessions, and pins a plan
    // saved before plans had a place after the chat's last message, where it
    // showed, so later messages go below it. That is counted as saved, so
    // opening the chat doesn't save it (see savedKey).
    let state = fromSession(s, { live, running });
    // A copy from before the server added the message just sent would take
    // it off the page for a moment: the list on screen stays until a copy
    // holds it (keepSent.ts). Everything else in the copy is taken.
    if (keepOrTake(state.messages, sentRef.current, openId.current, Date.now()) === "keep") {
      traceHook.current?.(`msgs:kept:${state.messages.length}`);
      state = { ...state, messages: store.get().messages };
    } else if (sentRef.current) sentRef.current = null;
    // The copy's messages are new objects even when nothing in them changed;
    // keep the page's own for the ones that match, so their bubbles aren't
    // drawn again (reuseMessages.ts).
    state = { ...state, messages: reuseMessages(store.get().messages, state.messages) };
    s = withSessionDefaults(s);
    savedKey.current = stateKey({ ...s, planAnchor: state.planAnchor, pastPlans: state.pastPlans });
    updateSession(state, source);
    // The model and connection come from the server's copy of the chat, a
    // run's copy included: the server keeps them as stored, so a reload during
    // or just after a run shows the same ones. A chat saved without a
    // connection (older than this) has none yet and follows the last used one.
    const stored = choiceFromSession(s);
    setModel(stored.model);
    setConnectorId(stored.connectorId);
  };

  // Set below, once refreshModels exists; the latest one, for the listener.
  const refreshModelsAfterTurn = useRef<() => void>(() => {});

  // Shows the server's view of the open session's run: its live session goes
  // into the state the way a loaded one does (applySession), and the view
  // itself is kept for the status. A view without its session yet (the run
  // has just started) only sets the status. A run that has ended hands the
  // session back: Chat takes its final state (counted as saved, since the
  // server saved it, and its revision is the one the next save sends) and the
  // open session is Chat's again.
  const mirrorView = (v: RunnerView) => {
    setHeldPort(v.status !== "stopped" ? v.heldElsewhere?.port ?? null : null);
    if (v.actions) setServerActions(v.actions);
    if (v.session) applySession(v.session, true, v.status !== "stopped", `run-${v.status}`);
    // The run's error shows in its session, and clears only a run error, so
    // a message of Chat's own (a refusal, a server that can't be reached) isn't
    // wiped by every streamed piece.
    setErrors((s) => mirrorRun(s, v.sessionId, v.error));
    if (v.status !== "stopped") {
      setRunnerView(v);
      return;
    }
    setRunnerView(null);
    dismiss(v.sessionId);
    // After a reply the model list is read again (a model may have been loaded
    // or unloaded meanwhile), as the page did itself when it ran the reply.
    if (v.kind === "turn") refreshModelsAfterTurn.current();
  };
  // The id of the session on screen, for the listener below: a view of any
  // other session is not shown.
  const openId = useRef(sessionId);
  openId.current = sessionId;
  // Follows the open session's run for as long as the session is open.
  useEffect(() => {
    const unsubscribe = subscribe(sessionId, (v) => {
      if (openId.current === v.sessionId) mirrorView(v);
    });
    return unsubscribe;
  }, [sessionId]);

  // A session that was never saved (or was deleted) opens as a new chat. One
  // with a run opens as the run has it, which is newer than the saved one: the
  // saved copy is shown first, and the run's own session replaces it as soon as
  // the server's event stream has sent it (see mirrorView).
  const loadSession = (id: string) => {
    jumpOnOpen.current = id;
    setLoaded(false);
    setHeldPort(null);
    setServerActions([]);
    setFolderProblems([]);
    loadedOk.current = false;
    held.current = false;
    dismiss(id);
    getSession(id)
      .then((s) => {
        if (openId.current === id) held.current = true;
        applySession(s, !!s.run, !!s.run, "load");
        setHeldPort(s.holder && !s.holder.mine ? s.holder.port : null);
        if (openId.current === id) {
          setServerActions(s.actions ?? []);
          setFolderProblems(s.folderProblems ?? []);
        }
        // A draft saved on the server (a chat with words in it, not yet sent)
        // goes in the box, replacing this browser's own copy. It is counted as
        // saved, so opening the chat doesn't save it again.
        if (s.draft?.trim() && !s.messages?.length && openId.current === id) {
          box.setTextFor(id, s.draft);
          savedKey.current += "\u0000" + s.draft;
        }
        loadedOk.current = true;
        // The run's view may have come while the session was read.
        const view = getView(id);
        if (view && view.status !== "stopped" && openId.current === id) mirrorView(view);
      })
      .catch((e) => {
        // The server says "no such chat" (a new one) together with what it may
        // offer; any other failure leaves the list empty.
        if (e instanceof ApiError && e.status === 404 && Array.isArray(e.data.actions) && openId.current === id) {
          setServerActions(e.data.actions);
          // A new chat starts with what the server offers (its connection and
          // default model); the page picks nothing.
          if (e.data.environment && typeof e.data.environment === "object") {
            const offered = choiceFromSession(e.data.environment as { model?: string; connectorId?: string });
            setModel(offered.model);
            setConnectorId(offered.connectorId);
          }
        }
      })
      .finally(() => setLoaded(true));
  };

  // The list follows the server: a session saved, renamed or deleted from
  // another window, or by a run, changes its row here without a reload. After
  // a dropped connection the list is read again, since events were missed.
  useEffect(
    () =>
      watchSessionList({
        saved: (row) => setSessions((ss) => upsertRow(ss, row)),
        removed: (id) => {
          // The open chat deleted somewhere else is a draft again: never saved, never recreated.
          if (id === openId.current) held.current = false;
          setSessions((ss) => removeRow(ss, id));
        },
        // A thread's run ended: the note for it in the open session changes.
        // The server wrote that session (its revision went up by one), so the
        // next save carries the new one instead of being refused.
        thread: (e) => {
          if (e.id !== openId.current) return;
          noteRevision(e.id, e.revision);
          updateSession((s) => ({ threads: applyThreadEvent(s.threads, e) }));
        },
        // The open session's background jobs changed. The same as a thread's
        // note: the server wrote the session.
        jobs: (e) => {
          if (e.id !== openId.current) return;
          noteRevision(e.id, e.revision);
          updateSession({ jobs: e.jobs });
        },
        reconnected: () => void listSessions().then(setSessions).catch(() => {}),
      }),
    [],
  );

  // The sessions whose run needs the user (an ask pending, or ended with a
  // question waiting), for the dot in the sessions panel. Read again on every
  // status, ask and dismissed event, never per streamed piece; the set is only
  // replaced when it changed.
  // The sessions with a run in progress are read the same way: their delete
  // buttons, and those of the sessions in their family, are off (see
  // deleteLockedIds).
  const idsWhere = (pred: (v: RunnerView) => boolean) => new Set(allViews().filter(pred).map((v) => v.sessionId));
  const [attention, setAttention] = useState<ReadonlySet<string>>(() => idsWhere(needsYou));
  const [inProgress, setInProgress] = useState<ReadonlySet<string>>(() => idsWhere(isLive));
  useEffect(() => {
    const keepIfSame = (prev: ReadonlySet<string>, next: Set<string>) =>
      next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next;
    const refresh = () => {
      setAttention((prev) => keepIfSame(prev, idsWhere(needsYou)));
      setInProgress((prev) => keepIfSame(prev, idsWhere(isLive)));
    };
    refresh();
    return subscribeAll(refresh);
  }, []);

  // The loads a failed-load banner can name (frontend/state/loadFailure.ts). A
  // load that works takes its own transient banner away; one that fails shows
  // the banner again. Trying again, the chat showing and the signals that say
  // things are back all run them together through reloadAll; recheckAction only
  // says whether the page knows the check a banner names.
  const loadSessions = () =>
    listSessions()
      .then((l) => {
        setSessions(l);
        setErrors((s) => clearRecheck(s, LOADS.sessions.recheck));
      })
      .catch((e) => showLoadFailure("sessions", e));
  const loadConnectors = () =>
    getConnectors()
      .then((l) => {
        setConnectors(l.connectors);
        setConnectorsRead((n) => n + 1);
        setErrors((s) => clearRecheck(s, LOADS.connectors.recheck));
      })
      .catch((e) => showLoadFailure("connectors", e));
  const loadPreferences = () =>
    getPreferences()
      .then((p) => {
        setPrefs(p);
        setErrors((s) => clearRecheck(s, LOADS.preferences.recheck));
      })
      .catch((e) => showLoadFailure("preferences", e));
  const loadModelSettings = () =>
    getModelSettings()
      .then((m) => {
        setModelSettings(m);
        setErrors((s) => clearRecheck(s, LOADS.modelSettings.recheck));
      })
      .catch((e) => showLoadFailure("modelSettings", e));
  // The function that reruns the check an error names, or undefined when it
  // names none or one this page doesn't know (unknown never gets a button).
  const recheckAction = (recheck: string | undefined): (() => void) | undefined => {
    const loads: Record<string, () => Promise<void>> = {
      [LOADS.sessions.recheck]: loadSessions,
      [LOADS.connectors.recheck]: loadConnectors,
      [LOADS.preferences.recheck]: loadPreferences,
      [LOADS.modelSettings.recheck]: loadModelSettings,
    };
    const load = recheck === undefined ? undefined : loads[recheck];
    return load && (() => void load());
  };
  // Every load a failed-load banner can name. Used when the chat shows (a
  // server that was down may be back, Settings may have changed things) and
  // when a signal says things are back.
  const reloadAll = () => {
    loadSessions();
    loadConnectors();
    loadPreferences();
    loadModelSettings();
  };
  // The signals arrive after this render is over, so they call the latest one.
  const reloadAllRef = useRef(reloadAll);
  reloadAllRef.current = reloadAll;
  // What the signals need to decide whether anything is waiting to be rechecked.
  const recheckWaiting = useRef({ visible, waiting: false });
  recheckWaiting.current = { visible, waiting: hasTransient(errors) };
  // The tab coming back to the foreground and the network coming back are the
  // signals that things are normal again: if a transient banner is showing,
  // everything is loaded again, and each load that works removes its own banner.
  useEffect(() => {
    const recheck = () => {
      if (recheckWaiting.current.visible && recheckWaiting.current.waiting) reloadAllRef.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") recheck();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", recheck);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", recheck);
    };
  }, []);

  useEffect(() => {
    saveSessionId(sessionId);
    loadSession(sessionId);
  }, []);

  // The session as it is now, built from the current state.
  // The chat's connection is saved with it once it has one of its own: a chat
  // still following the last used connection is saved without, so opening an
  // old chat doesn't count as a change. A run adopts the connection it runs on
  // (`adopt`).
  const snapshot = (adopt?: string): Session => {
    return toSession(session, { id: sessionId, model, connectorId: connectorId ?? adopt });
  };

  // The server refused a save because the session is no longer what this page
  // loaded (another window saved it, or a plan or reply is running in it). The
  // server's copy is the one to show, so it is read again; what was changed
  // here since the last save is dropped, and the message says so.
  const reloadFromServer = (message: string) => {
    savedKey.current = "";
    showSessionError(sessionId, message);
    loadSession(sessionId);
  };
  // The answer arrives after this render is over, so it calls the latest one.
  const reloadRef = useRef(reloadFromServer);
  reloadRef.current = reloadFromServer;
  const conflictMessage = (e: unknown) =>
    e instanceof ApiError && e.data.reason === "run active"
      ? "A plan is running in this session, so it is shown as it runs. Changes made here since the last save were not kept."
      : "This session was changed in another window, so it was loaded again. Changes made here since the last save were not kept.";

  // The session a Run is being sent for: its save and the command go one after
  // the other, so no other save of it goes in between.
  const starting = useRef<string | null>(null);
  const saveNow = () => {
    // A session with a run is saved by the run, which holds the newer copy; the
    // server would refuse this page's save anyway. Nothing is saved either
    // while Run is being sent (see startRun).
    if (!loaded || runnerActive(sessionId) || starting.current === sessionId) return;
    // A chat the server doesn't hold is a draft: it stays in this browser and
    // is never saved (it is created when its first message is sent).
    if (!held.current) return;
    // A chat with no messages is saved only as a draft: while the box has
    // text, that text is saved with it. Once the box is empty again, the
    // draft's session is deleted, so an empty new chat is never kept.
    const draft = messages.length === 0 ? box.textFor(sessionId) : "";
    if (messages.length === 0) {
      if (!draft.trim()) {
        const listed = sessions.find((x) => x.id === sessionId);
        if (listed?.draft) {
          const removedId = sessionId;
          savedKey.current = "";
          deleteSession(removedId)
            .then(() => setSessions((ss) => removeRow(ss, removedId)))
            .catch((e) => showSessionError(removedId, e.message));
        }
        return;
      }
    }
    const session = draft.trim() ? { ...snapshot(), draft } : snapshot();
    const key = stateKey(session) + (draft.trim() ? "\u0000" + draft : "");
    if (key === savedKey.current) return;
    savedKey.current = key;
    const savedId = sessionId;
    // The model and connection of a chat the server holds are the server's:
    // a save never carries them (they change through changeChoice).
    saveIfHeld(session, held.current)
      .then((r) => {
        if (r === "draft") return;
        if (r === "gone") {
          // Deleted while it was open: nothing was written, and it is a draft
          // again, created only if a message is sent from it.
          if (openId.current === savedId) held.current = false;
          setSessions((ss) => removeRow(ss, savedId));
          return;
        }
        setSessions((ss) => upsertRow(ss, r.row));
      })
      .catch((e) => {
        // A refusal about a session that has since been closed is not this screen's to show.
        if (e instanceof ApiError && e.status === 409 && openId.current === savedId) reloadRef.current(conflictMessage(e));
        else showSessionError(savedId, e.message);
      });
  };

  // Saves a moment after the chat stops changing, so a streaming reply is
  // saved when it pauses rather than on every token.
  useEffect(() => {
    const timer = setTimeout(saveNow, 800);
    return () => clearTimeout(timer);
  // modelName too: the model often names a session before its first save, when
  // the rename (PATCH) has no file to change yet, so the next save carries it.
  }, [loaded, session, model, connectorId]);

  // Typing in an empty chat saves (or clears) its draft a moment after the
  // text stops changing. The box is outside React state, so it is listened to
  // directly, and the latest saveNow is called.
  const saveNowRef = useRef(saveNow);
  saveNowRef.current = saveNow;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = box.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => saveNowRef.current(), 800);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [box]);

  // Set by openSession: once that session has loaded, the chat box scrolls to
  // its plan card instead of the end.
  const scrollToPlan = useRef<{ sessionId: string; planId: string } | null>(null);
  useEffect(() => {
    const want = scrollToPlan.current;
    if (!want || !loaded || want.sessionId !== sessionId) return;
    scrollToPlan.current = null;
    const box = scrollRef.current;
    if (!box) return;
    // The plan with that id, else the session's plan, else the last card.
    const cards = [...box.querySelectorAll<HTMLElement>("[data-plan-card]")];
    const card = cards.find((c) => want.planId && c.dataset.planId === want.planId) ?? cards.find((c) => c.dataset.current) ?? cards[cards.length - 1];
    if (!card) return;
    // Moves only the chat box, like stickToBottom.
    // Lands the card just below the top room (the box's top padding).
    const topRoom = parseFloat(getComputedStyle(box).paddingTop) || 0;
    box.scrollTop += card.getBoundingClientRect().top - box.getBoundingClientRect().top - topRoom;
    lastScrollTop.current = box.scrollTop;
  }, [loaded, sessionId]);

  // Opening a chat starts at its newest message: once its messages are drawn,
  // the box is put at the bottom at once, before the page paints, instead of
  // starting at the top and easing down (stickToBottom). Set by loadSession and
  // used once. It runs before the plan-card effect above, so opening a chat at
  // its plan still lands on the card.
  const jumpOnOpen = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!loaded || jumpOnOpen.current !== sessionId) return;
    jumpOnOpen.current = null;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTop.current = el.scrollTop;
  }, [messages, loaded, sessionId]);

  // Switches to another chat, saving this one first unless it was deleted.
  // Nothing blocks it: a plan or a reply keeps running on the server while
  // another session is open.
  // `toPlan`: show the plan card when it is open, not the end of the chat: "" for
  // the session's plan, or a planId to find its card (a thread's note
  // has one). The cards are marked with data-plan-card where they are drawn.
  // `address`: "push" (default) adds a browser history entry for the chat;
  // "replace" is for switches the history already knows about (back/forward) or
  // that shouldn't be a place to go back to (a deleted chat's stand-in).
  const openSession = (
    id: string,
    saveFirst = true,
    toPlan: string | null = null,
    address: "push" | "replace" = "push",
  ) => {
    if (saveFirst) saveNow();
    setSessionAddress(id, address);
    // The session being left keeps only its run error.
    setErrors((s) => leaveSession(s, sessionId));
    scrollToPlan.current = toPlan === null ? null : { sessionId: id, planId: toPlan };
    setFollowing(toPlan === null);
    setSessionId(id);
    // The box shows the opened chat's draft, before anything is put in it.
    box.show(id);
    openId.current = id;
    saveSessionId(id);
    savedKey.current = "";
    setRunnerView(null);
    updateSession(emptySessionState());
    // The session's own connection comes with it (applySession); a session that
    // can't be read opens as a new chat, on the last used connection.
    setConnectorId(null);
    setDrawerOpen(false);
    loadSession(id);
  };
  // Back and forward: when the address changes to another chat, open it
  // without adding a history entry (the entry is already there). The latest
  // openSession is kept in a ref so the listener never uses an old copy.
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  useEffect(() => {
    const onAddress = () => {
      const id = sessionFromHash(location.hash);
      if (id && id !== openId.current) openSessionRef.current(id, true, null, "replace");
    };
    addEventListener("hashchange", onAddress);
    return () => removeEventListener("hashchange", onAddress);
  }, []);
  // An empty session under `parentId`, with the same working directory, attachments and model
  // but none of its messages. It goes through the server's create step right
  // away, with the parent's connection and model (refused, with the server's
  // message, if the parent has none), then is saved under its parent so it
  // shows in the list there, then opened.
  const newNested = async (parentId: string) => {
    // The session open when this was asked: a failure that arrives later belongs to it.
    const from = sessionId;
    try {
      const parent =
        parentId === sessionId
          ? { id: sessionId, model, connectorId: connectorId ?? connector?.id, attachments, workingDir, persona: store.get().persona }
          : withSessionDefaults(await getSession(parentId));
      const child = nestedSessionFrom(parent, newId());
      await createSession(child.id, createEnvironmentOf(child, { connectorId: child.connectorId, model: child.model }));
      const summary = await saveSession(child);
      setSessions((ss) => [summary, ...ss.filter((x) => x.id !== summary.id)]);
      openSession(child.id);
    } catch (e) {
      // A thread of the open chat refused for its connection or model marks
      // the open chat's pickers, since the thread takes them from there.
      if (parentId === from) markRefusal(e, from);
      showSessionError(from, e instanceof Error ? e.message : String(e));
    }
  };
  // A new session starts empty and shows what the server offers for it (its
  // connection and default model); opening a saved one shows its own.
  // Pressing "New session" again reuses the last unsent new chat's id, so the
  // box brings back its draft (and keeps its attachments); once it has
  // messages or is deleted, the next press starts a fresh one.
  const newChat = () => {
    const last = loadLastNewId();
    const row = last ? sessions.find((x) => x.id === last) : undefined;
    const id = reuseOrNew(last, row, newId());
    saveLastNewId(id);
    openSession(id);
    // Stopgap: the chat you were in lends its folder (see folderForNewChat).
    updateSession({ workingDir: folderForNewChat(workingDir) });
    // Nothing is chosen here: the server's offer for a new chat fills the
    // connection and model when the chat has answered (see loadSession).
    setConnectorId(null);
    setModel("");
  };
  // Discarding a plan (the card offers it only while nothing runs) asks first,
  // and removes the plan. If a run started meanwhile, it is stopped first. The steps' messages stay in the chat, and
  // what they changed stays changed. A run owns its session, so the page waits
  // until the run is over, takes the session as the run left it, and only then
  // removes the plan; that is saved like any other change.
  const [confirmCancelPlan, setConfirmCancelPlan] = useState(false);
  const clearPlan = () => {
    updateSession({ plan: null, planProposal: null, planProposalNote: null, planContext: null, planSummary: null, planId: null, planAnchor: null });
  };
  const cancelPlanConfirmed = async () => {
    setConfirmCancelPlan(false);
    if (runnerActive(sessionId)) {
      const id = sessionId;
      try {
        await stopRunner(id);
        // The run is over. The final session has been mirrored (see mirrorView)
        // unless the connection was lost; read it again in any case, which also
        // brings the revision up to date for the save that follows.
        const final = await getSession(id);
        if (openId.current !== id) return;
        applySession(final, true, true, "final");
        setRunnerView(null);
      } catch (e) {
        if (openId.current === id) showSessionError(id, e instanceof Error ? e.message : String(e));
        return;
      }
      clearPlan();
      return;
    }
    clearPlan();
  };
  // Deleting asks first, in a Dialog: window.confirm is answered "no" at once,
  // without being shown, in some browsers (the Claude app's browser pane).
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const removeSession = (id: string) => setConfirmDelete(id);
  // Deleting cascades: the session goes with every session nested under it, at
  // any depth, and the Dialog says how many.
  const heldNested = confirmDelete ? nestedHeldBy(sessions, confirmDelete) : 0;
  // The user's name for a session is userName; an empty one clears it, and the
  // title falls back to the model's name, then the first message.
  const renameSessionLocal = (id: string, name: string) => {
    const s = sessions.find((x) => x.id === id);
    const userNameVal = name || null;
    const title = userNameVal ?? s?.modelName ?? s?.title ?? "New session";
    renameSession(id, { title, userName: userNameVal })
      .then((summary) => {
        setSessions((ss) => ss.map((x) => (x.id === id ? { ...x, ...summary, userName: userNameVal } : x)));
      })
      .catch((e) => showGlobalError(e.message));
  };
  // Puts a top-level session in a group (null: none). The server keeps it.
  const groupSessionLocal = (id: string, group: string | null) => {
    renameSession(id, { group })
      .then((summary) => setSessions((ss) => ss.map((x) => (x.id === id ? { ...x, group: summary.group ?? null } : x))))
      .catch((e) => showGlobalError(e.message));
  };
  const deleteConfirmed = () => {
    const id = confirmDelete;
    setConfirmDelete(null);
    if (!id) return;
    // A run in this session, or in any session nested under it, ends first (the
    // server won't delete a family while one runs); stopping answers once it is over.
    const family = [id, ...descendantIds(sessions, id)];
    Promise.all(family.filter((s) => runnerActive(s)).map((s) => stopRunner(s).catch(() => {})))
      .then(() => deleteSession(id))
      .then((r) => {
        const gone = new Set([id, ...(r.deleted ?? [])]);
        setSessions((ss) => ss.filter((x) => !gone.has(x.id)));
        setErrors((s) => [...gone].reduce(dropSession, s));
        // The open session is one of them: start a new one.
        if (gone.has(sessionId)) openSession(newId(), false, null, "replace");
        // A deleted chat that was remembered as the new one is not reused.
        if (gone.has(loadLastNewId())) clearLastNewId();
      })
      .catch((e) => showGlobalError(e.message));
  };

  // A llama server in router mode loads a model on demand when a request names
  // it: opening an old chat and sending once loaded the 27B next to the 9B, and
  // both slowed to 5 tok/s. So nothing is sent to a model that isn't loaded;
  // loading is an explicit action, in the model menu or on the Models page.
  // The server checks as it starts each reply (see modelLoaded in
  // runnerReply.ts) and says so in the reply; the check here is for starting a
  // plan from its card. `notLoaded` is the model the note under the chat is about.
  const [notLoaded, setNotLoaded] = useState<string | null>(null);
  // Asks the server, fresh, whether the model is loaded. A server that doesn't
  // report status (no router mode) has nothing to load, and one that can't be
  // asked is left to fail the request with its own error.
  const modelLoaded = async (): Promise<boolean> => {
    if (!connector || !model) return false;
    let status: string | undefined;
    try {
      const ms = await listModels(connector.id);
      setModels(ms);
      status = ms.find((m) => m.id === model)?.status;
    } catch {
      return true;
    }
    if (!status || status === "unknown" || status === "loaded") return true;
    setNotLoaded(model);
    return false;
  };
  // The model menu's load and unload, like the Models page's (deleting is only
  // there). `modelBusy` is the model being loaded or unloaded, for its spinner.
  const [modelBusy, setModelBusy] = useState<string | null>(null);
  // The server loads and unloads in the background, so this asks again each
  // second until the status is the one asked for (a big model takes a while).
  const setModelLoaded = async (id: string, load: boolean) => {
    if (!connector) return;
    setModelBusy(id);
    const want = load ? "loaded" : "unloaded";
    try {
      await (load ? loadModel : unloadModel)(connector.id, id);
      for (let i = 0; i < 120; i++) {
        const ms = await listModels(connector.id);
        setModels(ms);
        if (ms.find((m) => m.id === id)?.status === want) {
          if (load && id === notLoaded) setNotLoaded(null);
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      showGlobalError(`${id} still wasn't ${want} after two minutes; check the Models page.`);
    } catch (e: any) {
      showGlobalError(`Couldn't ${load ? "load" : "unload"} ${id}: ${e.message}`);
    } finally {
      setModelBusy(null);
    }
  };
  // Picking another model answers the note.
  useEffect(() => setNotLoaded(null), [model]);

  // The server's live word on loads, for the menu's bars: followed only while
  // the menu is open or a load started here is under way (a closed menu shows
  // no bar). When a model's load ends the list is read again. Nothing here
  // loads a model; this only watches.
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const liveLoads = useModelLoad(
    connector?.kind === "llama" ? connector.id : undefined,
    () => {
      const cid = connector?.id;
      if (!cid) return;
      listModels(cid)
        .then((ms) => {
          if (connectorNow.current === cid) setModels(ms);
        })
        .catch(() => {});
    },
    modelMenuOpen || modelBusy !== null,
  );
  // Backup for a missed event: while the menu is open and the list says a model
  // is loading, read the list each second (a load started elsewhere).
  const anyListLoading = models.some((m) => m.status === "loading");
  useEffect(() => {
    const cid = connector?.id;
    if (!cid || !modelMenuOpen || !anyListLoading || modelBusy !== null) return;
    const poll = setInterval(() => {
      listModels(cid)
        .then((ms) => {
          if (connectorNow.current === cid) setModels(ms);
        })
        .catch(() => {});
    }, 1000);
    return () => clearInterval(poll);
  }, [connector?.id, modelMenuOpen, anyListLoading, modelBusy]);

  // The chat's connection as of the latest render: a model list that arrives
  // after the chat moved to another connection is not for it, and is dropped.
  const modelNow = useRef("");
  modelNow.current = model;
  const connectorNow = useRef<string | null>(null);
  connectorNow.current = connector?.id ?? null;
  // Loads the connection's models. The list only fills the menu's options: it
  // never sets or replaces the chat's chosen model, listed or not.
  // `listRead`: the connection whose list was last read successfully. A list
  // that failed, or one for another connection, leaves it unmatched, and then
  // nothing is said about the model (unknown is not "not listed").
  const [listRead, setListRead] = useState<string | null>(null);
  const missingModel = unlistedModel(connector?.kind, {
    loaded,
    connectorId: connector?.id ?? null,
    listRead,
    chosen: model,
    options: models,
  });
  // `listFailed`: the connection whose list could not be read last time.
  const [listFailed, setListFailed] = useState<string | null>(null);
  const problem = connectionProblem({ loaded, connectors, storedId: connectorId, listFailed });
  const refreshModels = (c: Connector) =>
    listModels(c.id)
      .then((ms) => {
        if (connectorNow.current !== c.id) return;
        setListFailed(null);
        // The list becomes the menu's options; the chosen model is not touched.
        setModels(afterModelList(modelNow.current, ms).options);
        setListRead(c.id);
      })
      .catch((e) => {
        if (connectorNow.current !== c.id) return;
        // Don't offer models from a server we can't reach.
        setModels([]);
        setListRead(null);
        setListFailed(c.id);
        showGlobalError(e.message);
      });

  refreshModelsAfterTurn.current = () => {
    if (connector) refreshModels(connector);
  };

  // The user's choice of the model or the connection. A chat the server holds
  // asks the server first (it refuses during a run, with the reason, and then
  // nothing changes); the page shows the choice only once the server has it.
  // A chat the server doesn't hold is a draft: the choice is shown, and the
  // create step at its first Send stores it. Answers whether the choice was made.
  const changeChoice = async (item: "model" | "connectorId", value: string, show: () => void) => {
    if (!held.current) {
      show();
      setFieldMarks((s) => clearField(s, item));
      return true;
    }
    const id = sessionId;
    try {
      await changeEnvironment(id, item, value);
    } catch (e) {
      showSessionError(id, e instanceof Error ? e.message : String(e));
      return false;
    }
    if (openId.current === id) {
      show();
      setFieldMarks((s) => clearField(s, item));
    }
    return true;
  };
  // After the user moves a chat to another connection: its model is chosen
  // from that connection's list (its default, else one already loaded).
  const chooseModelFor = async (c: Connector) => {
    try {
      const start = defaultIfListed(c.defaultModel, await listModels(c.id));
      if (start) await changeChoice("model", start, () => setModel(start));
    } catch {
      // The list can't be read: the menu shows that (see refreshModels), and the model stays as it was.
    }
  };

  // The models follow the chat's connection: loaded once the chat has answered
  // (it says which connection) and whenever the chat moves to another one, and
  // again each time the list of connections is read (below). A chat with no
  // connection has no models.
  useEffect(() => {
    if (connector === undefined || !loaded) return;
    if (connector) refreshModels(connector);
    else setModels([]);
  }, [connector?.id, connectorsRead, loaded]);

  // Reload everything each time chat shows: Settings may have changed the
  // connections, their keys or the folders, and a server that was down may be back.
  useEffect(() => {
    if (!visible) return;
    setErrors((s) => clearOnShow(s, openId.current));
    reloadAll();
    // A failure leaves them off: the message goes out as it did before experiments.
    getExperiments()
      .then(setExperiments)
      .catch(() => setExperiments(null));
  }, [visible]);

  // The personas on offer for the picker (see PersonaPicker). Read again when
  // the chat is shown, so a file added in Settings' folder appears.
  const [personaList, setPersonaList] = useState<PersonaList | null>(null);
  useEffect(() => {
    if (!visible) return;
    getPersonas()
      .then(setPersonaList)
      .catch(() => setPersonaList(null));
  }, [visible]);

  // Asked of the model's connector, never worked out here: true only when the
  // template said it can't take tools (unknown is false). Then the tool
  // context is asked for without tools.
  const withoutTools = connection(connector?.kind).withholdsTools(models.find((m) => m.id === model)?.capabilities);
  // Bumped to fetch the tool context again, after a check command changes.
  const [contextVersion, setContextVersion] = useState(0);
  // Settings → Tools or the attachments may have changed what's available.
  useEffect(() => {
    if (!visible) return;
    // The session this was asked for: a failure that arrives later belongs to it.
    const askedFor = sessionId;
    getToolContext(workingDir, attachedPaths(attachments), promptDir, undefined, persona, personaText, projectInstructions, withoutTools)
      .then(setToolContext)
      .catch((e) => showSessionError(askedFor, e.message));
  }, [visible, attachments, workingDir, promptDir, persona, personaText, projectInstructions, contextVersion, withoutTools]);

  // On only when the user wants tools and some are ready in this chat.
  const toolsOn = toolContext.offered.length > 0;
  useEffect(() => {
    setBusySince((since) => (runActive ? (since ?? Date.now()) : null));
  }, [runActive]);
  // The counter's start: the run's own (it may have started in another
  // session's view, or before this one was opened).
  const taskSince = runActive && runnerView ? runnerView.startedAt : busySince;

  const canPlan = toolsOn && toolContext.offered.includes("create_plan");
  const planOn = canPlan;
  // The model's settings (Settings → Models) as one object, sent with each
  // message: only the ones its connection gives this model (Think for
  // llama.cpp; effort for a Claude model that takes it, from what the model
  // says it can do).
  const modelCapabilities = models.find((m) => m.id === model)?.capabilities;
  const modelOptions = optionsFor(connector?.kind, { ...modelSettings?.defaults, ...modelSettings?.models[model] }, modelCapabilities, experiments ?? undefined);

  // A prompt from a plan step shows in the plan card, under the step (see
  // PlanView); others show at the bottom of the chat.
  // The prompt on screen: the open session's run's ask (a plan or a reply runs
  // there). A run of another session has no prompt here; it waits (see
  // backend/sessions/runners.ts).
  const shownPending = runnerAsk;
  const promptInPlan = !!shownPending && planRunning && !!plan;
  // Not smooth: an animation per token never caught up, and fought the user.
  // A prompt in the plan card scrolls itself into view instead.
  // A message just sent is pinned under the toolbar instead (see pinRef),
  // until a question for the user shows at the bottom: that must be seen, so
  // the chat goes to it and follows again.
  useEffect(() => {
    if (pinRef.current?.held && shownPending && !promptInPlan) toBottom();
    else if (pinRef.current?.held) pinToTop();
    else if (followingRef.current && !promptInPlan) stickToBottom();
  }, [messages, shownPending]);

  // Changes the open session's attachments or working directory. The folders
  // a run works in are fixed when it starts and the server owns the session
  // until it ends, so they can't change meanwhile (Session settings says so, too).
  // The environment (model, connection, folders) can be changed only when the
  // server lists it, and nothing is open before its answer has arrived.
  const envOpen = drawnActions(loaded, serverActions, true, runActive).has("changeEnvironment");
  const attachmentsLocked = runActive || !envOpen;
  // A chat the server holds asks the server first (the folders are its
  // environment: a save no longer changes them once the chat has started); the
  // page shows the choice only once the server has it, and says what the server
  // now finds wrong with the folders. A draft shows it and the create step at its first Send stores it.
  const chooseFolders = async (item: "workingDir" | "attachments", value: unknown, show: () => void) => {
    if (!held.current) {
      show();
      return true;
    }
    const id = sessionId;
    try {
      const r = await changeEnvironment(id, item, value);
      if (openId.current === id) setFolderProblems(r.folderProblems ?? []);
    } catch (e) {
      showSessionError(id, e instanceof Error ? e.message : String(e));
      return false;
    }
    if (openId.current === id) show();
    return true;
  };
  const changeAttachments = (fn: (as: Attachment[]) => Attachment[]) => {
    if (runnerActive(sessionId)) showSessionError(sessionId, ATTACHMENTS_LOCKED_NOTE);
    else {
      const next = fn(attachments);
      void chooseFolders("attachments", next, () => updateSession({ attachments: next }));
    }
  };
  // Replaces the working directory (null clears it). The old one is not kept
  // as an attachment. An explicit change unfreezes the prompt's folder and the
  // project instructions (folderChangeUnfreezes), so the next reply rebuilds
  // the system prompt with the new folder; folders still can't change while a
  // reply or plan runs.
  const changeWorkingDir = (dir: string | null) => {
    if (runnerActive(sessionId)) showSessionError(sessionId, ATTACHMENTS_LOCKED_NOTE);
    else {
      void chooseFolders("workingDir", dir, () => updateSession({ workingDir: dir, ...folderChangeUnfreezes() }));
      // Remembered for the picker; if that fails the folder is still set.
      if (dir) rememberFolder(dir).catch(() => {});
    }
  };
  const attach = (a: Attachment) => changeAttachments((as) => (as.some((x) => x.path === a.path) ? as : [...as, a]));

  // The message being edited, while it is still the last one the user sent and
  // nothing runs. Anything else ends the edit: another chat, a reply or plan
  // starting, a newer message.
  const editTarget = editing !== null ? lastEditable(messages, planRunning, turnRunning) : null;
  const stillEditing = editTarget !== null && editTarget.index === editing;
  useEffect(() => {
    if (editing !== null && !stillEditing) setEditing(null);
  }, [editing, stillEditing]);
  useEffect(() => {
    setEditing(null);
  }, [sessionId]);
  // The up arrow in an empty box: takes the last message you sent back into
  // the box to change it. Returns whether there was one (none while a plan runs
  // or a reply streams).
  const editLast = (): boolean => {
    const target = lastEditable(messages, planRunning, turnRunning);
    if (!target) return false;
    setEditing(target.index);
    fillWithFiles(target.text);
    return true;
  };
  // Last render's turns by start index, so an unchanged turn keeps its arrays
  // (see `turns`), and the bubbles' buttons (see bubbleLatest below).
  const turnCache = useRef(new Map<number, Turn>());
  const bubbleLatest = useRef<BubbleActions>(null!);
  const [bubbleActions] = useState<BubbleActions>(() => ({
    edit: (start) => bubbleLatest.current.edit(start),
    retry: () => bubbleLatest.current.retry(),
    doIt: (parts, box) => bubbleLatest.current.doIt(parts, box),
    noteDone: (parts, box, done) => bubbleLatest.current.noteDone(parts, box, done),
    addTodo: (text, context) => bubbleLatest.current.addTodo(text, context),
    makePlan: (text, context) => bubbleLatest.current.makePlan(text, context),
    reply: (text) => bubbleLatest.current.reply(text),
    verify: (start) => bubbleLatest.current.verify(start),
  }));
  // The Edit button on a message you sent, at `index` in the messages. The
  // last one is replaced when sent, like the up arrow; an older one only has
  // its text copied into the box, to be sent as a new message (nothing is cut).
  const editMessage = (index: number) => {
    if (!box.isEmpty()) return;
    const last = lastEditable(messages, planRunning, turnRunning);
    if (last && last.index === index) {
      editLast();
      return;
    }
    fillWithFiles(messages[index].content);
  };
  // Puts a sent message back in the box: its words as text, and the files that
  // were inlined in it as attached files again.
  const fillWithFiles = (content: string) => {
    const { words, files } = splitMessage(content);
    box.fill(words);
    if (files.length) box.setDocuments(files);
  };

  // The queue of messages sent during a reply (see QueuedMessages). It comes
  // with the session: a running reply's updates carry it, and with no run the
  // chat is read again after each change made here. The server owns it, so
  // these only send commands and show what the server then says.
  const refreshQueue = async (id: string) => {
    // A running reply sends the changes itself, as updates of its session.
    if (runnerActive(id)) return;
    try {
      const s = await getSession(id);
      if (openId.current === id && !runnerActive(id)) applySession(s, true, false, "queue");
    } catch {
      // Not read: the list stays as it was until the next change.
    }
  };
  // Takes one message out of the queue. Returns whether it was there to take:
  // one that was sent or removed meanwhile (another window) is not an error,
  // the list just catches up. Its images are deleted once it is really gone.
  const removeQueued = async (item: QueuedMessage): Promise<boolean> => {
    const id = sessionId;
    try {
      await queueRemove(id, item.id);
    } catch (e) {
      if (!(e instanceof ApiError && e.data.reason === "not queued")) showSessionError(id, e instanceof Error ? e.message : String(e));
      await refreshQueue(id);
      return false;
    }
    await refreshQueue(id);
    for (const ref of item.images ?? []) deleteImage(id, ref.id).catch(() => {});
    return true;
  };
  // Edit on a queued message: it leaves the queue and its text, images and
  // quote go back in the message box, to be changed and sent again. Only when
  // the box is empty, as for Edit on a sent message. The images are read back
  // first, so a failure leaves the message in the queue.
  const editQueued = async (item: QueuedMessage) => {
    const id = sessionId;
    if (!box.isEmpty()) return;
    let images: PendingImage[] = [];
    try {
      images = await Promise.all(
        (item.images ?? []).map(async (ref) => {
          const res = await fetch(`/api/sessions/${id}/images/${ref.id}`, { headers: sessionHeaders() });
          if (!res.ok) throw new Error(`the server answered ${res.status}`);
          const blob = await res.blob();
          return { blob, preview: URL.createObjectURL(blob), name: "Image" };
        }),
      );
    } catch (e) {
      showSessionError(id, `Couldn't take the message back into the box: its image didn't load (${e instanceof Error ? e.message : String(e)}). It is still in the queue.`);
      return;
    }
    const drop = () => images.forEach((img) => revokePreview(img.preview));
    // Something was typed while the images loaded: leave the message queued.
    if (!box.isEmpty() || openId.current !== id) return drop();
    if (!(await removeQueued(item)) || openId.current !== id) return drop();
    if (item.replyTo && !pendingReply) setReplyTarget({ id, text: item.replyTo, n: Date.now() });
    const { words, files } = splitMessage(item.text);
    box.fill(words, images);
    if (files.length) box.setDocuments(files);
  };
  const sendNextQueued = async () => {
    const id = sessionId;
    try {
      await queueSend(id);
    } catch (e) {
      showSessionError(id, e instanceof Error ? e.message : String(e));
      await refreshQueue(id);
    }
  };
  const clearQueue = async () => {
    const id = sessionId;
    try {
      await queueClear(id);
    } catch (e) {
      showSessionError(id, e instanceof Error ? e.message : String(e));
    }
    await refreshQueue(id);
  };

  // Sends what the user typed. Returns whether it went. `accepted` is called
  // once the send is certain to start (not refused above), so the message box
  // can clear at once instead of waiting while the session is saved and the
  // server is told; if the send then fails, it returns false and the box
  // gets its text back.
  // The response being replied to in this chat. Not while a plan runs: a
  // message then is a side question or goes to the plan, and carries no quote.
  const pendingReply = !planRunning && replyTarget?.id === sessionId ? replyTarget : null;
  // `base`: the messages to build the turn on instead of the ones shown (Do it
  // has marked its box done there, and that must be saved with the message).
  const send = async (text: string, images: PendingImage[] | undefined, accepted: () => void, base?: ChatMessage[]) => {
    // The latest list (the store's), not this render's: the message box can
    // hold a send from an older render, whose list lacks what arrived since
    // (a scroll trace showed a send dropping the last 3 messages on screen).
    const history = base ?? store.get().messages;
    // The connection doesn't list the chat's model: nothing is sent (the note
    // under the chat says so), and the model stays as stored.
    if (missingModel || problem) return false;
    // A folder of the chat is gone: nothing is sent either (the note says which).
    if (folderProblems.length) return false;
    // While a plan runs, a message is a side question (Ask) or goes to the run
    // (Tell the plan): the server folds that in before the next step and says
    // which one (see the notes under the chat). Either way a refusal shows as
    // the error, and the text is back in the box.
    if (planRunning) {
      // A message to a running plan is text only (the server refuses images too):
      // say so and keep the images where they are.
      if (images?.length) {
        showSessionError(sessionId, "Images can't be attached while a plan is running. Remove them to send the text, or wait for the plan to finish.");
        return false;
      }
      try {
        if (!tellPlan) {
          // A side question: answered beside the plan, which never sees it. The
          // box empties once it is certain to go, and gets the text back if the
          // server refuses (no plan any more, one being answered already).
          const options = runOptions();
          if (!options) {
            showSessionError(sessionId, "Choose a server and a model to ask a side question, or switch to Tell the plan.");
            return false;
          }
          accepted();
          await askAside(sessionId, text, options);
        } else {
          await sendToRun(sessionId, text);
        }
        // A refusal shown earlier is out of date now; the run's own error stays.
        setErrors((s) => clearSendRefusal(s, sessionId));
        toBottom();
        return true;
      } catch (e) {
        showSessionError(sessionId, e instanceof Error ? e.message : String(e));
        return false;
      }
    }
    // A reply is streaming: the message goes to the session's queue on the
    // server, which sends it when the reply ends. Resend and Do it build their
    // own history (`base`), which a waiting message can't use, so those wait.
    if (turnRunning) {
      if (base) {
        showSessionError(sessionId, "A reply is still streaming. Wait for it to finish, or stop it, then send your message.");
        return false;
      }
      return queueReply(text, images, accepted);
    }
    // The one before this is still being saved and sent.
    if (!model || !connector || starting.current) return false;
    // No check of the model here: the server looks, as it starts the reply, and
    // says in the reply if the model isn't loaded or is still loading. That is
    // one request from the tap instead of two.
    // The message is pinned under the toolbar where it will show (an edit
    // replaces the message at its place); a refused send goes back to following.
    pinSent(pinKeyFor(history.slice(0, editTarget && stillEditing ? editTarget.index : history.length), text));
    const pin = pinRef.current;
    const settle = (went: boolean) => {
      if (!went && pinRef.current === pin) toBottom();
      return went;
    };
    // The quote goes with the message and the card closes once it is accepted;
    // a send that then fails brings the card back, as the box gets its text back.
    const quoted = pendingReply;
    accepted();
    if (quoted) setReplyTarget(null);
    // Editing the last message: it and what followed are replaced, like Resend,
    // and the images it was sent with stay (new ones are added to them). Its
    // own quote stays too, unless a new response is being replied to.
    if (editTarget && stillEditing) {
      const id = sessionId;
      const index = editTarget.index;
      setEditing(null);
      const went = await chatTurn(
        text,
        history.slice(0, index),
        false,
        images,
        editTarget.images.length ? editTarget.images : undefined,
        quoted?.text ?? messages[index]?.replyTo?.text,
      );
      // Refused: the text is back in the box, so it is still an edit.
      if (!went && openId.current === id) setEditing(index);
      if (!went && quoted) setReplyTarget((now) => now ?? quoted);
      return settle(went);
    }
    const went = await chatTurn(text, history, planOn, images, undefined, quoted?.text);
    if (!went && quoted) setReplyTarget((now) => now ?? quoted);
    return settle(went);
  };

  // The WIP card's Follow up: asks the entry's own chat how the work stands. The
  // open chat gets the message sent (for an entry with no chat, or its own chat).
  // Another chat is opened with the message in its box, so its model, folders
  // and approvals are the ones it already has when the user sends it.
  const followUpWork = (entry: WorkEntry) => {
    const text = followUpMessage(entry);
    const target = entry.source ?? sessionId;
    if (target === sessionId) {
      void send(text, undefined, () => {});
      return;
    }
    openSession(target);
    box.fill(text);
  };

  // What the server needs from here to run a plan or a reply: which connector
  // and model, whether tools are on, and the model's settings (Think, effort). The server looks up the
  // connector (and its key, which the page never has), the models and the tools
  // itself, and runs what is saved, so a session never carries anything secret.
  const runOptions = (): RunOptions | null =>
    connector && model
      ? { connectorId: connector.id, model, toolsOn, modelOptions }
      : null;

  // Sends one message as a chat turn, which the server runs (see
  // backend/sessions/runners.ts, startTurn): this session is saved first, with only the
  // messages before this one (Resend has cut the failed reply off), then the
  // server is told. It streams the reply as events, which show here the way a
  // plan's do (mirrorView): the messages, the usage, the session's name, any
  // question for the user, an error. `planning`: the reply only writes a plan
  // (see PLANNING_NOTE). Returns whether it went; a refusal shows as the error,
  // in the server's own words, and the text stays where it was typed.
  // `replyTo`: the text of the response this message replies to (shown with the
  // message; the model never gets it).
  const chatTurn = (text: string, before: ChatMessage[], planning: boolean, pendingImages?: PendingImage[], existingRefs?: ImageRef[], replyTo?: string): Promise<boolean> => {
    if (!runOptions()) return Promise.resolve(false);
    const id = sessionId;
    // Show the message at once; the saves and the server's answer follow. Its
    // images have no refs until they're uploaded, so they appear later. If it
    // doesn't go, what was shown before comes back (unless the server's copy of
    // the session has arrived and replaced it already).
    // Until the server's copy holds this message, a copy without it doesn't
    // replace the list (keepSent.ts, applySession).
    const sent: SentMessage = { session: id, index: before.length, content: text, at: Date.now() };
    sentRef.current = sent;
    return optimisticSend({
      before,
      message: { role: "user", content: text, replyTo: replyTo ? { text: replyTo.slice(0, MAX_REPLY_QUOTE) } : undefined },
      prior: store.get().messages,
      setMessages: (shown) => updateSession({ messages: shown }, "send"),
      canShow: () => openId.current === id,
      canRestore: () => openId.current === id && !getView(id)?.session,
      work: () => runTurn(text, before, planning, pendingImages, existingRefs, replyTo),
    }).then((went) => {
      if (!went && sentRef.current === sent) sentRef.current = null;
      return went;
    });
  };
  // Sends a message typed while a reply streams: the server puts it in the
  // session's queue (no banner, nothing shown in the history: the queue under
  // the reply shows it, from the session the server sends). The session is not
  // saved first, because the running reply owns it. The box empties once this
  // is certain to go, and gets the text back if the server refuses it (the
  // queue is full) or an image doesn't upload. Returns whether it went.
  const queueReply = async (text: string, pendingImages: PendingImage[] | undefined, accepted: () => void): Promise<boolean> => {
    const options = runOptions();
    if (!options) return false;
    const id = sessionId;
    const quoted = pendingReply;
    accepted();
    if (quoted) setReplyTarget(null);
    const refuse = (message: string) => {
      showSessionError(id, message);
      if (quoted) setReplyTarget((now) => now ?? quoted);
      return false;
    };
    let refs: ImageRef[] = [];
    if (pendingImages?.length) {
      const results = await Promise.allSettled(pendingImages.map((img) => uploadImage(id, img.blob)));
      refs = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failed) {
        // Keep none of it: the images that did upload are removed again.
        await Promise.all(refs.map((ref) => deleteImage(id, ref.id).catch(() => {})));
        const name = pendingImages[0]?.name ?? "Image";
        return refuse(`${name}: upload failed — ${failed.reason instanceof Error ? failed.reason.message : String(failed.reason)}`);
      }
    }
    try {
      await sendChat(id, text, { ...options, planning: planOn, images: refs.length ? refs : undefined, replyTo: quoted?.text });
      // A refusal shown earlier is out of date now; the run's own error stays.
      setErrors((s) => clearSendRefusal(s, id));
      clearMarks(id);
      toBottom();
      return true;
    } catch (e) {
      await Promise.all(refs.map((ref) => deleteImage(id, ref.id).catch(() => {})));
      markRefusal(e, id);
      return refuse(e instanceof Error ? e.message : String(e));
    }
  };
  const runTurn = async (text: string, before: ChatMessage[], planning: boolean, pendingImages?: PendingImage[], existingRefs?: ImageRef[], replyTo?: string): Promise<boolean> => {
    const options = runOptions();
    if (!options) return false;
    const id = sessionId;
    // The chat is on the connection it runs on from now on.
    setConnectorId(options.connectorId);
    const toSend = { ...snapshot(options.connectorId), messages: before };
    const key = stateKey(toSend);
    // A draft's first message goes through the server's create step, with the
    // choice on the page; a refusal shows the server's message and nothing is
    // sent. If the message doesn't go after that, the chat this send created is
    // removed again.
    let created = false;
    // The server already holds exactly this session (it was opened or arrived
    // from the server and nothing changed since), so it isn't sent again: a long
    // chat is megabytes, and from a phone that was seconds with nothing to show.
    const inSync = sessions.some((x) => x.id === id) && savedKey.current === key;
    starting.current = id;
    try {
      savedKey.current = key;
      const hold = await holdChat(toSend, options, inSync);
      created = hold.created;
      const summary = hold.row;
      if (summary) setSessions((ss) => upsertRow(ss, summary));
      // Upload pending images before sending the chat turn, or use refs already
      // uploaded (e.g. from a Resend retry).
      // Both can be given when a message is edited: its own images stay and
      // the ones added in the box follow them.
      let uploaded: ImageRef[] = [];
      if (pendingImages?.length) {
        try {
          const uploads = pendingImages.map((img) => uploadImage(id, img.blob));
          uploaded = await Promise.all(uploads);
        } catch (e) {
          // Upload failed: delete any images that did upload, and clean up the
          // empty session if one was created. The previews stay alive because
          // submitDraft restores these images to the box.
          const name = pendingImages[0]?.name ?? "Image";
          showSessionError(id, `${name}: upload failed — ${e instanceof Error ? e.message : String(e)}`);
          // Delete any images that uploaded before the failure.
          await Promise.all(uploaded.map((ref) => deleteImage(id, ref.id).catch(() => {})));
          // If this send created the chat, remove it: it is a draft again.
          if (created && before.length === 0) {
            if (openId.current === id) held.current = false;
            deleteSession(id).catch(() => {});
          }
          return false;
        }
      }
      const refs = [...(existingRefs ?? []), ...uploaded];
      await sendChat(id, text, { ...options, planning, images: refs.length ? refs : undefined, replyTo });
      clearMarks(id);
      // Until the server's copy of the session arrives (mirrorView), show the
      // message as sent, and a failure of the reply that came before it as gone.
      if (openId.current === id && !getView(id)?.session) {
        updateSession({
          messages: [...before, { role: "user", content: text, images: refs.length ? refs : undefined, replyTo: replyTo ? { text: replyTo.slice(0, MAX_REPLY_QUOTE) } : undefined }],
          failed: null,
          endedBy: null,
        });
      }
      return true;
    } catch (e) {
      // Not saved after all, or not started: the next save must try again.
      if (savedKey.current === key) savedKey.current = "";
      // Only a chat this send created is removed (it is a draft again, in this
      // browser). One the server held before stays: the failed send puts the
      // text back in the box, and the next save keeps it as the draft again.
      if (created && before.length === 0) {
        if (openId.current === id) held.current = false;
        deleteSession(id)
          .then(() => setSessions((ss) => ss.filter((x) => x.id !== id)))
          .catch(() => {});
      }
      runRefused(e, id);
      return false;
    } finally {
      starting.current = null;
    }
  };
  // The Compact session button: asks the server to have the model summarize the
  // chat (shared/harness/compact.ts). The chat is saved first, like a message, so the server
  // reads what is shown. Nothing is deleted. A refusal shows as the error.
  const compactNow = async () => {
    const options = runOptions();
    if (!options || starting.current) return;
    const id = sessionId;
    const toSend = { ...snapshot(options.connectorId), messages };
    const key = stateKey(toSend);
    const inSync = sessions.some((x) => x.id === id) && savedKey.current === key;
    starting.current = id;
    try {
      savedKey.current = key;
      // A draft goes through the create step first (see chatTurn).
      const { row: summary } = await holdChat(toSend, options, inSync);
      if (summary) setSessions((ss) => upsertRow(ss, summary));
      await sendChat(id, "", { ...options, planning: false, compact: true });
      setErrors((s) => clearSendRefusal(s, id));
      clearMarks(id);
    } catch (e) {
      if (savedKey.current === key) savedKey.current = "";
      runRefused(e, id);
    } finally {
      starting.current = null;
    }
  };
  // Saves `session`, then asks the server to run its plan: from the first step
  // that's pending, in order, one turn each, checking every step before ticking
  // it off (see runPlan in shared/harness/agent.ts). From then on the server owns the
  // session; Chat shows what it reports (mirrorView). The plan and todos come
  // from their refs: a change made a moment ago (an answer to a waiting step,
  // see PlanView) is in the refs before the state has caught up with it.
  // Throws what the server refuses with, in its own plain words. Answers with
  // the session the plan runs in: this one, or the new thread the server moved
  // a plan that hadn't started into (it decides, see backend/sessions/runStart.ts). It is
  // saved as it is, `planMovedIn` included, since that is how the server tells
  // a plan that was moved in here from one that still has to move.
  const startRun = async (): Promise<string | undefined> => {
    const options = runOptions();
    if (!options) return;
    const id = sessionId;
    // The chat is on the connection it runs on from now on.
    setConnectorId(options.connectorId);
    const toRun = { ...snapshot(options.connectorId), plan: store.get().plan };
    const key = stateKey(toRun);
    // Not sent again if the server already holds exactly this (see chatTurn).
    const inSync = sessions.some((x) => x.id === id) && savedKey.current === key;
    starting.current = id;
    try {
      savedKey.current = key;
      // A draft goes through the create step first (see chatTurn).
      const { row: summary } = await holdChat(toRun, options, inSync);
      if (summary) setSessions((ss) => upsertRow(ss, summary));
      return await startRemoteRun(id, options);
    } catch (e) {
      // Not saved after all: the next save must try again.
      if (savedKey.current === key) savedKey.current = "";
      throw e;
    } finally {
      starting.current = null;
    }
  };
  // A command the server couldn't do shows as the error, in its own words.
  // The failure belongs to the session open when the command was sent.
  const showFailure = (command: Promise<unknown>) => {
    const id = sessionId;
    void command.catch((e) => showSessionError(id, e instanceof Error ? e.message : String(e)));
  };
  // Turns an approval for the rest of this session on or off (Session settings,
  // Approvals). The page's copy changes at once; the server's, by a command, so
  // a run that is going sees it too.
  const changeAutoApprove = (kind: AutoKind, on: boolean) => {
    updateSession((s) => {
      const { [kind]: _old, ...rest } = s.autoApprove;
      return { autoApprove: on ? { ...rest, [kind]: true } : rest };
    });
    showFailure(sendAutoApprove(sessionId, kind, on));
  };
  // Escape stops a streaming reply (a phone has the Stop button instead). It
  // leaves alone an Escape that closes a dialog or menu, or that another
  // handler already used.
  useEffect(() => {
    if (!turnRunning || !visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      showFailure(stopRunner(sessionId));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // Escape ends the side question being answered, and only it: the plan goes
  // on (Pause is on its card). Same exceptions as above.
  useEffect(() => {
    if (!asideRunning || !visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      showFailure(stopAside(sessionId));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // Each chat starts with Ask again.
  useEffect(() => setTellPlan(false), [sessionId]);
  // Each chat starts with no picker marked (see fieldMarks).
  useEffect(() => setFieldMarks(noFieldMarks), [sessionId]);
  // What the connection and model pickers show for the open chat.
  const marked = pickerMarks(fieldMarks, sessionId);
  // Keeps the field problems a refusal for `id` carried, if that chat is still
  // open; a refusal without them leaves nothing marked.
  const markRefusal = (e: unknown, id: string) => setFieldMarks((s) => recordRefusal(s, id, openId.current, fieldProblemsOf(e)));
  // A send or run that went: no picker stays marked.
  const clearMarks = (id: string) => {
    if (openId.current === id) setFieldMarks(noFieldMarks);
  };
  // Says why a refused Run or a refused save didn't happen. A save refused
  // because the session changed (or runs) elsewhere shows the server's copy.
  // `id` is the session the action was for. If another one is open by now, it is
  // not reloaded: the message waits in its own session.
  const runRefused = (e: unknown, id: string) => {
    markRefusal(e, id);
    if (e instanceof ApiError && (e.data.reason === "run active" || e.data.reason === "stale revision")) {
      if (openId.current === id) reloadRef.current(conflictMessage(e));
      else showSessionError(id, conflictMessage(e));
    } else showSessionError(id, e instanceof Error ? e.message : String(e));
  };

  // The plan card's Run. This session is saved and the server is told to run
  // it. A plan that hasn't started moves into its own nested session (a
  // thread) on the server, which runs it there; this session stays open and
  // is read again to show the note where the plan was. The note spins, and
  // carries the thread's questions (see threadAsks). A plan that already started (Continue, Resume, Restart), or one that
  // was just moved in, runs where it is.
  const runFromCard = async () => {
    if (!connector || !model || runnerActive(sessionId)) return;
    const id = sessionId;
    try {
      if (!planMovedIn && !(await modelLoaded())) return;
      const ranIn = await startRun();
      if (ranIn !== undefined) clearMarks(id);
      // The server has saved this session without the plan, and with the note
      // for the thread: the page's copy is stale, so it is read again rather
      // than saved over it.
      if (ranIn && ranIn !== sessionId) {
        savedKey.current = "";
        loadSession(sessionId);
      }
    } catch (e) {
      runRefused(e, id);
    }
  };

  // What this page has found out about each thread this session started: that
  // it has a run ("running": the note spins), or its saved state. A child with
  // a run is read from it; otherwise from the child's saved state once this
  // session has loaded; a child that can't be read counts as deleted. Until
  // then a note shows what it has itself (see noteView: the status and report
  // the server wrote when the run ended). An answer for a session that has
  // since been closed is ignored. Run events (a child starting or ending)
  // update it.
  const [threadStatuses, setThreadStatuses] = useState<Record<string, ThreadStatus | "running">>({});
  // The question each thread is waiting on, with the way to answer it (the
  // same as the thread's own view has, a command to the thread's session).
  const [threadAsks, setThreadAsks] = useState<Record<string, NonNullable<RunnerView["ask"]>>>({});
  // The step each running thread is on now (see runningStep), so its note can
  // show the work in progress. Set only from the server's session plan;
  // cleared when the run is stopped or the session is unknown, never guessed.
  const [threadSteps, setThreadSteps] = useState<Record<string, RunningStep>>({});
  useEffect(() => {
    setThreadStatuses({});
    setThreadAsks({});
    setThreadSteps({});
    if (!loaded || !loadedOk.current) return;
    let current = true;
    const fromView = (id: string, v: RunnerView) => {
      setThreadAsks((m) => {
        const { [id]: old, ...rest } = m;
        if (old === v.ask) return m;
        return v.ask ? { ...rest, [id]: v.ask } : rest;
      });
      setThreadSteps((m) => {
        const { [id]: _old, ...rest } = m;
        // Only while the run is going and the server has the session: a
        // stopped run or an unknown session shows no step.
        if (v.status === "stopped" || !v.session) return rest;
        const step = runningStep(v.session.plan);
        return step ? { ...rest, [id]: step } : rest;
      });
      setThreadStatuses((m) => {
        const { [id]: _old, ...rest } = m;
        if (v.status !== "stopped") return { ...rest, [id]: "running" };
        return v.session ? { ...rest, [id]: threadStatus(withSessionDefaults(v.session)) } : rest;
      });
    };
    for (const t of threads) {
      const v = getView(t.sessionId);
      if (v) {
        fromView(t.sessionId, v);
        continue;
      }
      getSession(t.sessionId)
        .then((c) => {
          // While its run is going, the child's own saved session shows the
          // step it is on; a session with no plan shows none.
          const step = c.run ? runningStep(c.plan) : null;
          if (current && step) setThreadSteps((m) => ({ ...m, [t.sessionId]: step }));
          // A child the server says is running spins; its end will bring the outcome.
          return (c.run ? "running" : threadStatus(withSessionDefaults(c))) as ThreadStatus | "running";
        })
        .catch((): ThreadStatus => "missing")
        .then((status) => {
          // A run may have started for it while this was read.
          if (current && !getView(t.sessionId)) setThreadStatuses((m) => ({ ...m, [t.sessionId]: status }));
        });
    }
    const ids = new Set(threads.map((t) => t.sessionId));
    const unsubscribe = subscribeAll((e) => {
      if (!current || !ids.has(e.id)) return;
      if (e.view) fromView(e.id, e.view);
      else {
        setThreadAsks(({ [e.id]: _gone, ...rest }) => rest);
        setThreadSteps((m) => {
          const { [e.id]: _step, ...restSteps } = m;
          return restSteps;
        });
      }
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [loaded, sessionId]);

  // Where each thread's work lives (its worktrees' branch and what isn't on
  // main), asked of the server, which reads git. Asked when the notes first
  // show and again whenever a thread's status changes (it started, ended),
  // never on a timer.
  const [threadWhere, setThreadWhere] = useState<Record<string, string[]>>({});
  const whereKey = threads
    .map((t) => {
      const v = noteView(t, threadStatuses[t.sessionId]);
      return `${t.sessionId}:${v.running ? "running" : (v.status ?? "")}`;
    })
    .join("|");
  useEffect(() => {
    if (!loaded || !loadedOk.current || threads.length === 0) return;
    let current = true;
    for (const t of threads) {
      getWorktreeStatuses(t.sessionId)
        .then((rows) => current && setThreadWhere((m) => ({ ...m, [t.sessionId]: worktreeLines(rows) })))
        .catch(() => {});
    }
    return () => {
      current = false;
    };
  }, [loaded, sessionId, whereKey]);
  useEffect(() => setThreadWhere({}), [sessionId]);
  // The same for this session's own result, when it is a thread whose plan worked in a worktree: asked once the plan has stopped running.
  const [ownWhere, setOwnWhere] = useState<string[]>([]);
  useEffect(() => {
    setOwnWhere([]);
    if (!loaded || !loadedOk.current || runActive) return;
    let current = true;
    getWorktreeStatuses(sessionId)
      .then((rows) => current && setOwnWhere(worktreeLines(rows)))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [loaded, sessionId, runActive]);

  // Retries the last user message, dropping the failed reply (Resend). The
  // session is saved with the messages before that message, then the server is
  // told to send it again (see chatTurn). Like a first try it isn't a planning
  // turn, as before. Its images are sent again as the refs it already has.
  const retry = async () => {
    // The check's correction is the app's, not the user's: Resend sends the user's question again.
    const userMsg = [...messages].reverse().find((m) => m.role === "user" && !m.aside && !m.compaction && !isAppWritten(m));
    if (!userMsg || runActive || starting.current) return;
    if (!model || !connector) return;
    const index = messages.indexOf(userMsg);
    // Pinned under the toolbar like a new message; refused, back to following.
    pinSent(pinKeyFor(messages.slice(0, index), userMsg.content));
    const pin = pinRef.current;
    // The images are already on the server: send the same refs again.
    const refs = userMsg.images?.length ? userMsg.images : undefined;
    const went = await chatTurn(userMsg.content, messages.slice(0, index), false, undefined, refs, userMsg.replyTo?.text);
    if (!went && pinRef.current === pin) toBottom();
  };

  // Tool results show inside the call that asked for them, and the assistant
  // steps of one reply share a bubble.
  const toolResults = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.toolCallId!, m]));
  // `start` is each turn's first message index, to place the divider.
  const grouped = groupTurns(messages, contextStart);
  // Each turn as its bubble gets it: its messages, the results of its own
  // tool calls, and whether it has note boxes. A turn whose messages and
  // results are the same objects as last render keeps last render's arrays,
  // so its (memoized) bubble isn't drawn again; a message is only replaced
  // when it changes. Without this every update of Chat redraws every bubble,
  // which in a long chat freezes the page for most of a second.
  const turns = grouped.map((t) => {
    const old = turnCache.current.get(t.start);
    const parts = old && sameItems(old.parts, t.parts) ? old.parts : t.parts;
    const results = new Map<string, ChatMessage>();
    for (const m of parts) for (const c of m.toolCalls ?? []) {
      const r = toolResults.get(c.id);
      if (r) results.set(c.id, r);
    }
    if (old && parts === old.parts && sameEntries(old.results, results)) return old;
    const hasNotes = old && parts === old.parts ? old.hasNotes : parts[0].role !== "user" && noteBoxes(parts).length > 0;
    return { parts, start: t.start, results, hasNotes };
  });
  turnCache.current = new Map(turns.map((t) => [t.start, t]));
  // What the bubbles' buttons do, through functions that never change (so a
  // bubble isn't drawn again because Chat made new ones); each call runs what
  // the latest render defined. A bubble says which turn it is by its start
  // index or its messages.
  bubbleLatest.current = {
    edit: editMessage,
    retry,
    // Do it marks its box done at once and the mark is saved with the message;
    // if the message is refused the box goes back to open. Pressed again, the
    // box is done and nothing is sent. The message is found by identity in the
    // latest list (see noteDone).
    doIt: (parts, box) => {
      const id = sessionId;
      const now = store.get().messages;
      const at = now.indexOf(parts[box.part]);
      const press = doItPress(now, at, box.note);
      if (!press.send) return;
      updateSession({ messages: press.messages });
      void send(doItMessage(box), undefined, () => {}, press.messages).then((went) => {
        if (!went && openId.current === id) updateSession((s) => ({ messages: setNoteDone(s.messages, at, box.note, false) }));
      });
    },
    // The box knows its message only as a place among the turn's assistant
    // messages (tool results sit between them in the session), so the
    // message is found by identity in the current list.
    noteDone: (parts, box, done) =>
      updateSession((s) => {
        const at = s.messages.indexOf(parts[box.part]);
        return { messages: setNoteDone(s.messages, at, box.note, done) };
      }),
    addTodo: (text, context) => updateSession((s) => ({ todos: [...s.todos, ideaTodo(text, newId().slice(0, 8), Date.now(), context)] })),
    makePlan: (text, context) => void send(planMessage(text, context), undefined, () => {}),
    reply: (text) => setReplyTarget({ id: sessionId, text, n: Date.now() }),
    // Verify a reply's turn: the server runs the same verification the run
    // does on its own answer (shared/harness/verification.ts) on the reply at
    // `start`, and writes the result into the session, so the corrected reply
    // (when the result is FIX) arrives through the session's events. While it
    // runs, the reply's Verify button shows a spinner and stays disabled.
    verify: (start) => {
      const id = sessionId;
      if (verifying !== null || runActive) return;
      setVerifying(start);
      verifyReply(id, start)
        .catch((e) => {
          if (openId.current === id) showSessionError(id, e instanceof Error ? e.message : String(e));
        })
        .finally(() => setVerifying((now) => (now === start ? null : now)));
    },
  };
  // The last turn that's a user message (not a side question: it has no Resend);
  // only its reply can fail.
  const lastUserTurn = turns.map((t) => t.parts[0].role === "user" && !t.parts[0].aside && !t.parts[0].compaction && !isAppWritten(t.parts[0])).lastIndexOf(true);
  // The turns that are streaming: the plan's reply is the last turn that isn't
  // a side question; a side question's, the last one that is (while one runs).
  const lastPlainTurn = turns.map((t) => !t.parts[0].aside).lastIndexOf(true);
  const lastAsideTurn = turns.map((t) => !!t.parts[0].aside).lastIndexOf(true);
  // One turn drawn as a bubble; `i` is its place among all turns.
  // Values that change often (the task's start, whether a reply runs, the
  // error) go only to the bubbles that show them; the others get a constant.
  // The one turn that shows the project-instructions line: the first user
  // message (not a side question, not a plan step) at or after the context start,
  // which a compaction moves to its request, so it is drawn again from there. Drawn from the session's saved project
  // instructions, never from a message's update text.
  const projectLineStart = projectLineTurnStart(turns, contextStart);
  const bubble = (t: (typeof turns)[number], i: number) => {
    const streaming = t.parts[0].aside ? asideRunning && i === lastAsideTurn : !!runnerView?.streaming && i === lastPlainTurn;
    // A round that ended with no text and no tool call is its reply's last
    // part; the loop's note right after it says it was asked again.
    const lastPart = t.parts[t.parts.length - 1];
    const retried = lastPart.endedEmpty ? isRetryNote(messages[messages.indexOf(lastPart) + 1] ?? lastPart) : undefined;
    return (
      <MessageBubble
        key={t.start}
        start={t.start}
        parts={t.parts}
        projectInstructions={t.start === projectLineStart ? projectInstructions : undefined}
        streaming={streaming}
        since={streaming && !t.parts[0].aside ? taskSince : null}
        rate={streamRate}
        toolResults={t.results}
        renderMarkdown={prefs?.renderMarkdown ?? true}
        showModelName={prefs?.showModelName ?? false}
        showSteps={showSteps}
        failed={i === lastFailedTurnIndex ? failed : undefined}
        endedBy={i === lastFailedTurnIndex ? endedBy : undefined}
        connectorName={connector ? connector.name || connector.kind : undefined}
        onResend={i === lastFailedTurnIndex && allowed.has("resend") ? bubbleActions.retry : undefined}
        resendDisabled={i === lastFailedTurnIndex ? runActive : undefined}
        onEdit={t.parts[0].role === "user" && !t.parts[0].aside && !t.parts[0].planStep && !t.parts[0].compaction && !isAppWritten(t.parts[0]) ? bubbleActions.edit : undefined}
        box={box}
        sessionId={sessionId}
        // Only the note boxes' buttons use these.
        replyRunning={t.hasNotes && (runActive || turnRunning)}
        todos={t.hasNotes ? todos : undefined}
        onDoIt={bubbleActions.doIt}
        onNoteDone={bubbleActions.noteDone}
        onAddTodo={bubbleActions.addTodo}
        onMakePlan={bubbleActions.makePlan}
        onReply={planRunning ? undefined : bubbleActions.reply}
        onVerify={planRunning ? undefined : bubbleActions.verify}
        verifying={verifying === t.start}
        retried={retried}
      />
    );
  };
  // Each create_plan call's turn, to show the plan it wrote after that turn.
  const callTurn = new Map(turns.flatMap((t) => t.parts.flatMap((m) => (m.toolCalls ?? []).map((c) => [c.id, t.start] as const))));
  // Where a plan shows. A call's plan: after that call's turn. "at:N": before
  // the first turn shown from message N on, or after the last turn if none;
  // made after a compaction (N at or past contextStart), it's below the divider.
  // Neither (its turn is gone, as when Resend replaced it): at the end.
  const shown = turns.filter((t) => !t.parts[0].planStep);
  const slot = (anchor: string | null) => {
    if (!anchor?.startsWith("at:")) {
      const after = anchor ? callTurn.get(anchor) : undefined;
      return after === undefined ? { lost: true } : { after };
    }
    const n = Number(anchor.slice(3));
    if (n > messages.length) return { lost: true };
    return { before: shown.find((t) => t.start >= n)?.start ?? "end", cleared: contextStart > 0 && n >= contextStart };
  };
  const cardsBefore = (start: number | "end", cleared: boolean) =>
    planCards.filter((c) => {
      const s = slot(c.anchor);
      return s.before === start && !!s.cleared === cleared;
    }).map((c) => c.card);
  const stepTurns = (id: string) => {
    // A reply that was only a verdict line (STEP DONE / STEP NOT DONE) draws no bubble.
    // The message sent to the model at the step's start is not drawn (trial: StepPromptRow draws it as a closed row).
    // A progress check-in in the step is drawn as its one line, like in the chat,
    // and so is the retry note after a round that ended with no text and no tool call.
    // A compaction inside the step is the chat's compaction line too, done once
    // the step has moved past it; neither its request nor its summary is drawn.
    const own = turns.flatMap((t, i) =>
      t.parts[0].planStep === id && t.parts[0].compaction
        ? isCompactionTurn(t.parts[0])
          ? [<CompactionLine key={t.start} done={stepCompactionDone(messages, t.start, id)} />]
          : []
        : t.parts[0].planStep === id && isRetryNote(t.parts[0])
          ? [<VerificationLine key={t.start} message={t.parts[0]} />]
          : t.parts[0].planStep === id && isCheckIn(t.parts[0])
          ? isCheckInResume(t.parts[0])
            ? []
            : [<VerificationLine key={t.start} message={t.parts[0]} />]
          : t.parts[0].planStep === id && !onlyVerdict(t.parts) && t.parts[0].role !== "user" ? [bubble(t, i)] : [],
    );
    return own.length ? own : null;
  };
  const canClone = (!plan || plan.every((st) => st.status === "done")) && !runActive;
  // Only what the server lists is drawn (see actions.ts). The one thing the page
  // removes on its own is Send when no model is chosen; it adds nothing.
  const allowed: ReadonlySet<Action> = drawnActions(loaded, serverActions, !!model && !missingModel && !problem, runActive);
  // A plan from an earlier round is finished: the one thing it offers is Clone,
  // and only if the server lists it.
  const pastAllowed: ReadonlySet<Action> = pastPlanActions(allowed);
  const planCards = [
    ...threads.map((t) => ({
      anchor: t.anchor,
      card: (
        <ThreadNote
          key={`thread-${t.sessionId}`}
          summary={t.summary}
          view={noteView(t, threadStatuses[t.sessionId])}
          step={threadSteps[t.sessionId]}
          onOpen={() => openSession(t.sessionId, true, t.planId ?? "")}
          prompt={
            threadAsks[t.sessionId] && noteAskKind(threadAsks[t.sessionId].ask) === "answer" ? (
              <PendingPrompt ask={threadAsks[t.sessionId].ask} onDecide={threadAsks[t.sessionId].decide} onAlways={threadAsks[t.sessionId].always} />
            ) : undefined
          }
          needsYou={!!threadAsks[t.sessionId] && noteAskKind(threadAsks[t.sessionId].ask) === "open"}
          where={threadWhere[t.sessionId]}
        />
      ),
    })),
    ...pastPlans.map((p, i) => ({
      anchor: p.anchor,
      card: (
        <Box key={`past-${i}`} data-plan-card data-plan-id={p.planId ?? ""}>
          <PlanView
            steps={p.steps}
            summary={p.summary}
            context={p.context}
            details={stepTurns}
            formatTime={formatSeconds}
            allowed={pastAllowed}
            onClone={canClone ? () => clonePlan(p.steps, p.context, p.summary) : undefined}
          />
        </Box>
      ),
    })),
    ...(plan
      ? [
          {
            anchor: planAnchor,
            card: (
              <Box key="plan" data-plan-card data-current="true" data-plan-id={planId ?? ""}>
                <PlanView
                  steps={plan}
                  summary={planSummary}
                  context={planContext}
                  // Hidden only while this plan runs: a chat reply starting must
                  // not fold it away (the cards above a sent message would
                  // shrink and move it). planResult reads only the plan's own
                  // step messages, so a reply can't change it.
                  result={planRunning ? null : planResult(plan, messages)}
                  where={ownWhere}
                  running={runActive}
                  since={planRunning ? taskSince : null}
                  allowed={allowed}
                  onPause={planRunning ? () => showFailure(stopRunner(sessionId)) : undefined}
                  footer={<HeldElsewhereLine port={heldPort} sessionId={sessionId} inPlan canTakeOver={allowed.has("takeOver")} />}
                  counter={(since) => <Elapsed since={since} rate={streamRate} variant="caption" color="text.secondary" />}
                  onRun={allowed.has("run") || allowed.has("continue") ? runFromCard : undefined}
                  onChange={allowed.has("edit") ? (steps) => updateSession({ plan: steps }) : undefined}
                  proposal={planProposal}
                  proposalNote={planProposalNote}
                  onProposal={answerProposal}
                  details={stepTurns}
                  formatTime={formatSeconds}
                  onCancel={() => setConfirmCancelPlan(true)}
                  onClone={canClone ? () => clonePlan(plan, planContext, planSummary) : undefined}
                  prompt={
                    promptInPlan && shownPending ? (
                      <PendingPrompt ask={shownPending.ask} onDecide={shownPending.decide} onAlways={(k) => { shownPending.always(k); updateSession((s) => ({ autoApprove: { ...s.autoApprove, [k]: true } })); }} />
                    ) : undefined
                  }
                />
              </Box>
            ),
          },
        ]
      : []),
  ];
  // A plan step's failure shows on the step, which offers Continue.
  const lastFailedTurnIndex = lastUserTurn >= 0 && !turns[lastUserTurn].parts[0].planStep ? lastUserTurn : -1;
  const hasContext = messages.length > contextStart;
  const showIndicator = hasContext && !!prefs?.showContextMeter;

  // A click on the empty chat's suggestions: a starter is sent as the first
  // message of this chat; a todo is sent here too, as "Let's work on this
  // todo: <summary>" plus the description and notes saved with it. The todo's
  // own chat is only read for those (it is never opened or changed), and this
  // chat is already new and empty, so no history is cleared or cut. When it
  // can't go (no model, busy, the todo's chat can't be read, or you moved to
  // another chat meanwhile), the text is put in the message box instead.
  const startFromEmpty = async (start: Start) => {
    const action = startAction(start, { model: !!model && !!connector, busy: runActive });
    if (action.kind === "fill") return box.fill(action.text);
    let text = action.text;
    if (action.sessionId) {
      const from = sessionId;
      let todos: { id: string; summary: string; description: string; context?: string }[] | undefined;
      try {
        todos = (await getSession(action.sessionId)).todos;
      } catch {
        todos = undefined;
      }
      if (openId.current !== from) return;
      const settled = settleStart(action, !!todos, todos);
      if (settled.kind === "fill") return box.fill(settled.text);
      text = settled.text;
    }
    const sent = await send(text, undefined, () => {});
    if (!sent) box.fill(text);
  };

  return (
    <ChatLayout
      active={visible}
      narrow={narrow}
      maxWidth={CHAT_MAX_WIDTH}
      scrollRef={scrollRef}
      onScroll={onScroll}
      sidebar={
        <SessionsPanel
          sessions={sessions}
          currentId={sessionId}
          open={drawerMode ? drawerOpen : sessionsOpen}
          narrow={drawerMode}
          busy={false}
          attention={attention}
          inProgress={inProgress}
          onSelect={(id) => id !== sessionId && openSession(id)}
          onNew={newChat}
          onNewNested={newNested}
          onDelete={removeSession}
          onRename={renameSessionLocal}
          onGroup={groupSessionLocal}
          onClose={() => setDrawerOpen(false)}
          workEntries={workEntries}
          onFollowUp={followUpWork}
          jobs={jobList.jobs}
          onStopJob={stopJobFromList}
        />
      }
      top={
        <>
      {/* Floating toolbar in the top-right corner. Collapsing slides the
          controls away to the right (up, on phones); the expand, New chat
          and Settings buttons always stay. */}
      <Paper
        variant="outlined"
        sx={{
          position: "absolute",
          top: 8,
          right: 8,
          zIndex: "appBar",
          maxWidth: "calc(100% - 1rem)",
          display: "flex",
          alignItems: "center",
          borderRadius: 2,
          p: 0.5,
          overflow: "hidden",
          // Phones have no room beside the buttons, so the controls open
          // as a panel underneath them instead.
          ...(narrow && { flexWrap: "wrap", justifyContent: "flex-end" }),
          ...(narrow && toolbarOpen && { left: 8 }),
        }}
      >
        <Collapse
          // Remount on orientation change: MUI leaves the old direction's
          // inline size (e.g. height: 0) behind, which clips the controls.
          key={narrow ? "vertical" : "horizontal"}
          in={toolbarOpen}
          orientation={narrow ? "vertical" : "horizontal"}
          // Full width only while open, so the closed toolbar shrinks to its buttons.
          sx={narrow ? { order: 1, width: toolbarOpen ? "100%" : 0 } : undefined}
        >
          <Stack
            direction="row"
            spacing={2}
            useFlexGap
            sx={{
              alignItems: "center",
              whiteSpace: "nowrap",
              flexWrap: narrow ? "wrap" : "nowrap",
              ...(narrow ? { p: 1, pt: 1.5 } : { pl: 1.5, pr: 1 }),
            }}
          >
            <Box sx={{ minWidth: 0, maxWidth: "10rem", display: narrow ? "none" : "block" }}>
              <Typography variant="h6" sx={{ lineHeight: 1.2 }} noWrap>
                wicho
              </Typography>
            </Box>
            {/* A refusal that named the connection marks this picker in the
                error colour, with the server's words for it on hover (fieldMarks). */}
            <Tooltip title={marked.connectorId ?? ""} describeChild arrow>
            <TextField
              select
              size="small"
              error={!!marked.connectorId}
              // No visible label: the value says what it is. The name is for screen readers and hover.
              // Empty until the connections load, and when this chat's connection
              // was deleted: the user picks another, nothing is switched for them.
              value={loaded ? connector?.id ?? "" : ""}
              onChange={(e) => {
                const next = e.target.value;
                if (next === MANAGE_CONNECTIONS) {
                  location.hash = "#/settings/connectors";
                  return;
                }
                if (next === connector?.id) return;
                // Kept as the last used one, so a new chat starts on it. The
                // server stores the choice first (changeChoice), then the models
                // of the new connection load and its model is chosen.
                const c = (connectors ?? []).find((x) => x.id === next);
                void changeChoice("connectorId", next, () => {
                  setSavedModelsConnectorId(next);
                  setModels([]);
                  setConnectorId(next);
                }).then((ok) => {
                  if (ok && c && held.current) void chooseModelFor(c);
                });
              }}
              disabled={runActive || !envOpen}
              sx={{ width: narrow ? "100%" : 200 }}
              slotProps={{
                select: {
                  displayEmpty: true,
                  renderValue: () =>
                    !loaded ? null : connector ? (
                      connector.name || connector.kind
                    ) : (
                      <Typography component="span" color="text.secondary">
                        Choose a connection
                      </Typography>
                    ),
                  SelectDisplayProps: { "aria-label": "Connection", title: "Connection" },
                  MenuProps: MENU_PROPS,
                },
              }}
            >
              {(connectors ?? []).map((c) => (
                <MenuItem key={c.id} value={c.id}>
                  {c.name || c.kind}
                </MenuItem>
              ))}
              {/* Its own value, since a Select item picks one (see onChange). */}
              <MenuItem value={MANAGE_CONNECTIONS} sx={manageItemSx}>
                <Stack direction="row" spacing={1} sx={{ alignItems: "center", color: "text.secondary" }}>
                  <DnsOutlinedIcon fontSize="small" />
                  <span>Manage connections</span>
                </Stack>
              </MenuItem>
            </TextField>
            </Tooltip>
            {/* The same mark for a refusal that named the model. */}
            <Tooltip title={marked.model ?? ""} describeChild arrow>
            <TextField
              select
              size="small"
              error={!!marked.model}
              // No visible label: the value says what it is. The name is for screen readers and hover.
              // While the list is still loading, or the server can't be reached, the
              // chosen model isn't among the options: the menu then has no value (MUI
              // warns about one that isn't an option) and still shows the name.
              value={menuValue(loaded, model, models)}
              onChange={(e) => {
                const next = e.target.value;
                if (next === MANAGE_MODELS) location.hash = "#/settings/models";
                else void changeChoice("model", next, () => setModel(next));
              }}
              disabled={runActive || !envOpen}
              sx={{ width: narrow ? "100%" : 240 }}
              // The status chips are for the open menu; closed, just the name fits.
              // No padding under the list: Manage models' hover highlight then runs
              // to the menu's edge, and its text is centered in all the space below
              // its line (the padding read as part of it, so the text looked high).
              slotProps={{
                select: {
                  displayEmpty: true,
                  renderValue: () =>
                    shownModel(loaded, model) === null ? null : model || (
                      <Typography component="span" color="text.secondary">
                        Choose a model
                      </Typography>
                    ),
                  SelectDisplayProps: { "aria-label": "Model", title: "Model" },
                  MenuProps: MENU_PROPS,
                  onOpen: () => setModelMenuOpen(true),
                  onClose: () => setModelMenuOpen(false),
                },
              }}
            >
              {models.map((m) => {
                const loadBar = loadBarFor(m.status, liveLoads[m.id]);
                return (
                <MenuItem key={m.id} value={m.id}>
                  {/* Laid out like a row on the Models page. */}
                  <Stack direction="row" spacing={2} sx={{ alignItems: "center", width: "100%" }}>
                    <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                        <Typography sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>{m.id}</Typography>
                        {m.status !== "unknown" && (
                          <Chip
                            size="small"
                            label={loadChipLabel(m.status, loadBar)}
                            color={m.status === "loaded" ? "success" : "default"}
                            variant="outlined"
                          />
                        )}
                      </Stack>
                      <Typography variant="body2" color="text.secondary">
                        {m.contextSize ? `${m.contextSize.toLocaleString()}-token context` : "Context n/a"}
                        {m.source ? ` · ${m.source}` : ""}
                        {/* What it can do, as its server says: quiet icons, only for what it can. */}
                        <ModelBadgeIcons capabilities={m.capabilities} />
                      </Typography>
                      {lifecycleNote(m.capabilities) && (
                        <Typography variant="caption" color="warning.main">
                          {lifecycleNote(m.capabilities)}
                        </Typography>
                      )}
                    </Box>
                    {/* Load / Unload, like the Models page (deleting is only there).
                        Clicking it doesn't pick the model, and an empty space keeps
                        the icons lined up. */}
                    {m.status !== "unknown" && (
                      <Box onClick={(e) => e.stopPropagation()} sx={{ flexShrink: 0 }}>
                        {modelBusy === m.id || loadBar ? (
                          <Box sx={{ minWidth: "2.125rem", display: "flex", alignItems: "center", justifyContent: "center", gap: 1 }}>
                            {modelBusy === m.id && <CircularProgress size="1rem" />}
                            {loadBar && (
                              <Box sx={{ width: "7rem" }}>
                                <LoadingBar id={m.id} percent={loadBar.percent} />
                              </Box>
                            )}
                          </Box>
                        ) : m.status === "loaded" || m.status === "unloaded" ? (
                          <Tooltip title={m.status === "loaded" ? "Unload model" : "Load model"}>
                            <IconButton
                              size="small"
                              disabled={modelBusy !== null}
                              onClick={() => setModelLoaded(m.id, m.status !== "loaded")}
                              aria-label={`${m.status === "loaded" ? "Unload" : "Load"} ${m.id}`}
                            >
                              {m.status === "loaded" ? <StopIcon fontSize="small" /> : <PlayArrowIcon fontSize="small" />}
                            </IconButton>
                          </Tooltip>
                        ) : (
                          <Box sx={{ width: "2.125rem" }} />
                        )}
                      </Box>
                    )}
                  </Stack>
                </MenuItem>
                );
              })}
              {/* A Select item picks a value, so this one has its own (see onChange).
                  The icon is the Models page's, from Settings. */}
              <MenuItem value={MANAGE_MODELS} sx={manageItemSx}>
                <Stack direction="row" spacing={1} sx={{ alignItems: "center", color: "text.secondary" }}>
                  <ViewInArOutlinedIcon fontSize="small" />
                  <span>Manage models</span>
                </Stack>
              </MenuItem>
            </TextField>
            </Tooltip>
          </Stack>
        </Collapse>
        <Tooltip title={toolbarOpen ? "Hide toolbar" : `Show toolbar${model ? ` (${model})` : ""}`}>
          <IconButton onClick={() => setToolbarOpen(!toolbarOpen)}>
            {narrow ? (
              toolbarOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />
            ) : toolbarOpen ? (
              <ChevronRightIcon />
            ) : (
              <ChevronLeftIcon />
            )}
          </IconButton>
        </Tooltip>
        {/* New chat lives in the Sessions panel; here only while that's hidden.
            It comes first so the Sessions toggle and Settings never move. */}
        {!(drawerMode ? drawerOpen : sessionsOpen) && (
          <Tooltip title="New session">
            <span>
              <IconButton onClick={newChat}>
                <AddCommentIcon />
              </IconButton>
            </span>
          </Tooltip>
        )}
        <Tooltip title={(drawerMode ? drawerOpen : sessionsOpen) ? "Hide sessions" : "Show sessions"}>
          <IconButton onClick={() => (drawerMode ? setDrawerOpen(!drawerOpen) : setSessionsOpen(!sessionsOpen))}>
            <ViewSidebarOutlinedIcon />
          </IconButton>
        </Tooltip>
        <Tooltip title="Settings">
          <IconButton onClick={onOpenSettings}>
            <SettingsOutlinedIcon />
          </IconButton>
        </Tooltip>
      </Paper>

      <Dialog open={confirmCancelPlan} onClose={() => setConfirmCancelPlan(false)} maxWidth="xs">
        <DialogTitle>Discard this plan?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {planRunning ? "This stops the step that's running and removes" : "This removes"} the plan and its
            checklist. The steps' messages stay in the chat, and anything they already changed stays changed.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmCancelPlan(false)}>Keep it</Button>
          <Button color="error" variant="contained" onClick={cancelPlanConfirmed}>
            Discard plan
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={!!confirmDelete} onClose={() => setConfirmDelete(null)} maxWidth="xs">
        <DialogTitle>Delete this session?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            “{sessions.find((s) => s.id === confirmDelete)?.title ?? "This session"}” and its messages will be deleted.
            This can't be undone.
            {heldNested > 0 &&
              (heldNested === 1
                ? " Its 1 nested session will be deleted too."
                : ` Its ${heldNested} nested sessions will be deleted too.`)}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={deleteConfirmed}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>


        </>
        }
        messages={
        <Container maxWidth={false} ref={contentRef} sx={{ maxWidth: CHAT_MAX_WIDTH }}>
          <Stack spacing={2} ref={stackRef}>
            {/* With a plan, the note is at the bottom of the plan card instead. */}
            {!plan && <HeldElsewhereLine port={heldPort} sessionId={sessionId} canTakeOver={allowed.has("takeOver")} />}
            {/* The server says a restart was asked for (its `restart` event);
                the component clears itself when the new server says idle. */}
            <RestartNotice />
            {/* The server's update-check says its built bundle is a different
                one than the bundle this page loaded: reload for the new version.
                Pinned and never self-clearing, like the restart banner. */}
            <BundleNotice />
            {connector === null ? (
              <Stack spacing={2} sx={{ alignItems: "center", mt: 8 }}>
                {(connectors ?? []).length === 0 ? (
                  <>
                    <Typography color="text.secondary">No llama server is set up yet.</Typography>
                    <Button variant="contained" onClick={onOpenSettings}>
                      Add one in Settings
                    </Button>
                  </>
                ) : (
                  // This chat's saved connection was deleted: nothing is switched
                  // for the user; they pick another in the Connection menu.
                  <Typography color="text.secondary" sx={{ textAlign: "center" }}>
                    This chat's connection, {connectorId}, no longer exists. Nothing was sent, and the chat's connection was left
                    unchanged. Pick another one in the Connection menu, or add it back in Settings.
                  </Typography>
                )}
              </Stack>
            ) : (
              // The session is still being read until `loaded`, so without it the
              // empty-chat screen would flash before the real messages.
              null
            )}
            {turns.map(
              (t, i) =>
                // A plan step's turns show under the step instead, waiting
                // dots included; the step's spinner shows progress here.
                !t.parts[0].planStep &&
                // The summary reply of a compaction is its own turn; the one line
                // above stands for it, so it is not drawn.
                !(t.parts[0].compaction && t.parts[0].role === "assistant") && (
                  <Fragment key={t.start}>
                    {cardsBefore(t.start, false)}
                    {isCompactionTurn(t.parts[0]) ? (
                      // A compaction is one line: "Compaction in progress" until the
                      // summary is complete (the history start has reached it), then
                      // "Session compacted". Neither its request nor the summary is drawn.
                      <>
                        {cardsBefore(t.start, true)}
                        <CompactionLine done={contextStart >= t.start} />
                      </>
                    ) : isAppWritten(t.parts[0]) ? (
                      // The verification correction is one line between the
                      // reply it verified and the corrected reply; the
                      // instruction sent to the model is not drawn. A progress
                      // check-in is the same line; the loop's "go on" after a
                      // check-in answer draws nothing.
                      <>
                        {t.start === contextStart && contextStart > 0 && <ContextDivider summarized={false} />}
                        {cardsBefore(t.start, true)}
                        {!isCheckInResume(t.parts[0]) && <VerificationLine message={t.parts[0]} />}
                      </>
                    ) : (
                      <>
                        {t.start === contextStart && contextStart > 0 && <ContextDivider summarized={false} />}
                        {cardsBefore(t.start, true)}
                        {bubble(t, i)}
                      </>
                    )}
                    {planCards.filter((c) => slot(c.anchor).after === t.start).map((c) => c.card)}
                  </Fragment>
                ),
            )}
            {cardsBefore("end", false)}
            {/* An older chat whose history start was set after its last message
                (Clear context, which no longer exists): the divider goes at the end. */}
            {contextStart > 0 && contextStart === messages.length && <ContextDivider summarized={false} />}
            {cardsBefore("end", true)}
            {planCards.filter((c) => slot(c.anchor).lost).map((c) => c.card)}
            {/* Messages sent to the running plan that no step has seen yet:
                they join the chat when their step starts. */}
            {runnerView?.notes.map((n) => (
              <Box key={n.id} sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5 }}>
                <Paper sx={{ px: 2, py: 1.5, maxWidth: "100%", bgcolor: "primary.main", color: "primary.contrastText", opacity: 0.6 }}>
                  <Typography sx={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{n.text}</Typography>
                </Paper>
                <Typography variant="caption" color="text.secondary">
                  Step {n.step} will see this when it starts
                </Typography>
              </Box>
            ))}
            {shownPending && !promptInPlan && (
              <PendingPrompt ask={shownPending.ask} onDecide={shownPending.decide} runKind={runnerView?.kind} onAlways={(k) => { shownPending.always(k); updateSession((s) => ({ autoApprove: { ...s.autoApprove, [k]: true } })); }} />
            )}
            {/* Messages sent during the reply, waiting their turn (or paused). */}
            <QueuedMessages
              items={queue}
              paused={queuePaused}
              reason={pausedReason(failed)}
              sessionId={sessionId}
              box={box}
              replyRunning={runActive}
              onEdit={(item) => void editQueued(item)}
              onRemove={(item) => void removeQueued(item)}
              onSendNext={() => void sendNextQueued()}
              onClear={() => void clearQueue()}
            />
            {notLoaded && (
              <Alert severity="info">
                {notLoaded} isn't loaded, so nothing was sent. Load it with ▶ in the model menu (it takes a moment and
                uses the server's memory), or pick a model that's loaded.
              </Alert>
            )}
            {problem?.kind === "unreachable" && (
              <NoticeAlert
                severity="warning"
                actions={
                  <Button size="small" variant="contained" color="warning" onClick={() => connector && refreshModels(connector)}>
                    Try again
                  </Button>
                }
              >
                The connection {problem.name} can't be reached. Nothing was sent, and the chat's connection and model were left
                unchanged. Check that its server is running, then try again, or pick another connection in the Connection menu.
              </NoticeAlert>
            )}
            {missingModel && (
              <Alert severity="warning">
                This chat's model, {missingModel}, is not in the list that {connector?.name ?? "its connection"} gave. Nothing was
                sent, and the chat's model was left unchanged. Pick another model in the model menu, or check that the server has{" "}
                {missingModel}.
              </Alert>
            )}
            {folderNotice(folderProblems) && <Alert severity="warning">{folderNotice(folderProblems)}</Alert>}
            {error && (
              <ErrorBanner
                error={error}
                fromRun={"fromRun" in error && error.fromRun === true}
                onTryAgain={error.kind === "transient" && recheckAction(error.recheck) ? reloadAll : undefined}
                onDismiss={() => setErrors((s) => dismissVisible(s, openId.current))}
              />
            )}
          </Stack>
          {/* Room for a just-sent message to reach the top (see pinRef). Its
              height is measured from the page, so it is in px; 0 draws nothing. */}
          <Box ref={spacerEl} aria-hidden data-pin-spacer style={{ height: `${spacer}px` }} />
        </Container>
        }
        // The empty chat: the heading, the creature (hangs above the heading)
        // and the suggestions. A short area (the phone keyboard open) pushes
        // the creature out of view first.
        anchored={
          connector !== null &&
          loaded &&
          messages.length === 0 && (
            <>
              <Typography
                variant="h3"
                sx={{
                  textAlign: "center",
                  fontWeight: 500,
                  fontSize: { xs: "2.25rem", sm: "3rem" },
                }}
              >
                How can I help you?
              </Typography>
              <EmptyChatCreature />
              <EmptyChatSuggestions onStart={startFromEmpty} onOpenSession={openSession} />
            </>
          )
        }
        floating={
          moreBelow && messages.length > 0 && (
            <Tooltip title="Jump to the latest and keep following">
              <Fab size="small" color="primary" onClick={toBottom} sx={{ mt: -5 }} aria-label="Jump to the latest">
                <KeyboardArrowDownIcon />
              </Fab>
            </Tooltip>
          )
        }
        composer={
        <>
          <UsageWarning refreshKey={turnRunning} sx={{ mb: 1 }} />
          {/* The jobs tab and the box are one group: the tab takes the box's
              focus border, so the two keep one outline. Only the box's focus
              counts, not a tap on the tab's own buttons. */}
          <Box sx={{ [`&:has(> [${JOBS_TAB_ATTR}] ~ :focus-within) > [${JOBS_TAB_ATTR}]`]: { borderColor: "primary.main" } }}>
          <JobsTab key={sessionId} chatId={sessionId} jobs={session.jobs} onStop={stopChatJob} />
          <Composer
            box={box}
            sessionId={sessionId}
            enterSends={!narrow}
            placeholder={planRunning ? (tellPlan ? "Message the plan" : "Ask a side question") : "Message"}
            onSend={send}
            onEditLast={editLast}
            editing={stillEditing}
            onCancelEdit={() => setEditing(null)}
            reply={pendingReply}
            onCancelReply={() => setReplyTarget(null)}
            noImages={modelCapabilities?.images === false ? model : undefined}
            toolsNote={<NoToolsNote kind={connector?.kind} capabilities={modelCapabilities} model={model} />}
            // Stop here is for a reply that is streaming. A plan run is paused
            // from its card, and the box keeps Send for messages to it.
            onStop={turnRunning ? () => showFailure(stopRunner(sessionId)) : undefined}
            // Held down (or tapped again while stopping): also cuts short a running tool call.
            onStopAll={turnRunning ? () => showFailure(stopRunner(sessionId, { force: true })) : undefined}
            stopping={turnRunning && !!runnerView?.stopping}
            disabled={!allowed.has("send")}
            planRunning={planRunning}
            tellPlan={tellPlan}
            onTellPlan={setTellPlan}
            // Stops only the side question being answered; the plan goes on.
            onStopAside={asideRunning ? () => showFailure(stopAside(sessionId)) : undefined}
            folder={
              <FolderChip
                workingDir={workingDir}
                // The chat has started: a change goes in as a chat update, not the
                // system prompt. Not read-only: `locked` (a run, or the server not
                // offering the change) is the only thing that disables the picker.
                frozen={folderIsFrozen(fixedPromptDir)}
                attachments={attachments}
                locked={attachmentsLocked}
                onSetWorkingDir={changeWorkingDir}
                onAttach={attach}
                onDetach={(p) => changeAttachments((as) => as.filter((x) => x.path !== p))}
                checkCommand={(workingDir && toolContext.checkCommands[workingDir]) || ""}
                onSetCheckCommand={(folder, command) =>
                  setCheckCommand(folder, command)
                    .then(() => setContextVersion((v) => v + 1))
                    .catch((e) => showGlobalError(e.message))
                }
              />
            }
            persona={
              PERSONA_PICKER_IN_CHAT && personaList && (personaList.personas.length > 1 || personaList.problems.length > 0) && (
                <PersonaPicker
                  personas={personaList.personas}
                  chosen={persona ?? toolContext.persona ?? personaList.defaultPersona}
                  toolsOn={toolsOn}
                  fixed={personaIsFixed({ messages, promptDir: fixedPromptDir })}
                  problems={personaList.problems.map((p) => `${p.file}: ${p.message}`)}
                  onChoose={(name) => updateSession((s) => ({ persona: withChosenPersona(s, name).persona }))}
                />
              )
            }
            approvals={<ApprovalsMarker autoApprove={autoApprove} onChange={changeAutoApprove} />}
            context={
              showIndicator && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  {/* Hidden on the empty new-chat screen: there is nothing to count yet. */}
                  {loaded && messages.length > 0 && <ChatUsageButton sessionId={sessionId} refreshKey={usageKey} />}
                  <ContextIndicator
                    sessionId={sessionId}
                    usage={usage}
                    contextSize={models.find((m) => m.id === model)?.contextSize}
                    onCompact={compactNow}
                    cannotCompact={
                      !connector || !model
                        ? "Pick a server and a model first: the model writes the summary."
                        : messages.length - contextStart <= 2
                          ? "Nothing to summarize yet."
                          : null
                    }
                    disabled={runActive}
                  />
                </Box>
              )
            }
          />
          </Box>
        </>
      }
    />
  );
}

// The message box: one rounded container with, above the text (only when
// present), the reply card, image previews and the Ask / Tell the plan switch;
// then the text; then a bottom row with the image button and the folder chip on
// the left, and the approvals marker, the context ring and a round Send (Stop
// while a reply runs) on the right. The same on every screen size. What's typed
// lives in the chat's message box store (messageBox.ts), which only this and the
// Edit buttons read: kept in Chat's state, every keystroke redrew the whole chat,
// about 100 ms each in a 300-message one.
function Composer({
  box,
  sessionId,
  placeholder,
  onSend,
  onEditLast,
  editing,
  onCancelEdit,
  onStop,
  onStopAll,
  stopping,
  disabled,
  folder,
  persona,
  approvals,
  context,
  enterSends,
  planRunning,
  tellPlan,
  onTellPlan,
  onStopAside,
  reply,
  onCancelReply,
  noImages,
  toolsNote,
}: {
  // The line that says the model gets no tools (draws nothing otherwise).
  toolsNote?: React.ReactNode;
  // The chosen model's name when it says it can't read images, else undefined.
  // The paperclip is off then, pasted and dropped images are refused with a
  // note, and images already in the box say they won't be sent.
  noImages?: string;
  // The response the message replies to: a card above the box shows its first
  // lines, and a new `n` focuses the box. Closing the card calls onCancelReply.
  reply?: { text: string; n: number } | null;
  onCancelReply?: () => void;
  // Whether Enter sends (a wide screen). Otherwise Enter starts a new line and
  // the button sends (a phone's keyboard has no Shift).
  enterSends: boolean;
  // What is in the box, and the chat whose draft it is (see messageBox.ts).
  // The chat puts text in it with box.fill, and the box then takes focus.
  box: MessageBox;
  // The chat that is open: its draft is what the box shows.
  sessionId: string;
  placeholder: string;
  // Resolves to whether the message went. `accepted` is called as soon as the
  // send is certain to start (never for a refused one), so the box can clear
  // before the server has answered; a false result then means it failed.
  onSend: (text: string, images: PendingImage[] | undefined, accepted: () => void) => Promise<boolean>;
  // The up arrow in an empty box: puts the last message you sent in the box to
  // edit. Returns whether there was one to take.
  onEditLast: () => boolean;
  // Whether the box holds your last message to replace, and how to give that
  // up (the box is emptied here, Chat forgets the edit).
  editing: boolean;
  onCancelEdit: () => void;
  // Stops the reply that is streaming; Send turns into Stop while it is set.
  onStop?: () => void;
  // Stop everything: also cuts short a tool call that is running (see StopButton).
  onStopAll?: () => void;
  // Stop was sent and the reply is finishing a tool call that is running.
  stopping?: boolean;
  disabled: boolean;
  // Whether a plan is running (attach button disabled with explanation).
  planRunning: boolean;
  // While a plan runs: whether a message goes to the plan (Tell the plan) or is
  // a side question (Ask, the default), and the switch between them.
  tellPlan: boolean;
  onTellPlan: (tell: boolean) => void;
  // While a side question is being answered: ends it, and only it. The box
  // stays usable meanwhile (Enter still sends).
  onStopAside?: () => void;
  // The folder chip, the approvals marker and the context ring, drawn in the bottom row.
  folder: ReactNode;
  // The persona picker, or its read-only label once the chat has started.
  persona: ReactNode;
  approvals: ReactNode;
  context: ReactNode;
}) {
  // The box's text and images. Opening another chat shows its draft (the chat
  // tells the store), and every change of the text is kept as that chat's
  // draft, so a refresh brings it back. The text is read for the chat that is
  // open: a change made while another chat was opened meanwhile (a send ending
  // after the switch, a voice transcription) belongs to the chat it was made
  // in, so the box's own text is not shown here.
  // The snapshot is the same object until the box or this chat's text changes:
  // a new object on every read would make React redraw without end.
  const shown = useRef<{ base: ReturnType<MessageBox["get"]>; text: string; value: ReturnType<MessageBox["get"]> } | null>(null);
  const readBox = () => {
    const base = box.get();
    const text = box.textFor(sessionId);
    if (!shown.current || shown.current.base !== base || shown.current.text !== text) {
      shown.current = { base, text, value: { ...base, text } };
    }
    return shown.current.value;
  };
  const { text, images: pendingImages, documents: pendingDocuments } = useSyncExternalStore(box.subscribe, readBox);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Visual cue when a file is being dragged over the composer.
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Text the chat puts in the box (Edit, the up arrow, a suggestion) is for
  // changing, so the cursor goes there.
  useEffect(() => box.onFill(() => inputRef.current?.focus()), [box]);
  // Replying to a response puts the cursor in the box.
  useEffect(() => {
    if (reply) inputRef.current?.focus();
  }, [reply?.n]);
  // From the tap until the message has gone (or been refused): the button shows
  // it, and a second tap or Enter doesn't send the text again. The box clears
  // as soon as the send is accepted, and gets the text back if it fails.
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  // Drop/paste helpers: validate, resize, store; revoke on remove.
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!refused) return;
    const t = setTimeout(() => setRefused(false), 6000);
    return () => clearTimeout(t);
  }, [refused]);
  // Why a text file or PDF wasn't added (unreadable, scanned PDF, ...).
  const [documentError, setDocumentError] = useState<string | null>(null);
  useEffect(() => {
    if (!documentError) return;
    const t = setTimeout(() => setDocumentError(null), 8000);
    return () => clearTimeout(t);
  }, [documentError]);
  // Voice transcription error: shown briefly under the box.
  const [voiceError, setVoiceError] = useState<string | null>(null);
  useEffect(() => {
    if (!voiceError) return;
    const t = setTimeout(() => setVoiceError(null), 8000);
    return () => clearTimeout(t);
  }, [voiceError]);
  const noImagesRef = useRef(noImages);
  noImagesRef.current = noImages;
  // Voice recording: records audio via MediaRecorder, sends to whisper, inserts
  // the transcribed text into the box. Stops on send, chat switch, or unmount.
  const voice = useVoiceRecorder({
    onTranscribed: (text) => {
      box.setText(text);
    },
  });
  // Mirror the hook's error into the component's error state for display.
  useEffect(() => {
    setVoiceError(voice.error);
  }, [voice.error]);
  // Stop recording when a new chat is opened (sessionId on the box changes).
  useEffect(() => {
    voice.stopRecording();
  }, [box.sessionId(), voice.stopRecording]);
  const addImages = useCallback(async (files: FileList) => {
    const images: PendingImage[] = [];
    const documents: PendingDocument[] = [];
    const problems: string[] = [];
    for (const file of Array.from(files)) {
      if (!isImageFile(file)) {
        if (!isDocumentFile(file)) continue;
        try {
          documents.push(await prepareDocument(file));
        } catch (err) {
          problems.push(err instanceof Error ? err.message : `"${file.name}" couldn't be read.`);
        }
        continue;
      }
      // Not for a model that can't read them: say so instead of adding it.
      if (noImagesRef.current !== undefined) {
        setRefused(true);
        return;
      }
      try {
        const { blob, preview } = await prepareImage(file);
        images.push({ blob, preview, name: file.name });
      } catch {
        // unsupported type – silently skip
      }
    }
    if (images.length) box.setImages([...box.get().images, ...images]);
    if (documents.length) box.setDocuments([...box.get().documents, ...documents]);
    setDocumentError(problems.length ? problems.join(" ") : null);
  }, [box]);
  const removeImage = useCallback((index: number) => {
    const next = [...box.get().images];
    revokePreview(next[index].preview);
    next.splice(index, 1);
    box.setImages(next);
  }, [box]);
  const removeDocument = useCallback((index: number) => {
    const next = [...box.get().documents];
    next.splice(index, 1);
    box.setDocuments(next);
  }, [box]);
  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      if (e.dataTransfer.files.length) addImages(e.dataTransfer.files);
    },
    [addImages],
  );
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(true);
  }, []);
  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  }, []);
  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (e.clipboardData.files.length) addImages(e.clipboardData.files);
    },
    [addImages],
  );
  const send = async () => {
    // Stop recording before sending so the mic is released.
    voice.stopRecording();
    const t = text.trim();
    // Images in the box stay there when the model can't read them: the text
    // goes alone, and the box said so (see unsentImages).
    const sentImages = noImages !== undefined ? [] : pendingImages;
    const sentDocuments = pendingDocuments;
    if (!t && !sentImages.length && !sentDocuments.length) return;
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    const sentFrom = box.sessionId();
    try {
      // The box empties as soon as the send is accepted, without waiting for
      // the server. Previews stay alive until the outcome is known, so a
      // refused send can put them back (see submitDraft).
      await submitDraft({
        text: t,
        images: sentImages,
        stillShown: () => box.sessionId() === sentFrom,
        // The files are inlined here, once, so a normal send, a queued one and
        // an edited one all carry them (see composeMessage).
        send: (accepted) => onSend(composeMessage(t, sentDocuments), sentImages.length ? sentImages : undefined, accepted),
        // setTextFor changes only the draft when another chat was opened
        // meanwhile, so that chat's box is left alone.
        clear: () => {
          box.setTextFor(sentFrom, "");
          if (sentImages.length) box.setImages([]);
          if (sentDocuments.length) box.setDocuments([]);
        },
        restore: () => {
          box.setTextFor(sentFrom, text);
          if (sentImages.length) box.setImages(sentImages);
          if (sentDocuments.length) box.setDocuments(sentDocuments);
        },
        // It went: that chat's draft is gone, the previews are revoked, and the
        // box is cleared unless another chat was opened meanwhile.
        done: () => {
          sentImages.forEach((img) => revokePreview(img.preview));
          if (sentImages.length) box.setImages([]);
          if (sentDocuments.length) box.setDocuments([]);
          box.setTextFor(sentFrom, "");
          // The sent chat is no longer an unsent new one; the next "New session"
          // starts a fresh box (see newChat). Another chat's send leaves the
          // remembered id alone.
          if (sentFrom === loadLastNewId()) clearLastNewId();
        },
      });
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
  // Gives up editing the last message: the box is emptied, nothing is sent.
  const cancelEdit = () => {
    onCancelEdit();
    box.setText("");
    pendingImages.forEach((img) => revokePreview(img.preview));
    box.setImages([]);
    box.setDocuments([]);
  };
  const canSend = (!!text.trim() || (pendingImages.length > 0 && noImages === undefined) || pendingDocuments.length > 0) && !disabled && !sending;
  // The round button is the mic while the box is empty, and Send once anything is in it. It stays the mic while recording or transcribing, and Send while a send is under way.
  const hasDraft = !!text.trim() || pendingImages.length > 0 || pendingDocuments.length > 0;
  const showMic = voice.isSupported && !sending && (voice.isRecording || voice.isTranscribing || !hasDraft);
  const attach = attachButton({ images: noImages === undefined ? undefined : false, model: noImages, planRunning });
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 0.5,
        px: 1.5,
        pt: 1,
        pb: 0.75,
        bgcolor: "background.paper",
        border: "1px solid",
        borderColor: "divider",
        borderRadius: 4,
        "&:focus-within": { borderColor: "primary.main" },
        // An outline takes no room, so the box keeps its size and place when a file is dragged over it.
        outline: dragOver ? "2px dashed" : "none",
        outlineColor: (t) => t.palette.primary.main,
        outlineOffset: "-2px",
      }}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onPaste={onPaste}
    >
      {/* While your last message is in the box to replace: says so, with a way out. */}
      {editing && (
        <Stack direction="row" sx={{ alignItems: "center", alignSelf: "flex-start" }}>
          <Typography variant="caption" color="text.secondary">
            Editing your last message
          </Typography>
          <IconButton
            size="small"
            aria-label="Cancel editing"
            title="Cancel editing (Esc)"
            onClick={cancelEdit}
            disabled={sending}
            sx={{ ml: 0.5, p: 0.25, color: "text.secondary" }}
          >
            <CloseIcon fontSize="inherit" />
          </IconButton>
        </Stack>
      )}
      {/* The response being replied to: its first lines, with a close button. */}
      {reply && (
        <Stack
          direction="row"
          spacing={0.5}
          sx={{ alignItems: "flex-start", pl: 1, borderLeft: "3px solid", borderColor: "primary.main", color: "text.secondary" }}
        >
          <ReplyOutlinedIcon fontSize="small" sx={{ mt: 0.25, flexShrink: 0 }} />
          <Typography
            variant="body2"
            title="The response you are replying to"
            sx={{
              flexGrow: 1,
              minWidth: 0,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: 3,
              overflow: "hidden",
              maxHeight: "4.5rem",
            }}
          >
            {reply.text}
          </Typography>
          <IconButton aria-label="Cancel reply" size="small" onClick={onCancelReply} sx={{ flexShrink: 0 }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Stack>
      )}
      {/* Image previews and document chips: hidden when nothing is attached. */}
      {(pendingImages.length > 0 || pendingDocuments.length > 0) && (
        <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5, alignItems: "center" }}>
          {pendingDocuments.map((doc, i) => (
            <Chip
              key={`${doc.name}-${i}`}
              icon={<InsertDriveFileOutlinedIcon fontSize="small" />}
              label={doc.truncated ? `${doc.name} (cut)` : doc.name}
              title={doc.truncated ? `${doc.name}: too long, only the start is sent` : doc.name}
              size="small"
              variant="outlined"
              onDelete={() => removeDocument(i)}
              deleteIcon={<CloseIcon aria-label={`Remove ${doc.name}`} />}
              sx={{ maxWidth: "14rem" }}
            />
          ))}
          {pendingImages.map((img, i) => (
            <Box
              key={img.preview}
              sx={{
                position: "relative",
                width: "5rem",
                height: "5rem",
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 0.5,
                overflow: "hidden",
                flexShrink: 0,
              }}
            >
              <img
                src={img.preview}
                alt={img.name}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
              <IconButton
                size="small"
                aria-label={`Remove ${img.name}`}
                onClick={() => removeImage(i)}
                sx={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  bgcolor: "background.paper",
                  "&:hover": { bgcolor: "background.paper" },
                  p: 0,
                }}
              >
                <CloseIcon fontSize="small" />
              </IconButton>
            </Box>
          ))}
        </Stack>
      )}
      {toolsNote}
      {/* Images added before the model changed to one that can't read them, or one just refused. */}
      {noImages !== undefined && pendingImages.length > 0 && (
        <Typography variant="caption" color="warning.main" role="status">
          {unsentImages(pendingImages.length, noImages)}
        </Typography>
      )}
      {refused && noImages !== undefined && (
        <Typography variant="caption" color="warning.main" role="status">
          {refusedImages(noImages)}
        </Typography>
      )}
      {documentError && (
        <Typography variant="caption" color="warning.main" role="status">
          {documentError}
        </Typography>
      )}
      {voiceError && (
        <Typography variant="caption" color="error.main" role="status">
          {voiceError}
        </Typography>
      )}
      {/* Hidden file picker, triggered by the attach button. */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,text/*,application/pdf,application/json,.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.log,.xml,.yaml,.yml,.toml,.ini,.cfg,.conf,.html,.htm,.css,.js,.mjs,.ts,.tsx,.jsx,.py,.rb,.go,.rs,.java,.c,.h,.cpp,.sh,.sql,.tex,.rtf"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) addImages(e.target.files);
          e.target.value = "";
        }}
      />
      {/* While a plan runs: where the message goes. */}
      {planRunning && (
        <ChoiceToggle
          value={tellPlan ? "tell" : "ask"}
          onChange={(v) => onTellPlan(v === "tell")}
          label="Where the message goes"
          choices={[
            { value: "ask", label: "Ask", title: "A side question: answered now, beside the plan, which never sees it. It can only read." },
            { value: "tell", label: "Tell the plan", title: "A message to the plan: the next step sees it." },
          ]}
        />
      )}
      <TextField
        fullWidth
        multiline
        variant="standard"
        minRows={1}
        maxRows={8}
        placeholder={placeholder}
        inputRef={inputRef}
        value={text}
        slotProps={{ htmlInput: { readOnly: sending || voice.isRecording || voice.isTranscribing }, input: { disableUnderline: true } }}
        onChange={(e) => box.setText(e.target.value)}
        onKeyDown={(e) => {
          // Enter sends on a wide screen; Shift+Enter makes a new line. On a phone
          // Enter makes the new line and the button sends.
          if (e.key === "Enter" && !e.shiftKey && enterSends && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
          // Esc while editing the last message gives the edit up. Used here, so
          // the window-level Esc handlers (stop a reply) see it as handled; when
          // not editing it is left alone and still stops a running reply.
          if (e.key === "Escape" && editing && !sending && !e.nativeEvent.isComposing) {
            e.preventDefault();
            cancelEdit();
            return;
          }
          // Up arrow in an empty box takes the last message back to edit. With
          // anything in the box, or a modifier held, it moves the caret as usual.
          if (
            e.key === "ArrowUp" &&
            !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
            !e.nativeEvent.isComposing &&
            text === "" && !pendingImages.length && !pendingDocuments.length && !sending
          ) {
            if (onEditLast()) e.preventDefault();
          }
        }}
      />
      {/* Bottom row: image button and folder at the left; approvals, context and Send at the right. */}
      <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
        {/* Attach images. Not while a plan runs (a message to it is text only), nor for a model that can't read them. */}
        <Tooltip title={attach.title}>
          <span>
            <IconButton
              aria-label="Attach images"
              size="small"
              onClick={() => fileInputRef.current?.click()}
              disabled={attach.disabled || disabled || sending}
              // The button's padding (5px) and the glyph's own gap (3px) are pulled back so the icon's left edge lines up with the text above.
              sx={{ color: "text.secondary", ml: -1 }}
            >
              <AttachFileIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        {/* Insecure context note: only show on non-iOS browsers where the user might expect the mic to work. iOS browsers always hide it silently since MediaRecorder requires a secure context there too. */}
        {!voice.isSupported && !/iPhone|iPad|iPod/.test(window.navigator.userAgent) && (
          <Typography variant="caption" color="text.secondary" sx={{ alignSelf: "flex-end" }}>
            Voice input requires a secure connection (HTTPS or localhost)
          </Typography>
        )}
        <Box sx={{ minWidth: 0, flexShrink: 1 }}>{folder}</Box>
        <Box sx={{ minWidth: 0, flexShrink: 1 }}>{persona}</Box>
        <Box sx={{ flexGrow: 1 }} />
        {approvals}
        {context}
        {/* Only while recording: throws the audio away instead of putting its text in the box. */}
        {voice.isRecording && (
          <Tooltip title="Cancel recording">
            <IconButton aria-label="Cancel recording" size="small" onClick={voice.cancelRecording} sx={{ color: "error.main", border: 1, borderColor: "error.main", "&:hover": { bgcolor: "action.hover" } }}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        {/* While a reply streams, the Stop button and the mic/send button sit side by side:
            on a phone there is no Enter key, so the send button is the only way to queue a message. */}
        {(onStop || onStopAside) && (
          <StopButton
            title={onStop ? "Stop the reply (Esc)" : "Stop the side question (the plan goes on)"}
            label={onStop ? "Stop" : "Stop the side question"}
            onStop={(onStop ?? onStopAside)!}
            onStopAll={onStop ? onStopAll : undefined}
            stopping={!!onStop && stopping}
            sx={{ ...roundButtonSx, border: 1, borderColor: "error.main", color: "error.main", "&:hover": { bgcolor: "action.hover" } }}
          />
        )}
        {showMic ? (
          // Nothing typed: the round button records a voice message. It turns into Send as soon as there is something to send.
          <Tooltip title={voice.isRecording ? "Stop recording" : voice.isTranscribing ? "Transcribing…" : "Record voice message"}>
            <span>
              <IconButton
                aria-label={voice.isRecording ? "Stop recording" : "Record voice message"}
                onClick={() => {
                  if (voice.isRecording) {
                    voice.stopRecording();
                  } else {
                    voice.startRecording();
                  }
                }}
                disabled={disabled || voice.isTranscribing}
                sx={{
                  ...roundButtonSx,
                  bgcolor: "primary.main",
                  color: "primary.contrastText",
                  "&:hover": { bgcolor: "primary.dark" },
                  "&.Mui-disabled": voice.isTranscribing
                    ? { bgcolor: "primary.main", color: "primary.contrastText" }
                    : { bgcolor: "action.disabledBackground", color: "action.disabled" },
                  ...(voice.isRecording
                    ? {
                        bgcolor: "error.main",
                        "&:hover": { bgcolor: "error.dark" },
                        animation: `${micPulse} 1.5s infinite`,
                        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
                      }
                    : {}),
                }}
              >
                {voice.isTranscribing ? <CircularProgress size="1.25rem" color="inherit" /> : <MicIcon fontSize="small" />}
              </IconButton>
            </span>
          </Tooltip>
        ) : (
          <Tooltip title={enterSends ? "Send (Enter)" : "Send"}>
            <span>
              <IconButton
                aria-label={sending ? "Sending" : "Send"}
                aria-busy={sending}
                onClick={send}
                disabled={!canSend}
                sx={{
                  ...roundButtonSx,
                  bgcolor: "primary.main",
                  color: "primary.contrastText",
                  "&:hover": { bgcolor: "primary.dark" },
                  // Busy keeps the button's colour, so it reads as working, not as unavailable.
                  "&.Mui-disabled": sending
                    ? { bgcolor: "primary.main", color: "primary.contrastText" }
                    : { bgcolor: "action.disabledBackground", color: "action.disabled" },
                }}
              >
                {sending ? <CircularProgress size="1.25rem" color="inherit" /> : <SendIcon fontSize="small" />}
              </IconButton>
            </span>
          </Tooltip>
        )}
      </Stack>
    </Box>
  );
}

const roundButtonSx = { width: "2.25rem", height: "2.25rem", flexShrink: 0 };

// How each kind of note under a reply looks. Keyed by the kind's id, so a kind
// added to the table (replyNoteKinds.ts) does not compile until it has a style.
// Which boxes show, their labels and the Do it button come from the helper in
// agent/replyNotes.ts.
const NOTE_STYLES: Record<NoteKindId, { icon?: ReactNode; label: SxProps<Theme>; text: SxProps<Theme> }> = {
  // A lightbulb in the info colour and text at full strength. The box itself
  // is drawn by the Panel (Panel.tsx).
  idea: {
    icon: <LightbulbOutlinedIcon sx={{ mt: 0.125, flexShrink: 0, color: "info.main" }} />,
    label: { fontWeight: 700, color: "info.main" },
    text: {},
  },
  // Loud: warning-coloured bold label; the text under it is regular weight.
  action: {
    label: { fontWeight: 700, color: "warning.main" },
    text: {},
  },
};

// A box the user marked done looks the same whatever its kind: the shared done
// mark (StatusMark.tsx, the one "done" look in the UI), a bold label in the normal
// text colour, and muted text. The box itself stays the quiet grey of the Panel.
const DONE_STYLE: { icon: ReactNode; label: SxProps<Theme>; text: SxProps<Theme> } = {
  icon: <StatusIcon kind="done" fontSize="small" sx={{ flexShrink: 0 }} />,
  label: { fontWeight: 700 },
  text: { color: "text.secondary" },
};

// One bubble per turn: a user message, or every assistant step of one reply
// (thinking, tool calls, text) in the order they happened.
//
// Exported for tests only (reasoningStreamingTurn.test.tsx renders a whole turn
// to check what the chat draws while a round thinks): nothing outside this file
// uses it.
export const MessageBubble = memo(function MessageBubble({
  start,
  parts,
  projectInstructions,
  streaming,
  toolResults,
  renderMarkdown,
  showModelName,
  showSteps,
  failed,
  endedBy,
  connectorName,
  onResend,
  resendDisabled,
  onEdit,
  box,
  since,
  rate,
  sessionId,
  replyRunning,
  onDoIt,
  onNoteDone,
  todos,
  onAddTodo,
  onMakePlan,
  onReply,
  onVerify,
  verifying,
  retried,
}: {
  // The reply's last round ended with no text and no tool call, and the loop's
  // note follows it: the request was sent again without it (EndedEmptyNote).
  retried?: boolean;
  // Reply to this response: its text becomes the quote above the next message.
  onReply?: (text: string) => void;
  // Verify this response: runs the verification flow on the turn. Not for a
  // side question's answer, and absent while a plan runs (like onReply).
  onVerify?: (start: number) => void;
  // This response is being verified right now: its Verify button shows a
  // spinner and stays disabled until the server's answer arrives.
  verifying?: boolean;
  // The turn's first message index, passed back to onEdit.
  start: number;
  parts: ChatMessage[];
  // Set only on the turn that shows the project-instructions line.
  projectInstructions?: ProjectInstructionsFixed | null;
  streaming: boolean;
  // The results of this turn's own tool calls, by call id.
  toolResults: Map<string, ChatMessage>;
  // Off: messages show as typed, Markdown symbols and all (Settings → Chat).
  renderMarkdown: boolean;
  // Off: the line under a reply leaves out the model's name (Settings → Chat).
  showModelName: boolean;
  // Off (the default): no steps lines, only each round's note, the live line
  // while it runs, and the answer (Settings → Chat; kept in this browser, see showSteps.ts).
  showSteps: boolean;
  // Error message for the last user message in this turn.
  failed?: string | null;
  // Why the reply was cut short, if it was; its own line and button replace the error's.
  endedBy?: EndKind | null;
  // Who answered the failed request, named in its error line.
  connectorName?: string;
  // Callback for resending the last user message.
  onResend?: () => void;
  // Disabled state for the resend button.
  resendDisabled?: boolean;
  // Edit button on a message you sent (not a side question): takes its text
  // back into the message box. Disabled while the box has something in it.
  onEdit?: (start: number) => void;
  box: MessageBox;
  // While this reply streams: when the task started, for the counter beside
  // the waiting dots, and how fast the current round is streaming.
  since?: number | null;
  rate?: { current: StreamRate };
  // Session id, for building image URLs.
  sessionId?: string;
  // Whether any reply is streaming (the Do it button waits), and what the
  // button does: send "Yes, go ahead with this: <the item's text>" as the next message.
  replyRunning?: boolean;
  onDoIt?: (parts: ChatMessage[], box: NoteBox) => void;
  // Mark a box done, or open again (Mark done / Reopen). Waits while a reply
  // runs, like the buttons above.
  onNoteDone?: (parts: ChatMessage[], box: NoteBox, done: boolean) => void;
  // The session's todos (an idea already added shows "Added"), and what the
  // idea buttons do: add the idea as a todo, or send "Make a plan for this: …".
  // Both wait while a reply runs, since the server owns the session then and
  // would replace a todo added meanwhile.
  todos?: Todo[];
  onAddTodo?: (text: string, context?: string) => void;
  onMakePlan?: (text: string, context?: string) => void;
}) {
  // This message's own choice of formatted or raw text; null follows
  // Settings → Chat.
  const [override, setOverride] = useState<boolean | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  // A long message of yours: whether it is unfolded, and whether it is tall
  // enough to fold at all (see FoldedMessage). The button for it sits in the
  // row under the message, with the formatted/raw toggle.
  const [unfolded, setUnfolded] = useState(false);
  const [tooTall, setTooTall] = useState(false);
  const showMarkdown = override ?? renderMarkdown;
  // Image preview dialog for user message thumbnails.
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  // The finished reply's time and speed, kept on its last message.
  const took = [...parts].reverse().find((m) => m.took)?.took;
  // The model that wrote the reply (its last turn, if it changed midway).
  const modelName = showModelName
    ? [...parts].reverse().find((m) => m.role === "assistant" && m.model)?.model
    : undefined;
  const isUser = parts[0].role === "user";
  // What was sent after this message without being shown: its chat update
  // and note (see docs/guide.md, "What the model is told"). Opened on request.
  const hidden = isUser ? [parts[0].update, parts[0].note].filter(Boolean).join("\n\n") : "";
  const last = parts[parts.length - 1];
  // The waiting dots: shown while the reply's newest turn has nothing yet,
  // which is from sending until the first text, thinking or tool call, and
  // again between rounds of tool calls (each round starts a new, empty turn).
  // Once thinking streams, the steps row says "Thinking…" instead. A plan
  // step's turns render under the step, so during a run its dots are inside the
  // collapsed details and the step's own spinner is what shows.
  // With steps hidden, thinking and tool calls show nothing, so the dots
  // wait for text only.
  const waiting = streaming && !last.content && (!showSteps || (!last.reasoning && !last.toolCalls?.length));
  // While a reply runs (and the task's start is known) one status line sits at
  // the bottom: a spinner, the latest text before a round's tool calls (or
  // "Thinking…") and the time since the task started. It holds no history (see
  // LiveLineRow for what it may show); the history is drawn in place, and nothing that is on screen is ever hidden
  // again, except by Show steps. The line goes away when the turn ends. It
  // shows whether or not Show steps is on: that setting only decides if the
  // "3 steps" lines are drawn.
  const live = !isUser && streaming && since != null ? liveLine(parts, { showCalls: showSteps, hasResult: (id) => toolResults.has(id) }) : null;
  // A round's tool calls arrive only when its stream ends, so until then the
  // page can't tell where its steps line goes (under its text, or above the
  // answer). Its steps line is drawn once the stream has ended, and stays.
  const inProgress = (m: ChatMessage) => streaming && m === last && !m.toolCalls?.length;
  // One round's steps (its thinking and shown tool calls) fold into one row
  // of their own, put under that round's note, or above the answer when the
  // round has no tool calls. Null for a round with no steps.
  // Rounds with no note of their own (the model skipped it) join the row of
  // the round before them, so two rows never sit side by side with no note
  // between them (see stepGroups.ts). A round that joins draws no row; the
  // first round of its group draws one for all of them.
  const roundGroups = useMemo(() => (isUser ? [] : groupRounds(parts)), [isUser, parts]);
  const groupOf = (m: ChatMessage): ChatMessage[] => {
    const at = roundGroups.findIndex((g) => g.round === m);
    if (at < 0) return [m];
    const group = [m];
    for (let i = at + 1; i < roundGroups.length && roundGroups[i].joinsPrevious; i++) group.push(roundGroups[i].round);
    return group;
  };
  // A round that is streaming right now draws nothing for its thinking in the
  // chat: the live line at the bottom already says the model is thinking. Its
  // closed Reasoning row appears in its steps row once the round's stream ends.
  const stepsRowFor = (m: ChatMessage): ReactNode => {
    if (!showSteps || isUser || m.role !== "assistant") return null;
    if (inProgress(m)) return null;
    if (roundGroups.find((g) => g.round === m)?.joinsPrevious) return null;
    const group = groupOf(m).filter((r) => !inProgress(r));
    const sum = stepSummary(group);
    if (sum.count === 0) return null;
    // "3 steps · 12s": the time is what the rounds' thinking and tool runs took.
    const ms = group.reduce((t, r) => t + (r.stats?.ms ?? 0), 0);
    const label = `${sum.count} ${sum.count === 1 ? "step" : "steps"}${ms ? ` · ${formatSeconds(ms)}` : ""}`;
    return (
      <StepsRow summary={sum} label={label}>
        {group.map((r, ri) => (
          <Fragment key={ri}>
            {/* Every connection's reasoning (Claude's summary or llama's raw
                thinking) is the same closed Reasoning row. */}
            {r.reasoning && (
              <ReasoningRow
                stats={r.stats}
                detail={(s) => `Thought for ${formatSeconds(s.ms)}${s.tokens ? `, ≈${s.tokens.toLocaleString()} tokens` : ""}`}
                text={r.reasoning}
              />
            )}
            {shownCalls(r.toolCalls).map((c) => (
              <ToolCallView key={c.id} call={c} result={toolResults.get(c.id)} stopped={!streaming} />
            ))}
          </Fragment>
        ))}
      </StepsRow>
    );
  };

  // Ideas and action items under a finished reply (never while it streams).
  const notes = !isUser && !streaming ? noteBoxes(parts) : [];
  // With steps hidden, a finished reply that was only steps (say, stopped in
  // the middle of a tool call) would be an empty box.
  const onlyStepsHidden =
    !showSteps && !isUser && !streaming && !notes.length && !parts.some((m) => shownText(m)) && parts.some((m) => m.reasoning || shownCalls(m.toolCalls).length > 0);
  // A plan the tool refused, when the model didn't fix it: said under the
  // reply, so the chat doesn't just look stopped (see planRefusal.ts).
  const planRefusal = !isUser && !streaming ? refusedPlan(parts, (id) => toolResults.get(id)?.content) : null;
  const hasError = !!failed || !!endedBy;
  // A stop you chose is not an error: quiet text, no red mark, no button.
  const errorLine = (failed || endedBy) && (
    <ReplyEndRow
      failed={failed}
      endedBy={endedBy}
      connectorName={connectorName}
      isUser={isUser}
      onResend={onResend}
      // Continue picks the reply up the same way Resend does: the last message goes out again.
      onContinue={onResend}
      disabled={resendDisabled}
    />
  );
  // A side question or its answer (asked while a plan ran; the plan never saw
  // it): labelled, and quieter than the chat's own messages.
  const isAside = !!parts[0].aside;
  const isCompaction = !!parts[0].compaction && parts[0].role === "user";
  // A job wake's opening entry (backend/work/jobWake.ts starts the reply with
  // it): drawn as one small line naming the ended job and its note, not as a
  // user bubble (JobWakeLine). The entry stays in the chat's history either way.
  const isWake = isUser && !parts[0].compaction && isJobWakeEntry(parts[0].content);
  // The small buttons on the top edge of a message you sent (shown on hover):
  // what was sent unseen, and formatted/raw. None while it streams or is empty.
  const userActions =
    isUser && !streaming && parts.some((m) => m.content) ? (
      <>
        <PanelButton
          label="Copy"
          icon={<ContentCopyOutlinedIcon />}
          onClick={() =>
            void copyText(
              parts
                .map((m) => m.content)
                .filter(Boolean)
                .join("\n\n"),
            )
          }
        />
        {onEdit && !isAside && <EditButton onEdit={() => onEdit(start)} box={box} />}
        {hidden && (
          <PanelButton
            label={showHidden ? "Hide what was sent with this message" : "Show what was sent with this message, unseen"}
            icon={<StickyNote2OutlinedIcon />}
            onClick={() => setShowHidden(!showHidden)}
            pressed={showHidden}
          />
        )}
        <PanelButton
          label={showMarkdown ? "Show raw text" : "Show formatted"}
          icon={<CodeOutlinedIcon />}
          onClick={() => setOverride(!showMarkdown)}
          pressed={!showMarkdown}
        />
      </>
    ) : undefined;
  // The small buttons on the top edge of the model's reply (shown on hover):
  // Copy for now. None while it streams or when it has no text.
  const replyText = parts
    .map((m) => (isUser ? m.content : shownText(m)))
    .filter(Boolean)
    .join("\n\n");
  const replyTools =
    !isUser && !streaming && replyText ? (
      <>
        <PanelButton label="Copy" icon={<ContentCopyOutlinedIcon />} onClick={() => void copyText(replyText)} />
        {/* Reply: the whole response becomes the quote of the next message. Not for a side question's answer. */}
        {onReply && !isAside && <PanelButton label="Reply" icon={<ReplyOutlinedIcon />} onClick={() => onReply(replyText)} />}
        {/* Verify: runs the verification flow on this reply. Not for a side question's answer. */}
        {onVerify && !isAside && (
          <PanelButton
            label={verifying ? "Verifying" : "Verify"}
            icon={verifying ? <CircularProgress size="0.875rem" /> : <FactCheckOutlinedIcon />}
            disabled={verifying}
            onClick={() => onVerify(start)}
          />
        )}
      </>
    ) : undefined;
  // What goes inside the card, for a message you sent and for a reply alike.
  const content = (
    <Stack
      spacing={isUser ? 1 : 0}
      sx={
        isUser
          ? undefined
          : {
              // Everything that isn't a step row is text (the reply, the dots,
              // the buttons under it): no side padding, a little above and below.
              "& > :not(.MuiAccordion-root)": { px: 0, py: 0.5 },
              // Text right under a step row gets more room above it.
              // A line above it closes the list, so a reply with no text ends
              // with its last row and nothing under it.
              "& > .MuiAccordion-root + :not(.MuiAccordion-root)": { pt: 2, borderTop: 1, borderColor: "divider" },
              "& > :not(.MuiAccordion-root):first-child": { pt: 0 },
              "& > :not(.MuiAccordion-root):last-child": { pb: 0 },
            }
      }
    >
      {/* The response this message replies to: a quiet quote above your text, kept for the history. Never part of raw/formatted or Copy. */}
      {isUser && parts[0].replyTo?.text && (
        <Typography
          variant="body2"
          title="The response this message replies to"
          sx={{
            pl: 1,
            borderLeft: "3px solid",
            borderColor: "currentColor",
            opacity: 0.75,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: 4,
            overflow: "hidden",
            maxHeight: "6rem",
          }}
        >
          {parts[0].replyTo.text}
        </Typography>
      )}
      {(() => {
        const history = parts.map((m, i) => (
        <Fragment key={i}>
          {/* A round's steps row: under its note when the round calls tools,
              above the answer when it doesn't. While the newest round is still
              streaming, nothing is drawn for it here; the live line shows it. */}
          {!shownCalls(m.toolCalls).length && stepsRowFor(m)}
          {m.content &&
            (() => {
              // Files inlined in your message show as chips with their names,
              // not as their whole text; the model still gets the text.
              const { words, files } = m.role === "user" ? splitMessage(m.content) : { words: shownText(m), files: [] };
              const chips = files.length > 0 && (
                <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5, mb: words ? 0.5 : 0 }}>
                  {files.map((f, n) => (
                    <Chip
                      key={`${f.name}-${n}`}
                      icon={<InsertDriveFileOutlinedIcon fontSize="small" />}
                      label={f.truncated ? `${f.name} (cut)` : f.name}
                      title={f.truncated ? `${f.name}: too long, only the start was sent` : f.name}
                      size="small"
                      variant="outlined"
                      sx={{ maxWidth: "14rem" }}
                    />
                  ))}
                </Stack>
              );
              const text = !showMarkdown ? (
                <Typography sx={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{words}</Typography>
              ) : m.role === "assistant" ? (
                <MarkdownRenderer content={words} />
              ) : (
                <MarkdownRenderer content={words} breaks />
              );
              const body = (
                <>
                  {chips}
                  {words && text}
                </>
              );
              // Replies always show in full; a long message of yours folds.
              return isUser ? (
                <FoldedMessage open={unfolded} onTooTall={setTooTall}>
                  {body}
                </FoldedMessage>
              ) : (
                body
              );
            })()}
          {/* Image thumbnails for user messages: outside FoldedMessage, below text. */}
          {isUser && parts[0].images && parts[0].images.length > 0 && sessionId && (
            <Stack direction="row" spacing={1} sx={{ mt: 0.5, flexWrap: "wrap" }}>
              {parts[0].images.map((img) => (
                <Box
                  component="img"
                  key={img.id}
                  src={`/api/sessions/${sessionId}/images/${img.id}`}
                  alt={img.mediaType}
                  onClick={() => setSelectedImage(`/api/sessions/${sessionId}/images/${img.id}`)}
                  sx={{
                    width: "6rem",
                    height: "6rem",
                    objectFit: "cover",
                    borderRadius: 0.5,
                    cursor: "pointer",
                    border: "1px solid",
                    borderColor: "divider",
                  }}
                />
              ))}
            </Stack>
          )}
          {shownCalls(m.toolCalls).length > 0 && stepsRowFor(m)}
          {/* A tool that saved a picture (a screenshot, say) carries its refs
              on the tool message: the same thumbnails, same viewer, drawn under
              the round's steps row so they stay once shown. Their bytes come
              from the session's image store by id, like the user's. */}
          {!isUser && sessionId &&
            shownCalls(m.toolCalls).flatMap((c) => {
              const r = toolResults.get(c.id);
              return r?.images ?? [];
            }).map((img) => (
              <Stack key={`${m.toolCallId ?? ""}-${img.id}`} direction="row" spacing={1} sx={{ mt: 0.5, flexWrap: "wrap" }}>
                <Box
                  component="img"
                  src={`/api/sessions/${sessionId}/images/${img.id}`}
                  alt={img.mediaType}
                  onClick={() => setSelectedImage(`/api/sessions/${sessionId}/images/${img.id}`)}
                  sx={{
                    width: "100%",
                    height: "auto",
                    objectFit: "contain",
                    borderRadius: 0.5,
                    cursor: "pointer",
                    border: "1px solid",
                    borderColor: "divider",
                  }}
                />
              </Stack>
            ))}
        </Fragment>
        ));
        return history;
      })()}
      {onlyStepsHidden && (
        <Typography variant="body2" color="text.secondary">
          No text in this reply, only steps. Turn on Show steps in Settings → Chat to see them.
        </Typography>
      )}
      {planRefusal && (
        <Typography variant="body2" color="error.main">
          The plan wasn't saved: {planRefusal}.
        </Typography>
      )}
      {notes.map((box, i) => (
        // The Panel is spaced by the reply card's rule for non-step
        // children; its look comes from the Panel's table of styles. The
        // small icon buttons sit in its top right corner, shown on hover
        // or focus (always where there is no hover).
        <Panel
          key={`note-${i}`}
          variant={box.done && box.kind === "action" ? "actionDone" : box.kind}
          tools={<PanelButton label="Copy" icon={<ContentCopyOutlinedIcon />} onClick={() => void copyText(box.text)} />}
          actions={
            box.done ? (
              // Done: only a way back; Do it and the idea buttons are gone.
              <PanelAction
                label="Reopen"
                variant="outlined"
                color="inherit"
                onClick={() => onNoteDone?.(parts, box, false)}
                disabled={doItDisabled(!!replyRunning)}
              />
            ) : offersOf(box).length > 0 || hasDoIt(box) || hasDone(box.kind) ? (
              <>
                {offersOf(box).includes("todo") &&
                  (() => {
                    const added = todoAdded(todos ?? [], box.text);
                    return (
                      <PanelAction
                        label={added ? "Added" : "Add to todos"}
                        variant="contained"
                        color="primary"
                        onClick={() => onAddTodo?.(box.text, box.context)}
                        disabled={added || doItDisabled(!!replyRunning)}
                      />
                    );
                  })()}
                {offersOf(box).includes("plan") && (
                  <PanelAction
                    label="Make plan"
                    variant="outlined"
                    onClick={() => onMakePlan?.(box.text, box.context)}
                    disabled={doItDisabled(!!replyRunning)}
                  />
                )}
                {hasDoIt(box) && (
                  <PanelAction
                    label="Do it"
                    variant="contained"
                    color="warning"
                    onClick={() => onDoIt?.(parts, box)}
                    disabled={doItDisabled(!!replyRunning)}
                  />
                )}
                {hasDone(box.kind) && (
                  <PanelAction
                    label="Mark done"
                    variant="outlined"
                    color="inherit"
                    onClick={() => onNoteDone?.(parts, box, true)}
                    disabled={doItDisabled(!!replyRunning)}
                  />
                )}
              </>
            ) : undefined
          }
        >
          {/* The title on one line with its icon, the text under it. The panel's
              own gap is a little big between the two, so the header pulls up. */}
          <Box sx={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 0.75, mb: -0.5 }}>
            {(box.done ? DONE_STYLE : NOTE_STYLES[box.kind]).icon}
            <Typography variant="body1" sx={(box.done ? DONE_STYLE : NOTE_STYLES[box.kind]).label}>
              {box.done ? `${noteLabel(box)} · done` : noteLabel(box)}
            </Typography>
          </Box>
          <Box sx={{ flexBasis: "100%", minWidth: 0 }}>
            <Typography variant="body1" sx={{ overflowWrap: "anywhere", ...(box.done ? DONE_STYLE : NOTE_STYLES[box.kind]).text }}>
              {box.text}
            </Typography>
            {box.context && (
              <Typography variant="body2" sx={{ overflowWrap: "anywhere", mt: 0.5, opacity: 0.75 }}>
                {box.context}
              </Typography>
            )}
          </Box>
        </Panel>
      ))}
      {live && since != null ? (
        // While the answer is being written the status line also shows the
        // streaming speed.
        // The status line is always the last thing in its reply, with a little
        // more room above it than the other pieces (the `mt`); right under a
        // step row the row's own gap and divider already give that room.
        <Box sx={{ mt: 1, ".MuiAccordion-root + &": { mt: 0 } }}>
          <LiveLine text={live.text} since={since} rate={live.writingAnswer ? rate : undefined} />
        </Box>
      ) : (
        waiting && <TypingDots />
      )}
      {hidden && showHidden && (
        <Typography
          variant="body2"
          component="div"
          sx={{ whiteSpace: "pre-wrap", opacity: 0.8, borderTop: 1, borderColor: "currentColor", pt: 1 }}
        >
          {hidden}
        </Typography>
      )}
      {!streaming && parts.some((m) => m.content) && (!isUser || tooTall) && (
        <Box sx={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 1, ...(isUser && { mb: -1, mr: -1 }) }}>
          {isUser && tooTall && (
            <Button size="small" onClick={() => setUnfolded(!unfolded)} aria-expanded={unfolded} sx={{ mr: "auto", ml: -1 }}>
              {unfolded ? "Show less" : "Show all"}
            </Button>
          )}
          {!isUser && hidden && (
            <Tooltip title={showHidden ? "Hide what was sent with this message" : "Show what was sent with this message, unseen"}>
              <IconButton
                size="small"
                onClick={() => setShowHidden(!showHidden)}
                aria-pressed={showHidden}
                sx={{ color: "text.secondary" }}
              >
                <StickyNote2OutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {(took || modelName) && (
            <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums" }}>
              {modelName}
              {modelName && took ? " · " : ""}
              {took ? formatSeconds(took.ms) : ""}
              {took?.clientTps ? ` · ${Math.round(took.clientTps)} tps (client)` : ""}
              {took?.serverTps ? ` · ${Math.round(took.serverTps)} tps (server)` : ""}
            </Typography>
          )}
          {!isUser && (
            <Tooltip title={showMarkdown ? "Show raw text" : "Show formatted"}>
              <IconButton
                size="small"
                onClick={() => setOverride(!showMarkdown)}
                aria-pressed={!showMarkdown}
                sx={{ color: "text.secondary" }}
              >
                <CodeOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Box>
      )}
    </Stack>
  );
  return (
    <Box
      // The turn's first message index, so the chat can find this message to pin it under the top bar after sending.
      data-turn-start={start}
      sx={{ display: "flex", flexDirection: "column", alignItems: isUser && !isWake ? "flex-end" : "flex-start", gap: 1, opacity: isAside ? 0.85 : 1 }}
    >
      {isAside && (
        <Typography variant="caption" color="text.secondary" sx={{ mb: -0.5 }}>
          Side question
        </Typography>
      )}
      {isCompaction ? null : isWake ? (
        // The wake entry: one small line where the reply begins (JobWakeLine).
        <JobWakeLine entry={parts[0].content} />
      ) : isUser ? (
        // What you typed: drawn by the Panel, which owns its look and its
        // hover toolbar (Panel.tsx).
        <Panel variant={isAside ? "messageAside" : "message"} error={hasError} tools={userActions}>
          {content}
        </Panel>
      ) : (
        // The model's reply: drawn by the Panel too, with its own look from the
        // table and a hover toolbar (Copy for now; more tools will join it).
        <Panel variant={isAside ? "replyAside" : "reply"} error={hasError} tools={replyTools}>
          {content}
        </Panel>
      )}
      {/* Which project file the model was given, from this message's update. */}
      {isUser && !isAside && !isWake && <ProjectInstructionsLine project={projectInstructions} />}
      {/* A message sent to a running plan: which step saw it. */}
      {isUser && (parts[0].seenByStep || parts[0].notSeen) && (
        <Typography variant="caption" color="text.secondary">
          {parts[0].seenByStep ? `Seen by step ${parts[0].seenByStep}` : "No step saw this: the plan ended first"}
        </Typography>
      )}
      {/* A reply the app stopped in the middle of: kept as it stood, not sent again. */}
      {!isUser && <CutOffNote parts={parts} />}
      {/* A round that ended with no text and no tool call: kept as it streamed, not sent again. */}
      {!isUser && <EndedEmptyNote parts={parts} retried={retried} />}
      {errorLine}
      {/* Full-size image preview dialog. */}
      <Dialog open={!!selectedImage} onClose={() => setSelectedImage(null)} maxWidth={false}>
        <DialogContent sx={{ p: 0 }}>
          {selectedImage && (
            <img
              src={selectedImage}
              alt="Full size"
              style={{ width: "100%", height: "auto", display: "block" }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Box>
  );
});

// The one control for how wide the chat reads: the widest the messages and the
// input box get; on a wider screen they stay centered at this width. Text,
// code and tables all fill it, so this decides how long a line gets. Long lines
// are hard to follow, as the eye loses its place jumping to the next line. It
// is 90ch plus the container's side padding (1.5rem each side). A "ch" is the
// width of a "0" and follows the font size; prose letters are narrower, so
// 90ch holds about 98 characters of ordinary text.
const CHAT_MAX_WIDTH = "calc(90ch + 3rem)";

// One tool call: what was asked for, and the result once it's back.
// `stopped`: the reply isn't running any more, so a call with no result
// won't get one (it was stopped, or the page reloaded mid-call).
const ToolCallView = memo(function ToolCallView({
  call,
  result: resultMessage,
  stopped,
}: {
  call: ToolCall;
  result?: ChatMessage;
  stopped: boolean;
}) {
  const result = resultMessage?.content;
  const title = toolCallTitle(call);
  const ToolIcon = toolCallIcon(call.name);
  const failed = result?.startsWith("Error:");
  const [open, setOpen] = useState(false);
  return (
    <Accordion
      disableGutters
      expanded={open}
      onChange={(_, o) => setOpen(o)}
      elevation={0}
      slotProps={{ transition: { unmountOnExit: true } }}
      sx={flatAccordionSx}
    >
      {/* minWidth 0 down the flex chain lets a long title shrink instead of
          widening the reply. */}
      <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ "& .MuiAccordionSummary-content": { minWidth: 0 } }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", minWidth: 0 }}>
          {result === undefined && !stopped ? (
            <CircularProgress size="0.875rem" sx={{ flexShrink: 0 }} />
          ) : (
            <ToolIcon fontSize="small" color={failed ? "error" : "action"} sx={{ flexShrink: 0 }} />
          )}
          {/* Cut with "…" while collapsed; expanded, the whole command wraps. */}
          <Typography
            variant="body2"
            sx={{ fontFamily: "monospace", ...(open && { overflowWrap: "anywhere" }) }}
            noWrap={!open}
            title={open ? undefined : title}
          >
            {title}
          </Typography>
        </Stack>
        <StepTime
          stats={resultMessage?.stats}
          detail={(s) =>
            `Ran in ${formatSeconds(s.ms)}` +
            (s.tokens !== undefined ? `; the result added ≈${s.tokens.toLocaleString()} tokens to the context` : "")
          }
        />
      </AccordionSummary>
      <AccordionDetails>
        <Typography
          variant="body2"
          component="pre"
          sx={{ m: 0, fontFamily: "monospace", whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: "18.75rem", overflowY: "auto" }}
        >
          {result ??
            (stopped
              ? `Didn't finish: the reply stopped before this call returned. It was called with ${call.arguments || "{}"}.`
              : `Running with ${call.arguments || "{}"}…`)}
        </Typography>
      </AccordionDetails>
    </Accordion>
  );
});

// The prompt for whatever a reply is waiting on.
function PendingPrompt({ ask, onDecide, onAlways, runKind }: { ask: Ask; onDecide: (answer: Answer) => void; onAlways?: (kind: AutoKind) => void; runKind?: string | null }) {
  if ("needsApproval" in ask) {
    return <ApprovalPrompt approval={ask.needsApproval} onDecide={onDecide} onAlways={onAlways} canMakePlan={canMakePlan(ask.needsApproval.type, runKind)} />;
  }
  if ("needsLocation" in ask) {
    const { description, kind, canSetWorkingDir } = ask.needsLocation;
    return (
      <FindPrompt
        heading={`The model needs you to find this ${kind}:`}
        subject={description}
        isPath={false}
        icon={<TravelExploreIcon fontSize="small" />}
        kinds={kind === "file" ? ["file", "folder"] : ["folder", "file"]}
        canSetWorkingDir={canSetWorkingDir}
        onDecide={onDecide}
        canMakePlan={canMakePlan("location", runKind)}
      />
    );
  }
  const { path, kind } = ask.needsAccess;
  if (kind) return <AccessPrompt target={{ path, kind }} onDecide={onDecide} canMakePlan={canMakePlan("access", runKind)} />;
  // A name with an extension is probably a file.
  const likelyFile = /\.[^/]+$/.test(path);
  return (
    <FindPrompt
      heading={likelyFile ? "File not found:" : "Directory not found:"}
      subject={path}
      isPath
      icon={<SearchOffIcon fontSize="small" />}
      kinds={likelyFile ? ["file", "folder"] : ["folder", "file"]}
      onDecide={onDecide}
      canMakePlan={canMakePlan("access", runKind)}
    />
  );
}

// Shown while a reply waits: the model asked for a path that exists but
// isn't attached. Allowing attaches it for the rest of the chat.
function AccessPrompt({ target, onDecide, canMakePlan: offerPlan }: { target: AttachmentTarget; onDecide: (answer: Answer) => void; canMakePlan?: boolean }) {
  return (
    <Alert severity="warning" icon={<AttachmentIcon kind={target.kind} />}>
      <Typography variant="body2">
        The model wants access to this {target.kind}, which isn't attached to this session:
      </Typography>
      <Typography variant="body2" sx={{ fontFamily: "monospace", overflowWrap: "anywhere", my: 0.5 }}>
        {target.path}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        Allowing attaches it to this session{target.kind === "folder" ? ", subfolders included" : ""}. Changes to it
        still need your approval.
      </Typography>
      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
        <Button size="small" variant="contained" color="warning" onClick={() => onDecide(true)}>
          Allow
        </Button>
        <Button size="small" variant="outlined" color="inherit" onClick={() => onDecide(false)}>
          Deny
        </Button>
        {offerPlan && <MakePlanButton title="Don't give access now; the model turns it into a plan to review and run" onClick={() => onDecide("plan")} />}
      </Stack>
    </Alert>
  );
}

// "Make plan", the third answer to a prompt in a chat reply: do nothing now,
// and the model turns the work into a plan.
function MakePlanButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <Tooltip title={title}>
      <Button size="small" variant="outlined" onClick={onClick}>
        Make plan
      </Button>
    </Tooltip>
  );
}

// A red pulse that signals the mic is recording.
const micPulse = keyframes({
  "0%": { boxShadow: `0 0 0 0 rgba(244,67,54,0.5)` },
  "70%": { boxShadow: `0 0 0 8px rgba(244,67,54,0)` },
  "100%": { boxShadow: `0 0 0 0 rgba(244,67,54,0)` },
});

// Shown while a reply waits for the user to find something: a file or folder
// the model knows only by name (locate_path), or a path it guessed where
// nothing exists. What they pick in the system dialog is attached and given
// to the model.
function FindPrompt({
  heading,
  subject,
  isPath,
  icon,
  kinds,
  canSetWorkingDir = false,
  onDecide,
  canMakePlan: offerPlan = false,
}: {
  heading: string;
  subject: string;
  // The subject is a path (monospace) rather than a description.
  isPath: boolean;
  icon: ReactNode;
  // Which pick buttons to offer, the likelier first.
  kinds: AttachmentTarget["kind"][];
  // The chat has no working directory, so a folder chosen here can become it.
  canSetWorkingDir?: boolean;
  onDecide: (answer: Answer) => void;
  // Offers Make plan (a chat reply only; see canMakePlan in approvalWhy.ts).
  canMakePlan?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const [asWorkingDir, setAsWorkingDir] = useState(true);
  // What the checkbox says goes with a chosen folder; a file is just attached.
  const decide = (picked: AttachmentTarget[]) =>
    onDecide(canSetWorkingDir && asWorkingDir ? picked.map((p) => (p.kind === "folder" ? { ...p, asWorkingDir: true } : p)) : picked);
  const [error, setError] = useState<string | null>(null);
  // The folders chosen lately, the same list Session settings offers, when a
  // folder is what's wanted. Choosing one answers the prompt.
  const [recent, setRecent] = useState<string[]>([]);
  const wantsFolder = kinds[0] === "folder";
  useEffect(() => {
    if (!wantsFolder) return;
    let current = true;
    getRecentFolders()
      .then((r) => current && setRecent(r.folders))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [wantsFolder]);
  // Cancelling the dialog leaves the prompt up.
  const pick = (kind: AttachmentTarget["kind"]) => {
    setPicking(true);
    setError(null);
    pickAttachments(kind)
      .then((picked) => picked.length && decide(picked))
      .catch((e) => setError(e.message))
      .finally(() => setPicking(false));
  };
  return (
    <Alert severity="warning" icon={icon}>
      <Typography variant="body2">{heading}</Typography>
      <Typography
        variant="body2"
        sx={{ fontFamily: isPath ? "monospace" : undefined, fontWeight: isPath ? undefined : 500, overflowWrap: "anywhere", my: 0.5 }}
      >
        {subject}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        {canSetWorkingDir && asWorkingDir
          ? "Choose a folder and it becomes this session's working directory; the model then uses that path."
          : "Choose it and it's attached to this session; the model then uses that path."}
      </Typography>
      {canSetWorkingDir && (
        <FormControlLabel
          sx={{ display: "flex", mt: 0.5 }}
          control={<Checkbox size="small" checked={asWorkingDir} onChange={(e) => setAsWorkingDir(e.target.checked)} />}
          label={<Typography variant="body2">Make it the working directory</Typography>}
        />
      )}
      {error && (
        <Typography variant="caption" color="error" component="div">
          {error}
        </Typography>
      )}
      <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1.5, flexWrap: "wrap", alignItems: "center" }}>
        {kinds.map((k, i) => (
          <Button
            key={k}
            size="small"
            variant={i === 0 ? "contained" : "outlined"}
            color="warning"
            startIcon={<AttachmentIcon kind={k} />}
            onClick={() => pick(k)}
            disabled={picking}
          >
            Choose {k}…
          </Button>
        ))}
        <Button size="small" variant="outlined" color="inherit" onClick={() => onDecide(false)} disabled={picking}>
          Deny
        </Button>
        {offerPlan && <MakePlanButton title="Don't pick it now; the model turns it into a plan to review and run" onClick={() => onDecide("plan")} />}
        {picking && <CircularProgress size="1.125rem" />}
      </Stack>
      {wantsFolder && recent.length > 0 && (
        <Box sx={{ mt: 1.5 }}>
          <RecentFolders folders={recent} disabled={picking} onChoose={(path) => decide([{ path, kind: "folder" }])} />
        </Box>
      )}
    </Alert>
  );
}

type ChangeApproval = Extract<Approval, { type: "change" }>;

const CHANGE_VERB: Record<ChangeApproval["action"], string> = {
  create: "create",
  overwrite: "replace everything in",
  edit: "change",
};

// Shown while a reply waits on the user: a file change as a diff, or a
// command and where it runs, with Approve (Run) / Deny. Nothing happens until
// the user approves.
function ApprovalPrompt({ approval, onDecide, onAlways, canMakePlan: offerPlan }: { approval: Approval; onDecide: (answer: Answer) => void; onAlways?: (kind: AutoKind) => void; canMakePlan?: boolean }) {
  const isCommand = approval.type === "command";
  const why = approvalWhy(approval.reason);
  return (
    <Alert
      severity={isCommand ? "warning" : "info"}
      icon={
        isCommand ? (
          <TerminalOutlinedIcon fontSize="small" />
        ) : approval.type === "worktree" ? (
          <AccountTreeOutlinedIcon fontSize="small" />
        ) : (
          <EditOutlinedIcon fontSize="small" />
        )
      }
      sx={{ "& .MuiAlert-message": { minWidth: 0, flexGrow: 1 } }}
    >
      <Typography variant="body2" color={why.missing ? "text.secondary" : "text.primary"} sx={{ mb: 0.5, overflowWrap: "anywhere" }}>
        {why.text}
      </Typography>
      <DangerousNote approval={approval} />
      {approval.type === "command" ? (
        <>
          {(() => {
            const label = readOnlyLabel(approval.readOnly);
            return (
              <Typography variant="caption" color={label.missing || approval.readOnly ? "text.secondary" : "warning.main"} component="div" sx={{ mb: 0.5 }}>
                {label.text}
              </Typography>
            );
          })()}
          <Typography variant="body2">The model wants to run this command:</Typography>
          <Box sx={{ position: "relative", my: 1 }}>
            <Box
              component="pre"
              sx={{ m: 0, p: 1, pr: 5, borderRadius: 1, bgcolor: "background.default", fontFamily: "monospace", fontSize: "0.85em", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            >
              $ {approval.command}
            </Box>
            {/* The command alone, without the "$ ", to run it yourself. */}
            <Tooltip title="Copy command">
              <IconButton
                size="small"
                aria-label="Copy command"
                onClick={() => void copyText(approval.command)}
                sx={{ position: "absolute", top: 4, right: 4 }}
              >
                <ContentCopyIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
          <Typography variant="caption" color="text.secondary" component="div">
            In {approval.cwd}. It runs as you, with your network access and credentials.
          </Typography>
        </>
      ) : approval.type === "worktree" ? (
        <>
          <Typography variant="body2">The model wants to remove a git worktree:</Typography>
          <Typography variant="body2" sx={{ fontFamily: "monospace", overflowWrap: "anywhere", my: 0.5 }}>
            {approval.path}
          </Typography>
          <Typography variant="caption" color="text.secondary" component="div">
            Of {approval.repo}. The branch {approval.branch} stays, with its commits.
          </Typography>
        </>
      ) : (
        <>
          <Typography variant="body2">The model wants to {CHANGE_VERB[approval.action]} this file:</Typography>
          <Typography variant="body2" sx={{ fontFamily: "monospace", overflowWrap: "anywhere", my: 0.5 }}>
            {approval.path}
          </Typography>
          <DiffView diff={approval.diff} />
        </>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
        <Button size="small" variant="contained" color={isCommand ? "warning" : "primary"} onClick={() => onDecide(true)}>
          {isCommand ? "Run" : "Approve"}
        </Button>
        <Button size="small" variant="outlined" color="inherit" onClick={() => onDecide(false)}>
          Deny
        </Button>
        {offerPlan && (
          <Tooltip
            title={
              isCommand
                ? "Don't run it now; the model turns it into a plan to review and run"
                : approval.type === "worktree"
                  ? "Don't remove it now; the model turns it into a plan to review and run"
                  : "Don't make this change now; the model turns it into a plan to review and run"
            }
          >
            <Button size="small" variant="outlined" onClick={() => onDecide("plan")}>
              Make plan
            </Button>
          </Tooltip>
        )}
      </Stack>
      {/* Approves this and the same kind of thing for the rest of this session;
          Session settings, Approvals, turns it off. */}
      {onAlways && approval.type === "change" && autoApproves({ changes: true }, approval) && (
        <Button size="small" onClick={() => onAlways("changes")} sx={{ mt: 0.5, ml: "-5px" }}>
          Approve all changes in this session
        </Button>
      )}
      {/* Not offered for a command the server says is in the dangerous-commands list. */}
      {onAlways && approval.type === "command" && offersSessionWide(approval) && (
        <Tooltip title="Every command, git or not, runs as you with your network access and credentials">
          <Button size="small" color="warning" onClick={() => onAlways("commands")} sx={{ mt: 0.5, ml: "-5px" }}>
            Approve all commands in this session
          </Button>
        </Tooltip>
      )}
    </Alert>
  );
}

// Unified diff with added lines green and removed lines red.
function DiffView({ diff }: { diff: string }) {
  const lines = diff.replace(/\n$/, "").split("\n");
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        p: 1,
        maxHeight: "20rem",
        overflow: "auto",
        borderRadius: 1,
        bgcolor: "background.default",
        fontFamily: "monospace",
        fontSize: "0.85em",
      }}
    >
      {lines.map((l, i) => (
        <Box
          key={i}
          component="div"
          sx={{
            whiteSpace: "pre",
            color: l.startsWith("+") ? "success.main" : l.startsWith("-") ? "error.main" : l.startsWith("@@") ? "info.main" : "text.secondary",
          }}
        >
          {l || " "}
        </Box>
      ))}
    </Box>
  );
}

// Your own long messages (a pasted brief, say) fold to a box about five lines
// tall that scrolls, so the reply below isn't pushed off the screen. The cap is
// FOLD_AT, the same height the reasoning row scrolls inside (see lib/fold.ts).
// Replies never fold. This folds the text and tells the message when it is tall
// enough to need the Show all button, which sits in the row under the message.
// Not saved: a reload folds them again.
function FoldedMessage({
  open,
  onTooTall,
  children,
}: {
  open: boolean;
  onTooTall: (tooTall: boolean) => void;
  children: ReactNode;
}) {
  const [tooTall, setTooTall] = useState(false);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const tall = el.offsetHeight > rem * parseFloat(FOLD_AT) + 1;
      setTooTall(tall);
      onTooTall(tall);
    };
    measure();
    // The text rewraps when the window or the panels resize.
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [onTooTall]);
  const folded = tooTall && !open;
  return (
    <Box
      sx={{
        maxHeight: folded ? FOLD_AT : "none",
        // Folded, it scrolls inside its own box, so the whole message can be read
        // without unfolding. At either end, scrolling carries on in the chat.
        overflowY: folded ? "auto" : "visible",
      }}
    >
      <div ref={inner}>{children}</div>
    </Box>
  );
}

// The meter's color for how full the context window is.
const contextColor = (share: number) =>
  share >= CONTEXT_FULL_AT ? "error" : share >= CONTEXT_WARN_AT ? "warning" : "primary";

// Small "% left" ring under Send. Clicking it opens the full meter, with the
// Compact session button for emergencies (a chat is compacted by itself when it
// fills up: see shared/harness/compact.ts). It takes the warning colors so a filling
// context is noticeable without opening it.
function ContextIndicator({
  sessionId,
  usage,
  contextSize,
  onCompact,
  cannotCompact,
  disabled,
}: {
  sessionId: string;
  usage: Usage | null;
  contextSize?: number;
  onCompact: () => void;
  // Why compacting can't be done now, shown under the meter; null when it can.
  cannotCompact: string | null;
  // A reply is running: the summary is asked for after it ends.
  disabled: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const share = contextShare(usage, contextSize);
  const color = contextColor(share);
  // The share used, to match the ring, which fills as the window does.
  const used = Math.min(100, share * 100);
  const percent = `${used >= 10 ? used.toFixed(0) : used.toFixed(1)}%`;
  const label = usage && contextSize ? percent : "Context";

  return (
    <Box sx={{ display: "flex" }}>
      <Tooltip title="Context used. Click for details and to compact it.">
        <ButtonBase
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{ borderRadius: 1, px: 0.25, gap: 0.75, color: color === "primary" ? "text.secondary" : `${color}.main` }}
        >
          {/* A faint full circle behind the used share, so the ring reads as a
              gauge even when almost empty. */}
          <Box sx={{ position: "relative", display: "flex" }}>
            <CircularProgress
              variant="determinate"
              value={100}
              size="0.75rem"
              thickness={6}
              sx={{ color: "action.disabled" }}
            />
            <CircularProgress
              variant="determinate"
              value={Math.max(share * 100, 2)}
              size="0.75rem"
              thickness={6}
              color={color}
              sx={{ position: "absolute", left: 0 }}
            />
          </Box>
          <Typography variant="caption" sx={{ lineHeight: 1 }}>
            {label}
          </Typography>
        </ButtonBase>
      </Tooltip>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        transformOrigin={{ vertical: "bottom", horizontal: "right" }}
        slotProps={{ paper: { sx: { p: 2, width: "22.5rem", maxWidth: "calc(100vw - 2rem)" } } }}
      >
        <Stack spacing={1.5}>
          {usage ? (
            <ContextMeter usage={usage} contextSize={contextSize} sessionId={sessionId} />
          ) : (
            <Typography variant="body2" color="text.secondary">
              No token count yet; it updates after the next reply.
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            {cannotCompact ??
              "The model writes a summary of the conversation so far and is sent that instead of the older messages. Nothing is deleted: the messages stay here, above a divider. This happens by itself when the chat fills up."}
          </Typography>
          <Box sx={{ display: "flex", justifyContent: "flex-end", "& .MuiButton-root": { whiteSpace: "nowrap" } }}>
            <Button
              size="small"
              variant="outlined"
              startIcon={<CompressOutlinedIcon />}
              disabled={disabled || !!cannotCompact}
              onClick={() => {
                onCompact();
                setAnchor(null);
              }}
            >
              Compact session
            </Button>
          </Box>
        </Stack>
      </Popover>
    </Box>
  );
}

function ContextMeter({ usage, contextSize, sessionId }: { usage: Usage; contextSize?: number; sessionId: string }) {
  const share = contextShare(usage, contextSize);
  const color = contextColor(share);
  const speed = usage.tokensPerSecond ? ` · ${Math.round(usage.tokensPerSecond)} tok/s` : "";
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: "space-between", mb: 0.5, gap: 2 }}>
        <Typography variant="caption" color={color === "primary" ? "text.secondary" : `${color}.main`}>
          {share >= CONTEXT_FULL_AT
            ? "Context almost full: the model will start forgetting the start of this session. Start a new session."
            : share >= CONTEXT_WARN_AT
              ? "Context getting full."
              : "Context"}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
          {usage.contextTokens.toLocaleString()}
          {contextSize ? ` / ${contextSize.toLocaleString()} tokens (${Math.max(share * 100, 0.1).toFixed(1)}%)` : " tokens"}
          {speed}
        </Typography>
      </Stack>
      {contextSize && (
        <LinearProgress
          variant="determinate"
          value={Math.min(share * 100, 100)}
          color={color}
          sx={{ height: 4, borderRadius: 2 }}
        />
      )}
      {usage.buckets && (
        <Box sx={{ mt: 1.5 }}>
          <ContextBreakdown total={usage.contextTokens} buckets={usage.buckets} scale={usage.scale} sessionId={sessionId} />
        </Box>
      )}
    </Box>
  );
}

// Marks the history start: where the model's history begins. After a
// compaction it sees the summary below instead of the messages above; the
// messages above stay on screen and in the saved chat.
const isCompactionTurn = (first: ChatMessage) => !!first.compaction && first.role === "user";

// A compaction as one line in the chat: working, then done.
function CompactionLine({ done }: { done: boolean }) {
  if (done) return <ContextDivider summarized />;
  return (
    <Divider>
      <Chip size="small" variant="outlined" icon={<CircularProgress size="0.875rem" />} label="Compaction in progress" />
    </Divider>
  );
}

// summarized is false only for a history start with no summary behind it: a chat
// saved by an older version, when Clear context could move the history start
// to the end of the messages. Nothing writes one now (only compaction moves the
// history start), but those chats still load and are drawn as they were saved.
function ContextDivider({ summarized }: { summarized: boolean }) {
  return (
    <Divider>
      <Chip size="small" variant="outlined" label={summarized ? "Session compacted" : "Context cleared"} />
    </Divider>
  );
}
