// Error banners for the chat screen.
//
// A message is either global (about the server or the app, shown in every
// session) or tied to one session (shown only while that session is open).
// Everything here is pure: each function returns a new state and leaves the
// one it was given untouched, so the owner of a message lives in the same
// React state as the message itself.

// Every banner is one of two kinds, chosen where the error is created and never
// guessed from its text:
// - transient: a signal tells when things are back to normal. The banner
//   rechecks by itself on that signal and removes itself on success. `recheck`
//   names which check proves things are back (an id, not a function, so this
//   state stays plain data); a banner without one can only be tried again.
// - dismissible: not transient; the user closes it.
export type ErrorKind = "transient" | "dismissible"

export type ChatError =
  | { message: string; kind: "transient"; recheck?: string }
  | { message: string; kind: "dismissible" }

export type SessionError = ChatError & {
  // True when the message was copied from the server's run for that session.
  // Those are cleared only when the run's error clears, not by the user acting.
  fromRun: boolean
}

export type ChatErrors = {
  global: ChatError | null
  bySession: Record<string, SessionError>
}

export const emptyChatErrors: ChatErrors = { global: null, bySession: {} }

function without(
  bySession: Record<string, SessionError>,
  sessionId: string,
): Record<string, SessionError> {
  if (!(sessionId in bySession)) return bySession
  const next = { ...bySession }
  delete next[sessionId]
  return next
}

function recheckOf(error: ChatError): string | undefined {
  return error.kind === "transient" ? error.recheck : undefined
}

function sameError(a: ChatError, b: ChatError): boolean {
  return a.message === b.message && a.kind === b.kind && recheckOf(a) === recheckOf(b)
}

// Show an error in every session. It must say its kind. Null clears it.
export function setGlobal(state: ChatErrors, error: ChatError | null): ChatErrors {
  if (state.global === error) return state
  if (state.global && error && sameError(state.global, error)) return state
  return { ...state, global: error }
}

// Show an error only in one session. It must say its kind. Null clears that
// session's entry.
export function setSession(
  state: ChatErrors,
  sessionId: string,
  error: ChatError | null,
  fromRun = false,
): ChatErrors {
  if (error === null) {
    const bySession = without(state.bySession, sessionId)
    return bySession === state.bySession ? state : { ...state, bySession }
  }
  const current = state.bySession[sessionId]
  if (current && current.fromRun === fromRun && sameError(current, error)) return state
  return { ...state, bySession: { ...state.bySession, [sessionId]: { ...error, fromRun } } }
}

// Copy the server run's error for a session. A message sets a run entry (unless
// the same one is already there); null clears the entry only if it came from
// the run, so a refusal shown beside it is left alone.
export function mirrorRun(
  state: ChatErrors,
  sessionId: string,
  runError: string | null,
): ChatErrors {
  // The server owns a run's error, so the user closes it; it is never rechecked.
  if (runError !== null) return setSession(state, sessionId, { message: runError, kind: "dismissible" }, true)
  const current = state.bySession[sessionId]
  if (!current || !current.fromRun) return state
  const bySession = without(state.bySession, sessionId)
  return { ...state, bySession }
}

// Sending again: drop the session's old refusal, but never a run error.
export function clearSendRefusal(state: ChatErrors, sessionId: string): ChatErrors {
  const current = state.bySession[sessionId]
  if (!current || current.fromRun) return state
  return { ...state, bySession: without(state.bySession, sessionId) }
}

// Leaving a session: drop its own message, but keep a run error because the
// run is still going on in the server.
export function leaveSession(state: ChatErrors, sessionId: string): ChatErrors {
  return clearSendRefusal(state, sessionId)
}

// The chat shows again: drop the global message and the open session's own
// message, but keep a run error.
export function clearOnShow(state: ChatErrors, openId: string | null): ChatErrors {
  const cleared = openId === null ? state : clearSendRefusal(state, openId)
  return setGlobal(cleared, null)
}

// A named check passed: drop every transient error that named it, the global
// one and any session's own (a run error never names one), and leave the rest.
export function clearRecheck(state: ChatErrors, recheck: string): ChatErrors {
  let next = state
  if (next.global && recheckOf(next.global) === recheck) next = setGlobal(next, null)
  for (const [id, entry] of Object.entries(state.bySession)) {
    if (!entry.fromRun && recheckOf(entry) === recheck) next = setSession(next, id, null)
  }
  return next
}

// Whether any transient error is showing somewhere, so a signal that things
// are back (tab visible, network online) has something to recheck. A run error
// is never transient.
export function hasTransient(state: ChatErrors): boolean {
  if (state.global?.kind === "transient") return true
  return Object.values(state.bySession).some((e) => !e.fromRun && e.kind === "transient")
}

// The session is gone: forget everything about it.
export function dropSession(state: ChatErrors, sessionId: string): ChatErrors {
  const bySession = without(state.bySession, sessionId)
  return bySession === state.bySession ? state : { ...state, bySession }
}

// The error the banner shows: the open session's own, else the global one.
export function visibleEntry(state: ChatErrors, openId: string | null): ChatError | null {
  if (openId !== null) {
    const own = state.bySession[openId]
    if (own) return own
  }
  return state.global
}

// Just the text of the error the banner shows.
export function visibleError(state: ChatErrors, openId: string | null): string | null {
  return visibleEntry(state, openId)?.message ?? null
}

// The user closed the banner: drop just the entry it was showing (the open
// session's own, else the global one) and leave every other entry alone.
export function dismissVisible(state: ChatErrors, openId: string | null): ChatErrors {
  if (openId !== null && state.bySession[openId]) return setSession(state, openId, null)
  return setGlobal(state, null)
}
