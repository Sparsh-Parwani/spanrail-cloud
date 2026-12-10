import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getServerEnv } = await import("@/lib/env");
    getServerEnv();
    console.info(
      JSON.stringify({
        event: "spanrail.instrumentation.registered",
        env: process.env.NODE_ENV,
        timestamp: new Date().toISOString(),
      })
    );
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  err,
  request,
  context
) => {
  const digest =
    typeof err === "object" && err !== null && "digest" in err
      ? String((err as { digest?: unknown }).digest ?? "")
      : "";
  const message = err instanceof Error ? err.message : "Unhandled server request error";

  console.error(
    JSON.stringify({
      level: "error",
      event: "spanrail.request.error",
      method: request.method,
      path: request.path,
      routePath: context.routePath,
      routeType: context.routeType,
      routerKind: context.routerKind,
      digest: digest || undefined,
      message: message.slice(0, 300),
      timestamp: new Date().toISOString(),
    })
  );
};