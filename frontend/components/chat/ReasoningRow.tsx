import { useState } from "react";
import { Accordion, AccordionDetails, AccordionSummary, Box, Stack, Typography } from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { flatAccordionSx } from "../../lib/stepFormat";
import { FOLD_AT } from "../../lib/fold";
import type { StepStats } from "../../../shared/types/index";
import StepTime from "./StepTime";

// One round's thinking, folded into one row. The thinking is never chat text:
// the row shows only its label and how long the thinking took, and the text
// itself is drawn once the row is opened.
//
// WHAT MAY CHANGE HERE: the label and the hover details, and nothing about
// where the text sits. The opened text always stays inside a box capped at
// FOLD_AT that scrolls inside itself, never a full-height block, so the chat's
// height doesn't change when the row is opened past that cap (AGENTS.md,
// "What's on screen stays"). There is no "show all" here: opening shows the
// text in that box and no more. Not saved: a reload closes it again.
//
// The row is drawn only once the round's thinking is done, inside its steps
// row; while the model is thinking, only the live line at the bottom shows it.
export default function ReasoningRow({
  stats,
  detail,
  text,
}: {
  // How long the thinking took and roughly how many tokens it used; shown at
  // the right of the row, and hovered for the details.
  stats?: StepStats;
  detail: (s: StepStats) => string;
  text: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Accordion
      disableGutters
      expanded={open}
      onChange={(_, o) => setOpen(o)}
      elevation={0}
      // Draw the text only while this is open; nobody opens most of them.
      slotProps={{ transition: { unmountOnExit: true } }}
      sx={flatAccordionSx}
    >
      {/* minWidth 0 down the flex chain lets the label shrink instead of
          widening the reply. */}
      <AccordionSummary
        expandIcon={<ExpandMoreIcon />}
        aria-label="Reasoning"
        sx={{ "& .MuiAccordionSummary-content": { minWidth: 0 } }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", minWidth: 0 }}>
          <Typography variant="body2" color="text.secondary" noWrap>
            Reasoning
          </Typography>
        </Stack>
        <StepTime stats={stats} detail={detail} />
      </AccordionSummary>
      {/* The text sits in one box capped at FOLD_AT, scrolling inside itself,
          so opening the row never makes the chat taller than that cap. */}
      {!open ? null : (
        <AccordionDetails>
          <Box
            data-testid="reasoning-text"
            sx={{ maxHeight: FOLD_AT, overflowY: "auto", overflowWrap: "anywhere" }}
          >
            <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap" }}>
              {text}
            </Typography>
          </Box>
        </AccordionDetails>
      )}
    </Accordion>
  );
}
