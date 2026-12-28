# Spanrail Cloud — PostgreSQL Query Plan Verification

Captured verbatim via `pnpm --filter web db:explain -- --write` on 2026-12-28T20:20:08.898Z.

- Server: `PostgreSQL 18.7 (70668ff2) on aarch64-unknown-linux-gnu, compiled by gcc (Ubuntu 13.3.0-6ubuntu2~24.04.2) 13.3.0, 64-bit`
- Database: the isolated test database, never production. Plans 1, 2, 3 and 5 use its seeded traces.
- Plans 4a, 4b, 6 and 7 use 10,000 generated requests, mixed over 21 workspaces, inside a transaction that is rolled back.

## 1. Sandbox 10,000-Row Pushed-Down Hybrid CTE Keyset Fetch (LIMIT 101, Zero Seq Scan)

- Target index: `idx_traces_fixture_keyset + idx_traces_sandbox_keyset + pk_sandbox_trace_overrides`

```text
Sort  (cost=50.42..50.68 rows=101 width=63) (actual time=0.196..0.203 rows=101.00 loops=1)
  Sort Key: "*SELECT* 1".started_at DESC NULLS LAST, "*SELECT* 1".id DESC NULLS LAST
  Sort Method: quicksort  Memory: 33kB
  Buffers: shared hit=11
  ->  Hash Left Join  (cost=18.51..47.06 rows=101 width=63) (actual time=0.066..0.172 rows=101.00 loops=1)
        Hash Cond: ("*SELECT* 1".id = o.trace_id)
        Join Filter: "*SELECT* 1".is_fixture_base
        Buffers: shared hit=11
        ->  Limit  (cost=4.76..32.04 rows=101 width=96) (actual time=0.049..0.141 rows=101.00 loops=1)
              Buffers: shared hit=9
              ->  Result  (cost=4.76..32.31 rows=102 width=96) (actual time=0.048..0.132 rows=101.00 loops=1)
                    Buffers: shared hit=9
                    ->  Merge Append  (cost=4.76..31.29 rows=102 width=64) (actual time=0.048..0.121 rows=101.00 loops=1)
                          Sort Key: "*SELECT* 1".started_at DESC NULLS LAST, "*SELECT* 1".id DESC NULLS LAST
                          Buffers: shared hit=9
                          ->  Subquery Scan on "*SELECT* 1"  (cost=0.27..8.30 rows=1 width=64) (actual time=0.007..0.007 rows=0.00 loops=1)
                                Buffers: shared hit=2
                                ->  Limit  (cost=0.27..8.29 rows=1 width=96) (actual time=0.007..0.007 rows=0.00 loops=1)
                                      Buffers: shared hit=2
                                      ->  Index Scan using idx_traces_sandbox_keyset on traces t_1  (cost=0.27..8.29 rows=1 width=96) (actual time=0.006..0.006 rows=0.00 loops=1)
                                            Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                            Index Searches: 1
                                            Buffers: shared hit=2
                          ->  Subquery Scan on "*SELECT* 2"  (cost=4.48..21.97 rows=101 width=64) (actual time=0.040..0.106 rows=101.00 loops=1)
                                Buffers: shared hit=7
                                ->  Limit  (cost=4.48..20.96 rows=101 width=96) (actual time=0.040..0.096 rows=101.00 loops=1)
                                      Buffers: shared hit=7
                                      ->  Nested Loop Anti Join  (cost=4.48..1635.03 rows=9997 width=96) (actual time=0.040..0.088 rows=101.00 loops=1)
                                            Join Filter: (o_1.trace_id = t_2.id)
                                            Buffers: shared hit=7
                                            ->  Index Scan using idx_traces_fixture_keyset on traces t_2  (cost=0.29..1171.36 rows=10000 width=64) (actual time=0.008..0.030 rows=101.00 loops=1)
                                                  Index Searches: 1
                                                  Buffers: shared hit=5
                                            ->  Materialize  (cost=4.20..13.68 rows=3 width=16) (actual time=0.000..0.000 rows=0.00 loops=101)
                                                  Storage: Memory  Maximum Storage: 17kB
                                                  Buffers: shared hit=2
                                                  ->  Bitmap Heap Scan on sandbox_trace_overrides o_1  (cost=4.20..13.67 rows=3 width=16) (actual time=0.008..0.008 rows=0.00 loops=1)
                                                        Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                        Filter: deleted
                                                        Buffers: shared hit=2
                                                        ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.001..0.001 rows=0.00 loops=1)
                                                              Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                              Index Searches: 1
                                                              Buffers: shared hit=2
        ->  Hash  (cost=13.67..13.67 rows=6 width=18) (actual time=0.008..0.008 rows=0.00 loops=1)
              Buckets: 1024  Batches: 1  Memory Usage: 8kB
              Buffers: shared hit=2
              ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=18) (actual time=0.008..0.008 rows=0.00 loops=1)
                    Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                    Buffers: shared hit=2
                    ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.001..0.001 rows=0.00 loops=1)
                          Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Index Searches: 1
                          Buffers: shared hit=2
Planning:
  Buffers: shared hit=186
Planning Time: 0.539 ms
Execution Time: 0.258 ms
```

## 2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 101)

- Target index: `idx_traces_status_svc (status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)`

```text
Limit  (cost=255.84..256.09 rows=101 width=45) (actual time=0.176..0.188 rows=101.00 loops=1)
  Buffers: shared hit=100
  ->  Sort  (cost=255.84..256.12 rows=112 width=45) (actual time=0.175..0.180 rows=101.00 loops=1)
        Sort Key: t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
        Sort Method: quicksort  Memory: 32kB
        Buffers: shared hit=100
        ->  Hash Anti Join  (cost=23.16..252.02 rows=112 width=45) (actual time=0.054..0.157 rows=107.00 loops=1)
              Hash Cond: (t.id = o.trace_id)
              Buffers: shared hit=100
              ->  Bitmap Heap Scan on traces t  (cost=9.45..236.91 rows=112 width=45) (actual time=0.045..0.127 rows=107.00 loops=1)
                    Recheck Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                    Filter: is_fixture_base
                    Heap Blocks: exact=95
                    Buffers: shared hit=98
                    ->  Bitmap Index Scan on idx_traces_status_svc  (cost=0.00..9.43 rows=114 width=0) (actual time=0.027..0.027 rows=114.00 loops=1)
                          Index Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                          Index Searches: 1
                          Buffers: shared hit=3
              ->  Hash  (cost=13.67..13.67 rows=3 width=16) (actual time=0.006..0.006 rows=0.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=2
                    ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=3 width=16) (actual time=0.006..0.006 rows=0.00 loops=1)
                          Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Filter: deleted
                          Buffers: shared hit=2
                          ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.002..0.002 rows=0.00 loops=1)
                                Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Index Searches: 1
                                Buffers: shared hit=2
Planning:
  Buffers: shared hit=9
Planning Time: 0.620 ms
Execution Time: 0.225 ms
```

## 3. Signed-In Organization Faceted Trace Lookup (LIMIT 101)

- Target index: `idx_traces_org_status_svc (org_id, status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)`

```text
Limit  (cost=8.16..8.16 rows=1 width=61) (actual time=0.012..0.012 rows=0.00 loops=1)
  Buffers: shared hit=3
  ->  Sort  (cost=8.16..8.16 rows=1 width=61) (actual time=0.011..0.011 rows=0.00 loops=1)
        Sort Key: started_at DESC NULLS LAST, id DESC NULLS LAST
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=3
        ->  Index Scan using idx_traces_org_cost_desc on traces  (cost=0.12..8.15 rows=1 width=61) (actual time=0.007..0.007 rows=0.00 loops=1)
              Index Cond: (org_id = 'org_explain_probe'::text)
              Filter: ((status = 'ok'::text) AND (service_name = 'refund-agent'::text))
              Index Searches: 1
              Buffers: shared hit=3
Planning:
  Buffers: shared hit=4
Planning Time: 0.171 ms
Execution Time: 0.033 ms
```

## 4a. Live Queue Poll, Up To Date (getHitlCheckpointsDelta: change_seq > $1, 10 new rows)

- Target index: `hitl_checkpoints_change_seq_unique (change_seq): near the end, reading a few rows of other workspaces is cheapest`

```text
Limit  (cost=0.29..34.55 rows=10 width=867) (actual time=0.017..0.052 rows=10.00 loops=1)
  Buffers: shared hit=8
  ->  Index Scan using hitl_checkpoints_change_seq_unique on hitl_checkpoints  (cost=0.29..34.55 rows=10 width=867) (actual time=0.017..0.050 rows=10.00 loops=1)
        Index Cond: (change_seq > '122400'::bigint)
        Filter: (org_id = 'org_explain_probe'::text)
        Rows Removed by Filter: 204
        Index Searches: 1
        Buffers: shared hit=8
Planning:
  Buffers: shared hit=100
Planning Time: 0.230 ms
Execution Time: 0.072 ms
```

## 4b. Live Queue Poll, From The Start (getHitlCheckpointsDelta: change_seq > 0)

- Target index: `idx_hitl_org_change (org_id, change_seq); at this size Postgres prefers hitl_checkpoints_change_seq_unique and skips the rows of other workspaces`

```text
Limit  (cost=0.29..151.55 rows=50 width=867) (actual time=1.416..1.586 rows=50.00 loops=1)
  Buffers: shared hit=381
  ->  Index Scan using hitl_checkpoints_change_seq_unique on hitl_checkpoints  (cost=0.29..1440.36 rows=476 width=867) (actual time=1.415..1.581 rows=50.00 loops=1)
        Index Cond: (change_seq > 0)
        Filter: (org_id = 'org_explain_probe'::text)
        Rows Removed by Filter: 1153
        Index Searches: 1
        Buffers: shared hit=381
Planning:
  Buffers: shared hit=9
Planning Time: 0.173 ms
Execution Time: 1.612 ms
```

## 5. Trigram Substring Search (ILIKE '%tr_fx_0099%', LIMIT 101)

- Target index: `idx_traces_svc_trgm / idx_traces_ext_trgm / idx_traces_model_trgm (pg_trgm GIN)`

```text
Limit  (cost=296.16..296.41 rows=101 width=63) (actual time=0.143..0.155 rows=100.00 loops=1)
  Buffers: shared hit=25
  ->  Sort  (cost=296.16..296.41 rows=101 width=63) (actual time=0.142..0.147 rows=100.00 loops=1)
        Sort Key: started_at DESC NULLS LAST, id DESC NULLS LAST
        Sort Method: quicksort  Memory: 38kB
        Buffers: shared hit=25
        ->  Bitmap Heap Scan on traces  (cost=77.59..292.79 rows=101 width=63) (actual time=0.085..0.124 rows=100.00 loops=1)
              Recheck Cond: ((external_trace_id ~~* '%tr_fx_0099%'::text) OR (service_name ~~* '%tr_fx_0099%'::text) OR (model ~~* '%tr_fx_0099%'::text))
              Rows Removed by Index Recheck: 12
              Filter: is_fixture_base
              Heap Blocks: exact=6
              Buffers: shared hit=25
              ->  BitmapOr  (cost=77.59..77.59 rows=103 width=0) (actual time=0.071..0.071 rows=0.00 loops=1)
                    Buffers: shared hit=19
                    ->  Bitmap Index Scan on idx_traces_ext_trgm  (cost=0.00..30.50 rows=103 width=0) (actual time=0.043..0.043 rows=112.00 loops=1)
                          Index Cond: (external_trace_id ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=7
                    ->  Bitmap Index Scan on idx_traces_svc_trgm  (cost=0.00..21.32 rows=1 width=0) (actual time=0.013..0.013 rows=0.00 loops=1)
                          Index Cond: (service_name ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=6
                    ->  Bitmap Index Scan on idx_traces_model_trgm  (cost=0.00..25.70 rows=1 width=0) (actual time=0.014..0.014 rows=0.00 loops=1)
                          Index Cond: (model ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=6
Planning:
  Buffers: shared hit=11
Planning Time: 0.198 ms
Execution Time: 0.229 ms
```

## 6. Overdue Requests In Every Workspace (expireOverdueEverywhere)

- Target index: `idx_hitl_overdue (expires_at) WHERE state = 'PENDING_APPROVAL' AND expires_at IS NOT NULL`

```text
Limit  (cost=103.59..103.81 rows=29 width=36) (actual time=0.120..0.127 rows=13.00 loops=1)
  Buffers: shared hit=91
  ->  Unique  (cost=103.59..103.81 rows=29 width=36) (actual time=0.119..0.125 rows=13.00 loops=1)
        Buffers: shared hit=91
        ->  Sort  (cost=103.59..103.66 rows=29 width=36) (actual time=0.119..0.120 rows=30.00 loops=1)
              Sort Key: org_id, sandbox_id
              Sort Method: quicksort  Memory: 26kB
              Buffers: shared hit=91
              ->  Bitmap Heap Scan on hitl_checkpoints  (cost=4.37..102.89 rows=29 width=36) (actual time=0.075..0.104 rows=30.00 loops=1)
                    Recheck Cond: ((expires_at <= statement_timestamp()) AND (state = 'PENDING_APPROVAL'::text))
                    Heap Blocks: exact=90
                    Buffers: shared hit=91
                    ->  Bitmap Index Scan on idx_hitl_overdue  (cost=0.00..4.37 rows=29 width=0) (actual time=0.007..0.007 rows=90.00 loops=1)
                          Index Cond: (expires_at <= statement_timestamp())
                          Index Searches: 1
                          Buffers: shared hit=1
Planning:
  Buffers: shared hit=4
Planning Time: 0.151 ms
Execution Time: 0.150 ms
```

## 7. Messages That Are Due (sendDueMessages)

- Target index: `idx_hitl_delivery_due (next_attempt_at) WHERE status = 'pending'`

```text
Limit  (cost=0.15..1.49 rows=10 width=30) (actual time=0.134..0.146 rows=10.00 loops=1)
  Buffers: shared hit=123
  ->  LockRows  (cost=0.15..24.61 rows=182 width=30) (actual time=0.133..0.144 rows=10.00 loops=1)
        Buffers: shared hit=123
        ->  Index Scan using idx_hitl_delivery_due on hitl_deliveries  (cost=0.15..22.79 rows=182 width=30) (actual time=0.126..0.133 rows=10.00 loops=1)
              Index Cond: (next_attempt_at <= statement_timestamp())
              Filter: (status = 'pending'::text)
              Index Searches: 1
              Buffers: shared hit=113
Planning:
  Buffers: shared hit=34
Planning Time: 0.135 ms
Execution Time: 0.168 ms
```
