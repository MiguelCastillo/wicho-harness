import type { CSSProperties } from "react";
import { createTheme } from "@mui/material";
import { blue } from "@mui/material/colors";
import { tooltipDefaultProps } from "./tooltipDefaults";

// The app's one switch color, in both schemes: MUI's dark-mode primary.
const SWITCH_ON = blue[200];

// Grey (secondary) text, as Typography's own color value. MUI 9 removed the
// system props, so Typography's color matches only its own names (palette
// names and textPrimary / textSecondary / textDisabled); a theme path such as
// "text.secondary" is silently dropped and the text keeps the primary color.
// Use this, or sx={{ color: "text.secondary" }}, never color="text.secondary".
export const GREY_TEXT = "textSecondary" as const;

// The app's text font: MUI's default stack, named so the roles can carry it.
const TEXT_FONT = '"Roboto", "Helvetica", "Arial", sans-serif';

// The app's monospace stack: the system's UI monospace first, then common ones.
export const CODE_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

// Text roles: the app's text standard, defined once here and used as
// Typography variants, so a card never picks a size, font or grey itself.
// - cardMain: a card's main line, the body2 size.
// - cardDetail: a card's details and metadata, the caption size, in grey.
// - code: commands, paths and ids. Sized in em so it follows the text around
//   it (inside cardMain or cardDetail), and a little smaller, since monospace
//   looks bigger and heavier than proportional text at the same size; the
//   same 0.85em the chat's markdown code uses. Color and weight inherit.
declare module "@mui/material/styles" {
  interface TypographyVariants {
    cardMain: CSSProperties;
    cardDetail: CSSProperties;
    code: CSSProperties;
  }
  interface TypographyVariantsOptions {
    cardMain?: CSSProperties;
    cardDetail?: CSSProperties;
    code?: CSSProperties;
  }
}
declare module "@mui/material/Typography" {
  interface TypographyPropsVariantOverrides {
    cardMain: true;
    cardDetail: true;
    code: true;
  }
}

// Light and dark schemes; MUI picks one from the OS setting.
export const theme = createTheme({
  // Font and sizes copy MUI's body2 and caption (a test keeps them equal), so moving a
  // card onto the roles changes little on screen.
  typography: {
    cardMain: { fontFamily: TEXT_FONT, fontWeight: 400, fontSize: "0.875rem", lineHeight: 1.43, letterSpacing: "0.01071em" },
    cardDetail: { fontFamily: TEXT_FONT, fontWeight: 400, fontSize: "0.75rem", lineHeight: 1.66, letterSpacing: "0.03333em" },
    code: { fontFamily: CODE_FONT, fontSize: "0.85em", fontWeight: "inherit", lineHeight: "inherit", letterSpacing: "normal" },
  },
  // The dark scheme's text is a soft off-white, not MUI's pure white: white on
  // near-black glares over a long read.
  colorSchemes: { light: true, dark: { palette: { text: { primary: "#e3e3e3" } } } },
  // One spacing unit is 0.5rem (8px at the default size), so every p, m, gap
  // and spacing in the app scales with the browser's font size.
  spacing: (factor: number) => `${0.5 * factor}rem`,
  components: {
    // How every tooltip opens (see tooltipDefaults.ts for why).
    MuiTooltip: { defaultProps: tooltipDefaultProps() },
    // The roles' elements, and cardDetail's grey. The grey is read from the
    // active scheme's palette here, not baked into the typography above, so it
    // is right in dark mode too.
    MuiTypography: {
      defaultProps: { variantMapping: { cardMain: "p", cardDetail: "p", code: "code" } },
      styleOverrides: {
        root: ({ theme }) => ({
          variants: [{ props: { variant: "cardDetail" }, style: { color: theme.palette.text.secondary } }],
        }),
      },
    },
    MuiSwitch: {
      styleOverrides: {
        switchBase: {
          "&.Mui-checked:not(.Mui-disabled)": { color: SWITCH_ON },
          "&.Mui-checked:not(.Mui-disabled) + .MuiSwitch-track": { backgroundColor: SWITCH_ON },
        },
      },
    },
    // Plain surface bars, not primary-colored ones: on a colored bar, switches
    // and other accent-colored controls can't show their on state.
    MuiAppBar: {
      defaultProps: { color: "inherit", elevation: 0 },
      styleOverrides: {
        root: ({ theme }) => ({
          backgroundColor: theme.palette.background.paper,
          borderBottom: `1px solid ${theme.palette.divider}`,
        }),
      },
    },
  },
});
