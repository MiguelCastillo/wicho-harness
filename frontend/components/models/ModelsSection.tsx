import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  InputAdornment,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Drawer,
  useMediaQuery,
  Typography,
} from "@mui/material";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import DownloadIcon from "@mui/icons-material/Download";
import CheckIcon from "@mui/icons-material/Check";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import StarIcon from "@mui/icons-material/Star";
import { alpha, useTheme } from "@mui/material/styles";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import VideocamOutlinedIcon from "@mui/icons-material/VideocamOutlined";
import HubOutlinedIcon from "@mui/icons-material/HubOutlined";
import FastForwardOutlinedIcon from "@mui/icons-material/FastForwardOutlined";
import BoltOutlinedIcon from "@mui/icons-material/BoltOutlined";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import PsychologyOutlinedIcon from "@mui/icons-material/PsychologyOutlined";
import LabelOutlinedIcon from "@mui/icons-material/LabelOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { applyProgressEvent, elapsedText, type ProgressMap } from "../../../shared/lib/downloadProgress";
import { appliedStopEvent, clearedDownload, isStoppedEvent, downloadFailure, failedDownload, finishedDownload, startedDownload, type DownloadStates } from "../../lib/downloadStates";
import { contextSummary, detailLine, isDownloaded, mergeInstalledDetails, modelCapabilities, modelCreated, modelLicense, modelPageUrl } from "../../../shared/models/modelCapabilities";
import type { ModelDetails, Connector, Model } from "../../../shared/types/index";
import { loadBarFor } from "../../../shared/lib/loadProgress";
import { useModelLoad } from "../../hooks/useModelLoad";
import AnthropicModels from "./AnthropicModels";

import ModelKnobs, { type KnobChanges } from "./ModelKnobs";
import ModelHeader from "./ModelHeader";
import ModelRowControls, { MODEL_CARD_SX } from "./ModelRowControls";
import DefaultButton from "../shared/DefaultButton";
import { connection } from "../../../shared/connections/index";
import { getSavedModelsConnectorId, pickModelsConnector, setSavedModelsConnectorId } from "../../models/modelsConnector";
import { modelNameParts } from "../../models/modelNameParts";
import QuantDrawer from "./QuantDrawer";
import {
  downloadedLabel,
  installedQuants,
  mergeQuants,
  tapAction,
  type QuantListEntry,
} from "../../../shared/models/quantChoices";
import { type ModelSettings, type SearchResult, type SearchSort, getConnectors, getInstalledModelDetails, getRepoQuants, getModelSettings, listModelsAdmin, searchModels, setDefaultModel, downloadModel, cancelDownload, getDownloadProgressStream, updateModelSettings, loadModel, unloadModel, deleteModel } from "../../../shared/api";

// Options for each model on the selected server. They're saved per model id,
// so they apply on any server that has the same model.
// One icon per capability key from modelCapabilities; unknown keys get a plain label icon.
const CAPABILITY_ICONS: Record<string, React.ReactElement> = {
  vision: <VisibilityOutlinedIcon />,
  video: <VideocamOutlinedIcon />,
  moe: <HubOutlinedIcon />,
  mtp: <FastForwardOutlinedIcon />,
  dflash: <BoltOutlinedIcon />,
  tools: <BuildOutlinedIcon />,
  thinking: <PsychologyOutlinedIcon />,
};

// Each capability gets its own soft colour so the labels are easy to tell apart.
const CAPABILITY_COLORS: Record<string, "info" | "secondary" | "success" | "primary" | "warning" | "error"> = {
  vision: "info",
  moe: "secondary",
  mtp: "success",
  dflash: "warning",
  tools: "primary",
  thinking: "error",
  video: "info",
};

// One small fixed-size control per search result, so the row never changes size:
// download icon -> progress ring (percent in its title) -> check icon.
// Wide enough for the "Cancel" button under the ring (only while a download runs).
const DOWNLOAD_CONTROL_WIDTH = "4.5rem";
function DownloadControl({
  id,
  downloaded,
  state,
  percent,
  seconds,
  onDownload,
  onCancel,
}: {
  id: string;
  downloaded: boolean;
  state: "idle" | "downloading" | "done" | "failed";
  percent: number | null;
  seconds: number;
  onDownload: () => void;
  onCancel: () => void;
}) {
  // Flush with the card's right edge: the icon button has 0.5rem of padding around its glyph, so pull the box out by that much.
  const box = { width: "2.5rem", height: "2.5rem", display: "flex", alignItems: "center", justifyContent: "center", mr: "-0.5rem" };
  if (state === "downloading") {
    const text = percent == null ? `Downloading ${elapsedText(seconds)}` : `${percent}% · ${elapsedText(seconds)}`;
    return (
      <Box sx={{ width: DOWNLOAD_CONTROL_WIDTH, display: "flex", flexDirection: "column", alignItems: "center", gap: 0.5 }}>
        <Tooltip title={text}>
          <Box sx={{ height: "1.5rem", display: "flex" }} aria-label={`Downloading ${id}: ${text}`}>
            <CircularProgress size="1.5rem" variant={percent == null ? "indeterminate" : "determinate"} value={percent ?? 0} />
          </Box>
        </Tooltip>
        <Button
          variant="outlined"
          size="small"
          color="error"
          onClick={onCancel}
          aria-label={`Cancel download of ${id}`}
          sx={{ minWidth: 0, px: 1, py: 0 }}
        >
          Cancel
        </Button>
      </Box>
    );
  }
  if (state === "done" || downloaded) {
    return (
      <Tooltip title="Downloaded">
        <Box sx={box} aria-label={`${id} is downloaded`}>
          <CheckIcon color="success" />
        </Box>
      </Tooltip>
    );
  }
  return (
    <Box sx={box}>
      <Tooltip title="Download to the server">
        <IconButton
          color="primary"
          onClick={() => onDownload()}
          aria-label={`Download ${id}`}
          sx={{ transition: "transform 0.12s", "&:hover": { transform: "scale(1.15)" }, "&:active": { transform: "scale(0.9)" } }}
        >
          <DownloadIcon />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

// The labels under a search result or a downloaded model, drawn the same way in both.
function CapabilityChips({ result }: { result: Parameters<typeof modelCapabilities>[0] }) {
  const caps = modelCapabilities(result);
  if (caps.length === 0) return null;
  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 1.5 }}>
      {caps.map((c) => (
        <Tooltip key={c.key} title={c.tooltip}>
          <Chip
            size="small"
            label={c.label}
            icon={CAPABILITY_ICONS[c.key] ?? <LabelOutlinedIcon />}
            sx={(theme) => {
              const color = CAPABILITY_COLORS[c.key] ?? "primary";
              const main = theme.palette[color].main;
              return {
                fontWeight: 600,
                letterSpacing: "0.02em",
                color: main,
                bgcolor: alpha(main, 0.12),
                border: 1,
                borderColor: alpha(main, 0.35),
                "& .MuiChip-icon": { color: main, fontSize: "1rem" },
              };
            }}
          />
        </Tooltip>
      ))}
    </Box>
  );
}

// The name a model's row draws: the id's author (e.g. "unsloth") as a prefix
// on the family name, and the quant next to it at the same size, so the title
// reads "unsloth/Qwen3.8-27B Q4_K_M" (the user chose the full size). Drawn
// once so the list rows and the starred section's name can't drift apart.
function modelTitle(id: string): { title: string; quant?: string } {
  const { family, quant } = modelNameParts(id);
  const first = id.split(":")[0];
  const author = first.includes("/") ? first.split("/")[0] : "";
  return { title: author ? `${author}/${family}` : family, quant };
}

// A model's load control, drawn once so the starred section's row and a list
// row can't drift apart: one spinner for a load, drawn from the click
// (loading) and the server's own state (loadBar), so a refresh keeps it; else
// the Unload / Load button the model's status calls for, or nothing when the
// status says neither. The percent rides on the tooltip and aria-label (this
// control has no status chip); the ring is determinate only when the percent
// is known, else indeterminate.
function LoadControl({
  id,
  status,
  loading,
  loadBar,
  onLoaded,
}: {
  id: string;
  status: string;
  loading: boolean;
  loadBar: { percent: number | null } | null;
  onLoaded: (id: string, load: boolean) => void;
}) {
  if (loading || loadBar) {
    return (
      <Tooltip title={loadBar?.percent != null ? `Loading ${loadBar.percent}%` : `Loading ${id}`}>
        {/* The box keeps the icons lined up while the spinner shows. */}
        <Box sx={{ minWidth: "2.125rem", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <CircularProgress
            size="1rem"
            variant={loadBar?.percent != null ? "determinate" : "indeterminate"}
            value={loadBar?.percent ?? 0}
            aria-label={loadBar?.percent != null ? `Loading ${id}: ${loadBar.percent}%` : `Loading ${id}`}
          />
        </Box>
      </Tooltip>
    );
  }
  if (status === "loaded") {
    return (
      <Tooltip title="Unload model">
        <IconButton size="small" onClick={() => onLoaded(id, false)} aria-label={`Unload ${id}`}>
          <StopIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    );
  }
  if (status === "unloaded") {
    return (
      <Tooltip title="Load model">
        <IconButton size="small" onClick={() => onLoaded(id, true)} aria-label={`Load ${id}`}>
          <PlayArrowIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    );
  }
  return null;
}

export default function ModelsSection() {
  // Every configured connection, and the one this page shows. The pick is this
  // page's own; the first one is the last-used connection.
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // undefined while loading, null when there is no connection to show.
  const connector = connectors === null ? undefined : (connectors.find((c) => c.id === selectedId) ?? null);
  const [models, setModels] = useState<Model[] | null>(null);
  const [settings, setSettings] = useState<{ defaults: ModelSettings; models: Record<string, ModelSettings> } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  // Track which models are being loaded/unloaded
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  // Model to delete (null when no dialog open)
  const [deleting, setDeleting] = useState<string | null>(null);
  // The models whose details are open; each row's title toggles it.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // The download whose Cancel confirmation is open (its tracking key), and a
  // failed cancel's message per key.
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<Record<string, string>>({});
  const confirmCancel = async (key: string) => {
    setCancelling(null);
    if (!connector) return;
    setCancelError((m) => {
      const { [key]: _gone, ...rest } = m;
      return rest;
    });
    try {
      // The server then reports the stop on the progress stream, which puts the card back to idle.
      await cancelDownload(connector.id, key);
    } catch (e: any) {
      setCancelError((m) => ({ ...m, [key]: e.message }));
    }
  };
  // Search results
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null);
  // Each search result's own download state, by result id.
  const [downloads, setDownloads] = useState<DownloadStates>({});
  // Percent per model id as the server reports it (null: not known yet), and
  // when each download started, for the elapsed time.
  const [progress, setProgress] = useState<ProgressMap>({});
  const [startedAt, setStartedAt] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // The cursor for the next page of the list shown; null when there is none.
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // The word the shown list was searched with, so Load more continues it.
  const [shownQuery, setShownQuery] = useState("");

  useEffect(() => {
    getModelSettings()
      .then(setSettings)
      .catch((e) => setError(e.message));
    getConnectors()
      .then((l) => {
        setConnectors(l.connectors);
        setSelectedId(pickModelsConnector(l.connectors, getSavedModelsConnectorId())?.id ?? null);
      })
      .catch((e) => setError(e.message));
  }, []);

  // Lists the selected connection's models. Anthropic's API has no model
  // manager; AnthropicModels lists its own. If the pick changes before the
  // answer comes, the answer is dropped.
  const connectorId = connector?.id;
  const anyDownloading = Object.values(downloads).some((d) => d.state === "downloading");
  // The server downloads in the background, so a download ends when the server
  // says so (download_finished), not when the start request returns. As a
  // backup for a missed event, the model list is also looked at every 5 s.
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;
  useEffect(() => {
    if (!anyDownloading || !connectorId || !connectorKind) return;
    const cid = connectorId;
    const finish = (id: string) => {
      if (downloadsRef.current[id]?.state !== "downloading") return;
      setDownloads((s) => (s[id]?.state === "downloading" ? finishedDownload(s, id) : s));
      // Show "Downloaded" with a check for a moment, then the plain label.
      setTimeout(() => setDownloads((s) => (s[id]?.state === "done" ? clearedDownload(s, id) : s)), 2000);
      listModelsAdmin(cid, connectorKind)
        .then((list) => {
          if (shownId.current === cid) setModels(list);
        })
        .catch(() => {});
    };
    const close = getDownloadProgressStream(cid, (ev) => {
      setProgress((m) => applyProgressEvent(m, ev));
      if (ev.event === "download_finished" && typeof ev.model === "string") finish(ev.model);
      if (isStoppedEvent(ev)) {
        setDownloads((s) => appliedStopEvent(s, ev));
        setStartedAt((m) => {
          const { [ev.model]: _gone, ...rest } = m;
          return rest;
        });
      }
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      listModelsAdmin(cid, connectorKind)
        .then((list) => {
          // The server lists a model while it is still "downloading" (and as "incomplete" if left half-done): neither is finished.
          const ids = list.filter((m) => m.status !== "incomplete" && m.status !== "downloading").map((m) => m.id);
          for (const [id, d] of Object.entries(downloadsRef.current)) {
            if (d.state === "downloading" && isDownloaded(id, ids)) finish(id);
          }
        })
        .catch(() => {});
    }, 5000);
    return () => {
      close();
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [anyDownloading, connectorId]);
  const connectorKind = connector?.kind;
  // What the connection's server answers for model management, asked of its
  // vendor module (shared/connections), never worked out here from a
  // vendor's field. Undefined for a connection with no model manager to call
  // (Anthropic's API, which lists its own); basalt's answer carries its own
  // paths and no download, remove or event stream, so this page offers none
  // of those for it.
  const adminPaths = connector ? connection(connector.kind).admin : undefined;
  // The connection shown right now, so an action that finishes after the pick
  // changed can tell its answer is for another connection and drop it.
  const shownId = useRef<string | undefined>(undefined);
  shownId.current = connectorId;
  useEffect(() => {
    // Every connection whose server manages its models (its vendor module
    // lists the management paths); Anthropic's has none and lists its own
    // (the branch above). If the pick changes before the answer comes, the
    // answer is dropped.
    if (!connectorId || !adminPaths || !connectorKind) return;
    let stale = false;
    listModelsAdmin(connectorId, connectorKind)
      .then((list) => !stale && setModels(list))
      .catch((e) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [connectorId, connectorKind, adminPaths]);

  // The server's live word on loads: which models are loading and how far
  // along. When one ends (loaded, unloaded, sleeping) the list is read again.
  // As a backup for a missed event, the list is also read every second while
  // any row says "loading" (a load started elsewhere, or before this page opened).
  const readList = () => {
    const cid = connectorId;
    if (!cid || !connectorKind) return;
    listModelsAdmin(cid, connectorKind)
      .then((list) => {
        if (shownId.current === cid) setModels(list);
      })
      .catch(() => {});
  };
  // The live word is the server's own event stream: only connections whose
  // vendor module lists one get it (llama.cpp's is /models/sse). basalt has
  // no such endpoint, so its rows take their load state from the list itself.
  const streamId = adminPaths?.progress ? connectorId : undefined;
  const liveLoads = useModelLoad(streamId, readList);
  const anyListLoading = (models ?? []).some((m) => m.status === "loading");
  useEffect(() => {
    if (!streamId || !anyListLoading) return;
    const poll = setInterval(readList, 1000);
    return () => clearInterval(poll);
  }, [streamId, anyListLoading]);

  // What Hugging Face says about the downloaded models, asked once the list is
  // on screen. The list draws first and the rows fill in when this arrives; a
  // failure just leaves them as they are. Asked again only when the set of
  // models changes, not on each load or unload. Only for the llama servers:
  // Hugging Face describes the GGUF repos they download; a basalt server's
  // models are not HF repos.
  const [hfDetails, setHfDetails] = useState<Record<string, ModelDetails>>({});
  const idsKey = (models ?? []).map((m) => m.id).join(",");
  useEffect(() => {
    setHfDetails({});
    if (!connectorId || connectorKind !== "llama" || !idsKey) return;
    let stale = false;
    getInstalledModelDetails(connectorId, idsKey.split(",").slice(0, 50))
      .then((d) => !stale && setHfDetails(d))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [connectorId, connectorKind, idsKey]);

  // Switches the connection this page shows: remembers it, and drops what the
  // previous one left on the page (the effect above then loads the new models).
  const selectConnector = (id: string) => {
    setSavedModelsConnectorId(id);
    setSelectedId(id);
    setModels(null);
    setSearchResults(null);
    setNextCursor(null);
    setSearchError(null);
    setError(null);
    setDeleting(null);
    setLoading({});
  };

  // Sets or, with "", clears the model chat starts with on this server.
  const changeDefault = (id: string) => {
    if (!connector) return;
    setDefaultModel(connector, id)
      .then((saved) => setConnectors((l) => l && l.map((c) => (c.id === saved.id ? saved : c))))
      .catch((e) => setError(e.message));
  };

  const settingsFor = (id: string) => settings && { ...settings.defaults, ...settings.models[id] };

  // Changes one of a model's settings (a knob in ModelKnobs): shown right
  // away; the server's answer, checked against the connection, either confirms
  // it or puts it back. An effort of undefined goes back to the model's
  // default; a thinking level of undefined goes back to None (sent as null).
  const changeSetting = (id: string, changes: KnobChanges) => {
    setSettings((s) => {
      if (!s) return s;
      const { effort: oldEffort, thinkingLevel: oldLevel, ...rest } = { ...s.defaults, ...s.models[id] };
      const effort = "effort" in changes ? changes.effort : oldEffort;
      const thinkingLevel = "thinkingLevel" in changes ? changes.thinkingLevel : oldLevel;
      return {
        ...s,
        models: { ...s.models, [id]: { ...rest, ...(effort ? { effort } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) } },
      };
    });
    updateModelSettings(
      id,
      {
        ...("effort" in changes ? { effort: changes.effort ?? null } : {}),
        ...("thinkingLevel" in changes ? { thinkingLevel: changes.thinkingLevel ?? null } : {}),
      },
      connector?.id,
    )
      .then((saved) => setSettings((s) => s && { ...s, models: { ...s.models, [id]: saved } }))
      .catch((e) => {
        setError(e.message);
        getModelSettings().then(setSettings);
      });
  };

  // Loads or unloads a model, then lists the models again so each status is
  // the server's, not a guess. The server does it in the background: the
  // list right after an unload still said "loaded", so ask again each second
  // until it's done, for up to two minutes (a big model takes a while to load).
  const setLoaded = async (id: string, load: boolean) => {
    if (!connector) return;
    const cid = connector.id;
    setLoading((s) => ({ ...s, [id]: true }));
    try {
      await (load ? loadModel : unloadModel)(cid, id);
      const want = load ? "loaded" : "unloaded";
      for (let i = 0; i < 120; i++) {
        const list = await listModelsAdmin(cid, connector.kind);
        // Stop polling if the page moved on to another connection.
        if (shownId.current !== cid) break;
        setModels(list);
        if (list.find((m) => m.id === id)?.status === want) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
    } catch (e: any) {
      if (shownId.current === cid) setError(e.message);
    } finally {
      setLoading((s) => ({ ...s, [id]: false }));
    }
  };

  const handleDelete = async (id: string) => {
    if (!connector) return;
    const cid = connector.id;
    setLoading((s) => ({ ...s, [id]: true }));
    try {
      await deleteModel(cid, id);
      if (shownId.current === cid) setModels((m) => (m ? m.filter((x) => x.id !== id) : null));
    } catch (e: any) {
      if (shownId.current === cid) setError(e.message);
    } finally {
      setLoading((s) => ({ ...s, [id]: false }));
    }
  };

  // Loads one page of Hugging Face models. With no cursor it replaces the list
  // (an empty query browses everything); with the stored cursor it adds the
  // next page, skipping models already shown. A newer request makes an older
  // answer be dropped.
  const searchRequest = useRef(0);
  const [searchSort, setSearchSort] = useState<SearchSort>("downloads");
  const runSearch = async (query: string, cursor: string | null, sort: SearchSort = searchSort) => {
    if (!connectorId) return;
    const cid = connectorId;
    const mine = ++searchRequest.current;
    const more = cursor !== null;
    if (more) setLoadingMore(true);
    else {
      setSearching(true);
      setNextCursor(null);
    }
    setSearchError(null);
    try {
      const page = await searchModels(cid, query, sort, cursor);
      if (shownId.current !== cid || searchRequest.current !== mine) return;
      setNextCursor(page.next);
      setSearchResults((old) => {
        if (!more || !old) return page.models;
        const seen = new Set(old.map((m) => m.id));
        return [...old, ...page.models.filter((m) => !seen.has(m.id))];
      });
    } catch (e: any) {
      if (shownId.current === cid && searchRequest.current === mine) {
        setSearchError(e.message);
        if (!more) setSearchResults([]);
      }
    } finally {
      if (searchRequest.current === mine) {
        setSearching(false);
        setLoadingMore(false);
      }
    }
  };
  // The list follows the search box and the sort: typing filters it (after
  // 0.4 s with no more typing, so a word isn't searched letter by letter), changing the sort
  // reorders it, and an empty box browses everything. Runs when the section
  // first appears too, so there is something to explore before typing.
  useEffect(() => {
    if (!connectorId || connectorKind !== "llama") return;
    const word = searchQuery.trim();
    const timer = setTimeout(() => {
      setShownQuery(word);
      runSearch(word, null, searchSort);
    }, word ? 400 : 0);
    return () => {
      clearTimeout(timer);
      searchRequest.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectorId, connectorKind, searchQuery, searchSort]);

  // Another connection starts with an empty filter.
  useEffect(() => {
    setSearchQuery("");
  }, [connectorId]);

  // `key` is what the download is tracked under: the repo for a repo-only
  // download, "repo:QUANT" when a quant was chosen (the server's events name
  // the model that way).
  const startDownload = async (key: string) => {
    if (!connector) return;
    const cid = connector.id;
    setDownloads((s) => startedDownload(s, key));
    setProgress((m) => ({ ...m, [key]: null }));
    setStartedAt((m) => ({ ...m, [key]: Date.now() }));
    setNow(Date.now());
    try {
      // The server starts the download in the background; the progress
      // stream (see the effect above) says when it is finished. No sidecars
      // option: the server ignores it (guide).
      await downloadModel(cid, key);
    } catch (e: any) {
      setDownloads((s) => failedDownload(s, key, e.message));
    }
  };

  // The quant menu on a search result. Each repo's quant list is asked once
  // per connection and kept: undefined = not asked, "loading", or the list.
  const [quantLists, setQuantLists] = useState<Record<string, QuantListEntry[] | "loading">>({});
  // The repo whose sizes list is open (null = none).
  const [quantMenu, setQuantMenu] = useState<{ repo: string } | null>(null);
  const wideScreen = useMediaQuery(useTheme().breakpoints.up("md"));
  const quantMenuRef = useRef(quantMenu);
  quantMenuRef.current = quantMenu;
  const modelIdsRef = useRef<string[] | null>(null);
  modelIdsRef.current = models ? models.map((m) => m.id) : null;
  useEffect(() => {
    setQuantLists({});
    setQuantMenu(null);
  }, [connectorId]);

  // What a tap does once the list is known: download one quant, fall back to
  // the repo-only download, or leave the menu open for a choice.
  const decideTap = (repo: string, list: QuantListEntry[]) => {
    const act = tapAction(repo, mergeQuants(repo, list, modelIdsRef.current));
    if (act.kind === "menu") return;
    setQuantMenu(null);
    startDownload(act.kind === "download" ? act.id : repo);
  };

  const tapDownload = (r: SearchResult) => {
    if (r.id.includes(":")) {
      startDownload(r.id);
      return;
    }
    const known = quantLists[r.id];
    setQuantMenu({ repo: r.id });
    if (Array.isArray(known)) {
      decideTap(r.id, known);
      return;
    }
    if (known === "loading" || !connector) return;
    const cid = connector.id;
    setQuantLists((s) => ({ ...s, [r.id]: "loading" }));
    getRepoQuants(cid, r.id)
      .then((a) => a.quants ?? [])
      .catch(() => [] as QuantListEntry[])
      .then((list) => {
        if (shownId.current !== cid) return;
        setQuantLists((s) => ({ ...s, [r.id]: list }));
        // Decide only if the menu is still open on this repo.
        if (quantMenuRef.current?.repo === r.id) decideTap(r.id, list);
      });
  };

  // The connection's starred (default) model, when the loaded list has it:
  // the quick-access section above the list shows it as its own card, drawn
  // with the same row the list draws (modelRow). Nothing new is asked of the
  // server; the list and the settings above feed it. Not drawn while the list
  // loads (models is null then), when nothing is starred, or when the starred
  // id is not in the list.
  const defaultId = connector?.defaultModel;
  const starred = models && defaultId ? (models.find((m) => m.id === defaultId) ?? null) : null;

  // One model's row as drawn on Settings → Models: the name with its details
  // and chips, the knob, and the star, delete and Load / Unload buttons. The
  // list and the starred section both draw their rows with this, so the two
  // can't drift apart.
  const modelRow = (m: Model, { divider, key }: { divider: boolean; key: string }) => {
    const merged = mergeInstalledDetails(m.details, hfDetails[m.id], m.status === "loaded");
    // The id's author as a prefix on the name, and the quant next to it at the same size.
    const { title, quant } = modelTitle(m.id);
    const open = !!expanded[m.id];
    const loadBar = loadBarFor(m.status, liveLoads[m.id]);
    return (
      // On a phone each model is a small card: the name on top, the
      // buttons and Think, and the details below the name once the
      // title is tapped. On a wider screen it's one row, as before.
      <ListItem key={key} divider={divider} sx={MODEL_CARD_SX}>
        <ListItemText
          sx={{ minWidth: 0, m: 0 }}
          primary={
            <ModelHeader
              // The capability chips below are the labels now, so
              // the row's right end carries no icons of its own.
              // On a phone the chevron sits there, at the row's right
              // end on the name's first line; the name wraps under
              // itself and never pushes the chevron down. On a wider
              // screen it sits right after the name instead (below).
              end={
                <Box
                  sx={{ display: { xs: "flex", sm: "none" }, alignItems: "center", cursor: "pointer" }}
                  onClick={() => setExpanded((s) => ({ ...s, [m.id]: !open }))}
                >
                  {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
                </Box>
              }
            >
              {/* The name toggles the details below it. */}
              <Stack
                component="button"
                type="button"
                direction="row"
                spacing={1}
                useFlexGap
                sx={{
                  alignItems: "center",
                  flexWrap: "wrap",
                  border: 0,
                  bgcolor: "transparent",
                  p: 0,
                  m: 0,
                  font: "inherit",
                  color: "inherit",
                  textAlign: "left",
                  cursor: "pointer",
                }}
                aria-expanded={open}
                aria-label={`${open ? "Hide" : "Show"} details of ${title}`}
                onClick={() => setExpanded((s) => ({ ...s, [m.id]: !open }))}
              >
                <Typography sx={{ overflowWrap: "anywhere" }}>{title}</Typography>
                {/* The quant at the same size and color as the name,
                    by the user's choice. */}
                {quant && <Typography sx={{ overflowWrap: "anywhere" }}>{quant}</Typography>}
                {/* On a wider screen the chevron stays next to the
                    name, not at the row's far end. */}
                <Box sx={{ display: { xs: "none", sm: "flex" }, alignItems: "center" }}>
                  {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
                </Box>
              </Stack>
              <Collapse in={open} unmountOnExit>
                {/* Context and source on one wrapping line.
                    n/a: unloaded and started without --ctx-size, so
                    the server doesn't say until it's loaded (see
                    contextSize).
                    "preset": defined in the server's preset file; "cache": downloaded. */}
                <Box sx={{ overflowWrap: "anywhere", mt: 0.5 }}>
                  {[
                    contextSummary(m.contextSize, merged.contextLength) ??
                      (m.contextSize ? `${m.contextSize.toLocaleString()}-token context` : "Context n/a"),
                    m.source,
                    // Parameters and size: the server's when it says, else Hugging Face's.
                    merged.parameters && `${merged.parameters} parameters`,
                    // No list of the repo's other quantizations: the
                    // quant the user downloaded is in the title, and
                    // Hugging Face models' section covers the rest.
                    detailLine({ sizeBytes: merged.sizeBytes }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Box>
              </Collapse>
              {/* The capability chips stay visible: below the name
                  when collapsed, below the details when expanded. */}
              <CapabilityChips result={{ id: m.id, details: merged }} />
            </ModelHeader>
          }
        />
        {/* The dropdown first, filling the line, then star, delete
            and Load / Unload at the end: the same line as Claude's
            rows. Every kind's row draws its connection's knobs
            through the shared ModelKnobs (and the shared
            ChoiceDropdown): basalt's connection gives one effort
            dropdown (None + the model's native levels, no Think
            switch — its None entry is how thinking is turned off),
            and the shared component draws it like every other
            kind's. */}
        <ModelRowControls
          knobs={<ModelKnobs kind={connector?.kind} id={m.id} capabilities={m.capabilities} settings={settingsFor(m.id)!} change={changeSetting} />}
          buttons={
            <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
              <DefaultButton id={m.id} current={connector?.defaultModel} change={changeDefault} />
              {/* The server can only delete downloaded models, and not while loaded. */}
              {m.canRemove && m.status !== "loaded" ? (
                <Tooltip title="Delete model">
                  <IconButton
                    size="small"
                    onClick={() => setDeleting(m.id)}
                    aria-label={`Delete ${m.id}`}
                  >
                    <DeleteOutlinedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              ) : null}
              {/* The span keeps the tooltip working while the button is disabled. */}
              <LoadControl
                id={m.id}
                status={m.status}
                loading={!!loading[m.id]}
                loadBar={loadBar}
                onLoaded={setLoaded}
              />
            </Stack>
          }
        />
      </ListItem>
    );
  };

  // Picks which connection's models to show; it doesn't change the active one.
  const picker = connectors && connectors.length > 0 && (
    <TextField
      select
      size="small"
      label="Connection"
      value={connector?.id ?? ""}
      onChange={(e) => selectConnector(e.target.value)}
      sx={{ alignSelf: "flex-start", minWidth: "15rem" }}
    >
      {connectors.map((c) => (
        <MenuItem key={c.id} value={c.id}>
          {c.name}
        </MenuItem>
      ))}
    </TextField>
  );

  if (connector?.kind === "anthropic") {
    return (
      <Stack spacing={2}>
        {picker}
        <AnthropicModels
          connector={connector}
          settingsFor={(id) => settingsFor(id)!}
          changeSetting={changeSetting}
          changeDefault={changeDefault}
        />
      </Stack>
    );
  }

  return (
    <Stack spacing={2}>
      {picker}
      <Box>
        <Typography variant="h5">Models</Typography>
        <Typography color="text.secondary">
          Options for each model on {connector ? connector.name : "the selected connection"}. They follow the model to
          any server that has it.
        </Typography>
      </Box>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {connector === null ? (
        <Paper variant="outlined" sx={{ p: 4, textAlign: "center" }}>
          <Typography color="text.secondary">Add a server under Connectors to see its models.</Typography>
        </Paper>
      ) : !models || !settings ? (
        !error && <CircularProgress sx={{ alignSelf: "center" }} />
      ) : (
        <Stack spacing={2}>
          {/* Quick access to the connection's starred (default) model: the
              same row the list draws, in its own card under a small label. */}
          {starred && (
            <Paper variant="outlined">
              <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", px: { xs: 2.5, sm: 3 }, pt: 2 }}>
                <StarIcon fontSize="small" color="primary" />
                <Typography variant="body2" color="text.secondary">
                  Starred model
                </Typography>
              </Stack>
              <List disablePadding>
                {modelRow(starred, { divider: false, key: starred.id })}
              </List>
            </Paper>
          )}

          {/* Model list */}
          <Paper variant="outlined">
            <List disablePadding>
              {models.map((m, i) => modelRow(m, { divider: i < models.length - 1, key: m.id }))}

              {/* Delete confirmation dialog - outside the list */}
              {deleting && (
                <Dialog
                  open={!!deleting}
                  onClose={() => setDeleting(null)}
                  sx={{ maxWidth: "sm" }}
                >
                  <DialogTitle>Delete model?</DialogTitle>
                  <DialogContent>
                    <DialogContentText>
                      This removes the model from the server's cache. The model will still be available on Hugging Face and can be downloaded again.
                    </DialogContentText>
                  </DialogContent>
                  <DialogActions>
                    <Button onClick={() => setDeleting(null)}>Cancel</Button>
                    <Button
                      color="error"
                      onClick={() => handleDelete(deleting!)}
                    >
                      Delete
                    </Button>
                  </DialogActions>
                </Dialog>
              )}
            </List>
          </Paper>

          {/* Explains the Think switch on each model's row, so it sits right under them.
              Basalt rows have no Think switch (their effort dropdown's None entry is how
              thinking is turned off), so the note is drawn for the other kinds only. */}
          {connectorKind !== "basalt" && (
          <Stack spacing={1}>
            <Typography variant="body2" color="text.secondary">
              <b>Thinking</b> lets a reasoning model (like Qwen) work through the problem before it writes its answer.
              <b> None</b> turns it off; <b>Default</b> turns it on; the other choices are the levels the model's chat
              template lists, from quick to thorough. The choices come from the model itself, so a model must be loaded
              to show them. In chat, the model's message then starts with a grey line such as <b>2 steps</b>; click it
              to open the steps, where a bar labelled <b>Reasoning</b> holds what the model thought. Click that bar to
              read it; the time it spent thinking shows at the bar's right end. While it thinks, the status line at the
              bottom shows the latest line of its thinking; tap it to read more. Thinking helps with hard questions but
              is slower, and small models can spend minutes on simple ones. Models whose chat template has no thinking
              mode show no picker.
            </Typography>
            <Typography variant="body2" color="text.secondary">
              <b>Thinking and tools:</b> with it on None, small models usually skip the tools: instead of reading your
              files or searching the web, they answer from what they already know. Pick another choice for a model you
              want to use tools.
            </Typography>
          </Stack>
          )}

          {/* Search section: Hugging Face's GGUF models, what a llama server
              downloads. A basalt server has no download endpoint (its
              module's admin paths carry none), so the section is not drawn
              for it. */}
          {connectorKind === "llama" && (
          <Paper variant="outlined">
            <Box sx={{ p: 2 }}>
              <Typography variant="h6" sx={{ mb: 1.5 }}>
                Hugging Face models
              </Typography>
              {/* One gap between every control, across and down, so wrapped rows keep the same spacing. */}
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center" }}>
                <TextField
                  size="small"
                  label="Filter"
                  placeholder="e.g. llama-2, mistral, qwen"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  // The spinner lives inside the box, so showing it never moves the list.
                  slotProps={{
                    input: {
                      endAdornment: searching ? (
                        <InputAdornment position="end">
                          <CircularProgress size="1rem" />
                        </InputAdornment>
                      ) : undefined,
                    },
                  }}
                  sx={{ flex: "1 1 100%" }}
                />
                <TextField
                  select
                  size="small"
                  label="Sort by"
                  value={searchSort}
                  onChange={(e) => setSearchSort(e.target.value as SearchSort)}
                  sx={{ flex: "1 1 10rem", minWidth: 0 }}
                >
                  <MenuItem value="downloads">Most downloaded</MenuItem>
                  <MenuItem value="likes">Most liked</MenuItem>
                  <MenuItem value="createdAt">Newest</MenuItem>
                  <MenuItem value="trendingScore">Trending</MenuItem>
                </TextField>
              </Box>
              {searchError && (
                <Alert severity="error" onClose={() => setSearchError(null)} sx={{ mt: 1 }}>
                  {searchError}
                </Alert>
              )}
              {searchResults && searchResults.length > 0 && (
                <List disablePadding sx={{ mt: 1, opacity: searching ? 0.5 : 1, transition: "opacity 0.15s" }}>
                  {searchResults.map((r, i) => {
                    const ids = models ? models.map((m) => m.id) : null;
                    // A download of this repo is tracked under the repo or "repo:QUANT".
                    const keys = Object.keys(downloads).filter((k) => k === r.id || k.startsWith(`${r.id}:`));
                    const dk = keys.find((k) => downloads[k]?.state === "downloading") ?? keys[0] ?? r.id;
                    const held = r.id.includes(":") ? [] : installedQuants(r.id, ids);
                    const list = quantLists[r.id];
                    const label = downloadedLabel(held, Array.isArray(list) ? list.length : null);
                    const allHeld = r.id.includes(":") ? isDownloaded(r.id, ids) : label === "Downloaded";
                    return (
                    <ListItem key={r.id} divider={i < searchResults.length - 1} disableGutters sx={{ display: "block" }}>
                      {/* Top row: the name and the download control. */}
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                          <Typography sx={{ fontFamily: "monospace", overflowWrap: "anywhere", flex: "1 1 0", minWidth: 0 }}>
                            {r.id}
                            <Tooltip title="Open the model's page on Hugging Face">
                              <IconButton
                                component="a"
                                href={modelPageUrl(r.id)}
                                target="_blank"
                                rel="noopener noreferrer"
                                size="small"
                                aria-label={`Open ${r.id} on Hugging Face`}
                                color="primary"
                                // The icon's box is exactly one line of the name's text tall and stuck to the top of
                                // its line, and the icon is centred in that box. Inline icons are otherwise aligned by
                                // the height of lowercase letters, which puts them low in a monospace line.
                                sx={(theme) => ({
                                  ml: 0.5,
                                  px: 0.25,
                                  py: 0,
                                  height: `calc(${theme.typography.body1.lineHeight} * ${theme.typography.body1.fontSize})`,
                                  verticalAlign: "top",
                                })}
                              >
                                <OpenInNewIcon sx={{ fontSize: "1.375rem" }} />
                              </IconButton>
                            </Tooltip>
                          </Typography>
                        <DownloadControl
                          id={r.id}
                          downloaded={allHeld}
                          state={downloads[dk]?.state ?? "idle"}
                          percent={progress[dk] ?? null}
                          seconds={startedAt[dk] ? (now - startedAt[dk]) / 1000 : 0}
                          onDownload={() => tapDownload(r)}
                          onCancel={() => setCancelling(dk)}
                        />
                      </Box>
                      {/* Hugging Face's search leaves out author; the id starts with it ("owner/repo"). Details use the card's full width. */}
                      <Typography component="div" variant="body2" color="text.secondary" sx={{ mt: "0.5rem" }}>
                            {[
                              `by ${r.author || r.id.split("/")[0]}`,
                              r.downloads != null && `${r.downloads.toLocaleString()} downloads`,
                              r.likes != null && `${r.likes.toLocaleString()} likes`,
                              modelLicense(r),
                              modelCreated(r.createdAt) && `created ${modelCreated(r.createdAt)}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                            {detailLine(r.details) && (
                              <Box component="div">{detailLine(r.details)}</Box>
                            )}
                            {label && (
                              <Box component="div" sx={{ color: "success.main" }}>
                                {label}
                              </Box>
                            )}
                            {cancelError[dk] && (
                              <Box component="div" sx={{ color: "error.main" }}>
                                Could not cancel: {cancelError[dk]}
                              </Box>
                            )}
                            {downloadFailure(downloads, dk) && (
                              <Box component="div" sx={{ color: "error.main" }}>
                                Download failed: {downloadFailure(downloads, dk)}
                              </Box>
                            )}
                            {/* Capability labels stay last, at the bottom of the card. */}
                            <CapabilityChips result={r} />
                      </Typography>
                    </ListItem>
                    );
                  })}
                </List>
              )}
              <Dialog open={cancelling != null} onClose={() => setCancelling(null)} fullWidth maxWidth="xs">
                <DialogTitle>Cancel this download?</DialogTitle>
                <DialogContent>
                  <DialogContentText>The partly downloaded files will be deleted.</DialogContentText>
                </DialogContent>
                <DialogActions sx={{ flexWrap: "wrap", gap: 0.5 }}>
                  <Button onClick={() => setCancelling(null)}>Keep downloading</Button>
                  <Button color="error" onClick={() => cancelling && confirmCancel(cancelling)}>
                    Cancel download
                  </Button>
                </DialogActions>
              </Dialog>
              {/* The sizes list slides in over the page; the results underneath stay as they are. */}
              {/* Phone: covers the page, tap outside closes. Desktop: stays beside the results with no backdrop, so a stray click can't close it; only the back arrow does. */}
              <Drawer
                anchor="right"
                variant={wideScreen ? "persistent" : "temporary"}
                open={quantMenu != null}
                onClose={() => setQuantMenu(null)}
                slotProps={{ paper: { sx: { width: { xs: "100%", sm: "26rem" }, maxWidth: "100%", p: 2, boxSizing: "border-box" } } }}
              >
                {quantMenu && (
                  <QuantDrawer
                    repo={quantMenu.repo}
                    choices={
                      Array.isArray(quantLists[quantMenu.repo])
                        ? mergeQuants(quantMenu.repo, quantLists[quantMenu.repo] as QuantListEntry[], models ? models.map((m) => m.id) : null)
                        : null
                    }
                    onPick={(id) => {
                      setQuantMenu(null);
                      startDownload(id);
                    }}
                    onBack={() => setQuantMenu(null)}
                  />
                )}
              </Drawer>
              {nextCursor && (
                <Box sx={{ display: "flex", justifyContent: "center", mt: 1 }}>
                  <Button variant="outlined" onClick={() => runSearch(shownQuery, nextCursor, searchSort)} disabled={loadingMore || searching}>
                    {loadingMore ? "Loading…" : "Load more"}
                  </Button>
                </Box>
              )}
              {!searching && searchError === null && searchResults?.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  No GGUF models found on Hugging Face.
                </Typography>
              )}
            </Box>
          </Paper>
          )}
        </Stack>
      )}
    </Stack>
  );
}
