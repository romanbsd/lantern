import process from "node:process";

const [, , adapter, command, ...rest] = process.argv;
const modeIndex = rest.indexOf("--property-id");
const mode = modeIndex >= 0 ? rest[modeIndex + 1] : undefined;
if (mode === "exit") {
  const secret = process.env.GROWTH_OS_API_KEY;
  process.stderr.write(
    secret ? `fixture failure ${secret}` : "fixture failure",
  );
  process.exit(7);
}
if (mode === "invalid-json") {
  process.stdout.write("not JSON");
  process.exit(0);
}
if (mode === "provider-error") {
  process.stdout.write(JSON.stringify({ error: "upstream denied access" }));
  process.exit(0);
}
if (mode === "oversized") {
  process.stdout.write("x".repeat(10_000));
  process.exit(0);
}
if (mode === "timeout") {
  globalThis.setInterval(() => {}, 1_000);
} else {
  process.stdout.write(
    JSON.stringify({
      adapter,
      command,
      rest,
      secretVisible: Boolean(process.env.SHOULD_NOT_LEAK),
    }),
  );
}
