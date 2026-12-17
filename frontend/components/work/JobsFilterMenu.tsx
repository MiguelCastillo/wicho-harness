import { Box, Checkbox, MenuItem, TextField, Typography } from "@mui/material";
import type { JobListItem } from "../../../shared/api";
import { BUCKET_LABELS, JOB_BUCKETS, type JobBucket, bucketCounts } from "../../state/jobList";

// Each bucket's dot colour, matching the row chips' palette (STATE_CHIP in
// JobsPanel.tsx): in progress reads info/blue, done success/green, failed
// error/red.
const BUCKET_COLOR: Record<JobBucket, "info" | "success" | "error"> = {
  inProgress: "info",
  done: "success",
  failed: "error",
};

// What the closed select says: every bucket checked is "All", none is "None",
// otherwise the checked labels in bucket order ("In progress, Done").
export function selectionLabel(checked: JobBucket[]): string {
  if (checked.length === 0) return "None";
  if (checked.length === JOB_BUCKETS.length) return "All";
  return JOB_BUCKETS.filter((b) => checked.includes(b))
    .map((b) => BUCKET_LABELS[b])
    .join(", ");
}

// The jobs panel's filter as a select, drawn like the connection picker: one
// full-width field showing the selection, opening a menu of checkbox rows, one
// per bucket — a state-coloured dot, the bucket's label and how many jobs sit
// in it in the full list. Every bucket checked shows every job; none checked
// shows none. The menu stays open while rows are toggled; an outside click or
// Escape closes it. The field is full width, so its text changing never moves
// anything.
export default function JobsFilterMenu({
  jobs,
  checked,
  onChange,
}: {
  jobs: JobListItem[];
  checked: JobBucket[];
  onChange: (checked: JobBucket[]) => void;
}) {
  const counts = bucketCounts(jobs);
  return (
    <TextField
      select
      size="small"
      fullWidth
      // No visible label: the value says what it is. The name is for screen readers and hover.
      value={checked}
      onChange={(e) => {
        const next = e.target.value as unknown as JobBucket[];
        // Always in bucket order, whatever order they were picked in.
        onChange(JOB_BUCKETS.filter((b) => next.includes(b)));
      }}
      slotProps={{
        select: {
          multiple: true,
          displayEmpty: true,
          renderValue: (v) => selectionLabel(v as JobBucket[]),
          SelectDisplayProps: { "aria-label": "Filter jobs", title: "Filter jobs" },
        },
      }}
    >
      {JOB_BUCKETS.map((b) => (
        <MenuItem key={b} value={b}>
          <Checkbox size="small" checked={checked.includes(b)} tabIndex={-1} disableRipple sx={{ p: 0.5, mr: 1 }} />
          <Box
            aria-hidden
            sx={(t) => ({
              width: "0.5rem",
              height: "0.5rem",
              borderRadius: "50%",
              flexShrink: 0,
              mr: 1,
              bgcolor: t.palette[BUCKET_COLOR[b]].main,
            })}
          />
          <Typography variant="body2" sx={{ flexGrow: 1, mr: 1 }}>
            {BUCKET_LABELS[b]}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {counts[b]}
          </Typography>
        </MenuItem>
      ))}
    </TextField>
  );
}
