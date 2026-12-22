// ContextToggle: a "Context" button that opens a block of text under it, closed
// by default. The plan card uses it for the plan's context and each step row
// for the message sent to the model, so both look the same.

import { useState } from "react";
import { Box, Button, Collapse, Typography } from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";

export function ContextToggle({
  text,
  label = "Context",
}: {
  text: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Box>
      <Button
        size="small"
        color="inherit"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        endIcon={
          <ExpandMoreIcon
            sx={{
              transform: open ? "rotate(180deg)" : "none",
              transition: "transform 0.15s",
            }}
          />
        }
        sx={{
          ml: -0.75,
          color: "text.secondary",
          textTransform: "none",
          typography: "body1",
        }}
      >
        {label}
      </Button>
      <Collapse in={open} unmountOnExit>
        <Typography
          variant="body1"
          color="text.secondary"
          sx={{
            whiteSpace: "pre-wrap",
            // A long unbroken run (a line of dashes, a path) scrolls inside
            // this box instead of widening the whole page.
            overflowX: "auto",
            mt: 0.5,
            pl: 1.5,
            borderLeft: 2,
            borderColor: "divider",
          }}
        >
          {text}
        </Typography>
      </Collapse>
    </Box>
  );
}
