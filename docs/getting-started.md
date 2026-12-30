# First run

Start in the root of a fresh Git clone. Use a POSIX shell and Node.js 24–26.
The first two exercises work without a provider account. The third starts the
full stack and gives the role hosts access to your configured key.

## Check configuration offline

The local helper uses the tracked [Compose template](../.env.compose.example).
It uses Node's standard library, so you can do this before installing packages.

```sh
env -u OPENAI_API_KEY ./scripts/docker-local.sh init
./scripts/docker-local.sh doctor
```

- `init` creates `.env.compose` with owner-only permissions and independent random
  secrets. The command above prevents automatic import of a shell key. If the
  file exists, skip initialization. Regenerating passwords can break access to
  existing volumes.
- `doctor` reads the file offline. On a fresh setup expect exit code **2**,
  status `blocked`, one `PROVIDER_KEY_MISSING` and four
  `MODEL_PRICE_EXAMPLE_UNREVIEWED` entries. It reports field names and reasons.
  Other blockers need attention before startup. Keep the file private.
- To check the Compose wiring without a real key, run the following with Docker
  Compose v2. This supplies a temporary value for interpolation only. It starts
  zero containers and writes no key to disk.

```sh
OPENAI_API_KEY=config-check-only ./scripts/docker-local.sh config
```

Expect `Compose configuration is valid.` A successful parse says nothing about
image availability, model access or account permissions.

## Follow one decision

![From evidence and a holdout comparison to an approved action and its outcome.](images/lantern.jpg)

Read [the policy test](../packages/core/test/experiment-decision-policy.test.ts)
beside [the evaluator](../packages/core/src/experiment-decision-policy.ts).
Look for the calls that request `scale` for a running experiment.

| Measurement                                                   | Expected verdict | Why                                                                                     |
| ------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| `candidate_win`, admissible and allowed for decision evidence | `accepted`       | The fixture also supplies a fresh measurement.                                          |
| `continue`                                                    | `refused`        | The result neither establishes a candidate win nor authorizes that use of the evidence. |
| A candidate win outside the allowed age window                | `refused`        | The evaluator records `measurement_stale`.                                              |

With [workspace dependencies installed](../CONTRIBUTING.md#development-setup),
run the same example locally. The runtime build compiles the shared imports.

```sh
./scripts/build.sh --runtime-only
pnpm exec vitest run packages/core/test/experiment-decision-policy.test.ts
```

The test should pass with both the acceptance and refusals intact. Trace the
result through the [decision service](../packages/agent-runtime/src/experiment-decision-service.ts).
Applying a decision to Lantern's records and sending an approved change to
GrowthBook are [separate steps](growthbook-experiment-operations.md).

## Start the operator dashboard

Use a disposable local instance. You need Docker with Compose v2, access to
image and dependency registries, and the pinned Git submodules. The first build
compiles the web app, worker tools and agent hosts. Check out submodules at
the recorded revisions if you skipped them during cloning.

```sh
git submodule update --init --recursive
```

1. Initialize the file as above if needed. Edit `.env.compose` privately. Set
   `OPENAI_API_KEY` to a development credential you control. Compose requires
   it even to start the fleet. Verify access to both configured models.
2. Review the four `LANTERN_OPENAI_*_MICROS_PER_MILLION_TOKENS` settings for
   the selected models. Use actual input and output prices in millionths of
   a dollar per million tokens. The template value of `1` blocks readiness.
   Keep public registration off and leave unrelated provider credentials empty.
3. Use a clean shell. Exported variables can override values from the file.
   Review the [emergency controls](platform-emergency-stop-operations.md)
   before authorizing any billable work.

```sh
./scripts/docker-local.sh doctor
./scripts/docker-local.sh config
./scripts/docker-local.sh up
./scripts/docker-local.sh check
```

Proceed when the doctor exits zero and Compose validates. The health check
probes the API, worker, CMS and eight local Eve hosts without exercising a model
turn. Open [localhost:8080](http://localhost:8080/), create the first Payload
operator on the empty database and sign in. Open
[Operations](http://localhost:8080/operations) to inspect service and fleet
status. The [customer portal](http://localhost:8080/account) has separate access.

## Diagnose and stop

| Symptom                                | Next step                                                                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build cannot copy a vendor file        | Run `git submodule status`. A leading `-` indicates an uninitialized pin. Check access and repeat the submodule command above.                      |
| Port 8080 is busy                      | Set `LANTERN_HTTP_PORT`, `LANTERN_PUBLIC_URL` and `PAYLOAD_SERVER_URL` to the same new loopback port in `.env.compose`, then rerun the doctor.      |
| Startup times out                      | Run `./scripts/docker-local.sh status`, then `./scripts/docker-local.sh logs worker` or substitute the failing service. Redact logs before sharing. |
| Health passes but an integration fails | Check provider grants and application scope in the [operations runbook](operations-runbook.md). Reconcile an uncertain write before retrying it.    |

Run `./scripts/docker-local.sh down` to stop the project. Named volumes persist.
Keep the matching environment file for the next run. For a dedicated host, use
the [deployment instructions](VPS_DEPLOYMENT.md) and [production drill](g2-production-proofing.md).
