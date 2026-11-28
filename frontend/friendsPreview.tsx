import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Box, CssBaseline, ThemeProvider, Typography, createTheme } from "@mui/material";
import EmptyChatAxolotl from "./components/emptyChat/EmptyChatAxolotl";
import EmptyChatBeaver from "./components/emptyChat/EmptyChatBeaver";
import EmptyChatBooby from "./components/emptyChat/EmptyChatBooby";
import EmptyChatChameleon from "./components/emptyChat/EmptyChatChameleon";
import EmptyChatCrab from "./components/emptyChat/EmptyChatCrab";
import EmptyChatFlamingo from "./components/emptyChat/EmptyChatFlamingo";
import EmptyChatHedgehog from "./components/emptyChat/EmptyChatHedgehog";
import EmptyChatLlama from "./components/emptyChat/EmptyChatLlama";
import EmptyChatOwl from "./components/emptyChat/EmptyChatOwl";
import EmptyChatPenguin from "./components/emptyChat/EmptyChatPenguin";
import EmptyChatPlatypus from "./components/emptyChat/EmptyChatPlatypus";
import EmptyChatPufferfish from "./components/emptyChat/EmptyChatPufferfish";
import EmptyChatRedPanda from "./components/emptyChat/EmptyChatRedPanda";
import EmptyChatRobot from "./components/emptyChat/EmptyChatRobot";
import EmptyChatSeahorse from "./components/emptyChat/EmptyChatSeahorse";
import EmptyChatSnail from "./components/emptyChat/EmptyChatSnail";
import EmptyChatTapir from "./components/emptyChat/EmptyChatTapir";
import EmptyChatTarsier from "./components/emptyChat/EmptyChatTarsier";
import EmptyChatWhale from "./components/emptyChat/EmptyChatWhale";

// A page (friends.html, dev server only) that shows every empty-chat animal, each
// above the same heading it has in the real empty chat, so they can be looked at and
// hovered without hunting for them through random picks. When an animal is added to
// the empty chat, add it to FRIENDS too. Not part of the app or its build.
const theme = createTheme({
  colorSchemes: { light: true, dark: { palette: { text: { primary: "#e3e3e3" } } } },
  spacing: (factor: number) => `${0.5 * factor}rem`,
  typography: { body1: { fontSize: "1.0625rem" } },
});

const FRIENDS = [
  { name: "Whale", Animal: EmptyChatWhale },
  { name: "Llama", Animal: EmptyChatLlama },
  { name: "Snail", Animal: EmptyChatSnail },
  { name: "Robot", Animal: EmptyChatRobot },
  { name: "Owl", Animal: EmptyChatOwl },
  { name: "Crab", Animal: EmptyChatCrab },
  { name: "Flamingo", Animal: EmptyChatFlamingo },
  { name: "Penguin", Animal: EmptyChatPenguin },
  { name: "Hedgehog", Animal: EmptyChatHedgehog },
  { name: "Beaver", Animal: EmptyChatBeaver },
  { name: "Axolotl", Animal: EmptyChatAxolotl },
  { name: "Chameleon", Animal: EmptyChatChameleon },
  { name: "Pufferfish", Animal: EmptyChatPufferfish },
  { name: "Blue-footed booby", Animal: EmptyChatBooby },
  { name: "Tapir", Animal: EmptyChatTapir },
  { name: "Platypus", Animal: EmptyChatPlatypus },
  { name: "Red panda", Animal: EmptyChatRedPanda },
  { name: "Tarsier", Animal: EmptyChatTarsier },
  { name: "Seahorse", Animal: EmptyChatSeahorse },
];

function Friends() {
  return (
    <Box sx={{ maxWidth: "40rem", mx: "auto", p: 2, display: "flex", flexDirection: "column", gap: 3 }}>
      <Typography variant="body2" color="text.secondary">
        All the empty-chat animals, one under another. Hover each one.
      </Typography>
      {FRIENDS.map(({ name, Animal }) => (
        <Box key={name} sx={{ border: "1px solid", borderColor: "divider", borderRadius: "8px", p: 2 }}>
          <Typography variant="caption" color="text.secondary">
            {name}
          </Typography>
          {/* The animal sits just above this box, as it does above the real heading. */}
          <Box sx={{ position: "relative", mt: 13, textAlign: "center" }}>
            <Animal />
            <Typography variant="h4" component="h1">
              How can I help you?
            </Typography>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Friends />
    </ThemeProvider>
  </StrictMode>,
);
