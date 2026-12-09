import fs from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { sql } from "drizzle-orm";
import { createDirectDb } from "./client";

loadEnv({ path: [".env.local", ".env"] });

const DUMMY_SANDBOX_UUID = "00000000-0000-4000-8000-000000000001";
const DUMMY_ORG_ID = "org_explain_probe";
const SHOULD_WRITE = process.argv.includes("--write");

async function capturePlan(
  title: string,
  targetIndex: string,
  query: ReturnType<typeof sql>,
  executeFn: (q: ReturnType<typeof sql>) => Promise<{ rows: Array<{ "QUERY PLAN": string }> }>
) {
  console.log(`\n=== ${title} ===`);
  const res = await executeFn(query);
  const lines = res.rows.map((r) => r["QUERY PLAN"]);
  for (const line of lines) {
    console.log(line);
  }
  return { title, targetIndex, lines };
}

async function main() {
  const { db, pool } = createDirectDb();
  try {
    const exec = (q: ReturnType<typeof sql>) =>
      db.execute<{ "QUERY PLAN": string }>(q);

    const versionRes = await db.execute<{ version: string }>(sql`SELECT version()`);
    const pgVersion = versionRes.rows[0]?.version ?? "PostgreSQL";

    const plans = [
      await capturePlan(
        "1. Sandbox 10,000-Row Hybrid CTE Keyset Page Fetch (LIMIT 100)",
        "idx_traces_fixture_keyset (started_at DESC, id DESC) WHERE is_fixture_base = true + idx_traces_sandbox_keyset",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          WITH merged AS (
            SELECT
              t.id, t.external_trace_id, t.service_name, t.status, t.guardrail_hit,
              t.latency_ms, t.cost_microcents, t.starred, t.reviewed, t.started_at
            FROM traces t
            WHERE t.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
            UNION ALL
            SELECT
              t.id, t.external_trace_id, t.service_name, t.status, t.guardrail_hit,
              t.latency_ms, t.cost_microcents,
              COALESCE(o.starred, t.starred) AS starred,
              COALESCE(o.reviewed, t.reviewed) AS reviewed,
              t.started_at
            FROM traces t
            LEFT JOIN sandbox_trace_overrides o
              ON o.trace_id = t.id AND o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
            WHERE t.is_fixture_base = true
              AND COALESCE(o.deleted, false) = false
          )
          SELECT *
          FROM merged
          ORDER BY started_at DESC, id DESC
          LIMIT 100
        `,
        exec
      ),
      await capturePlan(
        "2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 100)",
        "idx_traces_status_svc (status, service_name, started_at DESC, id DESC)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT t.id, t.external_trace_id, t.started_at, t.latency_ms, t.cost_microcents
          FROM traces t
          LEFT JOIN sandbox_trace_overrides o
            ON o.trace_id = t.id AND o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
          WHERE t.is_fixture_base = true
            AND t.status = 'blocked'
            AND t.service_name = 'refund-agent'
            AND COALESCE(o.deleted, false) = false
          ORDER BY t.started_at DESC, t.id DESC
          LIMIT 100
        `,
        exec
      ),
      await capturePlan(
        "3. Signed-In Organization Trace Lookup (LIMIT 100)",
        "idx_traces_org_keyset (org_id, started_at DESC, id DESC) WHERE org_id IS NOT NULL",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, external_trace_id, service_name, status, started_at, latency_ms, cost_microcents
          FROM traces
          WHERE org_id = ${DUMMY_ORG_ID}
          ORDER BY started_at DESC, id DESC
          LIMIT 100
        `,
        exec
      ),
      await capturePlan(
        "4. SSE HITL Cursor Poll (seq > 0, LIMIT 50)",
        "idx_hitl_sandbox_state_seq (sandbox_id, state, seq DESC) WHERE sandbox_id IS NOT NULL",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, seq, state, agent_name, tool_name, updated_at
          FROM hitl_checkpoints
          WHERE sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
            AND state = 'PENDING_APPROVAL'
            AND seq > 0
          ORDER BY seq DESC
          LIMIT 50
        `,
        exec
      ),
    ];

    if (SHOULD_WRITE) {
      const fence = "\x60\x60\x60";
      const docPath = path.resolve(process.cwd(), "../../docs/QUERY_PLANS.md");
      const sections = plans.map(
        (p) =>
          `## ${p.title}\n\n- Target index: \`${p.targetIndex}\`\n\n${fence}text\n${p.lines.join("\n")}\n${fence}\n`
      );
      const markdown = [
        "# Spanrail Cloud — PostgreSQL Query Plan Verification",
        "",
        `Captured verbatim via \`pnpm --filter web db:explain -- --write\` on ${new Date().toISOString()}.`,
        "",
        `- Server: \`${pgVersion}\``,
        "",
        ...sections,
      ].join("\n");

      fs.writeFileSync(docPath, markdown, "utf8");
      console.log(`\n[explain] Wrote real EXPLAIN (ANALYZE, BUFFERS) capture to ${docPath}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[explain] Failed:", err);
  process.exitCode = 1;
});