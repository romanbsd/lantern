# syntax=docker/dockerfile:1

FROM node:26-trixie-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /workspace

RUN npm install -g pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile

COPY . .
RUN pnpm install --offline --frozen-lockfile

# Payload validates these non-secret placeholders at build time; real values are
# supplied only to the runtime container.
RUN PAYLOAD_DATABASE_URL=postgresql://build:build@127.0.0.1/build \
    PAYLOAD_SECRET=build-only-placeholder-value-32-characters \
    ./scripts/build.sh

FROM node:26-trixie-slim AS server
ENV NODE_ENV=production \
    LANTERN_HOST=0.0.0.0 \
    LANTERN_PORT=3210
WORKDIR /app
COPY --from=build --chown=node:node /workspace/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/package.json ./package.json
COPY --from=build --chown=node:node /workspace/packages ./packages
USER node
EXPOSE 3210
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3210/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "packages/server/dist/index.js"]

FROM server AS worker
ENV LANTERN_WORKER_HEALTH_HOST=0.0.0.0 \
    LANTERN_WORKER_HEALTH_PORT=3212
EXPOSE 3212
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3212/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "packages/agent-runtime/dist/worker.js"]

FROM node:26-trixie-slim AS cms
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3211
WORKDIR /app
COPY --from=build --chown=node:node /workspace/apps/cms/.next/standalone/ ./
USER node
EXPOSE 3211
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3211/').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "apps/cms/server.js"]

FROM nginx:stable-alpine AS ui
COPY deploy/docker/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /workspace/packages/ui/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/"]
