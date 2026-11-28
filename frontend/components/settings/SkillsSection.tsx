import { useEffect, useState } from "react";
import { Alert, Stack, Typography } from "@mui/material";
import { type SkillList, getSkills } from "../../../shared/api";
import SkillsList from "./SkillsList";

// Settings → Skills: the skills the model can open, where they are kept, and
// any skill files that couldn't be used. Read-only: skills are folders edited
// by hand.
export default function SkillsSection() {
  const [skills, setSkills] = useState<SkillList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getSkills()
      .then(setSkills)
      .catch((e) => setError(e.message));
  }, []);

  return (
    <Stack spacing={2}>
      <Typography variant="h5">Skills</Typography>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {skills && <SkillsList list={skills} />}
    </Stack>
  );
}
