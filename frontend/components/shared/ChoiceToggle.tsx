import { ToggleButton, ToggleButtonGroup } from "@mui/material";

export type Choice<T extends string> = { value: T; label: string; title?: string };

// A small row of buttons for picking one of a few choices, such as where a
// message goes while a plan runs or which background jobs are shown. One is
// always picked: clicking the picked one again keeps it.
export default function ChoiceToggle<T extends string>({
  choices,
  value,
  onChange,
  label,
}: {
  choices: Choice<T>[];
  value: T;
  onChange: (v: T) => void;
  // What the choice is about, for screen readers.
  label: string;
}) {
  return (
    <ToggleButtonGroup
      size="small"
      exclusive
      value={value}
      onChange={(_, v: T | null) => v && onChange(v)}
      aria-label={label}
      sx={{ alignSelf: "flex-start", "& .MuiToggleButton-root": { py: 0, px: 1, textTransform: "none", fontSize: "0.75rem" } }}
    >
      {choices.map((c) => (
        <ToggleButton key={c.value} value={c.value} title={c.title}>
          {c.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
