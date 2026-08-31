# Lantern

Lantern is a multi-application autonomous growth lab. It starts with Spore and Mycologist, while the control plane supports adding further applications as disabled drafts with their own configuration and monthly spending ceiling.

## Run locally with Docker

Requirements: Docker with Compose v2.

```sh
./scripts/docker-local.sh
```

On the first run, the script creates `.env.compose` from `.env.compose.example`, builds the images, starts the databases and services, waits for health checks, and serves the operator console at <http://localhost:8080>.

The generated file contains development placeholders. Replace `OPENAI_API_KEY` before exercising model actions, and replace every secret before exposing the stack beyond local development. Lantern reads the OpenAI key only from the server process environment.

Common operations:

```sh
./scripts/docker-local.sh status
./scripts/docker-local.sh logs
./scripts/docker-local.sh logs server
./scripts/docker-local.sh down
```

`down` preserves the PostgreSQL volumes. To use a different environment file or Compose project name, set `LANTERN_COMPOSE_ENV_FILE` or `LANTERN_COMPOSE_PROJECT`.

For native Ubuntu deployment, production hardening, backups, and raw Compose commands, see [the VPS deployment guide](docs/VPS_DEPLOYMENT.md). The implementation scope and current acceptance status are in [the implementation plan](docs/IMPLEMENTATION_PLAN.md).

## Development checks

After installing the pnpm workspace dependencies:

```sh
./scripts/quality.sh
```

The test command enforces at least 85% line, function, and statement coverage plus 80% branch coverage for both service logic and the operator UI. Framework-generated Next/Payload entrypoints, declarative Drizzle schema definitions, and thin process bootstraps are outside the unit-coverage denominator. The real PostgreSQL integration suite runs when `TEST_DATABASE_URL` is set; when enabled, its SQL-backed budget repository is included in coverage. The Docker stack also exercises migrations and service health checks.
