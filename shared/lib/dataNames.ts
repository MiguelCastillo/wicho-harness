// The names of the app's data folder and config folder, written once.
//
// This file has no node imports on purpose: page code in frontend/ runs in the
// browser and can't use backend/platform/dataDir.ts, but it still needs the names (for
// example to tell the user, or the model, where the rules file is). The server
// builds its real paths from these in backend/platform/dataDir.ts.
//
// The old names (from when the app was called llama-mui) are kept only for the
// one-time move of an old folder and for patterns that must also catch the old
// name, because the old name stays behind as a link to the new folder.
// The names of the page's saved choices in the browser are separate: see
// frontend/lib/storageNames.ts.

// The data folder, directly under the home folder.
export const DATA_NAME = ".wicho";
export const OLD_DATA_NAME = ".llama-mui";

// The config folder (it holds the secret key). On Linux and macOS it is
// <home>/.config/<name>; on Windows it is <home>/AppData/Roaming/<name>.
export const CONFIG_NAME = "wicho";
export const OLD_CONFIG_NAME = "llama-mui";
export const CONFIG_PARENT = ".config";
export const WINDOWS_CONFIG_PARENT = ["AppData", "Roaming"] as const;

// How a path inside the data folder is written in text people and the model
// read, for example dataPathText("rules.md") is "~/.wicho/rules.md".
export const dataPathText = (rest: string): string => `~/${DATA_NAME}/${rest}`;

// Text for a regular expression that matches a literal name.
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Regular-expression text matching the data folder's name, the new one or the
// old one (the old name stays behind as a link, so a pattern that guards the
// folder must catch both), and the same for the config folder with its parent.
export const DATA_NAME_PATTERN = `(?:${escapeRegExp(DATA_NAME)}|${escapeRegExp(OLD_DATA_NAME)})`;
export const CONFIG_PATH_PATTERN = `${escapeRegExp(CONFIG_PARENT)}/(?:${escapeRegExp(CONFIG_NAME)}|${escapeRegExp(OLD_CONFIG_NAME)})`;
