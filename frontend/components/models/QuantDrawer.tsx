import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import CheckIcon from "@mui/icons-material/Check";
import DownloadIcon from "@mui/icons-material/Download";
import {
  Box,
  Chip,
  CircularProgress,
  IconButton,
  List,
  ListItem,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { barFractions, type QuantChoice } from "../../../shared/models/quantChoices";

export interface QuantDrawerProps {
  repo: string;
  /** The repo's quants, or null while the sizes load. */
  choices: QuantChoice[] | null;
  onPick: (id: string) => void;
  onBack: () => void;
}

/** The sizes list for one search result. Only a row's own Download button starts a download; the rest of the row does nothing. */
export default function QuantDrawer({ repo, choices, onPick, onBack }: QuantDrawerProps) {
  const fractions = choices ? barFractions(choices) : [];
  return (
    <Stack spacing={1} sx={{ minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center", minWidth: 0 }}>
        <IconButton aria-label="Back to results" onClick={onBack} size="small">
          <ArrowBackIcon fontSize="small" />
        </IconButton>
        <Typography sx={{ fontFamily: "monospace", overflowWrap: "anywhere", flex: 1, minWidth: 0 }}>{repo}</Typography>
      </Stack>
      {choices == null && (
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", p: 1 }}>
          <CircularProgress size="1rem" />
          <Typography color="text.secondary">Loading sizes…</Typography>
        </Stack>
      )}
      {choices != null && (
        <List disablePadding aria-label={`Sizes of ${repo}`}>
          {choices.map((c, i) => (
            <ListItem
              key={c.id}
              divider={i < choices.length - 1}
              sx={{ display: "flex", flexWrap: "nowrap", gap: 1, px: 1, py: 1, alignItems: "center" }}
            >
              <Box sx={{ flex: "0 0 6rem", width: "6rem", minWidth: 0 }}>
                <Typography sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}>{c.quant}</Typography>
                {c.serverDefault && <Chip size="small" variant="outlined" label="Server default" />}
              </Box>
              <Box aria-hidden sx={{ flex: "1 1 0", minWidth: 0, height: "0.5rem", borderRadius: 1, bgcolor: "action.hover" }}>
                <Box sx={{ width: `${fractions[i] * 100}%`, height: "100%", borderRadius: 1, bgcolor: "primary.main" }} />
              </Box>
              <Typography color="text.secondary" sx={{ flex: "0 0 4.5rem", width: "4.5rem", textAlign: "right", whiteSpace: "nowrap" }}>
                {c.sizeLabel}
              </Typography>
              <Box sx={{ flex: "0 0 2.75rem", width: "2.75rem", display: "flex", justifyContent: "center" }}>
                {c.downloaded ? (
                  <Tooltip title="Downloaded">
                    <Box sx={{ display: "flex" }} aria-label={`${c.quant} is downloaded`}>
                      <CheckIcon color="success" />
                    </Box>
                  </Tooltip>
                ) : (
                  <Tooltip title={`Download ${c.quant}`}>
                    <IconButton color="primary" aria-label={`Download ${c.quant}, ${c.sizeLabel}`} onClick={() => onPick(c.id)}>
                      <DownloadIcon />
                    </IconButton>
                  </Tooltip>
                )}
              </Box>
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  );
}
