// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// Windows only: when the build is started from a path with a lowercase
// drive letter (e:\… instead of E:\…), TanStack Router's route code-splitter
// can't match the route files it generated (its lookup is case-sensitive),
// silently skips splitting, and every page ends up in one ~2 MB bundle that
// the browser must download before showing anything. Normalizing the drive
// letter before Vite resolves the project root keeps each page in its own
// chunk, loaded only when it's opened. No effect on Linux/macOS builds.
if (process.platform === "win32" && /^[a-z]:/.test(process.cwd())) {
  process.chdir(process.cwd()[0].toUpperCase() + process.cwd().slice(1));
}

export default defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
