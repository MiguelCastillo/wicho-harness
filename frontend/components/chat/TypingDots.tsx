import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// Three dots that grow and shrink in turn while a reply hasn't started, and in
// the reasoning row while its round is still thinking. One copy, so both show
// the same dots at the same height.
const typingDot = keyframes({
  "0%, 80%, 100%": { transform: "scale(0.4)", opacity: 0.4 },
  "40%": { transform: "scale(1)", opacity: 1 },
});

export default function TypingDots({ label = "Waiting for a reply" }: { label?: string }) {
  return (
    <Box
      role="status"
      aria-label={label}
      // A line of text tall, so the bubble doesn't jump when words arrive.
      sx={{ display: "flex", alignItems: "center", gap: 0.5, height: "1.5em" }}
    >
      {[0, 0.2, 0.4].map((delay) => (
        <Box
          key={delay}
          sx={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            bgcolor: "text.secondary",
            animation: `${typingDot} 1.4s ease-in-out ${delay}s infinite`,
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          }}
        />
      ))}
    </Box>
  );
}