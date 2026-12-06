import { Alert, Box, Stack, Typography } from "@mui/material";
import type { SkillList } from "../../../shared/api";

// Settings → Skills: the user's own skills, where they are kept, and any skill
// files that couldn't be used. This is not every skill the model can open: a
// project can carry its own skills folder, which only reaches a chat working in
// that project, so it is not shown here. Read-only: skills are folders edited by hand.
export default function SkillsList({ list }: { list: SkillList }) {
  return (
    <Stack spacing={1.5} data-testid="skills-list">
      <Box>
        <Typography variant="h6">Skills</Typography>
        <Typography color="text.secondary">
          A skill is a folder with a SKILL.md file in <code>{list.folder}</code>. The model sees each skill's name and
          description, and opens the full instructions when a task matches.
        </Typography>
        <Typography color="text.secondary">
          This list shows the user's own skills. A project can carry its own skills folder; those skills reach a chat
          working in that project and are not shown here.
        </Typography>
      </Box>
      {list.skills.length === 0 ? (
        <Typography color="text.secondary" data-testid="skills-none">
          No skills yet.
        </Typography>
      ) : (
        <Stack spacing={0.5}>
          {list.skills.map((s) => (
            <Typography key={s.name} variant="body2">
              <strong>{s.name}</strong> — {s.description}
            </Typography>
          ))}
        </Stack>
      )}
      {list.problems.length > 0 && (
        <Alert severity="warning" data-testid="skills-problems">
          Some skill files had problems:
          <ul style={{ margin: 0, paddingLeft: "1.25rem" }}>
            {list.problems.map((p) => (
              <li key={p.file}>{p.message}</li>
            ))}
          </ul>
        </Alert>
      )}
    </Stack>
  );
}
