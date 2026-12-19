import { FormControlLabel, Switch, Tooltip } from "@mui/material";
import { type ModelSettings } from "../../../shared/api";
import type { Capabilities, Effort, Kind } from "../../../shared/types/index";
import { connection } from "../../../shared/connections/index";
import ChoiceDropdown from "../shared/ChoiceDropdown";

// The settings one model row shows, whatever the connection: the knobs its
// connection kind gives that model (shared/connections), as controls. Every
// dropdown is the shared ChoiceDropdown, drawing the entries the knob gives: a
// Claude model that takes no effort shows none; one that does gets the Effort
// entries its connection lists; a llama.cpp model has Think. `change` is told
// what changed; effort undefined goes back to the model's own default.
export default function ModelKnobs({
  kind,
  id,
  capabilities,
  settings,
  change,
}: {
  kind: Kind | undefined;
  id: string;
  capabilities?: Capabilities;
  settings: ModelSettings;
  change: (id: string, changes: { think?: boolean; effort?: Effort | undefined }) => void;
}) {
  return (
    <>
      {connection(kind)
        .knobs(capabilities)
        .map((knob) =>
          knob.key === "think" ? (
            // Short label so it stays on the model's line; the note below explains it.
            <Tooltip key="think" title={knob.help}>
              <FormControlLabel
                label={knob.label}
                labelPlacement="start"
                control={
                  <Switch
                    checked={settings.think}
                    onChange={(e) => change(id, { think: e.target.checked })}
                    slotProps={{ input: { "aria-label": `Think before answering with ${id}` } }}
                  />
                }
                sx={{ mr: 0, flexShrink: 0 }}
              />
            </Tooltip>
          ) : (
            // Sent with each message; the entries are the connection's own.
            <ChoiceDropdown
              key="effort"
              knob={knob}
              value={settings.effort}
              onChange={(value) => change(id, { effort: value as Effort | undefined })}
              ariaLabel={`${knob.label} for ${id}`}
            />
          ),
        )}
    </>
  );
}
