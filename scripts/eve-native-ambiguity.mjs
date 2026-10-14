// Fixture-only response loss. Never replay or reconcile an unknown creation.
import { createServer, request as httpRequest } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { boundedWait, withTimeout } from "./eve-restart-drill.mjs";
import { RunNotFoundError } from "../packages/db/dist/index.js";

export async function createNativeResponseLossBoundary(baseUrl) {
  const target = new URL(baseUrl);
  if (
    target.protocol !== "http:" ||
    target.hostname !== "127.0.0.1" ||
    !target.port ||
    target.pathname !== "/" ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw new Error("Owned loopback Eve endpoint required");
  const counters = {
    requests: 0,
    accepted: 0,
    drained: 0,
    rejected: 0,
    failures: 0,
  };
  const upstreams = new Set();
  const server = createServer((incoming, outgoing) => {
    if (
      incoming.method !== "POST" ||
      incoming.url !== "/eve/v1/session" ||
      counters.requests !== 0
    ) {
      counters.rejected++;
      outgoing.writeHead(409).end();
      incoming.resume();
      return;
    }
    counters.requests++;
    const upstream = httpRequest(
      new URL("/eve/v1/session", target),
      {
        method: "POST",
        headers: { ...incoming.headers, host: target.host },
        timeout: 30000,
      },
      (response) => {
        if (response.statusCode < 200 || response.statusCode >= 300)
          counters.failures++;
        else counters.accepted++;
        // Do not forward headers/session identity. Keep the accepted backend
        // execution alive and drain without retaining auth or response bodies.
        outgoing.destroy();
        response.resume();
        response.once("end", () => {
          counters.drained++;
        });
        response.once("error", () => {
          counters.failures++;
        });
      },
    );
    upstreams.add(upstream);
    upstream.once("close", () => upstreams.delete(upstream));
    upstream.once("timeout", () =>
      upstream.destroy(new Error("Boundary timed out")),
    );
    upstream.once("error", () => {
      counters.failures++;
      outgoing.destroy();
    });
    incoming.once("error", () =>
      upstream.destroy(new Error("Boundary input failed")),
    );
    incoming.pipe(upstream);
  });
  try {
    await listenNativeBoundary(server, counters);
  } catch (primary) {
    server.closeAllConnections();
    if (server.listening)
      await new Promise((resolve, reject) => {
        server.close((error) =>
          error
            ? reject(
                new AggregateError(
                  [primary, error],
                  "Boundary startup cleanup failed",
                  { cause: primary },
                ),
              )
            : resolve(),
        );
      });
    throw primary;
  }
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    counters,
    async close() {
      for (const upstream of upstreams) upstream.destroy();
      server.closeAllConnections();
      await withTimeout(
        new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
        5000,
        "response-loss boundary cleanup",
      );
    },
  };
}

export async function listenNativeBoundary(server, counters) {
  server.on("error", () => {
    counters.failures++;
  });
  let rejectListen;
  try {
    await new Promise((resolve, reject) => {
      rejectListen = reject;
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", resolve);
    });
  } finally {
    server.off("error", rejectListen);
  }
}

export function requireNativeRow(rows, description) {
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    typeof rows[0] !== "object" ||
    rows[0] === null
  )
    throw new Error(`Native evidence missing or nonunique: ${description}`);
  return rows[0];
}

export function assertNativeAmbiguity({
  run,
  binding,
  job,
  commands,
  attempts,
  failures,
  reservations,
  audits,
  effects,
  originalSessionId,
  counters,
}) {
  const own = effects.filter(
    (effect) => effect.sessionId !== originalSessionId,
  );
  if (
    counters.requests !== 1 ||
    counters.accepted !== 1 ||
    counters.drained !== 1 ||
    counters.rejected !== 0 ||
    counters.failures !== 0
  )
    throw new Error(
      `Native transport evidence incomplete: ${JSON.stringify(counters)}`,
    );
  if (
    !run?.id ||
    !run.applicationId ||
    run.status !== "dead_letter" ||
    run.output !== null ||
    binding?.applicationId !== run.applicationId ||
    binding.runId !== run.id ||
    binding.sessionId !== null ||
    binding.status !== "creating" ||
    job?.id !== run.id ||
    job.data?.runId !== run.id ||
    job.state !== "completed" ||
    job.retry_count !== 1 ||
    commands !== 1 ||
    attempts !== 2 ||
    failures.length !== 2 ||
    failures[0].payload.retryable !== true ||
    failures[1].payload.retryable !== false ||
    !failures[1].payload.message.includes("unresolved Eve session creation") ||
    reservations.length !== 1 ||
    reservations[0].status !== "reserved" ||
    reservations[0].actual_cost_micros !== null ||
    !Number.isSafeInteger(Number(reservations[0].estimated_cost_micros)) ||
    Number(reservations[0].estimated_cost_micros) <= 0 ||
    !audits.some((audit) => audit.event_type === "run.retry_queued") ||
    !audits.some((audit) => audit.event_type === "run.failed") ||
    effects.length !== 2 ||
    !effects.every((effect) => effect.applicationId === run.applicationId) ||
    own.length !== 1 ||
    typeof own[0].sessionId !== "string" ||
    !own[0].sessionId
  )
    throw new Error("Native ambiguity evidence incomplete");
  return own[0].sessionId;
}

export async function exerciseNativeAmbiguity({
  sql,
  runs,
  bindings,
  coordinator,
  producer,
  launchWorker,
  connection,
  directory,
  originalRun,
  originalSessionId,
}) {
  const boundary = await createNativeResponseLossBoundary(connection.baseUrl);
  let worker, primary;
  try {
    const request = {
      companyId: originalRun.companyId,
      applicationId: originalRun.applicationId,
      role: originalRun.role,
      capability: originalRun.capability,
      input: originalRun.input,
      requestedBy: originalRun.createdBy,
      recipient: "director",
      idempotencyKey: randomUUID(),
    };
    // These schema fields belong to the command, not the hydrated Run.
    const command = requireNativeRow(
      await sql`SELECT schema_ref, schema_hash FROM agent_messages WHERE application_id = ${originalRun.applicationId} AND run_id = ${originalRun.id} AND kind = 'command'`,
      "original command",
    );
    request.schemaRef = command.schema_ref;
    request.schemaHash = command.schema_hash;
    const admitted = await coordinator.create(request);
    if ((await coordinator.create(request)).id !== admitted.id)
      throw new Error("Ambiguous admission lost logical request identity");
    worker = await launchWorker(
      { ...connection, baseUrl: boundary.baseUrl },
      directory,
    );
    await boundedWait(
      async () =>
        (await runs.get(admitted.applicationId, admitted.id))?.status ===
          "dead_letter" &&
        (await producer.recover(admitted.id)) === "completed",
      "terminal ambiguous creation refusal",
    );
    await boundedWait(
      async () =>
        (await readFile(join(directory, "effects.jsonl"), "utf8"))
          .trim()
          .split("\n")
          .filter(Boolean).length === 2,
      "accepted backend effect",
    );
    await boundedWait(
      async () => boundary.counters.drained === 1,
      "accepted backend response drain",
    );
    const run = await runs.get(admitted.applicationId, admitted.id);
    if (!run) throw new Error("Native ambiguous run missing");
    const binding = await bindings.get(admitted.applicationId, admitted.id);
    const job = requireNativeRow(
      await sql`SELECT j.id::text, j.state, j.data, j.retry_count FROM pgboss.job j JOIN agent_runs r ON r.id = j.id WHERE r.application_id = ${run.applicationId} AND r.id = ${run.id}`,
      "original job",
    );
    const attempt = requireNativeRow(
      await sql`SELECT attempt_count FROM agent_runs WHERE application_id = ${run.applicationId} AND id = ${run.id}`,
      "attempt count",
    );
    const failures =
      await sql`SELECT payload FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'failure' ORDER BY sequence`;
    const counts = requireNativeRow(
      await sql`SELECT count(*)::int AS commands FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'command'`,
      "command count",
    );
    const reservations =
      await sql`SELECT status, actual_cost_micros::text, estimated_cost_micros::text FROM budget_reservations WHERE application_id = ${run.applicationId} AND agent_run_id = ${run.id}`;
    const audits =
      await sql`SELECT event_type FROM audit_events WHERE application_id = ${run.applicationId} AND run_id = ${run.id}`;
    const effects = (await readFile(join(directory, "effects.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const backendSessionId = assertNativeAmbiguity({
      run,
      binding,
      job,
      commands: counts.commands,
      attempts: attempt.attempt_count,
      failures,
      reservations,
      audits,
      effects,
      originalSessionId,
      counters: boundary.counters,
    });
    await sql`SELECT set_config('lantern.workflow_role', 'director', false)`;
    const backend =
      await sql`SELECT id::text FROM workflow.workflow_runs WHERE lantern_role_key = 'director' AND id::text = ${backendSessionId}`;
    if (backend.length !== 1)
      throw new Error("Accepted backend session missing");
    const foreignId = randomUUID();
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${foreignId}, ${run.companyId}, ${`foreign-${foreignId}`}, 'Foreign refusal fixture', 'active', 1000000)`;
    const snapshot = async () =>
      JSON.stringify({
        run: await runs.get(run.applicationId, run.id),
        binding: await bindings.get(run.applicationId, run.id),
        job: await sql`SELECT j.* FROM pgboss.job j JOIN agent_runs r ON r.id = j.id WHERE r.application_id = ${run.applicationId} AND r.id = ${run.id}`,
        ledger:
          await sql`SELECT * FROM budget_reservations WHERE application_id = ${run.applicationId} AND agent_run_id = ${run.id}`,
        messages:
          await sql`SELECT * FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} ORDER BY id`,
        counters: boundary.counters,
      });
    const before = await snapshot();
    if ((await coordinator.get(foreignId, run.id)) !== null)
      throw new Error("Foreign run disclosed");
    let refused = false;
    try {
      await coordinator.cancel(foreignId, run.id, "foreign-fixture-operator");
    } catch (error) {
      if (!(error instanceof RunNotFoundError)) throw error;
      refused = true;
    }
    if (!refused || (await snapshot()) !== before)
      throw new Error("Foreign cancellation changed original state");
    const foreign = requireNativeRow(
      await sql`SELECT (SELECT count(*) FROM agent_runs WHERE application_id = ${foreignId})::int AS runs, (SELECT count(*) FROM budget_reservations WHERE application_id = ${foreignId})::int AS reservations`,
      "foreign state counts",
    );
    if (foreign.runs !== 0 || foreign.reservations !== 0)
      throw new Error("Foreign refusal created state");
    return {
      runId: run.id,
      applicationId: run.applicationId,
      backendSessionId,
      canonicalSessionId: null,
      attempts: attempt.attempt_count,
      jobId: job.id,
      retryCount: job.retry_count,
      heldCostMicros: reservations[0].estimated_cost_micros,
      requests: { ...boundary.counters },
      foreignApplicationId: foreignId,
      foreignReadRefused: true,
      foreignCancelRefused: true,
      syntheticModel: true,
      productionEnabled: false,
    };
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    await finishNativeAmbiguity(worker, boundary, primary);
  }
}

export async function finishNativeAmbiguity(worker, boundary, primary) {
  const failures = [];
  for (const operation of [() => worker?.stop(), () => boundary.close()]) {
    try {
      await operation();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(
      [...(primary ? [primary] : []), ...failures],
      "Native ambiguity cleanup failed",
      { cause: primary ?? failures[0] },
    );
}
