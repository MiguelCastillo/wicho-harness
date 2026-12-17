import { Box, Checkbox, MenuItem, TextField, Typography } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import type { WorkEntry } from "../../../shared/api";
import { bucketCounts, bucketLook, workBuckets, type WorkBucket, type WorkDotColor } from "../../state/workList";

// A bucket's dot colour from the theme. The registry's colours are palette
// keys; grey is not a PaletteColor (it has no main), so it takes grey[500].
function dotColor(t: Theme, color: WorkDotColor): string {
  return color === "grey" ? t.palette.grey[500] : t.palette[color].main;
}

// What the closed select says: every bucket checked is "All", none is "None",
// otherwise the checked labels in bucket order. The buckets are the ones the
// entries actually sit in, so the selection names what the list can show.
export function selectionLabel(entries: WorkEntry[], checked: WorkBucket[]): string {
  const buckets = workBuckets(entries);
  if (checked.length === 0) return "None";
  if (checked.length === buckets.length && buckets.every((b) => checked.includes(b))) return "All";
  return buckets.filter((b) => checked.includes(b)).map((b) => bucketLook(b).label).join(", ");
}

// The work panel's filter as a select, drawn like the jobs panel's
// (JobsFilterMenu.tsx): one full-width field showing the selection, opening a
// menu of checkbox rows — a state-coloured dot, the bucket's label and how
// many entries sit in it in the full list. The rows come from the entries
// themselves (workBuckets), not a fixed list, so a new kind of work card gets
// its row without the filter being touched. Every bucket checked shows every
// entry; none checked shows none. The menu stays open while rows are toggled;
// an outside click or Escape closes it. The field is full width, so its text
// changing never moves anything.
export default function WorkFilterMenu({
  entries,
  checked,
  onChange,
}: {
  entries: WorkEntry[];
  checked: WorkBucket[];
  onChange: (checked: WorkBucket[]) => void;
}) {
  const buckets = workBuckets(entries);
  const counts = bucketCounts(entries);
  return (
    <TextField
      select
      size="small"
      fullWidth
      // No visible label: the value says what it is. The name is for screen readers and hover.
      value={checked}
      onChange={(e) => {
        const next = e.target.value as unknown as WorkBucket[];
        // Always in bucket order, whatever order they were picked in.
        onChange(buckets.filter((b) => next.includes(b)));
      }}
      slotProps={{
        select: {
          multiple: true,
          displayEmpty: true,
          renderValue: (v) => selectionLabel(entries, v as WorkBucket[]),
          SelectDisplayProps: { "aria-label": "Filter work", title: "Filter work" },
        },
      }}
    >
      {buckets.map((b) => {
        const { label, color } = bucketLook(b);
        return (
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
                bgcolor: dotColor(t, color),
              })}
            />
            <Typography variant="body2" sx={{ flexGrow: 1, mr: 1 }}>
              {label}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {counts[b]}
            </Typography>
          </MenuItem>
        );
      })}
    </TextField>
  );
}