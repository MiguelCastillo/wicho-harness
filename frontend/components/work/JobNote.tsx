import { Box, Paper, Stack, Typography } from "@mui/material";
import { jobNoteView } from "../../../shared/harness/index";
import type { BackgroundJob } from "../../../shared/types/index";
import { formatSeconds } from "../../lib/stepFormat";
import { StatusIcon } from "../plan/StatusMark";

// The status icons are as tall as the heading text, as on a thread note.
const statusIconSx = { fontSize: "1.25em", flexShrink: 0 } as const;

// The note where one of the chat's background jobs ended (backend/work/jobs.ts),
// laid out like a thread note (ThreadNote): one padded box, one column.
// - A heading row: an icon for how it ended (green check for exit code 0, red
//   error for another exit code or a signal, amber warning for stopped or
//   lost) and the heading in bold (see jobNoteView).
// - The command, in monospace, as text you can select and copy.
// - One grey line: how it ended (exit code, signal, or why it's unknown), how
//   long it ran when that is known, and the job's id, the one read_job takes.
export default function JobNote({ job }: { job: BackgroundJob }) {
  const view = jobNoteView(job);
  const facts = [view.ended, view.ranMs !== null ? `ran ${formatSeconds(view.ranMs)}` : null, job.id].filter(Boolean).join(" · ");
  return (
    <Paper variant="outlined" sx={{ my: 1, px: 2, py: 1.5 }} data-job-note data-job-id={job.id}>
      <Stack spacing={1}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <StatusIcon kind={view.look} aria-label={view.heading} sx={statusIconSx} />
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
            {view.heading}
          </Typography>
        </Stack>
        <Box
          component="code"
          sx={{ display: "block", fontFamily: "monospace", textAlign: "left", userSelect: "text", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        >
          {job.command}
        </Box>
        {/* The colour goes in sx: this MUI version ignores color="text.secondary" on Typography. */}
        <Typography variant="body2" sx={{ textAlign: "left", color: "text.secondary", overflowWrap: "anywhere" }}>
          {facts}
        </Typography>
      </Stack>
    </Paper>
  );
}
