import { Typography } from "@mui/material";
import { connection } from "../../../shared/connections/index";
import type { Kind } from "../../../shared/api";
import type { Capabilities } from "../../../shared/connections/types";

// What the message box says when the model's connector withholds tools
// (withholdsTools in shared/connections). The page doesn't decide that: it asks
// the connector and draws this line only when the answer is yes. Unknown
// capabilities give no, so nothing is drawn. It depends only on the model, so
// it is not drawn and taken back during a reply. Not known: no real model
// with a template that refuses tools has been seen, so the wording is checked
// against fixtures only.
export const withoutToolsNote = (model?: string) =>
  `${model || "This model"}'s template can't take tools, so none are sent. It can chat but not use tools.`;

export function NoToolsNote({ kind, capabilities, model }: { kind?: Kind; capabilities?: Capabilities; model?: string }) {
  if (!connection(kind).withholdsTools(capabilities)) return null;
  return (
    <Typography variant="caption" color="warning.main" role="status" data-testid="no-tools-note">
      {withoutToolsNote(model)}
    </Typography>
  );
}
