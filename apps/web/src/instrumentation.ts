import type { Instrumentation } from "next";

/** The region in the host name of a Neon database, such as "us-east-1". Nothing else of the address is logged. */
function databaseRegion(address: string | undefined): string | undefined {
  return address ? /\.([a-z]+(?:-[a-z]+)+-\d)\.(?:aws|azure)\.neon\.tech/.exec(URL.canParse(address) ? new URL(address).hostname : "")?.[1] : undefined;
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getServerEnv } = await import("@/lib/env");
    getServerEnv();
    console.info(
      JSON.stringify({
        event: "spanrail.instrumentation.registered",
        env: process.env.NODE_ENV,
        // Every query crosses the distance between these two, so they should be the same place.
        serverRegion: process.env.VERCEL_REGION,
        databaseRegion: databaseRegion(process.env.DATABASE_URL),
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