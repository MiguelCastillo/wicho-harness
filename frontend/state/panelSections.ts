// Whether each section of the sessions panel is open: Sessions, Work in
// progress, Background jobs. Kept in this browser, not on the server: open
// unless the user folded it, per device, like the panel's width and the
// show-steps choice. A UI choice, never part of a session's environment.

const KEYS = {
  sessions: "wicho:panel-sessions",
  work: "wicho:panel-work",
  jobs: "wicho:panel-jobs",
} as const;

export type PanelSection = keyof typeof KEYS;

export function readSectionOpen(section: PanelSection): boolean {
  try {
    return localStorage.getItem(KEYS[section]) !== "0";
  } catch {
    // Storage unreadable: every section starts open, the default.
    return true;
  }
}

export function setSectionOpen(section: PanelSection, open: boolean): void {
  try {
    localStorage.setItem(KEYS[section], open ? "1" : "0");
  } catch {
    // Storage blocked: the choice lasts until the page closes, as nothing keeps it.
  }
}