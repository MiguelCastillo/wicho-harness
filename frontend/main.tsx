import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CssBaseline, ThemeProvider } from "@mui/material";
import App from "./App";
import { moveOldStorageNames } from "./lib/storageNames";
import { theme } from "./lib/theme";

// Before anything reads a saved choice: carry over values saved under the old name.
moveOldStorageNames();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <App />
    </ThemeProvider>
  </StrictMode>,
);
