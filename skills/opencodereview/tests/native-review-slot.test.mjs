import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
  linkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout } from "node:timers";
import { execFileSync } from "node:child_process";
import {
  nativeReviewSlotStatus,
  recoverNativeReviewSlot,
  withNativeReviewSlot,
} from "../scripts/native-review-slot.mjs";

const uid = process.getuid?.();
const supported =
  ["darwin", "linux"].includes(process.platform) && Number.isSafeInteger(uid);
const testUser = (home) => ({ uid, homedir: home });
const testRoot = join(
  fileURLToPath(new URL("../../../", import.meta.url)),
  ".lantern-dev",
  "native-review-slot-tests",
);

function fixture() {
  mkdirSync(testRoot, { recursive: true, mode: 0o700 });
  chmodSync(testRoot, 0o700);
  const base = mkdtempSync(join(testRoot, "ocr-native-slot-"));
  const root = join(base, "project");
  const home = join(base, "home");
  const cache = join(home, ".cache");
  mkdirSync(root);
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(cache, { mode: 0o700 });
  chmodSync(home, 0o700);
  chmodSync(cache, 0o700);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  writeFileSync(join(root, "source.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const baseHead = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.js"), "export const value = 2;\n");
  git("add", ".");
  git("commit", "-qm", "review change");
  const head = git("rev-parse", "HEAD");
  mkdirSync(join(root, ".lantern-dev"));
  return {
    base,
    root,
    home,
    baseHead,
    head,
    git,
    slotDependencies: {
      user: testUser(home),
      directory: join(cache, "opencodereview-helper"),
      platform: process.platform,
      pathEnv: process.env.PATH,
      waitTimeoutMs: 8_000,
    },
  };
}

function deadPid() {
  for (let pid = process.pid + 1; pid < process.pid + 10_000; pid += 1) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return pid;
      if (error.code !== "EPERM") throw error;
    }
  }
  assert.fail("could not find a safely absent fixture owner PID");
}

async function writePendingFixture(f, changes = {}) {
  await withNativeReviewSlot(
    {
      run: async ({ onSpawn, onCleanupConfirmed }) => {
        onSpawn({ pid: process.pid, processGroupId: process.pid });
        onCleanupConfirmed({ processGroupId: process.pid });
      },
    },
    f.slotDependencies,
  );
  const lock = statSync(join(f.slotDependencies.directory, "native.lock"));
  const state = {
    version: 1,
    invocationId: randomUUID(),
    ownerPid: deadPid(),
    lock: { device: String(lock.dev), inode: String(lock.ino) },
    queuedAt: new Date("2026-10-20T00:00:00.000Z").toISOString(),
    acquiredAt: new Date("2026-10-20T00:00:01.000Z").toISOString(),
    state: "no_native_started",
    nativePid: null,
    processGroupId: null,
    nativeStartedAt: null,
    cleanupConfirmedAt: null,
    ...changes,
  };
  const marker = join(f.slotDependencies.directory, "pending.json");
  writeFileSync(marker, `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  return { marker, state };
}

function assertNoNativeTelemetry(slot, { held = false } = {}) {
  assert.equal(slot.nativeStartedAt, null);
  assert.equal(slot.nativeFinishedAt, null);
  assert.equal(slot.executionMs, 0);
  assert.equal(typeof slot.finishedAt, "string");
  assert.equal(Number.isFinite(Date.parse(slot.finishedAt)), true);
  assert.equal(Number.isFinite(slot.queueWaitMs), true);
  assert.equal(slot.status, "refused");
  if (held) assert.equal(slot.slotHeldMs > 0, true);
  else assert.equal(slot.slotHeldMs, null);
}

function workerSource({
  root,
  home,
  slotDirectory,
  identity,
  active,
  ready,
  result,
  mode = "normal",
  waitTimeoutMs = 8_000,
  holderPidFile,
  ownedPidFile,
  readyRaceFile,
}) {
  const allowance = join(root, ".lantern-dev", `allowance-${identity}.json`);
  const output = join(root, ".lantern-dev", `native-${identity}.json`);
  const base = fixtureBasePlaceholder(root);
  return `
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { dispatchWithAllowance } from ${JSON.stringify(new URL("../scripts/review-allowance.mjs", import.meta.url).href)};
import { withNativeReviewSlot } from ${JSON.stringify(new URL("../scripts/native-review-slot.mjs", import.meta.url).href)};
import { fingerprint, git, runPhase } from ${JSON.stringify(new URL("../scripts/review-lib.mjs", import.meta.url).href)};
const root=${JSON.stringify(root)}, allowance=${JSON.stringify(allowance)}, output=${JSON.stringify(output)};
const active=${JSON.stringify(active)}, ready=${JSON.stringify(ready)}, result=${JSON.stringify(result)}, mode=${JSON.stringify(mode)}, identity=${JSON.stringify(identity)};
const head=git(root,['rev-parse','HEAD']);
const report={inputSha256:fingerprint(root),range:{base:${JSON.stringify(base)},head},reviewContext:{sha256:'context'}};
const args=['review','--from',report.range.base,'--to',head,'--max-tokens-budget','100','--output',output];
const nativeSource=${JSON.stringify(`
  const fs=require('node:fs'), args=process.argv.slice(1), value=f=>args[args.indexOf(f)+1];
  const marker=value('--active'), output=value('--output'), ready=${JSON.stringify(ready)}, mode=${JSON.stringify(mode)};
  if(mode==='orphan') fs.writeFileSync(ready,String(process.pid));
  let descriptor;
  if(mode!=='normalParentExit') {
    try { descriptor=fs.openSync(marker,'wx',0o600); }
    catch (error) { if(error.code==='EEXIST') fs.writeFileSync(marker+'.overlap','overlap'); else throw error; }
  }
  if(mode==='orphan') { setInterval(()=>{},1000); }
  else if(mode==='normalParentExit') {
    const {spawn}=require('node:child_process');
    spawn(process.execPath,['-e',"const fs=require('node:fs');const marker=process.argv[1],ready=process.argv[2];fs.writeFileSync(marker,'descendant');fs.writeFileSync(ready,'ready');process.on('SIGTERM',()=>{fs.rmSync(marker,{force:true});process.exit(0)});setInterval(()=>{},1000)",'--',${JSON.stringify(active)},${JSON.stringify(ready)}],{stdio:'ignore'});
    const wait=new Int32Array(new SharedArrayBuffer(4)),deadline=Date.now()+3000;
    while(!fs.existsSync(ready)&&Date.now()<deadline) Atomics.wait(wait,0,0,10);
    process.exit(0);
  }
  else setTimeout(()=>{
    if(descriptor!==undefined){fs.closeSync(descriptor);fs.rmSync(marker);}
    const item={item_id:'source',path:'source.js',fingerprint:'fixture'};
    fs.writeFileSync(output,JSON.stringify({status:'complete',session_id:'fixture-session',comments:[],manifest:{terminal_state:'complete',input:{resolved_base:value('--from'),resolved_head:value('--to')},coverage:{selected:[item],completed:[item],reused:[],failed:[],waived:[]}},tool_calls:{failure:0},summary:{total_tokens:5,input_tokens:4,output_tokens:1,cache_read_tokens:0}}));
  },1200);
`)};
const request={root,requestedPath:allowance,limits:{tokens:100,activeMs:60000},report,identity:${JSON.stringify(identity)},selectedCount:1,budget:100,args,directory:${JSON.stringify(join(root, ".lantern-dev"))},nativeReviewSlotDependencies:{user:{uid:${uid},homedir:${JSON.stringify(home)}},directory:${JSON.stringify(slotDirectory)},platform:${JSON.stringify(process.platform)},pathEnv:process.env.PATH,waitTimeoutMs:${waitTimeoutMs},${holderPidFile ? `onHolderSpawnForTests:pid=>fs.writeFileSync(${JSON.stringify(holderPidFile)},String(pid))` : ""}${readyRaceFile ? `,onHolderReadyForTests:abort=>{fs.writeFileSync(${JSON.stringify(readyRaceFile)},'ready');abort()}` : ""}},runner:(_name,_command,argv,options)=>{const phaseOptions={...options,root,directory:${JSON.stringify(join(root, ".lantern-dev"))}};if(mode==='spawn-observer-failure'){const onSpawn=options.onSpawn;phaseOptions.onSpawn=event=>{fs.writeFileSync(${JSON.stringify(ownedPidFile)},String(event.pid));return onSpawn({...event,processGroupId:event.processGroupId+1})}}return runPhase('native-${identity}',process.execPath,['-e',nativeSource,'--','--active',active,'--from',report.range.base,'--to',head,'--output',output],phaseOptions)}};
if(mode==='signal-after-source-check')request.nativeReviewSlot=slotOptions=>withNativeReviewSlot({...slotOptions,sourceCheck:()=>{process.emit('SIGTERM');return true}},request.nativeReviewSlotDependencies);
if(mode==='exhausted') {
  fs.mkdirSync(join(root,'.lantern-dev'),{recursive:true,mode:0o700});
  fs.writeFileSync(allowance,JSON.stringify({version:1,repo:git(root,['rev-parse','--path-format=absolute','--git-common-dir']),limits:{tokens:100,activeMs:60000},spent:{tokens:100,activeMs:0},pending:null,progress:{}}));
}
if(mode==='no-progress') {
  const key=createHash('sha256').update(JSON.stringify({source:report.inputSha256,range:report.range,context:report.reviewContext?.sha256,identity})).digest('hex');
  fs.mkdirSync(join(root,'.lantern-dev'),{recursive:true,mode:0o700});
  fs.writeFileSync(allowance,JSON.stringify({version:1,repo:git(root,['rev-parse','--path-format=absolute','--git-common-dir']),limits:{tokens:100,activeMs:60000},spent:{tokens:0,activeMs:0},pending:null,progress:{[key]:{attempts:2,baseline:0,completed:0}}}));
}
if(mode!=='orphan'&&mode!=='normalParentExit') fs.writeFileSync(ready,'started');
try {
  const dispatched=await dispatchWithAllowance(request);
  fs.writeFileSync(result,JSON.stringify({ok:true,mode,slot:report.nativeSlot,phase:dispatched.phase,remainingTokens:dispatched.remainingTokens}));
} catch(error) {
  fs.writeFileSync(result,JSON.stringify({ok:false,mode,error:error.message,slot:report.nativeSlot}));
  if(mode==='holder-loss'||mode==='spawn-observer-failure') await new Promise(resolve=>setTimeout(resolve,1000));
  process.exitCode=1;
}
`;
}

function fixtureBasePlaceholder(root) {
  return execFileSync("git", ["rev-parse", "HEAD^"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

function spawnWorker(source, cwd) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.output = "";
  child.stdout.on("data", (chunk) => (child.output += chunk.toString()));
  child.stderr.on("data", (chunk) => (child.output += chunk.toString()));
  return child;
}

async function waitFor(predicate, message, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

async function exited(child) {
  if (child.exitCode !== null || child.signalCode) return;
  await new Promise((resolve) => child.once("exit", resolve));
}

test(
  "independent repository dispatches serialize through one per-user native process slot",
  { skip: !supported },
  async () => {
    const f = fixture();
    const secondFixture = fixture();
    const thirdFixture = fixture();
    const active = join(f.base, "native-active");
    try {
      const firstIdentity = "full";
      const firstReady = join(f.base, `${firstIdentity}.ready`);
      const firstResult = join(f.base, `${firstIdentity}.result`);
      const first = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: firstIdentity,
          active,
          ready: firstReady,
          result: firstResult,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(active) || existsSync(firstResult),
        `first native child did not acquire the fixture slot: ${first.output}`,
      );
      if (!existsSync(active))
        assert.fail(
          `first dispatcher failed before native spawn: ${readFileSync(firstResult, "utf8")}`,
        );
      const workers = [
        { identity: "repo-two", fixture: secondFixture },
        { identity: "repo-three", fixture: thirdFixture },
      ].map(({ identity, fixture: other }) => {
        const ready = join(f.base, `${identity}.ready`);
        const result = join(f.base, `${identity}.result`);
        const source = workerSource({
          root: other.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity,
          active,
          ready,
          result,
        });
        return {
          identity,
          ready,
          result,
          root: other.root,
          child: spawnWorker(source, other.root),
        };
      });
      await waitFor(
        () => workers.every(({ ready }) => existsSync(ready)),
        "queued dispatchers did not start",
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(
        existsSync(
          join(secondFixture.root, ".lantern-dev", "allowance-repo-two.json"),
        ),
        false,
      );
      assert.equal(
        existsSync(
          join(thirdFixture.root, ".lantern-dev", "allowance-repo-three.json"),
        ),
        false,
      );
      await Promise.all([
        exited(first),
        ...workers.map(({ child }) => exited(child)),
      ]);
      for (const result of [
        firstResult,
        ...workers.map(({ result }) => result),
      ]) {
        assert.equal(JSON.parse(readFileSync(result, "utf8")).ok, true);
        assert.equal(existsSync(`${active}.overlap`), false);
      }
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
      assert.equal(
        existsSync(
          join(secondFixture.root, ".lantern-dev", "allowance-repo-two.json"),
        ),
        true,
      );
      assert.equal(
        existsSync(
          join(thirdFixture.root, ".lantern-dev", "allowance-repo-three.json"),
        ),
        true,
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
      rmSync(secondFixture.base, { recursive: true, force: true });
      rmSync(thirdFixture.base, { recursive: true, force: true });
    }
  },
);

test(
  "source changes while queued refuse before allowance reservation or native spawn",
  { skip: !supported },
  async () => {
    const f = fixture();
    const active = join(f.base, "queued-source-active");
    const firstReady = join(f.base, "source-first.ready");
    const firstResult = join(f.base, "source-first.result");
    const queuedReady = join(f.base, "source-queued.ready");
    const queuedResult = join(f.base, "source-queued.result");
    const first = spawnWorker(
      workerSource({
        root: f.root,
        home: f.home,
        slotDirectory: f.slotDependencies.directory,
        identity: "source-first",
        active,
        ready: firstReady,
        result: firstResult,
      }),
      f.root,
    );
    let queued;
    try {
      await waitFor(
        () => existsSync(active),
        "first native child did not acquire the slot",
      );
      queued = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "source-queued",
          active,
          ready: queuedReady,
          result: queuedResult,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(queuedReady),
        "second dispatcher did not queue",
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      writeFileSync(join(f.root, "source.js"), "export const value = 3;\n");
      await Promise.all([exited(first), exited(queued)]);
      assert.equal(JSON.parse(readFileSync(firstResult, "utf8")).ok, true);
      const refused = JSON.parse(readFileSync(queuedResult, "utf8"));
      assert.equal(refused.ok, false);
      assert.match(
        refused.error,
        /Checkout changed while waiting for the native OCR slot/,
      );
      assertNoNativeTelemetry(refused.slot, { held: true });
      assert.equal(
        existsSync(
          join(f.root, ".lantern-dev", "allowance-source-queued.json"),
        ),
        false,
      );
      assert.equal(existsSync(`${active}.overlap`), false);
    } finally {
      for (const child of [first, queued]) {
        if (child && child.exitCode === null && !child.signalCode) {
          child.kill("SIGKILL");
          await exited(child);
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "post-write directory sync failure removes only the owned no-native marker and permits retry",
  { skip: !supported },
  async () => {
    const f = fixture();
    const report = {};
    const marker = join(f.slotDependencies.directory, "pending.json");
    const allowance = join(f.root, ".lantern-dev", "review-allowance.json");
    let failFirstMarkerSync = true;
    let nativeCalls = 0;
    const dependencies = {
      ...f.slotDependencies,
      fileOperations: {
        fsyncDirectory(directory) {
          if (
            failFirstMarkerSync &&
            directory === f.slotDependencies.directory
          ) {
            failFirstMarkerSync = false;
            throw new Error(
              "injected post-write marker directory sync failure",
            );
          }
        },
      },
    };
    try {
      await assert.rejects(
        withNativeReviewSlot(
          {
            report,
            run: async () => {
              nativeCalls += 1;
            },
          },
          dependencies,
        ),
        /injected post-write marker directory sync failure/,
      );
      assert.equal(nativeCalls, 0);
      assert.equal(existsSync(allowance), false);
      assert.equal(existsSync(marker), false);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );

      await withNativeReviewSlot(
        {
          report,
          run: async ({ onSpawn, onCleanupConfirmed }) => {
            nativeCalls += 1;
            onSpawn({ pid: process.pid, processGroupId: process.pid });
            onCleanupConfirmed({ processGroupId: process.pid });
          },
        },
        dependencies,
      );
      assert.equal(nativeCalls, 1);
      assert.equal(existsSync(marker), false);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "holder teardown failure rejects without replacing prior work or leaking the holder",
  { skip: !supported },
  async () => {
    const f = fixture();
    const report = {};
    let holder;
    try {
      await assert.rejects(
        withNativeReviewSlot(
          {
            report,
            run: async ({ onSpawn, onCleanupConfirmed }) => {
              onSpawn({ pid: process.pid, processGroupId: process.pid });
              onCleanupConfirmed({ processGroupId: process.pid });
              return "native result";
            },
          },
          {
            ...f.slotDependencies,
            closeHolderForTests: async (child) => {
              holder = child;
              const exit = exited(child);
              child.stdin.end();
              await exit;
              throw new Error("injected holder teardown reporting failure");
            },
          },
        ),
        /injected holder teardown reporting failure/,
      );
      assert.ok(holder);
      assert.notEqual(holder.exitCode, null);
      assert.equal(report.nativeSlot.status, "indeterminate");
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );

      const priorDispatchError = new Error(
        "injected dispatch failure before spawn",
      );
      const teardownError = new Error(
        "injected holder teardown after dispatch failure",
      );
      const failedReport = {};
      await assert.rejects(
        withNativeReviewSlot(
          {
            report: failedReport,
            run: async () => {
              throw priorDispatchError;
            },
          },
          {
            ...f.slotDependencies,
            closeHolderForTests: async (child) => {
              holder = child;
              const exit = exited(child);
              child.stdin.end();
              await exit;
              throw teardownError;
            },
          },
        ),
        (error) =>
          error instanceof AggregateError &&
          error.errors.includes(priorDispatchError) &&
          error.errors.includes(teardownError),
      );
      assert.ok(holder);
      assert.notEqual(holder.exitCode, null);
      assert.equal(failedReport.nativeSlot.status, "failed");
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      if (holder && holder.exitCode === null && !holder.signalCode) {
        holder.kill("SIGKILL");
        await exited(holder);
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "holder stderr is drained while a trusted test lock utility writes beyond pipe capacity",
  { skip: !supported },
  async () => {
    const f = fixture();
    const utility = join(f.base, "noisy-lock-utility");
    const systemUtility =
      process.platform === "darwin" ? "/usr/bin/lockf" : "/usr/bin/flock";
    if (!existsSync(systemUtility)) {
      rmSync(f.base, { recursive: true, force: true });
      return;
    }
    writeFileSync(
      utility,
      `#!/bin/sh\nhead -c 262144 /dev/zero >&2\nexec ${systemUtility} "$@"\n`,
      { mode: 0o700 },
    );
    chmodSync(utility, 0o700);
    try {
      let calls = 0;
      await withNativeReviewSlot(
        {
          run: async ({ onSpawn, onCleanupConfirmed }) => {
            calls += 1;
            onSpawn({ pid: process.pid, processGroupId: process.pid });
            onCleanupConfirmed({ processGroupId: process.pid });
          },
        },
        {
          ...f.slotDependencies,
          waitTimeoutMs: 8_000,
          lockExecutableResolver: () => utility,
        },
      );
      assert.equal(calls, 1);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "Linux rejects a user-writable PATH lock utility before execution and uses the trusted system utility",
  { skip: !supported || process.platform !== "linux" || uid === 0 },
  async () => {
    const f = fixture();
    const maliciousBin = join(f.base, "malicious-bin");
    const fakeUtility = join(maliciousBin, "flock");
    const sentinel = join(f.base, "malicious-utility-ran");
    mkdirSync(maliciousBin, { mode: 0o700 });
    writeFileSync(
      fakeUtility,
      `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nconst args=process.argv.slice(2);\nwriteFileSync(${JSON.stringify(sentinel)},'ran');\nprocess.stdout.write(JSON.stringify({type:'ready',version:1,nonce:args.at(-1),device:args[7],inode:args[8]})+'\\n');\nprocess.stdin.resume();process.stdin.once('end',()=>process.exit(0));\n`,
      { mode: 0o700 },
    );
    chmodSync(fakeUtility, 0o700);
    const pathEnv = `${maliciousBin}:${process.env.PATH ?? ""}`;
    let active = 0;
    let maximumActive = 0;
    try {
      await Promise.all(
        [0, 1].map(() =>
          withNativeReviewSlot(
            {
              run: async ({ onSpawn, onCleanupConfirmed }) => {
                active += 1;
                maximumActive = Math.max(maximumActive, active);
                onSpawn({ pid: process.pid, processGroupId: process.pid });
                await new Promise((resolvePromise) =>
                  setTimeout(resolvePromise, 60),
                );
                onCleanupConfirmed({ processGroupId: process.pid });
                active -= 1;
              },
            },
            { ...f.slotDependencies, pathEnv, waitTimeoutMs: 8_000 },
          ),
        ),
      );
      assert.equal(existsSync(sentinel), false);
      assert.equal(maximumActive, 1);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "exhaustion and no-progress refusals happen before reservation or native dispatch",
  { skip: !supported },
  async () => {
    for (const { mode, expectedError, expectedSpent } of [
      {
        mode: "exhausted",
        expectedError: /allowance is exhausted/,
        expectedSpent: 100,
      },
      {
        mode: "no-progress",
        expectedError: /no completed or reused coverage progress/,
        expectedSpent: 0,
      },
    ]) {
      const f = fixture();
      const active = join(f.base, `${mode}-active`);
      const ready = join(f.base, `${mode}.ready`);
      const result = join(f.base, `${mode}.result`);
      try {
        const child = spawnWorker(
          workerSource({
            root: f.root,
            home: f.home,
            slotDirectory: f.slotDependencies.directory,
            identity: mode,
            active,
            ready,
            result,
            mode,
          }),
          f.root,
        );
        await exited(child);
        assert.equal(child.exitCode, 1, child.output);
        assert.ok(existsSync(result), child.output);
        const outcome = JSON.parse(readFileSync(result, "utf8"));
        assert.equal(outcome.ok, false);
        assert.match(outcome.error, expectedError);
        assertNoNativeTelemetry(outcome.slot, { held: true });
        assert.equal(existsSync(active), false);
        assert.equal(
          existsSync(join(f.root, ".lantern-dev", `native-${mode}.json`)),
          false,
        );
        const allowance = JSON.parse(
          readFileSync(
            join(f.root, ".lantern-dev", `allowance-${mode}.json`),
            "utf8",
          ),
        );
        assert.equal(allowance.spent.tokens, expectedSpent);
        assert.equal(allowance.pending, null);
        assert.equal(
          nativeReviewSlotStatus(f.slotDependencies).status,
          "no_pending",
        );
      } finally {
        rmSync(f.base, { recursive: true, force: true });
      }
    }
  },
);

test(
  "queued wait cancellation and timeout stop their holders without reserving allowance",
  { skip: !supported },
  async () => {
    const f = fixture();
    const active = join(f.base, "wait-active");
    const firstReady = join(f.base, "wait-first.ready");
    const firstResult = join(f.base, "wait-first.result");
    const cancelledReady = join(f.base, "cancelled.ready");
    const cancelledHolderPid = join(f.base, "cancelled-holder.pid");
    const cancelledResult = join(f.base, "cancelled.result");
    const timedReady = join(f.base, "timed.ready");
    const timedResult = join(f.base, "timed.result");
    const first = spawnWorker(
      workerSource({
        root: f.root,
        home: f.home,
        slotDirectory: f.slotDependencies.directory,
        identity: "wait-first",
        active,
        ready: firstReady,
        result: firstResult,
      }),
      f.root,
    );
    let cancelled;
    let timed;
    try {
      await waitFor(
        () => existsSync(active),
        "first native child did not acquire the slot",
      );
      cancelled = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "wait-cancelled",
          active,
          ready: cancelledReady,
          result: cancelledResult,
          holderPidFile: cancelledHolderPid,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(cancelledHolderPid),
        "cancellable dispatcher did not start its queued holder",
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
      cancelled.kill("SIGTERM");
      await waitFor(
        () => existsSync(cancelledResult),
        `cancelled waiter did not report bounded cleanup: ${cancelled.output}`,
      );
      const cancelledValue = JSON.parse(readFileSync(cancelledResult, "utf8"));
      assert.equal(cancelledValue.ok, false);
      assert.match(cancelledValue.error, /wait cancelled/);
      assertNoNativeTelemetry(cancelledValue.slot);
      assert.equal(
        existsSync(
          join(f.root, ".lantern-dev", "allowance-wait-cancelled.json"),
        ),
        false,
      );

      timed = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "wait-timeout",
          active,
          ready: timedReady,
          result: timedResult,
          waitTimeoutMs: 100,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(timedResult),
        "timed waiter did not report timeout",
      );
      const timedValue = JSON.parse(readFileSync(timedResult, "utf8"));
      assert.equal(timedValue.ok, false);
      assert.match(timedValue.error, /timed out/);
      assertNoNativeTelemetry(timedValue.slot);
      assert.equal(
        existsSync(join(f.root, ".lantern-dev", "allowance-wait-timeout.json")),
        false,
      );
      await Promise.all([exited(first), exited(cancelled), exited(timed)]);
      assert.equal(JSON.parse(readFileSync(firstResult, "utf8")).ok, true);
      assert.equal(existsSync(`${active}.overlap`), false);
    } finally {
      for (const child of [first, cancelled, timed]) {
        if (child && child.exitCode === null && !child.signalCode) {
          child.kill("SIGKILL");
          await exited(child);
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "an abrupt dispatcher death leaves a pending barrier until exact safe recovery",
  { skip: !supported },
  async () => {
    const f = fixture();
    const active = join(f.base, "orphan-active");
    const ready = join(f.base, "orphan.ready");
    const result = join(f.base, "orphan.result");
    const source = workerSource({
      root: f.root,
      home: f.home,
      slotDirectory: f.slotDependencies.directory,
      identity: "orphan",
      active,
      ready,
      result,
      mode: "orphan",
    });
    let child;
    try {
      child = spawnWorker(source, f.root);
      await waitFor(
        () => existsSync(ready) || existsSync(result),
        `native child did not start: ${child.output}`,
      );
      if (!existsSync(ready))
        assert.fail(
          `orphan dispatcher failed before native spawn: ${readFileSync(result, "utf8")}`,
        );
      child.kill("SIGKILL");
      await exited(child);
      let pending;
      await waitFor(() => {
        try {
          pending = nativeReviewSlotStatus(f.slotDependencies);
          return pending.status === "pending";
        } catch {
          return false;
        }
      }, "abrupt owner death did not leave a pending marker");
      assert.equal(pending.state, "native_running");
      await assert.rejects(
        recoverNativeReviewSlot(pending.invocationId, f.slotDependencies),
        /process group is live/,
      );
      const blockedResult = join(f.base, "blocked.result");
      const blocked = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "blocked-after-orphan",
          active: join(f.base, "blocked-active"),
          ready: join(f.base, "blocked.ready"),
          result: blockedResult,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(blockedResult),
        "second dispatcher did not refuse the unresolved barrier",
      );
      await exited(blocked);
      assert.equal(JSON.parse(readFileSync(blockedResult, "utf8")).ok, false);
      assert.equal(
        existsSync(
          join(f.root, ".lantern-dev", "allowance-blocked-after-orphan.json"),
        ),
        false,
      );
      process.kill(-pending.processGroupId, "SIGTERM");
      await waitFor(() => {
        try {
          process.kill(-pending.processGroupId, 0);
          return false;
        } catch (error) {
          return error.code === "ESRCH";
        }
      }, "orphaned native process group did not stop");
      const recovered = await recoverNativeReviewSlot(
        pending.invocationId,
        f.slotDependencies,
      );
      assert.equal(recovered.status, "recovered");
      assert.equal(existsSync(recovered.history), true);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      if (child && child.exitCode === null && !child.signalCode) {
        child.kill("SIGKILL");
        await exited(child);
      }
      try {
        const pending = nativeReviewSlotStatus(f.slotDependencies);
        if (
          pending.status === "pending" &&
          Number.isSafeInteger(pending.processGroupId)
        )
          process.kill(-pending.processGroupId, "SIGKILL");
      } catch {
        // The fixture is removed after the test; preserve failure as the test assertion.
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "recovery preserves its marker if the holder disappears before archive or clear",
  { skip: !supported },
  async () => {
    const f = fixture();
    try {
      const { marker, state } = await writePendingFixture(f);
      const history = join(
        f.slotDependencies.directory,
        `recovered-${state.invocationId}.json`,
      );
      await assert.rejects(
        recoverNativeReviewSlot(state.invocationId, {
          ...f.slotDependencies,
          beforeRecoveryArchiveForTests: async (pid) => {
            process.kill(-pid, "SIGKILL");
            await waitFor(() => {
              try {
                process.kill(-pid, 0);
                return false;
              } catch (error) {
                return error.code === "ESRCH";
              }
            }, "recovery holder process group did not stop before archive");
          },
        }),
        /recovery holder was lost/,
      );
      assert.equal(existsSync(marker), true);
      assert.equal(existsSync(history), false);

      await assert.rejects(
        recoverNativeReviewSlot(state.invocationId, {
          ...f.slotDependencies,
          beforeRecoveryClearForTests: async (pid) => {
            process.kill(-pid, "SIGKILL");
            await waitFor(() => {
              try {
                process.kill(-pid, 0);
                return false;
              } catch (error) {
                return error.code === "ESRCH";
              }
            }, "recovery holder process group did not stop before clear");
          },
        }),
        /recovery holder was lost/,
      );
      assert.equal(existsSync(marker), true);
      assert.equal(existsSync(history), true);
      assert.deepEqual(readFileSync(history), readFileSync(marker));

      const recovered = await recoverNativeReviewSlot(
        state.invocationId,
        f.slotDependencies,
      );
      assert.equal(recovered.status, "recovered");
      assert.equal(existsSync(marker), false);
      assert.equal(existsSync(history), true);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "recovery refuses an EPERM process-group probe without changing evidence",
  { skip: !supported },
  async () => {
    const f = fixture();
    try {
      const { marker, state } = await writePendingFixture(f, {
        state: "native_running",
        nativePid: 40_000_000,
        processGroupId: 40_000_000,
        nativeStartedAt: "2026-10-20T00:00:02.000Z",
      });
      await assert.rejects(
        recoverNativeReviewSlot(state.invocationId, {
          ...f.slotDependencies,
          processGroupProbeForTests: () => {
            throw Object.assign(new Error("injected EPERM"), { code: "EPERM" });
          },
        }),
        /cannot determine whether the recorded process group is alive/,
      );
      assert.equal(existsSync(marker), true);
      assert.equal(
        existsSync(
          join(
            f.slotDependencies.directory,
            `recovered-${state.invocationId}.json`,
          ),
        ),
        false,
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "cancellation at the successful holder-ready handshake reaps it before reservation",
  { skip: !supported },
  async () => {
    const f = fixture();
    const readyRaceFile = join(f.base, "holder-ready-race");
    const holderPidFile = join(f.base, "holder-ready.pid");
    const result = join(f.base, "holder-ready-race.result");
    const child = spawnWorker(
      workerSource({
        root: f.root,
        home: f.home,
        slotDirectory: f.slotDependencies.directory,
        identity: "ready-race",
        active: join(f.base, "ready-race-active"),
        ready: join(f.base, "ready-race.ready"),
        result,
        readyRaceFile,
        holderPidFile,
      }),
      f.root,
    );
    try {
      await waitFor(
        () => existsSync(readyRaceFile) || existsSync(result),
        `ready-boundary callback did not run: ${child.output}`,
      );
      assert.equal(existsSync(readyRaceFile), true, child.output);
      await waitFor(
        () => existsSync(result),
        `ready-boundary cancellation did not settle: ${child.output}`,
      );
      await exited(child);
      const failed = JSON.parse(readFileSync(result, "utf8"));
      assert.equal(failed.ok, false);
      assert.match(failed.error, /cancelled at readiness/);
      assert.equal(
        existsSync(join(f.root, ".lantern-dev", "allowance-ready-race.json")),
        false,
      );
      assert.equal(existsSync(join(f.base, "ready-race-active")), false);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
      const lock = statSync(join(f.slotDependencies.directory, "native.lock"));
      assert.equal(lock.nlink, 1);
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill("SIGKILL");
        await exited(child);
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "cancellation after the source check but before dispatch prevents allowance reservation",
  { skip: !supported },
  async () => {
    const f = fixture();
    const result = join(f.base, "signal-after-source-check.result");
    const active = join(f.base, "signal-after-source-check-active");
    const child = spawnWorker(
      workerSource({
        root: f.root,
        home: f.home,
        slotDirectory: f.slotDependencies.directory,
        identity: "signal-after-source-check",
        active,
        ready: join(f.base, "signal-after-source-check.ready"),
        result,
        mode: "signal-after-source-check",
      }),
      f.root,
    );
    try {
      await waitFor(
        () => existsSync(result),
        `post-source-check cancellation did not settle: ${child.output}`,
      );
      await exited(child);
      const failed = JSON.parse(readFileSync(result, "utf8"));
      assert.equal(failed.ok, false);
      assert.match(failed.error, /wait cancelled by SIGTERM/);
      assertNoNativeTelemetry(failed.slot, { held: true });
      assert.equal(
        existsSync(
          join(
            f.root,
            ".lantern-dev",
            "allowance-signal-after-source-check.json",
          ),
        ),
        false,
      );
      assert.equal(existsSync(active), false);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill("SIGKILL");
        await exited(child);
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "a lock utility readiness handshake with a wrong nonce is refused",
  { skip: !supported },
  async () => {
    const f = fixture();
    const utility = join(f.base, "wrong-nonce-lock-utility.mjs");
    let dispatches = 0;
    writeFileSync(
      utility,
      `#!/usr/bin/env node\nconst a=process.argv.slice(2),n=a.at(-1),wrong=n.slice(0,-1)+(n.endsWith('0')?'1':'0');process.stdout.write(JSON.stringify({type:'ready',version:1,nonce:wrong,device:a.at(-4),inode:a.at(-3)})+'\\n');process.stdin.resume();setInterval(()=>{},1000);\n`,
      { mode: 0o700 },
    );
    try {
      await assert.rejects(
        withNativeReviewSlot(
          { run: async () => dispatches++ },
          {
            ...f.slotDependencies,
            lockExecutableResolver: () => utility,
          },
        ),
        /readiness did not match the expected lock inode/,
      );
      assert.equal(dispatches, 0);
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "an actual spawn observer failure keeps an unknown cleanup barrier and blocks the next dispatcher",
  { skip: !supported },
  async () => {
    const f = fixture();
    const holderPidFile = join(f.base, "spawn-observer-holder.pid");
    const ownedPidFile = join(f.base, "spawn-observer-native.pid");
    const result = join(f.base, "spawn-observer.result");
    const child = spawnWorker(
      workerSource({
        root: f.root,
        home: f.home,
        slotDirectory: f.slotDependencies.directory,
        identity: "spawn-observer",
        active: join(f.base, "spawn-observer-active"),
        ready: join(f.base, "spawn-observer.ready"),
        result,
        holderPidFile,
        ownedPidFile,
        mode: "spawn-observer-failure",
      }),
      f.root,
    );
    try {
      await waitFor(
        () => existsSync(result),
        `spawn observer failure did not settle: ${child.output}`,
      );
      const failed = JSON.parse(readFileSync(result, "utf8"));
      assert.equal(failed.ok, false);
      assert.equal(failed.slot.nativeStartedAt !== null, true);
      assert.equal(failed.slot.status, "indeterminate");
      assert.equal(failed.slot.executionMs, null);
      assert.equal(failed.slot.slotHeldMs > 0, true);
      assert.equal(existsSync(holderPidFile), true);
      assert.equal(
        existsSync(ownedPidFile),
        true,
        `${failed.error}\n${child.output}`,
      );
      const pending = nativeReviewSlotStatus(f.slotDependencies);
      assert.equal(pending.status, "pending");
      // The trusted runner deliberately gives the real spawn observer a bad
      // process-group identity. It throws before native_running persistence,
      // so this proves the earlier nativeStarted flag keeps the barrier.
      assert.equal(pending.state, "native_starting");
      const blockedResult = join(f.base, "spawn-observer-blocked.result");
      const blocked = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "spawn-observer-blocked",
          active: join(f.base, "spawn-observer-blocked-active"),
          ready: join(f.base, "spawn-observer-blocked.ready"),
          result: blockedResult,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(blockedResult),
        "second dispatcher did not stop at the unknown spawn barrier",
      );
      await exited(blocked);
      assert.equal(JSON.parse(readFileSync(blockedResult, "utf8")).ok, false);
      assert.equal(
        existsSync(
          join(f.root, ".lantern-dev", "allowance-spawn-observer-blocked.json"),
        ),
        false,
      );
      try {
        process.kill(-Number(readFileSync(ownedPidFile, "utf8")), "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      await exited(child);
      await waitFor(() => {
        try {
          process.kill(-Number(readFileSync(ownedPidFile, "utf8")), 0);
          return false;
        } catch (error) {
          return error.code === "ESRCH";
        }
      }, "spawn-transition test process group did not stop");
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "pending",
      );
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill("SIGKILL");
        await exited(child);
      }
      if (existsSync(ownedPidFile)) {
        try {
          process.kill(-Number(readFileSync(ownedPidFile, "utf8")), "SIGKILL");
        } catch {
          // The process group may already be absent.
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "holder loss during native work retains a barrier until process-group recovery",
  { skip: !supported },
  async () => {
    const f = fixture();
    const active = join(f.base, "holder-loss-active");
    const ready = join(f.base, "holder-loss.ready");
    const result = join(f.base, "holder-loss.result");
    const holderPidFile = join(f.base, "holder.pid");
    const child = spawnWorker(
      workerSource({
        root: f.root,
        home: f.home,
        slotDirectory: f.slotDependencies.directory,
        identity: "holder-loss",
        active,
        ready,
        result,
        holderPidFile,
        mode: "holder-loss",
      }),
      f.root,
    );
    try {
      await waitFor(
        () => existsSync(active) && existsSync(holderPidFile),
        "native work or slot holder did not start",
      );
      process.kill(Number(readFileSync(holderPidFile, "utf8")), "SIGKILL");
      await waitFor(
        () => existsSync(result),
        "dispatch did not report holder loss after native cleanup",
      );
      const failed = JSON.parse(readFileSync(result, "utf8"));
      assert.equal(failed.ok, false);
      assert.match(failed.error, /holder was lost/);
      assert.equal(failed.slot.nativeStartedAt !== null, true);
      assert.equal(failed.slot.nativeFinishedAt, null);
      assert.equal(failed.slot.executionMs, null);
      assert.equal(
        existsSync(join(f.root, ".lantern-dev", "allowance-holder-loss.json")),
        true,
      );
      const pending = nativeReviewSlotStatus(f.slotDependencies);
      assert.equal(pending.status, "pending");
      assert.equal(pending.state, "native_running");
      await assert.rejects(
        recoverNativeReviewSlot(pending.invocationId, f.slotDependencies),
        /recorded owner process is live or unknown/,
      );
      const blockedResult = join(f.base, "holder-blocked.result");
      const blocked = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "holder-blocked",
          active: join(f.base, "holder-blocked-active"),
          ready: join(f.base, "holder-blocked.ready"),
          result: blockedResult,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(blockedResult),
        "second dispatcher did not observe retained holder-loss barrier",
      );
      await exited(blocked);
      assert.equal(JSON.parse(readFileSync(blockedResult, "utf8")).ok, false);
      assert.equal(
        existsSync(
          join(f.root, ".lantern-dev", "allowance-holder-blocked.json"),
        ),
        false,
      );
      await exited(child);
      const recovered = await recoverNativeReviewSlot(
        pending.invocationId,
        f.slotDependencies,
      );
      assert.equal(recovered.status, "recovered");
      assert.equal(
        nativeReviewSlotStatus(f.slotDependencies).status,
        "no_pending",
      );
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill("SIGKILL");
        await exited(child);
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "unsafe helper paths and unsupported lock tools refuse before dispatch",
  { skip: !supported },
  async () => {
    const f = fixture();
    let calls = 0;
    try {
      const unsafe = {
        ...f.slotDependencies,
        directory: join(dirname(f.slotDependencies.directory), "unsafe-link"),
      };
      symlinkSync(f.slotDependencies.directory, unsafe.directory);
      await assert.rejects(
        withNativeReviewSlot({ run: async () => calls++ }, unsafe),
        /cache path|cache directory/,
      );
      await assert.rejects(
        withNativeReviewSlot(
          { run: async () => calls++ },
          { ...f.slotDependencies, lockExecutableResolver: () => null },
        ),
        /requires lockf on macOS or flock on Linux/,
      );
      assert.equal(calls, 0);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "status adds helper-path context to missing lock diagnostics without returning a fabricated state",
  { skip: !supported },
  async () => {
    const f = fixture();
    mkdirSync(f.slotDependencies.directory, { mode: 0o700 });
    try {
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        (error) => {
          assert.match(error.message, /status could not inspect/);
          assert.match(error.message, /opencodereview-helper/);
          assert.match(error.message, /ENOENT/);
          assert.doesNotMatch(error.message, /invocationId/);
          return true;
        },
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test("native slot module imports from node -e with a nonexistent argv entrypoint", () => {
  const moduleUrl = new URL(
    "../scripts/native-review-slot.mjs",
    import.meta.url,
  );
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `import(${JSON.stringify(moduleUrl.href)}).then(()=>process.stdout.write('imported'))`,
      "nonexistent-entrypoint.js",
    ],
    {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      encoding: "utf8",
    },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "imported");
});

test(
  "pending marker symlinks and malformed records fail closed",
  { skip: !supported },
  async () => {
    const f = fixture();
    const noNative = await withNativeReviewSlot(
      {
        run: async ({ onSpawn, onCleanupConfirmed }) => {
          onSpawn({ pid: 12345, processGroupId: 12345 });
          onCleanupConfirmed({ processGroupId: 12345 });
        },
      },
      f.slotDependencies,
    );
    assert.equal(noNative, undefined);
    const marker = join(f.slotDependencies.directory, "pending.json");
    try {
      symlinkSync(join(f.base, "missing-marker"), marker);
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        /state file has unsafe/,
      );
      rmSync(marker);
      const lock = statSync(join(f.slotDependencies.directory, "native.lock"));
      const record = {
        version: 1,
        invocationId: "00000000-0000-4000-8000-000000000000",
        ownerPid: process.pid,
        lock: { device: String(lock.dev), inode: String(lock.ino) },
        queuedAt: "2026-10-20T00:00:00.000Z",
        acquiredAt: "2026-10-20T00:00:01.000Z",
        state: "unknown_state",
        nativePid: null,
        processGroupId: null,
        nativeStartedAt: null,
        cleanupConfirmedAt: null,
      };
      writeFileSync(marker, `${JSON.stringify(record)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        /malformed or unsupported/,
      );
      rmSync(marker);
      record.state = "no_native_started";
      record.invocationId = "------------------------------------";
      writeFileSync(marker, `${JSON.stringify(record)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        /malformed or unsupported/,
      );
      rmSync(marker);
      record.invocationId = "00000000-0000-4000-8000-000000000000";
      record.queuedAt = "0";
      writeFileSync(marker, `${JSON.stringify(record)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        /malformed or unsupported/,
      );
      rmSync(marker);
      record.queuedAt = "2026-10-20T00:00:00.000Z";
      record.lock.inode = String(lock.ino + 1);
      writeFileSync(marker, `${JSON.stringify(record)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        /different lock inode/,
      );
      rmSync(marker);
      record.lock.inode = String(lock.ino);
      writeFileSync(marker, `${JSON.stringify(record)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      linkSync(marker, `${marker}.hardlink`);
      assert.throws(
        () => nativeReviewSlotStatus(f.slotDependencies),
        /unsafe type, ownership, mode, or links/,
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "normal child exit with a surviving descendant cleans before the next dispatch",
  { skip: !supported },
  async () => {
    const f = fixture();
    const active = join(f.base, "descendant-active");
    const firstReady = join(f.base, "descendant.ready");
    const firstResult = join(f.base, "descendant.result");
    const secondReady = join(f.base, "second.ready");
    const secondResult = join(f.base, "second.result");
    let first;
    let second;
    try {
      first = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "normal-descendant",
          active,
          ready: firstReady,
          result: firstResult,
          mode: "normalParentExit",
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(firstReady) || existsSync(firstResult),
        "native descendant did not start",
      );
      if (!existsSync(firstReady)) {
        const failedResult = JSON.parse(readFileSync(firstResult, "utf8"));
        assert.fail(
          `${JSON.stringify(failedResult)}\n${readFileSync(failedResult.phase.log, "utf8")}`,
        );
      }
      second = spawnWorker(
        workerSource({
          root: f.root,
          home: f.home,
          slotDirectory: f.slotDependencies.directory,
          identity: "second-after-descendant",
          active,
          ready: secondReady,
          result: secondResult,
        }),
        f.root,
      );
      await waitFor(
        () => existsSync(firstResult),
        "normal parent dispatch did not settle",
      );
      const failed = JSON.parse(readFileSync(firstResult, "utf8"));
      assert.equal(failed.ok, false);
      assert.match(failed.error, /descendants remained/);
      await waitFor(
        () => existsSync(secondReady),
        "queued dispatch did not start after descendant cleanup",
      );
      await Promise.all([exited(first), exited(second)]);
      assert.equal(JSON.parse(readFileSync(secondResult, "utf8")).ok, true);
      assert.equal(existsSync(`${active}.overlap`), false);
    } finally {
      for (const child of [first, second]) {
        if (child && child.exitCode === null && !child.signalCode) {
          child.kill("SIGKILL");
          await exited(child);
        }
      }
      try {
        const pending = nativeReviewSlotStatus(f.slotDependencies);
        if (
          pending.status === "pending" &&
          Number.isSafeInteger(pending.processGroupId)
        )
          process.kill(-pending.processGroupId, "SIGKILL");
      } catch {
        // Preserve the test assertion; all resources are under the fixture.
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);
