import { FormHelperText, MenuItem, TextField, Tooltip } from "@mui/material";
import type { ChoiceKnob } from "../../../shared/connections/index";

// Every model row's dropdown is this wide, whatever its entries or helper
// line, so the rows line up.
const DROPDOWN_WIDTH = "8rem";

// The dropdown on a model row (Settings → Models), for every connection. It
// owns only the look: it draws exactly what the connection's knob gives (the
// entries in order with their labels, the label, the help as a tooltip, the
// helper line, disabled) and bakes in no entry, label or meaning of its own.
// What an entry means (ChoiceEntry.meaning) is never shown here.
//
// The helper line is not inside the field, where it would widen it: it is a
// line of its own taking the whole width of the row, so the row it sits in
// must wrap (flexWrap).
//
// `value` is the saved value; one no entry holds shows as the entry whose
// value is "" and stays saved until the user picks. `onChange` gets the
// picked value, undefined for the "" entry (the setting left out).
export default function ChoiceDropdown({
  knob,
  value,
  onChange,
  ariaLabel,
}: {
  knob: ChoiceKnob;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  ariaLabel: string;
}) {
  const shown = value !== undefined && knob.entries.some((e) => e.value === value) ? value : "";
  return (
    <>
      <Tooltip title={knob.help} placement="left">
        <TextField
          select
          size="small"
          label={knob.label}
          value={shown}
          disabled={knob.disabled === true}
          onChange={(e) => onChange(e.target.value || undefined)}
          slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true }, htmlInput: { "aria-label": ariaLabel } }}
          sx={{ width: DROPDOWN_WIDTH, flexShrink: 0 }}
        >
          {knob.entries.map((entry) => (
            <MenuItem key={entry.value} value={entry.value}>
              {entry.label}
            </MenuItem>
          ))}
        </TextField>
      </Tooltip>
      {knob.helper && <FormHelperText sx={{ flexBasis: "100%", textAlign: "right", m: 0 }}>{knob.helper}</FormHelperText>}
    </>
  );
}
