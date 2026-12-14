import { writeFile } from "node:fs/promises";
import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { logging } from "./backend/platform/lifecycle.ts";
import { api } from "./backend/api/plugin.ts";
import { selfSignedCert } from "./backend/platform/cert.ts";
import { buildStamp, VERSION_FILE, versionFileContents } from "./backend/platform/buildStamp.ts";

const integrationTests = "backend/__tests__/integration/**/";
const noRealPrograms = "./backend/__tests__/support/noRealPrograms.ts";

// The version label reaches the page as one tiny generated module, read here:
// the page imports "virtual:wicho-build-version" (frontend/lib/appVersion.ts)
// and gets the stamp — in a build, at dev-server startup, and (as null) in a
// test run. A virtual module, not `define`: Vite replaces `define` entries
// only at build time and leaves them as bare globals in dev, so the dev server
// would serve none. The stamp is read once, when this config loads; it is a
// label and never an input to staleness (the bundle file-name set decides
// that alone, backend/sessions/buildFreshness.ts).
//
// A build also writes the stamp into the build folder itself, as one small
// file beside the bundles (VERSION_FILE, backend/platform/buildStamp.ts), so
// the server can name the version the page SHOULD run from the folder it
// serves — independently of the running server's own version. The dev server
// and test runs never write it (writeBundle runs only for `vite build`), and
// the file never feeds staleness: the bundle file-name set decides that alone.
const VERSION_MODULE = "virtual:wicho-build-version";
const VERSION_MODULE_ID = "\0wicho-build-version";

export default defineConfig(async () => {
  // A test run never starts git: tests get null, and the page's appVersion()
  // answers null there.
  const version = process.env.VITEST ? null : await buildStamp();
  // Where the build writes its output, filled when the config resolves; the
  // version file goes beside the bundles, there.
  let outDir = "";

  return {
    plugins: [
      react(),
      ...(process.env.VITEST ? [] : [api()]),
      {
        name: "wicho-build-version",
        resolveId(id: string) {
          return id === VERSION_MODULE ? VERSION_MODULE_ID : null;
        },
        load(id: string) {
          return id === VERSION_MODULE_ID ? `export const BUILD_VERSION = ${JSON.stringify(version)};` : null;
        },
        configResolved(config) {
          outDir = path.resolve(config.root, config.build.outDir);
        },
        // Only `vite build` reaches here, after the bundles are written: the
        // stamp lands in the build folder as one small file the server reads
        // back (readStampedVersion). No stamp (no git, no repo) writes null —
        // the server reads that as unknown, never an error.
        async writeBundle() {
          if (!outDir) return;
          await writeFile(path.join(outDir, VERSION_FILE), versionFileContents(version));
        },
      } satisfies Plugin,
      logging(),
    ],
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
  };
});