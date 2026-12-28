import { defineConfig } from "vitest/config";
import path from "node:path";
import { configureTestEncryptionKey } from "./scripts/test-encryption-key";
import { configureTestDatabase } from "./scripts/test-environment";

configureTestEncryptionKey(configureTestDatabase());

export default defineConfig({
  test: { environment: "node", include: ["integration/**/*.integration.ts"], fileParallelism: false, testTimeout: 30_000, hookTimeout: 60_000 },
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
});
