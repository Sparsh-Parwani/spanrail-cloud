import type { WireTracePayload } from "./types";

type Listener = (...args: unknown[]) => void;
interface NodeProcess {
  pid: number;
  versions?: { node?: string };
  on(event: string, listener: Listener): unknown;
  removeListener(event: string, listener: Listener): unknown;
  listenerCount(event: string): number;
  kill(pid: number, signal: string): unknown;
  getBuiltinModule?(name: string): unknown;
}
interface FileSystem {
  mkdirSync(path: string, options: { recursive: true; mode: number }): unknown;
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  writeFileSync(path: string, data: string, options: { mode: number }): void;
  renameSync(from: string, to: string): void;
  unlinkSync(path: string): void;
}
interface Crypto {
  createHash(name: "sha256"): { update(text: string): { digest(encoding: "hex"): string } };
}

/** A client that still holds traces. */
export interface PendingClient {
  /** Sends what it can within its own time limit. Never rejects. */
  flushForExit(): Promise<void>;
  /** Last call, with no time left for the network. Must not wait for anything. */
  onExit(): void;
}

function getNodeProcess(): NodeProcess | null {
  const candidate = (globalThis as { process?: NodeProcess }).process;
  return candidate?.versions?.node && typeof candidate.on === "function" ? candidate : null;
}

const pendingClients = new Set<PendingClient>();
const triedBeforeExit = new WeakSet<PendingClient>();
let listening = false;

function finishAll(): void {
  for (const client of [...pendingClients]) {
    pendingClients.delete(client);
    client.onExit();
  }
}

function listen(): void {
  const node = getNodeProcess();
  if (listening || !node) return;
  listening = true;

  // Node calls this again after each round of work, so every client gets one try.
  node.on("beforeExit", () => {
    for (const client of pendingClients) {
      if (triedBeforeExit.has(client)) continue;
      triedBeforeExit.add(client);
      void client.flushForExit();
    }
  });
  node.on("exit", finishAll);

  for (const signal of ["SIGTERM", "SIGINT"]) {
    let ending = false;
    const onSignal = () => {
      const end = () => {
        finishAll();
        node.removeListener(signal, onSignal);
        node.kill(node.pid, signal);
      };
      // The application has its own handler, so it decides when the process ends.
      const alone = node.listenerCount(signal) === 1;
      if (ending && alone) return end();
      ending = true;
      const sent = Promise.all([...pendingClients].map((client) => client.flushForExit()));
      if (alone) void sent.then(end);
    };
    node.on(signal, onSignal);
  }
}

export function watchPendingClient(client: PendingClient): void {
  // A client that is still pending after its try does not get another one, or the process never ends.
  if (pendingClients.has(client)) return;
  triedBeforeExit.delete(client);
  pendingClients.add(client);
  listen();
}

export function unwatchPendingClient(client: PendingClient): void {
  pendingClients.delete(client);
}

export interface TraceBatch {
  key: string;
  traces: WireTracePayload[];
  /** Called once the batch was sent or refused for good. */
  settled?: () => void;
}

export interface TraceSpool {
  save(batches: TraceBatch[]): void;
  load(): TraceBatch[];
}

/**
 * Keeps unsent batches in a folder between two runs. A file name carries a short hash of the
 * address and key it belongs to, so traces never go to another workspace. The key is not stored.
 */
export function createTraceSpool(dir: string, owner: string, newId: () => string): TraceSpool | null {
  const node = getNodeProcess();
  const fs = node?.getBuiltinModule?.("node:fs") as FileSystem | undefined;
  const crypto = node?.getBuiltinModule?.("node:crypto") as Crypto | undefined;
  if (!fs || !crypto) return null;
  const folder = dir.replace(/[\\/]+$/, "");
  const prefix = `spanrail-${crypto.createHash("sha256").update(owner).digest("hex").slice(0, 16)}-`;

  return {
    save(batches) {
      if (batches.length === 0) return;
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      const path = `${folder}/${prefix}${newId()}`;
      const content = batches.map(({ key, traces }) => ({ key, traces }));
      // Renamed when complete, so a reader never sees half a file.
      fs.writeFileSync(`${path}.tmp`, JSON.stringify(content), { mode: 0o600 });
      fs.renameSync(`${path}.tmp`, `${path}.json`);
    },
    load() {
      let names: string[];
      try {
        names = fs.readdirSync(folder);
      } catch {
        return [];
      }
      const loaded: TraceBatch[] = [];
      for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
        const path = `${folder}/${name}`;
        try {
          const content = JSON.parse(fs.readFileSync(path, "utf8")) as TraceBatch[];
          const batches = content.filter(
            (batch) => typeof batch.key === "string" && Array.isArray(batch.traces) && batch.traces.length > 0
          );
          let open = batches.length;
          for (const batch of batches) {
            loaded.push({
              key: batch.key,
              traces: batch.traces,
              settled() {
                open -= 1;
                if (open > 0) return;
                try {
                  fs.unlinkSync(path);
                } catch {
                  // Another process already removed it.
                }
              },
            });
          }
        } catch {
          // An unreadable file is left where it is.
        }
      }
      return loaded;
    },
  };
}
