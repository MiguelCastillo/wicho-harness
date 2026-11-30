import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { logging } from "./backend/platform/lifecycle.ts";
import { api } from "./backend/api/plugin.ts";
import { selfSignedCert } from "./backend/platform/cert.ts";

export default defineConfig({
  plugins: [react(), api(), logging()],
  // The built page goes in genfiles/, where the production server reads it.
  build: { outDir: "genfiles/dist", emptyOutDir: true },
  // Every test run starts in a temporary home folder and fails if the real
  // settings or keys files change (backend/__tests__/support/globalSetup.ts).
  test: { globalSetup: ["./backend/__tests__/support/globalSetup.ts"] },
  server: {
    // Dev is https on every interface at HTTPS_PORT (default 5175; the
    // microphone and phones need it; other devices are let in only when
    // Settings → Phone allows it, backend/platform/lan.ts), and the same app is plain http
    // on this computer only at HTTP_PORT (default 5174, set in api() in
    // backend/api/plugin.ts), which inspect_page opens without a certificate
    // warning. The built app (npm run prod) is the same pair on 5173 and 5172.
    // strictPort so a busy port is an error, not a quiet move to another one.
    // The certificate is made at startup (backend/platform/cert.ts) so no cert files are
    // needed.
    port: Number(process.env.HTTPS_PORT ?? 5175),
    strictPort: true,
    host: true,
    https: selfSignedCert(),
  },
});
