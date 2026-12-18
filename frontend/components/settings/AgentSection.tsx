import { useEffect, useState } from "react";
import { Alert, Box, Stack, Typography } from "@mui/material";
import { type PersonaList, getPersonas, setDefaultPersona } from "../../../shared/api";
import PersonaDefault from "./PersonaDefault";
import AgentVerification from "./AgentVerification";
import AgentStepCheck from "./AgentStepCheck";
import AgentSmartTrimming from "./AgentSmartTrimming";
import { dataPathText } from "../../../shared/lib/dataNames";
import { usePreferences } from "../../hooks/usePreferences";

// Settings → Agent: the persona new chats start with, how the agent verifies its
// own chat replies (Verification loop, from the server's list of verification kinds), whether each
// plan step's replies are checked (Plan step replies, from the server's list of step check kinds), whether
// requests trim old tool results and thinking (Smart trimming, the server's saved value), and where the
// user's own rules are kept. The rules aren't edited here, and the model has no tool to change them:
// the file is plain text that the user changes by hand.
export default function AgentSection() {
  const [personas, setPersonas] = useState<PersonaList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = usePreferences(setError);

  useEffect(() => {
    getPersonas()
      .then(setPersonas)
      .catch((e) => setError(e.message));
  }, []);

  const choosePersona = (name: string) => {
    setError(null);
    setDefaultPersona(name)
      .then((r) => setPersonas((p) => (p ? { ...p, defaultPersona: r.defaultPersona } : p)))
      .catch((e) => setError(e.message));
  };

  return (
    <Stack spacing={2}>
      <Typography variant="h5">Agent</Typography>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {personas && (
        <PersonaDefault
          personas={personas.personas}
          chosen={personas.defaultPersona}
          problems={personas.problems.map((p) => `${p.file}: ${p.message}`)}
          folder={personas.folder}
          onChoose={choosePersona}
        />
      )}

      {/* Nothing until the server's answer arrives. */}
      {prefs && (
        <AgentVerification
          kinds={prefs.verificationKinds}
          chosen={prefs.answerVerification}
          onChoose={(id) => setPrefs({ answerVerification: id })}
        />
      )}
      {/* An answer without the list (a server from before it) draws nothing. */}
      {prefs?.stepCheckKinds && (
        <AgentStepCheck
          kinds={prefs.stepCheckKinds}
          chosen={prefs.stepCheck}
          onChoose={(id) => setPrefs({ stepCheck: id })}
        />
      )}
      {/* Only a boolean from the server draws the row; no answer, or one without it, draws nothing. */}
      {typeof prefs?.smartTrimming === "boolean" && (
        <AgentSmartTrimming on={prefs.smartTrimming} onChange={(on) => setPrefs({ smartTrimming: on })} />
      )}

      <Box>
        <Typography variant="h6">Your rules</Typography>
        <Typography color="text.secondary">
          Rules for every chat are in <code>{dataPathText("rules.md")}</code>. Edit that file to change them; the
          model can't.
        </Typography>
      </Box>
    </Stack>
  );
}
