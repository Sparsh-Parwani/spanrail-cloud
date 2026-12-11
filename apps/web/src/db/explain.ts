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
    const exec = (q: ReturnType<typeof sql>) => db.execute<{ "QUERY PLAN": string }>(q);

    await db.execute(sql`ANALYZE traces`);
    await db.execute(sql`ANALYZE hitl_checkpoints`);

    const versionRes = await db.execute<{ version: string }>(sql`SELECT version()`);
    const pgVersion = versionRes.rows[0]?.version ?? "PostgreSQL";
    const sinceIso = new Date(Date.now() - 60_000).toISOString();

    const plans = [
      await capturePlan(
        "1. Sandbox 10,000-Row Pushed-Down Hybrid CTE Keyset Fetch (LIMIT 101, Zero Seq Scan)",
        "idx_traces_fixture_keyset + idx_traces_sandbox_keyset + pk_sandbox_trace_overrides",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          WITH top_candidates AS (
            (
              SELECT
                t.id, t.external_trace_id, t.service_name, t.status, t.guardrail_hit,
                t.latency_ms, t.cost_microcents, t.starred, t.reviewed, t.started_at, t.is_fixture_base
              FROM traces t
              WHERE t.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
              ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
              LIMIT 101
            )
            UNION ALL
            (
              SELECT
                t.id, t.external_trace_id, t.service_name, t.status, t.guardrail_hit,
                t.latency_ms, t.cost_microcents, t.starred, t.reviewed, t.started_at, t.is_fixture_base
              FROM traces t
              WHERE t.is_fixture_base = true
                AND NOT EXISTS (
                  SELECT 1
                  FROM sandbox_trace_overrides o
                  WHERE o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
                    AND o.trace_id = t.id
                    AND o.deleted = true
                )
              ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
              LIMIT 101
            )
          ),
          page_rows AS (
            SELECT *
            FROM top_candidates t
            ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
            LIMIT 101
          )
          SELECT
            p.id, p.external_trace_id, p.service_name, p.status, p.latency_ms, p.cost_microcents,
            CASE WHEN p.is_fixture_base THEN COALESCE(o.starred, p.starred) ELSE p.starred END AS starred,
            CASE WHEN p.is_fixture_base THEN COALESCE(o.reviewed, p.reviewed) ELSE p.reviewed END AS reviewed,
            p.started_at
          FROM page_rows p
          LEFT JOIN sandbox_trace_overrides o
            ON p.is_fixture_base = true AND o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid AND o.trace_id = p.id
          ORDER BY p.started_at DESC NULLS LAST, p.id DESC NULLS LAST
        `,
        exec
      ),
      await capturePlan(
        "2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 101)",
        "idx_traces_status_svc (status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT t.id, t.external_trace_id, t.started_at, t.latency_ms, t.cost_microcents
          FROM traces t
          WHERE t.is_fixture_base = true
            AND t.status = 'blocked'
            AND t.service_name = 'refund-agent'
            AND NOT EXISTS (
              SELECT 1
              FROM sandbox_trace_overrides o
              WHERE o.sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
                AND o.trace_id = t.id
                AND o.deleted = true
            )
          ORDER BY t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
          LIMIT 101
        `,
        exec
      ),
      await capturePlan(
        "3. Signed-In Organization Faceted Trace Lookup (LIMIT 101)",
        "idx_traces_org_status_svc (org_id, status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, external_trace_id, service_name, status, started_at, latency_ms, cost_microcents
          FROM traces
          WHERE org_id = ${DUMMY_ORG_ID}
            AND status = 'ok'
            AND service_name = 'refund-agent'
          ORDER BY started_at DESC NULLS LAST, id DESC NULLS LAST
          LIMIT 101
        `,
        exec
      ),
      await capturePlan(
        "4. Actual SSE HITL Delta Poll (getHitlCheckpointsDelta: seq > $1 OR updated_at > $2)",
        "idx_hitl_sandbox_updated_seq (sandbox_id, updated_at DESC NULLS LAST, seq DESC NULLS LAST)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, seq, state, agent_name, tool_name, updated_at
          FROM hitl_checkpoints
          WHERE sandbox_id = ${DUMMY_SANDBOX_UUID}::uuid
            AND (seq > 0 OR updated_at > ${sinceIso}::timestamptz)
          ORDER BY updated_at DESC NULLS LAST, seq DESC NULLS LAST
          LIMIT 50
        `,
        exec
      ),
      await capturePlan(
        "5. Trigram Substring Search (ILIKE '%tr_fx_0099%', LIMIT 101)",
        "idx_traces_svc_trgm / idx_traces_ext_trgm / idx_traces_model_trgm (pg_trgm GIN)",
        sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, external_trace_id, service_name, model, started_at
          FROM traces
          WHERE is_fixture_base = true
            AND (external_trace_id ILIKE '%tr_fx_0099%' OR service_name ILIKE '%tr_fx_0099%' OR model ILIKE '%tr_fx_0099%')
          ORDER BY started_at DESC NULLS LAST, id DESC NULLS LAST
          LIMIT 101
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