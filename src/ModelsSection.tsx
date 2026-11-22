import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  LinearProgress,
  InputAdornment,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import SearchOutlinedIcon from "@mui/icons-material/SearchOutlined";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import DownloadIcon from "@mui/icons-material/Download";
import CheckIcon from "@mui/icons-material/Check";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import { alpha } from "@mui/material/styles";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import VideocamOutlinedIcon from "@mui/icons-material/VideocamOutlined";
import HubOutlinedIcon from "@mui/icons-material/HubOutlined";
import FastForwardOutlinedIcon from "@mui/icons-material/FastForwardOutlined";
import BoltOutlinedIcon from "@mui/icons-material/BoltOutlined";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import PsychologyOutlinedIcon from "@mui/icons-material/PsychologyOutlined";
import LabelOutlinedIcon from "@mui/icons-material/LabelOutlined";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { applyProgressEvent, elapsedText, type ProgressMap } from "./downloadProgress";
import { clearedDownload, downloadFailure, failedDownload, finishedDownload, isDownloading, startedDownload, type DownloadStates } from "./downloadStates";
import { contextSummary, detailLine, formatQuantizations, isDownloaded, mergeInstalledDetails, type ModelDetails, modelCapabilities, modelCreated, modelLicense, modelPageUrl } from "./modelCapabilities";
import AnthropicModels from "./AnthropicModels";
import ModelKnobs from "./ModelKnobs";
import ModelHeader from "./ModelHeader";
import DefaultButton from "./DefaultButton";
import { getSavedModelsConnectorId, pickModelsConnector, setSavedModelsConnectorId } from "./modelsConnector";
import { modelNameParts } from "./modelNameParts";
import {
  type Connector,
  type Effort,
  type Model,
  type ModelSettings,
  type SearchResult,
  type SearchSort,
  getConnectors,
  getInstalledModelDetails,
  getModelSettings,
  listModelsAdmin,
  searchModels,
  setDefaultModel,
  downloadModel,
  getDownloadProgressStream,
  updateModelSettings,
  loadModel,
  unloadModel,
  deleteModel,
} from "./api";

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
const DOWNLOAD_CONTROL_WIDTH = "2.5rem";
function DownloadControl({
  id,
  downloaded,
  state,
  percent,
  seconds,
  onDownload,
}: {
  id: string;
  downloaded: boolean;
  state: "idle" | "downloading" | "done" | "failed";
  percent: number | null;
  seconds: number;
  onDownload: () => void;
}) {
  const box = { width: DOWNLOAD_CONTROL_WIDTH, height: "2.5rem", display: "flex", alignItems: "center", justifyContent: "center" };
  if (state === "downloading") {
    const text = percent == null ? `Downloading ${elapsedText(seconds)}` : `${percent}% · ${elapsedText(seconds)}`;
    return (
      <Tooltip title={text}>
        <Box sx={box} aria-label={`Downloading ${id}: ${text}`}>
          <CircularProgress size="1.5rem" variant={percent == null ? "indeterminate" : "determinate"} value={percent ?? 0} />
        </Box>
      </Tooltip>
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
          onClick={onDownload}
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
    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, mt: 0.5 }}>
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
    if (!anyDownloading || !connectorId) return;
    const cid = connectorId;
    const finish = (id: string) => {
      if (downloadsRef.current[id]?.state !== "downloading") return;
      setDownloads((s) => (s[id]?.state === "downloading" ? finishedDownload(s, id) : s));
      // Show "Downloaded" with a check for a moment, then the plain label.
      setTimeout(() => setDownloads((s) => (s[id]?.state === "done" ? clearedDownload(s, id) : s)), 2000);
      listModelsAdmin(cid)
        .then((list) => {
          if (shownId.current === cid) setModels(list);
        })
        .catch(() => {});
    };
    const close = getDownloadProgressStream(cid, (ev) => {
      setProgress((m) => applyProgressEvent(m, ev));
      if (ev.event === "download_finished" && typeof ev.model === "string") finish(ev.model);
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      listModelsAdmin(cid)
        .then((list) => {
          const ids = list.map((m) => m.id);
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
  // The connection shown right now, so an action that finishes after the pick
  // changed can tell its answer is for another connection and drop it.
  const shownId = useRef<string | undefined>(undefined);
  shownId.current = connectorId;
  useEffect(() => {
    if (!connectorId || connectorKind !== "llama") return;
    let stale = false;
    listModelsAdmin(connectorId)
      .then((list) => !stale && setModels(list))
      .catch((e) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [connectorId, connectorKind]);

  // What Hugging Face says about the downloaded models, asked once the list is
  // on screen. The list draws first and the rows fill in when this arrives; a
  // failure just leaves them as they are. Asked again only when the set of
  // models changes, not on each load or unload.
  const [hfDetails, setHfDetails] = useState<Record<string, ModelDetails>>({});
  const idsKey = (models ?? []).map((m) => m.id).join(",");
  useEffect(() => {
    setHfDetails({});
    if (!connectorId || !idsKey) return;
    let stale = false;
    getInstalledModelDetails(connectorId, idsKey.split(",").slice(0, 50))
      .then((d) => !stale && setHfDetails(d))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [connectorId, idsKey]);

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
  // it or puts it back. An effort of undefined goes back to the model's default.
  const changeSetting = (id: string, changes: { think?: boolean; effort?: Effort | undefined }) => {
    setSettings((s) => {
      if (!s) return s;
      const { effort: _old, ...rest } = { ...s.defaults, ...s.models[id] };
      const effort = "effort" in changes ? changes.effort : _old;
      return { ...s, models: { ...s.models, [id]: { ...rest, ...(changes.think === undefined ? {} : { think: changes.think }), ...(effort ? { effort } : {}) } } };
    });
    updateModelSettings(
      id,
      { ...(changes.think === undefined ? {} : { think: changes.think }), ...("effort" in changes ? { effort: changes.effort ?? null } : {}) },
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
        const list = await listModelsAdmin(cid);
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

  const startDownload = async (result: SearchResult) => {
    if (!connector) return;
    const cid = connector.id;
    setDownloads((s) => startedDownload(s, result.id));
    setProgress((m) => ({ ...m, [result.id]: null }));
    setStartedAt((m) => ({ ...m, [result.id]: Date.now() }));
    setNow(Date.now());
    try {
      const modelId = result.id;
      // Extract repo and quant from model id like "meta-llama/Llama-2-7b.Q4_K_M"
      const [repo, quant] = modelId.split(":");
      const model = quant ? `${repo}:${quant}` : repo;
      // The server starts the download in the background; the progress
      // stream (see the effect above) says when it is finished.
      await downloadModel(cid, model);
    } catch (e: any) {
      setDownloads((s) => failedDownload(s, result.id, e.message));
    }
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
          {/* Model list */}
          <Paper variant="outlined">
            <List disablePadding>
              {models.map((m, i) => {
                const { family, quant } = modelNameParts(m.id);
                const author = m.id.split(":")[0].includes("/") ? m.id.split(":")[0].split("/")[0] : "";
                const merged = mergeInstalledDetails(m.details, hfDetails[m.id], m.status === "loaded");
                return (
                // On a phone each model is a small card: the name and status on
                // top, one grey details line, then the buttons and Think. On a
                // wider screen it's one row, as before.
                <ListItem
                  key={m.id}
                  divider={i < models.length - 1}
                  sx={{
                    gap: { xs: 1, sm: 2 },
                    flexDirection: { xs: "column", sm: "row" },
                    alignItems: { xs: "stretch", sm: "center" },
                  }}
                >
                  <ListItemText
                    sx={{ minWidth: 0, m: 0 }}
                    primary={
                      <ModelHeader capabilities={m.capabilities}>
                        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap" }}>
                          <Typography sx={{ overflowWrap: "anywhere" }}>{family}</Typography>
                          <Chip
                            size="small"
                            variant="outlined"
                            label={m.status}
                            color={m.status === "loaded" ? "success" : "default"}
                          />
                          {connector?.defaultModel === m.id && <Chip size="small" color="primary" label="default" />}
                        </Stack>
                      </ModelHeader>
                    }
                    // Author, quant, context and source on one wrapping line.
                    // n/a: unloaded and started without --ctx-size, so the
                    // server doesn't say until it's loaded (see contextSize).
                    // "preset": defined in the server's preset file; "cache": downloaded.
                    secondary={
                      <>
                        {[
                          author,
                          quant,
                          contextSummary(m.contextSize, merged.contextLength) ??
                            (m.contextSize ? `${m.contextSize.toLocaleString()}-token context` : "Context n/a"),
                          m.source,
                          // Parameters and size: the server's when it says, else Hugging Face's.
                          merged.parameters && `${merged.parameters} parameters`,
                          formatQuantizations(merged.quantizations) && `quantizations ${formatQuantizations(merged.quantizations)}`,
                          detailLine({ sizeBytes: merged.sizeBytes }),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        <CapabilityChips result={{ id: m.id, details: merged }} />
                      </>
                    }
                    slotProps={{ secondary: { component: "div", sx: { overflowWrap: "anywhere" } } }}
                  />
                  {/* The buttons on the left, Think on the right. */}
                  <Stack
                    direction="row"
                    sx={{ flexShrink: 0, alignItems: "center", justifyContent: "space-between", gap: 2 }}
                  >
                  {/* Star, delete, then Load / Unload. */}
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
                    ) : (
                      <Box sx={{ width: "2.125rem" }} />
                    )}
                    {/* The span keeps the tooltip working while the button is disabled. */}
                    {loading[m.id] ? (
                      <Box sx={{ width: "2.125rem", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        <CircularProgress size="1rem" />
                      </Box>
                    ) : m.status === "loaded" ? (
                      <Tooltip title="Unload model">
                        <IconButton size="small" onClick={() => setLoaded(m.id, false)} aria-label={`Unload ${m.id}`}>
                          <StopIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    ) : m.status === "unloaded" ? (
                      <Tooltip title="Load model">
                        <IconButton size="small" onClick={() => setLoaded(m.id, true)} aria-label={`Load ${m.id}`}>
                          <PlayArrowIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    ) : (
                      <Box sx={{ width: "2.125rem" }} />
                    )}
                  </Stack>
                  <ModelKnobs kind={connector?.kind} id={m.id} capabilities={m.capabilities} settings={settingsFor(m.id)!} change={changeSetting} />
                  </Stack>
                </ListItem>
                );
              })}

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

          {/* Explains the Think switch on each model's row, so it sits right under them. */}
          <Stack spacing={1}>
            <Typography variant="body2" color="text.secondary">
              <b>Think</b> (before answering) lets a reasoning model (like Qwen) work through the problem before it
              writes its answer. In chat, the model's message then starts with a grey line such as <b>2 steps</b>; click
              it to open the steps, where a bar labelled <b>Thoughts</b> holds what the model worked out. Click that bar
              to read it; the time it spent thinking shows at the bar's right end. Thinking helps with hard questions but
              is slower, and small models can spend minutes on simple ones. Models whose chat template has no thinking
              mode ignore the switch.
            </Typography>
            <Typography variant="body2" color="text.secondary">
              <b>Think and tools:</b> with it off, small models usually skip the tools: instead of reading your files or
              searching the web, they answer from what they already know. Turn it on for a model you want to use tools.
            </Typography>
          </Stack>

          {/* Search section */}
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
                  {searchResults.map((r, i) => (
                    <ListItem
                      key={r.id}
                      divider={i < searchResults.length - 1}
                      disableGutters
                      sx={{ pr: `calc(${DOWNLOAD_CONTROL_WIDTH} + 1rem)` }}
                      secondaryAction={
                        <DownloadControl
                          id={r.id}
                          downloaded={isDownloaded(r.id, models ? models.map((m) => m.id) : null)}
                          state={downloads[r.id]?.state ?? "idle"}
                          percent={progress[r.id] ?? null}
                          seconds={startedAt[r.id] ? (now - startedAt[r.id]) / 1000 : 0}
                          onDownload={() => startDownload(r)}
                        />
                      }
                    >
                      <ListItemText
                        sx={{ minWidth: 0 }}
                        primary={
                          <Typography sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>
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
                        }
                        // Hugging Face's search leaves out author; the id starts with it ("owner/repo").
                        slotProps={{ secondary: { component: "div" } }}
                        secondary={
                          <>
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
                            <CapabilityChips result={r} />
                            {downloadFailure(downloads, r.id) && (
                              <Box component="div" sx={{ color: "error.main" }}>
                                Download failed: {downloadFailure(downloads, r.id)}
                              </Box>
                            )}
                          </>
                        }
                      />
                    </ListItem>
                  ))}
                </List>
              )}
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
        </Stack>
      )}
    </Stack>
  );
}
