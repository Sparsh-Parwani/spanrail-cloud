import { spawn } from "node:child_process";
import { configureTestEncryptionKey } from "./test-encryption-key";
import { configureTestDatabase } from "./test-environment";

configureTestEncryptionKey(configureTestDatabase());
const mode = process.argv.includes("--build") ? "build" : process.env.SPANRAIL_TEST_SERVER_MODE === "production" ? "start" : "dev";
const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", mode, ...(mode === "build" ? [] : ["--hostname", "127.0.0.1"])], { stdio: "inherit", env: process.env });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => child.kill(signal));
