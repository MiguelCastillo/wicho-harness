// Whether the server holds the open chat, and the two ways the page writes it.
//
// The page never guesses this: a chat is held only after the server said so
// (it read the chat, created it, or saved it). Until then, and again after a
// save is answered "not on the server" (it was deleted while open), the chat
// is a draft: it lives in this browser only and is never saved. A draft
// becomes a chat only through the server's one create step, at Send (or Run,
// or Compact), with the connection, model, folders and persona chosen on it.
import { createSession, notOnServer, saveSession, type CreateEnvironment } from "../../shared/api";
import type { Session, SessionSummary } from "../../shared/types/index";

type Row = SessionSummary & { revision: number };

// A save of the open chat, as the page does it while the chat changes. A
// draft is not saved at all ("draft", nothing sent). A held chat the server
// says it doesn't have answers "gone": nothing was written and the chat is a
// draft again; it is not created again here.
export async function saveIfHeld(s: Session, held: boolean): Promise<{ row: Row } | "draft" | "gone"> {
  if (!held) return "draft";
  try {
    return { row: await saveSession(s) };
  } catch (e) {
    if (notOnServer(e)) return "gone";
    throw e;
  }
}

// Before a message, a compact or a Run: makes sure the server holds the chat,
// then saves it as the page has it. A draft (or a held chat the server no
// longer has) goes through the create step with `environment`; if that is
// refused, this throws the server's plain message and nothing was sent.
// `inSync`: the server already holds exactly this copy, so a held chat isn't
// sent again. `created`: this call created the chat, so a send that fails
// afterwards may remove it again (one that already existed is never removed).
export async function holdForSend(
  s: Session,
  { held, inSync, environment }: { held: boolean; inSync: boolean; environment: CreateEnvironment },
): Promise<{ row: Row | null; created: boolean }> {
  if (held) {
    if (inSync) return { row: null, created: false };
    try {
      return { row: await saveSession(s), created: false };
    } catch (e) {
      if (!notOnServer(e)) throw e;
      // Deleted while it was open: this Send is the user's choice to have it, so it is created.
    }
  }
  const { created } = await createSession(s.id, environment);
  return { row: await saveSession(s), created };
}

// What a draft is created with: the choice on the page, from the session as
// it is now and the connection and model the message is sent with.
export const createEnvironmentOf = (s: Session, choice: { connectorId?: string | null; model?: string | null }): CreateEnvironment => ({
  connectorId: choice.connectorId ?? null,
  model: choice.model ?? null,
  workingDir: s.workingDir ?? null,
  attachments: s.attachments,
  ...(s.persona ? { persona: s.persona } : {}),
});
