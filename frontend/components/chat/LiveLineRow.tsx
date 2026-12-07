import { useState } from "react";
import { Box, CircularProgress, Typography } from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import Elapsed, { type StreamRate } from "./Elapsed";
import { FOLD_AT } from "../../lib/fold";

// The one status line at the bottom of a reply while it is still running: a
// small spinner, what the model said it is doing (`text`), and the time since
// the task started (`since`). It holds no history: the reply's history is drawn
// above it, in place. It is always the last thing in its reply: nothing is
// drawn under it while the reply runs.
//
// WHAT MAY CHANGE HERE: the line may be made tappable to show the rest of its
// own `text` (uncut, since a long one is cut off with "…"; while the model
// thinks it is the latest paragraph of its thinking). Tapping anywhere on the
// line does it; the arrow only shows the state. Opened, the text sits in a box
// capped at FOLD_AT that scrolls inside itself, the same cap as the reasoning
// row, so a long paragraph never makes the reply taller than that.
// It must not show anything else. The danger is large content (steps, rounds,
// streaming text, anything worth 30 seconds of reading) that is readable here
// and then vanishes when the reply moves into the chat. AGENTS.md, "What's on
// screen stays", has the principle. With `rate`, the time is followed by
// the streaming speed. Display only: the caller decides when to show it.
export default function LiveLineRow({
  text,
  since,
  rate,
}: {
  text: string;
  since: number;
  rate?: { current: StreamRate };
}) {
  // Tapping the whole line toggles between one cut-off line and the whole
  // sentence. Only `text` is ever shown here, per the note above.
  const [open, setOpen] = useState(false);
  return (
    // Closed: one flex row (spinner, words, then arrow and time at the right;
    // minWidth 0 down the chain lets a long note shrink to one line instead of
    // widening the reply). Open: the spinner floats left and the arrow and
    // time float right, so the sentence flows around them and fills the width
    // under them. The arrow and time come before the words in the page and are
    // moved after them while closed with `order`, because a float only lets
    // text flow around it when it comes first.
    <Box
      role="button"
      tabIndex={0}
      aria-expanded={open}
      aria-label={`Working: ${text}`}
      onClick={() => setOpen((o) => !o)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setOpen((o) => !o);
        }
      }}
      sx={{ display: open ? "flow-root" : "flex", alignItems: "center", gap: 1, minWidth: 0, cursor: "pointer" }}
    >
      <CircularProgress
        size="0.875rem"
        sx={{ flexShrink: 0, order: 1, float: open ? "left" : "none", mr: open ? 1 : 0, mt: open ? "0.3rem" : 0 }}
      />
      {/* Only shows the state (the arrow); the whole line is what opens and
          closes it. The page's text is body1 (see AGENTS.md, Styling), so the
          words and the time are the same size; the time is only a quieter
          colour. */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          flexShrink: 0,
          order: 3,
          float: open ? "right" : "none",
          ml: open ? 1 : 0,
          color: "action.active",
        }}
      >
        {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
        <Elapsed since={since} rate={rate} variant="body1" color="text.secondary" />
      </Box>
      <Typography
        variant="body1"
        noWrap={!open}
        title={text}
        data-testid="live-line-text"
        // Italic and quieter, same size: so the live status is never mistaken
        // for the reply's own text. Open, it is capped at FOLD_AT and scrolls
        // inside itself (see the note above).
        sx={{
          order: 2,
          minWidth: 0,
          overflowWrap: "anywhere",
          fontStyle: "italic",
          color: "text.secondary",
          ...(open ? { maxHeight: FOLD_AT, overflowY: "auto" } : {}),
        }}
      >
        {text}
      </Typography>
    </Box>
  );
}
