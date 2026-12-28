import "server-only";

const DEADLOCK = "40P01";
const MAX_TRIES = 3;

function isDeadlock(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    if ((current as { code?: unknown }).code === DEADLOCK) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Runs a whole transaction again when Postgres ends it to resolve a deadlock. Nothing of the
 * failed try was saved, so `run` must keep its state inside itself.
 */
export async function retryOnDeadlock<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= MAX_TRIES || !isDeadlock(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 25 + Math.random() * 50));
    }
  }
}
