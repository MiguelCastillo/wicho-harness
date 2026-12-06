// Route for skills (see skills.ts): the list Settings → Skills shows. Read-only;
// the skills are folders the user keeps by hand.
//
// It answers without a chat, so it reads the user's skills folder only and never
// a project's: there is no chat open to say which project to look in, and the
// screen shows the user's skills only. A chat working in a project still gets
// that project's skills from the chat's own environment.

import { type Route, sendJson } from "./http.ts";
import { loadSkills, skillSources } from "../prompt/skills.ts";

// Handles /api/skills; returns false for anything else.
export async function skillRoutes({ res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "skills" || parts.length !== 1 || method !== "GET") return false;
  const { skills, problems } = await loadSkills();
  sendJson(res, 200, {
    // Name and description only: the instructions are for the model.
    skills: skills.map((s) => ({ name: s.name, description: s.description })),
    problems,
    // The user's skills folder, the one these skills were read from. A project's
    // own folder is not listed: this answer is not tied to any project.
    folder: skillSources()[0]?.dir ?? "",
  });
  return true;
}
