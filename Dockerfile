# syntax=docker/dockerfile:1

FROM node:26-trixie-slim AS aso-connect-build
WORKDIR /source/aso-connect
COPY vendor/aso-connect/package.json vendor/aso-connect/package-lock.json ./
RUN npm config set allow-scripts better-sqlite3 --location=project \
    && npm config set strict-allow-scripts true --location=project \
    && npm ci --omit=dev --ignore-scripts \
    && npm install --no-save --package-lock=false --omit=dev better-sqlite3@13.2.0
COPY vendor/aso-connect ./

FROM node:26-trixie-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /workspace

# Match packageManager in package.json. Installing an unpinned global pnpm can
# silently cross a CLI major and make the committed lockfile/build commands
# unusable (pnpm 12 removed `fetch --frozen-lockfile`).
# npm 11 refuses dependency install scripts unless they are named. Without
# pnpm's postinstall, the global binary is a stub and `pnpm fetch` rejects
# the lockfile flag this image relies on.
RUN npm install -g --allow-scripts=pnpm pnpm@12.31.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
# pnpm 12.31.0 accepts --frozen-lockfile on install, not on fetch. The install
# below still refuses a lockfile drift.
RUN pnpm fetch

COPY . .
RUN pnpm install --offline --frozen-lockfile
RUN ./scripts/build.sh --runtime-only

FROM build AS full-build

# Payload validates these non-secret placeholders at build time; real values are
# supplied only to the runtime container.
RUN PAYLOAD_DATABASE_URL=postgresql://build:build@127.0.0.1/build \
    LANTERN_DATABASE_URL=postgresql://build:build@127.0.0.1/build \
    PAYLOAD_SECRET=build-only-placeholder-value-32-characters \
    LANTERN_CMS_COMMAND_SECRET=build-only-command-value-32-characters \
  ./scripts/build.sh

FROM rust:1.99-slim-trixie AS firepanda-build
ARG FIREPANDA_REVISION=33ec4cfea3cb56097e5f862a852d8d96b67cf11e
WORKDIR /source/firepanda
RUN apt-get update \
&& apt-get install -y --no-install-recommends git python3 ca-certificates \
&& rm -rf /var/lib/apt/lists/* \
&& git init \
&& git remote add origin https://github.com/romanbsd/firepanda.git \
&& git fetch --no-tags --depth 1 origin "$FIREPANDA_REVISION" \
&& git checkout --detach FETCH_HEAD \
&& test "$(git rev-parse HEAD)" = "$FIREPANDA_REVISION"
RUN cargo build --locked --release --target-dir /tmp/firepanda-target \
&& mkdir -p /out \
&& install -m 0755 /tmp/firepanda-target/release/firepanda /out/firepanda \
&& python3 scripts/install-lightpanda.py --release 1.0.4 --output /out/lightpanda \
&& test -s /out/lightpanda.json \
&& test "$(python3 -c 'import json; print(json.load(open("/out/lightpanda.json"))["release"])')" = "1.0.4" \
&& rm -rf /tmp/firepanda-target
FROM rust:1.99-slim-trixie AS mcp-factory-build
WORKDIR /source
COPY vendor/mcp-factory ./
RUN cargo build --locked --release --target-dir /tmp/mcp-target \
      -p google-play-mcp -p google-analytics-mcp -p app-store-connect-mcp \
    && mkdir -p /out \
    && for server in google-play-mcp google-analytics-mcp app-store-connect-mcp; do \
         install -m 0755 "/tmp/mcp-target/release/$server" "/out/$server" || exit 1; \
       done \
    && rm -rf /tmp/mcp-target

# Runtime base for the worker image: Python 3.12 (matching the native venv for
# bounded Growth OS child processes) plus Node.js 26 pinned to the version used
# by local builds. The build and server stages stay on the lean node image.
FROM python:3.14-slim-trixie AS runtime-base
SHELL ["/bin/bash", "-lc"]
ENV NVM_DIR=/opt/nvm \
    NODE_VERSION=26.11.1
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
    LANTERN_PORT=3210 \
    PATH=/app/packages/runwisp/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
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
  LANTERN_WORKER_HEALTH_PORT=3212 \
  LANTERN_GOOGLE_PLAY_MCP_COMMAND=/usr/local/bin/google-play-mcp \
  LANTERN_GOOGLE_ANALYTICS_MCP_COMMAND=/usr/local/bin/google-analytics-mcp \
  LANTERN_APP_STORE_CONNECT_MCP_COMMAND=/usr/local/bin/app-store-connect-mcp \
LANTERN_FIREPANDA_COMMAND=/usr/local/bin/firepanda \
LANTERN_FIREPANDA_LIGHTPANDA=/usr/local/bin/lightpanda \
    LANTERN_APP_MARKET_MCP_COMMAND=/app/vendor/app-market-mcp/dist/index.js \
    LANTERN_ASO_CONNECT_COMMAND=/app/scripts/run-aso-connect-mcp.sh
WORKDIR /app
COPY --chown=node:node requirements ./requirements
RUN python3 -m venv /opt/growth-os \
    && /opt/growth-os/bin/pip install --no-cache-dir -r requirements/analytics.txt \
    && rm -rf requirements
COPY --from=build --chown=node:node /workspace/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/package.json ./package.json
COPY --from=build --chown=node:node /workspace/packages ./packages
COPY --from=mcp-factory-build --chmod=755 /out/ /usr/local/bin/
COPY --from=mcp-factory-build --chmod=644 /source/LICENSE /usr/share/licenses/mcp-factory/LICENSE
COPY --from=mcp-factory-build --chmod=644 \
  /source/google-play-mcp/config.toml /usr/local/bin/config.toml
COPY --from=firepanda-build --chmod=755 /out/firepanda /usr/local/bin/firepanda
COPY --from=firepanda-build --chmod=755 /out/lightpanda /usr/local/bin/lightpanda
COPY --from=firepanda-build --chmod=644 /out/lightpanda.json /usr/local/bin/lightpanda.json
COPY --from=build --chown=node:node --chmod=755 \
    /workspace/vendor/app-market-mcp/dist /app/vendor/app-market-mcp/dist
COPY --from=aso-connect-build --chown=node:node /source/aso-connect /app/vendor/aso-connect
COPY --from=build --chown=node:node --chmod=755 \
    /workspace/scripts/run-aso-connect-mcp.sh /app/scripts/run-aso-connect-mcp.sh
USER node
EXPOSE 3212
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3212/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "packages/agent-runtime/dist/worker.js"]

FROM node:26-trixie-slim AS runwisp
ENV NODE_ENV=production \
    LANTERN_ROOT=/opt/lantern/current \
    RUNWISP_CONFIG=/etc/runwisp/runwisp.toml \
    RUNWISP_DATA=/var/lib/runwisp \
    RUNWISP_SOCKET=/run/lantern/runwisp.sock \
    RUNWISP_HOST=127.0.0.1 \
    RUNWISP_PORT=9477
WORKDIR /opt/lantern/current
COPY --from=build --chown=node:node /workspace/node_modules /opt/lantern/current/node_modules
COPY --from=build --chown=node:node /workspace/package.json /opt/lantern/current/package.json
COPY --from=build --chown=node:node /workspace/packages /opt/lantern/current/packages
COPY --from=full-build --chown=node:node /workspace/apps/eve-marketing-team /opt/lantern/current/apps/eve-marketing-team
RUN for agent_dir in /opt/lantern/current/apps/eve-marketing-team/agents/*; do \
      role="$(basename "$agent_dir")"; \
      rm -rf "$agent_dir/.eve"; \
      ln -s "/var/lib/lantern/eve-workflow/$role" "$agent_dir/.eve"; \
    done
COPY --from=build --chown=node:node --chmod=755 /workspace/scripts/start-eve-worker /opt/lantern/current/scripts/start-eve-worker
COPY --chmod=755 deploy/docker/runwisp-entrypoint.sh /usr/local/bin/runwisp-entrypoint
COPY deploy/runwisp/runwisp.toml /etc/runwisp/runwisp.toml
COPY deploy/runwisp/eve-workers.seed.toml /etc/runwisp/eve-workers.seed.toml
COPY deploy/runwisp/agent-hosts.seed.json /etc/runwisp/agent-hosts.seed.json
COPY deploy/runwisp/roles.txt /etc/runwisp/roles.txt
RUN mkdir -p /etc/runwisp/conf.d /etc/lantern/eve-workers \
      /opt/lantern/current/var/eve-fleet /var/lib/runwisp /var/lib/lantern/eve-workflow \
      /run/lantern \
    && ln -sf /opt/lantern/current/packages/runwisp/node_modules/.bin/runwisp \
      /usr/local/bin/runwisp \
    && chown -R node:node /etc/runwisp /etc/lantern /var/lib/runwisp \
      /var/lib/lantern /run/lantern /opt/lantern/current
# Entrypoint starts as root so named volumes for Eve `.eve` state can be
# chowned, then drops to `node` before exec'ing RunWisp.
USER root
HEALTHCHECK --interval=10s --timeout=3s --start-period=45s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:20200/eve/v1/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
ENTRYPOINT ["runwisp-entrypoint"]

FROM node:26-trixie-slim AS cms
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3211
WORKDIR /app
COPY --from=full-build --chown=node:node /workspace/apps/cms/.next/standalone/ ./
# Payload migrates from the source config and TypeScript migration files.
# Keep that tree beside the standalone server so the traced server modules
# stay intact. The one-shot job runs scripts/migrate-payload.sh before CMS.
COPY --from=build --chown=node:node /workspace/package.json /workspace/pnpm-workspace.yaml /workspace/tsconfig.base.json /opt/lantern/cms-src/
COPY --from=build --chown=node:node /workspace/node_modules /opt/lantern/cms-src/node_modules
COPY --from=build --chown=node:node /workspace/packages /opt/lantern/cms-src/packages
COPY --from=build --chown=node:node /workspace/apps/cms/package.json /opt/lantern/cms-src/apps/cms/package.json
COPY --from=build --chown=node:node /workspace/apps/cms/payload.config.ts /opt/lantern/cms-src/apps/cms/payload.config.ts
COPY --from=build --chown=node:node /workspace/apps/cms/tsconfig.json /opt/lantern/cms-src/apps/cms/tsconfig.json
COPY --from=build --chown=node:node /workspace/apps/cms/src /opt/lantern/cms-src/apps/cms/src
COPY --from=build --chown=node:node /workspace/apps/cms/node_modules /opt/lantern/cms-src/apps/cms/node_modules
COPY --from=build --chown=node:node --chmod=755 /workspace/scripts/migrate-payload.sh /opt/lantern/cms-src/scripts/migrate-payload.sh
USER node
EXPOSE 3211
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3211/internal/readyz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "apps/cms/server.js"]

FROM nginx:stable-alpine AS gateway
COPY deploy/docker/nginx.conf /etc/nginx/nginx.conf
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/healthz"]
