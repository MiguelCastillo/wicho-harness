import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Box, CssBaseline, ThemeProvider, Typography, createTheme } from "@mui/material";
import EmptyChatAxolotl from "./EmptyChatAxolotl";
import EmptyChatBeaver from "./EmptyChatBeaver";
import EmptyChatBooby from "./EmptyChatBooby";
import EmptyChatChameleon from "./EmptyChatChameleon";
import EmptyChatCrab from "./EmptyChatCrab";
import EmptyChatFlamingo from "./EmptyChatFlamingo";
import EmptyChatHedgehog from "./EmptyChatHedgehog";
import EmptyChatLlama from "./EmptyChatLlama";
import EmptyChatOwl from "./EmptyChatOwl";
import EmptyChatPenguin from "./EmptyChatPenguin";
import EmptyChatPlatypus from "./EmptyChatPlatypus";
import EmptyChatPufferfish from "./EmptyChatPufferfish";
import EmptyChatRedPanda from "./EmptyChatRedPanda";
import EmptyChatRobot from "./EmptyChatRobot";
import EmptyChatSeahorse from "./EmptyChatSeahorse";
import EmptyChatSnail from "./EmptyChatSnail";
import EmptyChatTapir from "./EmptyChatTapir";
import EmptyChatTarsier from "./EmptyChatTarsier";
import EmptyChatWhale from "./EmptyChatWhale";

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
