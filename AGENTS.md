# Agent Instructions

## Commit messages

Do not add AI attribution to commit messages.

This means no `Generated with ...` footer, no `Co-Authored-By` trailers, and no
similar attribution lines. End every commit message at its own final line.

This is enforced by a husky `commit-msg` hook (`.husky/commit-msg`, logic in
`.husky/check-commit-msg.mjs`), which rejects such messages. `git commit
--no-verify` bypasses it for a one-off. Human `Co-Authored-By` trailers are
allowed.

## Stack

- Frontend: React (JSX) built with Vite, styles in `src/styles.css`. All API
  calls go through `apiFetch` in `src/api.js` (session cookie + CSRF token).
- Backend: Node.js/Express in `backend/server.js`. Sign-in tokens are verified
  in `backend/auth.js`, sessions live in `backend/session.js`, and access rules
  in `backend/permissions.js` (use `requirePermission(...)`, not inline role
  checks).
- Data: three storage modes. JSON files in `backend/` (default), Redis when
  `REDIS_URL` is set (`backend/store.js`), or Postgres when `USE_DATABASE=true`
  (`backend/schema.sql`, applied at startup). New entities go through both
  `backend/repo/documents.js` and `backend/repo/postgres.js`.
- Auth / hosting: Firebase (`firebase.json`, `src/firebase.js`)

## Layout

- `src/` — application source (pages, components, entry point)
- `backend/` — server, storage, schema, seed JSON, tests
- `public/` — static assets served as-is
- `dist/` — built output committed for static hosting; regenerate with the build
  script rather than editing by hand

## Commands

- `npm run dev` — start the Vite dev server
- `npm run build` — build to `dist/`
- `npm run preview` — preview a built bundle
- `npm run server` — run the backend server only
- `npm start` — build, then run the backend server
- `npm test` — storage and API tests (add `TEST_DATABASE_URL=postgres://...` to
  also run the API tests against Postgres)
