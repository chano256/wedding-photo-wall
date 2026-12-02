# syntax=docker/dockerfile:1

# ---- base: Node LTS + pnpm (version pinned by the "packageManager" field) ---------------------
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# ---- build: install, build web + server, extract a production-only server ----------------------
FROM base AS build
# Manifests first so the dependency layer is cached until dependencies change.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build
# Production dependencies only, with the bundled server in ./dist
RUN pnpm --filter @wedding/server --prod deploy --legacy /out/server

# ---- runtime ------------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="wedding-photo-wall" \
      org.opencontainers.image.description="QR-powered live photo/video wall for wedding receptions" \
      org.opencontainers.image.revision="${APP_VERSION}"
# ffmpeg/ffprobe are used by the video worker; tini gives clean signal handling as PID 1.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/server/ ./
COPY --from=build /app/apps/web/dist ./web-dist

ENV NODE_ENV=production \
    PORT=3000 \
    APP_VERSION=${APP_VERSION} \
    DATABASE_PATH=/data/wedding.db \
    WEB_DIST_DIR=/app/web-dist
# SQLite lives on a volume so it survives container rebuilds.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
