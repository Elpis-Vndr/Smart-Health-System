# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1: build the React/Vite SPA
# ---------------------------------------------------------------------------
FROM node:20-alpine AS build
WORKDIR /app

# --ignore-scripts: the repo's `prepare` script runs husky, which needs .git and
# would fail here. esbuild ships prebuilt binaries via optionalDependencies, so
# it does not need its postinstall to build.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . .

# Vite inlines `import.meta.env.VITE_*` at build time, so the Firebase config
# has to exist during the build. These are NOT runtime env vars; rebuilding is
# required to change them. Pass them with --build-arg or the CI workflow.
ARG VITE_FIREBASE_API_KEY=""
ARG VITE_FIREBASE_AUTH_DOMAIN=""
ARG VITE_FIREBASE_PROJECT_ID=""
ARG VITE_FIREBASE_STORAGE_BUCKET=""
ARG VITE_FIREBASE_MESSAGING_SENDER_ID=""
ARG VITE_FIREBASE_APP_ID=""
ENV VITE_FIREBASE_API_KEY=$VITE_FIREBASE_API_KEY \
    VITE_FIREBASE_AUTH_DOMAIN=$VITE_FIREBASE_AUTH_DOMAIN \
    VITE_FIREBASE_PROJECT_ID=$VITE_FIREBASE_PROJECT_ID \
    VITE_FIREBASE_STORAGE_BUCKET=$VITE_FIREBASE_STORAGE_BUCKET \
    VITE_FIREBASE_MESSAGING_SENDER_ID=$VITE_FIREBASE_MESSAGING_SENDER_ID \
    VITE_FIREBASE_APP_ID=$VITE_FIREBASE_APP_ID

RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: runtime — Express API + the built SPA from stage 1
# ---------------------------------------------------------------------------
FROM node:20-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY backend ./backend
COPY --from=build /app/dist ./dist

# Allow the JSON-file fallback to still write if the image runs without Redis.
RUN chown -R node:node /app/backend

USER node
EXPOSE 3000

# Uses the /api/health endpoint, which reports the live storage backend.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "backend/server.js"]

LABEL org.opencontainers.image.title="SmartHealth System" \
      org.opencontainers.image.description="Appointment management system: Express API, React SPA, Redis storage" \
      org.opencontainers.image.source="https://github.com/Elpis-Vndr/Smart-Health-System"
