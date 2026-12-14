// Small rules of the message box's folder chip, apart from the component so
// they can be tested.
import type { SessionState } from "./sessionState.ts";

// Shown, and used as the error, when the working directory or the allowed
// folders are changed while a plan or a reply runs.
export const ATTACHMENTS_LOCKED_NOTE =
  "Folders can't change while a plan or a reply is running. Pause the plan, stop the reply, or wait until it finishes.";

// The last part of a path, which is what the chip shows ("/a/b/app" -> "app").
export const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

// The chat has started once the first reply has fixed the folder the system
// prompt names (Session.promptDir; see makeReply). A finished compaction sets
// promptDir to undefined again (the system prompt is made anew for the next
// reply), so the chip stops being frozen until that reply fixes it. An
// explicit folder change unfreezes it the same way (folderChangeUnfreezes
// below). Frozen now only says the folder is fixed in the current system
// prompt; changing it rebuilds the prompt at the next reply, it no longer
// goes in as a chat update note only.
export const folderIsFrozen = (promptDir: string | null | undefined) => promptDir !== undefined;

// When the user explicitly sets, changes or clears the working directory of a
// chat that already started, the prompt's folder and the project instructions
// go back to "unfixed", so the next reply rebuilds the system prompt with the
// new folder and reads that folder's instructions file (AGENTS.md). Every
// folder-setting path merges this into its change, so none can forget it.
//
// Why: the first reply fixes both (shared/harness/runnerReply.ts fixes
// promptDir from the working directory and projectInstructions from the tool
// context, where null means "fixed: none"). A chat that sent its first message
// with no folder was fixed as "none" for both; the user cancelled, set a
// folder, and the instructions file never loaded, because the fixed state said
// there were none. undefined restores "read it again" — the same mechanism a
// finished compaction uses. The persona stays fixed: it is not project-specific.
export const folderChangeUnfreezes = (): Partial<
  Pick<SessionState, "promptDir" | "projectInstructions">
> => ({ promptDir: undefined, projectInstructions: undefined });

// A new chat starts in the folder of the chat that was open (a stopgap until
// sidebar groups can carry a folder). One place, so it is easy to replace:
// return null here to start new chats without one.
export const folderForNewChat = (openChatsFolder: string | null): string | null => openChatsFolder;
