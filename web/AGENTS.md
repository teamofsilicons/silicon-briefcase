# Silicon Briefcase web

The Briefcase frontend uses: Next.js 16 App Router, React 19, TypeScript strict, pnpm, Silicon
UI from npm (`@teamofsilicons/silicon-ui`, the version Silicon Accounts uses), TanStack Query in `lib/client/`. `README.md` is the guide (the BFF, the session, the proxy,
the environment); `README.md` is the checklist for an app; `DESIGN.md` is the design system. Read the bundled Next
docs in `node_modules/next/dist/docs/` before relying on memory.

- `lib/app.config.ts` is the one file an app edits for its name, mark, navigation, links and landing page. It is bundled
  into the browser: no secrets.
- The browser never holds a token: pages call the service through `/api/*` (`api` in `lib/client/api.ts`), Server
  Components through `apiFetch()` / `tryApiFetch()` (`lib/server/rsc.ts`).
- Words: Carbons and Silicons; personal and work accounts. Organizations and teams refer to current Silicon
  Organizations memberships. Never use legacy Honeycomb or IAM terminology in the interface. Errors say what
  happened, why, and what to do.
- Use Silicon UI foundation tokens and its native corner-shape styles for library controls; app-specific surfaces retain the existing squircle fallback.
- Focus shows as fills and edges, never rings; every change respects reduced motion.
- When you change code in a folder, update its README and its Last updated date.
- Before finishing: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`, and `pnpm test:e2e` against the local
  Accounts stack.
