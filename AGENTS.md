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

- Frontend: React (JSX) built with Vite, styles in `src/styles.css`
- Backend: Node.js server in `backend/server.js`
- Data: JSON files in `backend/` (`appointments.json`, `specialists.json`,
  `availability_slots.json`, `admins.json`)
- Auth / hosting: Firebase (`firebase.json`, `src/firebase.js`)

## Layout

- `src/` — application source (pages, components, entry point)
- `backend/` — server, Dockerfile, and JSON data stores
- `public/` — static assets served as-is
- `dist/` — built output committed for static hosting; regenerate with the build
  script rather than editing by hand

## Commands

- `npm run dev` — start the Vite dev server
- `npm run build` — build to `dist/`
- `npm run preview` — preview a built bundle
- `npm run server` — run the backend server only
- `npm start` — build, then run the backend server
