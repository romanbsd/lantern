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
    LANTERN_DATABASE_URL=postgresql://build:build@127.0.0.1/build \
    PAYLOAD_SECRET=build-only-placeholder-value-32-characters \
    LANTERN_CMS_COMMAND_SECRET=build-only-command-value-32-characters \
    ./scripts/build.sh

# Runtime base for the worker image: Python 3.12 (matching the native venv for
# bounded Growth OS child processes) plus Node.js 26 pinned to the version used
# by local builds. The build and server stages stay on the lean node image.
FROM python:3.12-slim-trixie AS runtime-base
SHELL ["/bin/bash", "-lc"]
ENV NVM_DIR=/opt/nvm \
    NODE_VERSION=26.8.1
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates tar xz-utils libatomic1 git \
    && mkdir -p "$NVM_DIR" \
    && curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.7/install.sh \
       | NVM_DIR="$NVM_DIR" bash \
    && . "$NVM_DIR/nvm.sh" \
    && nvm install "$NODE_VERSION" \
    && nvm alias default "$NODE_VERSION" \
    && node_dir="$(find "$NVM_DIR/versions/node" -mindepth 1 -maxdepth 1 -type d | sort | head -1)" \
    && for binary in node npm npx corepack; do \
         ln -s "$node_dir/bin/$binary" "/usr/local/bin/$binary"; \
       done \
    && groupadd --gid 1000 node \
    && useradd --uid 1000 --gid node --shell /usr/sbin/nologin --create-home node \
    && apt-get purge -y curl \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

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

FROM runtime-base AS worker
ENV NODE_ENV=production \
    LANTERN_WORKER_HEALTH_HOST=0.0.0.0 \
    LANTERN_WORKER_HEALTH_PORT=3212
WORKDIR /app
COPY --from=build --chown=node:node /workspace/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/package.json ./package.json
COPY --from=build --chown=node:node /workspace/packages ./packages
COPY --from=build --chown=node:node /workspace/requirements ./requirements
RUN python3 -m venv /opt/growth-os \
    && /opt/growth-os/bin/pip install --no-cache-dir -r requirements/analytics.txt \
    && rm -rf requirements
USER node
EXPOSE 3212
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3212/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "packages/agent-runtime/dist/worker.js"]

FROM node:26-trixie-slim AS eve-marketing
ENV NODE_ENV=production \
    NITRO_HOST=0.0.0.0 \
    NITRO_PORT=20200
WORKDIR /app/apps/eve-marketing-team/agents/director
COPY --from=build --chown=node:node /workspace/node_modules /app/node_modules
COPY --from=build --chown=node:node /workspace/package.json /app/package.json
COPY --from=build --chown=node:node /workspace/packages /app/packages
COPY --from=build --chown=node:node /workspace/apps/eve-marketing-team /app/apps/eve-marketing-team
USER node
EXPOSE 20200
CMD ["node", ".output/server/index.mjs"]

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
