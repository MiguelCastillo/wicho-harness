// Small rules of the message box's folder chip, apart from the component so
// they can be tested.

// Shown, and used as the error, when the working directory or the allowed
// folders are changed while a plan or a reply runs.
export const ATTACHMENTS_LOCKED_NOTE =
  "Folders can't change while a plan or a reply is running. Pause the plan, stop the reply, or wait until it finishes.";

// The last part of a path, which is what the chip shows ("/a/b/app" -> "app").
export const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

// The chat has started once the first reply has fixed the folder the system
// prompt names (Session.promptDir; see makeReply). A finished compaction sets
// promptDir to undefined again (the system prompt is made anew for the next
// reply), so the chip stops being frozen until that reply fixes it. The chip is
// a picker in both states; frozen only says a change goes in as a chat update
// (applies from the next reply) instead of into the system prompt.
export const folderIsFrozen = (promptDir: string | null | undefined) => promptDir !== undefined;

// A new chat starts in the folder of the chat that was open (a stopgap until
// sidebar groups can carry a folder). One place, so it is easy to replace:
// return null here to start new chats without one.
export const folderForNewChat = (openChatsFolder: string | null): string | null => openChatsFolder;
