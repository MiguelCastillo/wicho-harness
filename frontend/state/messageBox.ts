// What is in the message box: the text typed and the images added, not sent
// yet. It is a small store, owned by the chat and shared with the box, instead
// of state in either:
// - Typing redraws only what reads it: the box itself, and the Edit buttons on
//   screen, which follow only whether it is empty. The chat and its messages
//   aren't drawn again (in a long chat that took ~100 ms a keystroke).
// - The chat puts text in the box (Edit, the up arrow, a queued message taken
//   back) by writing it here; the box focuses itself when that happens.
// - Every change of the text is kept as the chat's draft (drafts.ts), so a
//   refresh brings it back, whoever made the change.

import { loadDraft, saveDraft } from "./drafts";

// An image added to the box: the file, ready to upload, and its preview's
// object URL (revoked once it is no longer shown).
export type PendingImage = { blob: Blob; preview: string; name: string };

// A text file or PDF added to the box: its text, read in the browser, and
// whether it was cut to the size cap.
export type PendingDocument = { name: string; text: string; truncated: boolean };

export type BoxContent = { text: string; images: PendingImage[]; documents: PendingDocument[] };

export type MessageBox = {
  // What is in the box now. The same object until something changes, so it
  // can be read with useSyncExternalStore. The text is for the chat the box is
  // for (see sessionId), so a chat that reads it for another chat (one opened
  // meanwhile) gets that chat's saved draft instead (see textFor).
  get: () => BoxContent;
  // Nothing typed (spaces don't count) and no images: what Edit needs.
  isEmpty: () => boolean;
  // The chat the box is for now: the one the chat component opened it for,
  // which is what the box's own text belongs to.
  sessionId: () => string;
  // The text for chat `id`: the box's own text when it is for that chat,
  // else that chat's saved draft (the box's text belongs to another chat,
  // opened meanwhile).
  textFor: (id: string) => string;
  // Shows chat `id`'s saved draft. The images stay, as they did before.
  show: (id: string) => void;
  // Replaces the text and keeps it as the draft of the chat shown.
  setText: (text: string) => void;
  // The same for chat `id`, which may no longer be shown (a send that ends
  // after another chat was opened): then only its draft is changed.
  setTextFor: (id: string, text: string) => void;
  setImages: (images: PendingImage[]) => void;
  setDocuments: (documents: PendingDocument[]) => void;
  // Puts text in the box for the user to change and send, adds `images`, and
  // asks the box to take focus.
  fill: (text: string, images?: PendingImage[]) => void;
  // Calls `listener` whenever fill is called (the box focuses itself).
  onFill: (listener: () => void) => () => void;
  // Calls `listener` on each change; the returned function stops it.
  subscribe: (listener: () => void) => () => void;
};

export type Drafts = { load: (id: string) => string; save: (id: string, text: string) => void };

export function createMessageBox(sessionId: string, drafts: Drafts = { load: loadDraft, save: saveDraft }): MessageBox {
  let shown = sessionId;
  // The chat the box's own text belongs to: a change made for it (a send, a
  // voice transcription) updates it, and it is what the box shows until
  // another chat is opened.
  let owner = sessionId;
  let content: BoxContent = { text: drafts.load(sessionId), images: [], documents: [] };
  // Per-session attachments, kept in memory (blobs can't go to localStorage).
  // When a session is shown, its attachments are restored; when it is left,
  // its current attachments are stored here.
  const attachmentsBySession = new Map<string, { images: PendingImage[]; documents: PendingDocument[] }>();
  const listeners = new Set<() => void>();
  const fillListeners = new Set<() => void>();
  const change = (next: Partial<BoxContent>) => {
    content = { ...content, ...next };
    listeners.forEach((l) => l());
  };
  const setTextFor = (id: string, text: string) => {
    drafts.save(id, text);
    if (id === owner && text !== content.text) change({ text });
  };
  // The text for chat `id`: the box's own text when it belongs to that chat,
  // otherwise the chat's saved draft (the box's text belongs to another chat,
  // opened meanwhile).
  const textFor = (id: string) => (owner === id ? content.text : drafts.load(id));
  const listen = (set: Set<() => void>) => (listener: () => void) => {
    set.add(listener);
    return () => void set.delete(listener);
  };
  return {
    get: () => content,
    // Nothing typed (spaces don't count) and no images: what Edit needs.
    isEmpty: () => !content.text.trim() && content.images.length === 0 && content.documents.length === 0,
    // The text for chat `id` (see textFor above), for the chat that reads it.
    textFor: (id: string) => textFor(id),
    // The chat the box is for now: the one shown, which is what the box's own
    // text belongs to.
    sessionId: () => shown,
    show: (id) => {
      if (id === shown) return;
      // Store the current session's attachments before switching.
      attachmentsBySession.set(shown, { images: content.images, documents: content.documents });
      shown = id;
      // Restore the new session's attachments (or empty if none were stored).
      const stored = attachmentsBySession.get(id) ?? { images: [], documents: [] };
      change({ text: drafts.load(id), images: stored.images, documents: stored.documents });
      owner = id;
    },
    setText: (text) => setTextFor(shown, text),
    setTextFor,
    setImages: (images) => change({ images }),
    setDocuments: (documents) => change({ documents }),
    fill: (text, images) => {
      setTextFor(shown, text);
      if (images?.length) change({ images: [...content.images, ...images] });
      fillListeners.forEach((l) => l());
    },
    onFill: listen(fillListeners),
    subscribe: listen(listeners),
  };
}
