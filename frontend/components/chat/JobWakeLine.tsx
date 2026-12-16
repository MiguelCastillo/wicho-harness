import { Box, Stack } from "@mui/material";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import { CardDetail, CardMainLine, Code } from "../shared/TextRoles";
import { parseJobWakeEntry } from "../../../shared/harness/index";

// The small line where a job wake reply begins (backend/work/jobWake.ts
// starts one): which job ended, how, and its when-done note — drawn with the
// text roles, in place of a user bubble. The wake entry itself is a
// conversation entry in the chat's history (its text starts with
// JOB_WAKE_INTRO, see shared/harness/jobNotes.ts); this is only how that one
// message is drawn, so the entry stays in the history either way. An entry
// that doesn't parse says only that a job ended: an unknown shape is never
// drawn as if it were known. The entry's output tail is not drawn here; the
// jobs tab and read_job hold it.
export default function JobWakeLine({ entry }: { entry: string }) {
  const info = parseJobWakeEntry(entry);
  if (!info) {
    return (
      <Box data-job-wake>
        <CardDetail>A background job you started in this chat has ended.</CardDetail>
      </Box>
    );
  }
  return (
    <Stack direction="row" spacing={0.75} data-job-wake sx={{ width: "100%", minWidth: 0, alignItems: "flex-start" }}>
      <TerminalOutlinedIcon fontSize="small" sx={{ color: "text.secondary", mt: 0.25 }} />
      <Box sx={{ minWidth: 0 }}>
        <CardMainLine>
          Background job <Code>{info.jobId}</Code> {info.status}
        </CardMainLine>
        {info.whenDone && <CardDetail>When done: {info.whenDone}</CardDetail>}
      </Box>
    </Stack>
  );
}