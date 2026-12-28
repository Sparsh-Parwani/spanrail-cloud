import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "tsup";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/** These tests start real Node.js processes and let them end. */
let folder: string;
let server: Server;
let baseUrl: string;
let status = 201;
let received: { key: string; names: string[] }[] = [];

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "spanrail-exit-"));
  await build({ entry: ["src/index.ts"], outDir: folder, format: ["esm", "cjs"], outExtension: ({ format }) => ({ js: format === "cjs" ? ".cjs" : ".mjs" }), config: false, silent: true });
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      const names = (JSON.parse(body) as { traces: { externalTraceId: string }[] }).traces.map((trace) => trace.externalTraceId);
      received.push({ key: String(request.headers["idempotency-key"]), names });
      response.writeHead(status).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(folder, { recursive: true, force: true });
});
beforeEach(() => { status = 201; received = []; });

async function run(script: string, config: Record<string, unknown> = {}) {
  const path = join(folder, `${crypto.randomUUID()}.mjs`);
  const options = { apiKey: "key-one", baseUrl, service: "test", maxRetries: 0, ...config };
  await writeFile(path, `import { createSpanrail } from ${JSON.stringify(pathToFileURL(join(folder, "index.mjs")).href)};
const client = createSpanrail(${JSON.stringify(options)});
const send = (id) => client.startTrace({ model: "m", provider: "custom", externalTraceId: id }).end();
${script}`);
  const child = spawn(process.execPath, [path], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  await new Promise((resolve) => child.on("close", resolve));
  return output;
}

describe("traces when the process ends", { timeout: 20_000 }, () => {
  it("sends what is left when a script simply finishes", async () => {
    await run(`send("one"); send("two");`);
    expect(received.flatMap((batch) => batch.names)).toEqual(["one", "two"]);
  });

  it("does not when flushOnExit is off", async () => {
    await run(`send("one");`, { flushOnExit: false });
    expect(received).toEqual([]);
  });

  it("sends what is left on SIGTERM, then ends", async () => {
    const output = await run(`send("one"); setTimeout(() => console.log("still running"), 8000); process.emit("SIGTERM");`, { flushOnSignals: true });
    expect(received.flatMap((batch) => batch.names)).toEqual(["one"]);
    expect(output).not.toContain("still running");
  });

  it("ends too when the package is loaded twice", async () => {
    const output = await run(`import { createRequire } from "node:module";
const second = createRequire(import.meta.url)("./index.cjs").createSpanrail({ apiKey: "key-one", baseUrl: ${JSON.stringify(baseUrl)}, service: "test", maxRetries: 0, flushOnSignals: true });
send("one"); second.startTrace({ model: "m", provider: "custom", externalTraceId: "two" }).end();
setTimeout(() => console.log("still running"), 8000); process.emit("SIGTERM");`, { flushOnSignals: true });
    expect(received.flatMap((batch) => batch.names).sort()).toEqual(["one", "two"]);
    expect(output).not.toContain("still running");
  });

  it("adds no signal handler unless asked, and removes its own when nothing is left", async () => {
    const count = `console.log("handlers", process.listenerCount("SIGTERM"));`;
    expect(await run(`send("one"); ${count}`)).toContain("handlers 0");
    const output = await run(`send("one"); ${count} await client.flush(); ${count}`, { flushOnSignals: true });
    expect(output.match(/handlers \d/g)).toEqual(["handlers 1", "handlers 0"]);
  });

  it("leaves the end to an application that handles SIGTERM itself", async () => {
    const output = await run(`process.on("SIGTERM", () => setTimeout(() => { console.log("own end"); process.exit(0); }, 500));
send("one"); process.emit("SIGTERM");`, { flushOnSignals: true });
    expect(received.flatMap((batch) => batch.names)).toEqual(["one"]);
    expect(output).toContain("own end");
  });

  it("ends in time when the server is down, and says how many traces were lost", async () => {
    status = 503;
    const startedAt = Date.now();
    const output = await run(`send("one");`, { maxRetries: 5, retryBaseDelayMs: 20_000, exitFlushTimeoutMs: 500 });
    expect(Date.now() - startedAt).toBeLessThan(8000);
    expect(output).toContain("the process ended with 1 unsent trace(s)");
  });

  it("keeps unsent traces in spoolDir and sends them on the next start with the same key", async () => {
    const spoolDir = join(folder, "spool");
    status = 503;
    await run(`send("one"); await client.flush(); send("two"); process.exit(1);`, { spoolDir });
    const files = await readdir(spoolDir);
    expect(files).toHaveLength(1);
    expect(await readFile(join(spoolDir, files[0]!), "utf8")).not.toContain("key-one");
    const firstKey = received[0]!.key;

    // Another workspace's key must not pick them up.
    status = 201;
    received = [];
    await run("await client.flush();", { spoolDir, apiKey: "key-two" });
    expect(received).toEqual([]);

    await run("console.log(client.pendingCount());", { spoolDir });
    expect(received.map((batch) => batch.names)).toEqual([["one"], ["two"]]);
    expect(received[0]!.key).toBe(firstKey);
    expect(await readdir(spoolDir)).toEqual([]);
  });
});
