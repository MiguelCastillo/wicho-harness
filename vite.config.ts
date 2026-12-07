import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { logging } from "./backend/platform/lifecycle.ts";
import { api } from "./backend/api/plugin.ts";
import { selfSignedCert } from "./backend/platform/cert.ts";

const integrationTests = "backend/__tests__/integration/**/";
const noRealPrograms = "./backend/__tests__/support/noRealPrograms.ts";

export default defineConfig({
  // Vitest (which sets VITEST) builds a Vite server from this file in its own
  // process; with api() in it, that server's startup would read the user's
  // login profile (prepareLoginEnv) on every test run. Tests reach /api
  // through createApp instead.
  plugins: [react(), ...(process.env.VITEST ? [] : [api()]), logging()],
  // The built page goes in genfiles/, where the production server reads it.
  build: { outDir: "genfiles/dist", emptyOutDir: true },
  // Every test run starts in a temporary home folder and fails if the real
  // settings or keys files change (backend/__tests__/support/globalSetup.ts);
  // set here at the root, it runs once per run for every project.
  // Every test refuses git, shell, browser and other program calls unless it
  // fakes them or asks for the real ones (backend/__tests__/support/noRealPrograms.ts).
  // Two projects: "unit" is what `vitest run` runs, with no real programs and
  // the usual 5 s limit; "integration" is the files in backend/__tests__/integration/,
  // which call useRealGit() (or useRealShell, useRealBrowser, useRealPrograms)
  // and get 30 s. The integration project is listed only when
  // WICHO_INTEGRATION=1 (npm run test:integration), so a plain `vitest run`
  // never starts a real program.
  test: {
    globalSetup: ["./backend/__tests__/support/globalSetup.ts"],
    projects: [
      {
        test: {
          name: "unit",
          exclude: [...configDefaults.exclude, integrationTests],
          setupFiles: [noRealPrograms],
          testTimeout: 5_000,
        },
      },
      ...(process.env.WICHO_INTEGRATION === "1"
        ? [
            {
              test: {
                name: "integration",
                include: [`${integrationTests}*.test.ts`],
                setupFiles: [noRealPrograms],
                testTimeout: 30_000,
                hookTimeout: 30_000,
              },
            },
          ]
        : []),
    ],
  },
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
