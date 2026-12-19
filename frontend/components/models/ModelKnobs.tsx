import { type ModelSettings } from "../../../shared/api";
import type { Capabilities, Effort, Kind } from "../../../shared/types/index";
import { connection } from "../../../shared/connections/index";
import ChoiceDropdown from "../shared/ChoiceDropdown";

// What a model row's knob changes: Claude's effort, or llama.cpp's thinking
// level. Either one undefined goes back to its default (the model's own effort;
// None, no thinking).
export interface KnobChanges {
  effort?: Effort | undefined;
  thinkingLevel?: string | undefined;
}

// The settings one model row shows, whatever the connection: the knobs its
// connection kind gives that model (shared/connections), as controls. Every
// dropdown is the shared ChoiceDropdown, drawing the entries, labels and
// helper line the knob gives: a Claude model that takes no effort shows none;
// one that does gets the Effort entries its connection lists; a llama.cpp
// model whose template can think gets the Thinking entries its connection
// lists. `change` is told what changed.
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
  change: (id: string, changes: KnobChanges) => void;
}) {
  return (
    <>
      {connection(kind)
        .knobs(capabilities)
        .map((knob) =>
          knob.key === "thinkingLevel" ? (
            // A saved level no entry holds (model not loaded, or a template
            // that no longer lists it) shows as the "" entry but stays saved.
            <ChoiceDropdown
              key="thinkingLevel"
              knob={knob}
              value={settings.thinkingLevel}
              onChange={(value) => change(id, { thinkingLevel: value })}
              ariaLabel={`${knob.label} for ${id}`}
            />
          ) : knob.key === "effort" ? (
            // Sent with each message; the entries are the connection's own.
            <ChoiceDropdown
              key="effort"
              knob={knob}
              value={settings.effort}
              onChange={(value) => change(id, { effort: value as Effort | undefined })}
              ariaLabel={`${knob.label} for ${id}`}
            />
          ) : null,
        )}
    </>
  );
}
