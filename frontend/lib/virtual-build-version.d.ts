// The tiny module the build config generates (vite.config.ts, plugin
// "wicho-build-version"): the version label stamped when the page is built or
// the dev server starts, or null when no build stamped one. Declared here so
// the type check sees it; the build config is the only thing that provides it.
declare module "virtual:wicho-build-version" {
  export const BUILD_VERSION: string | null;
}