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
// line does it; the arrow only shows the state. Opened, the whole line is a box
// capped at FOLD_AT that scrolls inside itself, the same cap as the reasoning
// row, so a long paragraph never makes the reply taller than that. Opened, the
// spinner floats left and the arrow and time float right, both at the top, and
// the text flows around them, then runs the full width under them.
// It must not show anything else. The danger is large content (steps, rounds,
// streaming text, anything worth 30 seconds of reading) that is readable here
// and then vanishes when the reply moves into the chat. AGENTS.md, "What's on
// screen stays", has the principle. With `rate`, the time is preceded by
// the streaming speed ("N tps · ", once the round has streamed for a second),
// so the time stays at the right edge when the speed comes and goes. Display only: the caller decides when to show it.
export default function LiveLineRow({
  text,
  since,
  rate,
}: {
  text: string;
  since: number;
  rate?: StreamRate;
}) {
  // Tapping the whole line toggles between one cut-off line and the whole
  // sentence. Only `text` is ever shown here, per the note above.
  const [open, setOpen] = useState(false);
  const tail = (
    <Box
      data-testid="live-line-footer"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        flexShrink: 0,
        color: "action.active",
        ...(open ? { float: "right", ml: 1 } : {}),
      }}
    >
      {open ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
      <Elapsed since={since} rate={rate} speedFirst variant="body1" color="text.secondary" />
    </Box>
  );
  return (
    // Closed: one flex row (spinner, words, then arrow and time at the right;
    // minWidth 0 down the chain lets a long note shrink to one line instead of
    // widening the reply). Open: the spinner floats left and the arrow and time
    // float right, so the sentence flows around them; the box itself is capped
    // and scrolls (the text must not be its own scroll box, or it would sit
    // beside the floats instead of around them).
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
      sx={{
        display: open ? "flow-root" : "flex",
        alignItems: "center",
        gap: 1,
        minWidth: 0,
        cursor: "pointer",
        ...(open ? { maxHeight: FOLD_AT, overflowY: "auto" } : {}),
      }}
    >
      <CircularProgress
        size="0.875rem"
        sx={{ flexShrink: 0, float: open ? "left" : "none", mr: open ? 1 : 0, mt: open ? "0.3rem" : 0 }}
      />
      {/* The arrow only shows the state; the whole line is what opens and
          closes it. The page's text is body1 (see AGENTS.md, Styling), so the
          words and the time are the same size; the time is only a quieter
          colour. Open, arrow and time float at the top right and come before
          the text, so it flows around them; closed, they sit at the right end
          of the row, after it. */}
      {open && tail}
      <Typography
        variant="body1"
        noWrap={!open}
        title={text}
        data-testid="live-line-text"
        // Italic and quieter, same size: so the live status is never mistaken
        // for the reply's own text.
        sx={{
          minWidth: 0,
          overflowWrap: "anywhere",
          fontStyle: "italic",
          color: "text.secondary",
        }}
      >
        {text}
      </Typography>
      {!open && tail}
    </Box>
  );
}
