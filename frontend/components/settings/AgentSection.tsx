import { useEffect, useState } from "react";
import { Alert, Box, Stack, Typography } from "@mui/material";
import { type PersonaList, getPersonas, setDefaultPersona } from "../../../shared/api";
import PersonaDefault from "./PersonaDefault";
import AgentVerification from "./AgentVerification";
import { dataPathText } from "../../../shared/lib/dataNames";
import { usePreferences } from "../../hooks/usePreferences";

// Settings → Agent: the persona new chats start with, how the agent verifies its
// own chat replies (Verification loop, from the server's list of verification kinds), and where the
// user's own rules are kept. The rules aren't edited here: the model proposes a line to add
// or change (add_rule, change_rule) and the user approves it, and the file is plain text for anyone who
// wants to change it by hand.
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

      <Box>
        <Typography variant="h6">Your rules</Typography>
        <Typography color="text.secondary">
          Rules you've kept for every chat are in <code>{dataPathText("rules.md")}</code>. When you ask the model to
          remember something, it proposes a line and you approve it.
        </Typography>
      </Box>
    </Stack>
  );
}
