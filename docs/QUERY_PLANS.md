# Spanrail Cloud — PostgreSQL Query Plan Verification

Captured verbatim via `pnpm --filter web db:explain -- --write` on 2026-12-28T21:31:12.448Z.

- Server: `PostgreSQL 18.7 (70668ff2) on aarch64-unknown-linux-gnu, compiled by gcc (Ubuntu 13.3.0-6ubuntu2~24.04.2) 13.3.0, 64-bit`
- Database: the isolated test database, never production. Plans 1, 2, 3 and 5 use its seeded traces.
- Plans 4a, 4b, 6 and 7 use 10,000 generated requests, mixed over 21 workspaces, inside a transaction that is rolled back.

## 1. Sandbox 10,000-Row Pushed-Down Hybrid CTE Keyset Fetch (LIMIT 101, Zero Seq Scan)

- Target index: `idx_traces_fixture_keyset + idx_traces_sandbox_keyset + pk_sandbox_trace_overrides`

```text
Sort  (cost=50.97..51.22 rows=101 width=63) (actual time=3.697..3.706 rows=101.00 loops=1)
  Sort Key: "*SELECT* 1".started_at DESC NULLS LAST, "*SELECT* 1".id DESC NULLS LAST
  Sort Method: quicksort  Memory: 33kB
  Buffers: shared hit=5 read=6
  ->  Hash Left Join  (cost=18.51..47.60 rows=101 width=63) (actual time=3.526..3.669 rows=101.00 loops=1)
        Hash Cond: ("*SELECT* 1".id = o.trace_id)
        Join Filter: "*SELECT* 1".is_fixture_base
        Buffers: shared hit=5 read=6
        ->  Limit  (cost=4.76..32.59 rows=101 width=96) (actual time=3.508..3.635 rows=101.00 loops=1)
              Buffers: shared hit=3 read=6
              ->  Result  (cost=4.76..32.86 rows=102 width=96) (actual time=3.506..3.626 rows=101.00 loops=1)
                    Buffers: shared hit=3 read=6
                    ->  Merge Append  (cost=4.76..31.84 rows=102 width=64) (actual time=3.505..3.613 rows=101.00 loops=1)
                          Sort Key: "*SELECT* 1".started_at DESC NULLS LAST, "*SELECT* 1".id DESC NULLS LAST
                          Buffers: shared hit=3 read=6
                          ->  Subquery Scan on "*SELECT* 1"  (cost=0.27..8.30 rows=1 width=64) (actual time=1.366..1.367 rows=0.00 loops=1)
                                Buffers: shared hit=1 read=1
                                ->  Limit  (cost=0.27..8.29 rows=1 width=96) (actual time=1.365..1.366 rows=0.00 loops=1)
                                      Buffers: shared hit=1 read=1
                                      ->  Index Scan using idx_traces_sandbox_keyset on traces t_1  (cost=0.27..8.29 rows=1 width=96) (actual time=1.365..1.365 rows=0.00 loops=1)
                                            Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                            Index Searches: 1
                                            Buffers: shared hit=1 read=1
                          ->  Subquery Scan on "*SELECT* 2"  (cost=4.48..22.51 rows=101 width=64) (actual time=2.135..2.234 rows=101.00 loops=1)
                                Buffers: shared hit=2 read=5
                                ->  Limit  (cost=4.48..21.50 rows=101 width=96) (actual time=2.133..2.221 rows=101.00 loops=1)
                                      Buffers: shared hit=2 read=5
                                      ->  Nested Loop Anti Join  (cost=4.48..1689.23 rows=9997 width=96) (actual time=2.131..2.212 rows=101.00 loops=1)
                                            Join Filter: (o_1.trace_id = t_2.id)
                                            Buffers: shared hit=2 read=5
                                            ->  Index Scan using idx_traces_fixture_keyset on traces t_2  (cost=0.29..1225.55 rows=10000 width=64) (actual time=2.091..2.141 rows=101.00 loops=1)
                                                  Index Searches: 1
                                                  Buffers: shared read=5
                                            ->  Materialize  (cost=4.20..13.68 rows=3 width=16) (actual time=0.000..0.000 rows=0.00 loops=101)
                                                  Storage: Memory  Maximum Storage: 17kB
                                                  Buffers: shared hit=2
                                                  ->  Bitmap Heap Scan on sandbox_trace_overrides o_1  (cost=4.20..13.67 rows=3 width=16) (actual time=0.026..0.027 rows=0.00 loops=1)
                                                        Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                        Filter: deleted
                                                        Buffers: shared hit=2
                                                        ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.009..0.009 rows=0.00 loops=1)
                                                              Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                              Index Searches: 1
                                                              Buffers: shared hit=2
        ->  Hash  (cost=13.67..13.67 rows=6 width=18) (actual time=0.007..0.008 rows=0.00 loops=1)
              Buckets: 1024  Batches: 1  Memory Usage: 8kB
              Buffers: shared hit=2
              ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=18) (actual time=0.007..0.007 rows=0.00 loops=1)
                    Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                    Buffers: shared hit=2
                    ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.001..0.001 rows=0.00 loops=1)
                          Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Index Searches: 1
                          Buffers: shared hit=2
Planning:
  Buffers: shared hit=248
Planning Time: 0.713 ms
Execution Time: 3.775 ms
```

## 2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 101)

- Target index: `idx_traces_status_svc (status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)`

```text
Limit  (cost=256.81..257.07 rows=101 width=45) (actual time=1.497..1.512 rows=101.00 loops=1)
  Buffers: shared hit=86 read=16
  ->  Sort  (cost=256.81..257.09 rows=111 width=45) (actual time=1.496..1.503 rows=101.00 loops=1)
        Sort Key: t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
        Sort Method: quicksort  Memory: 32kB
        Buffers: shared hit=86 read=16
        ->  Hash Anti Join  (cost=23.16..253.04 rows=111 width=45) (actual time=1.249..1.478 rows=107.00 loops=1)
              Hash Cond: (t.id = o.trace_id)
              Buffers: shared hit=86 read=16
              ->  Bitmap Heap Scan on traces t  (cost=9.45..237.94 rows=111 width=45) (actual time=1.228..1.435 rows=107.00 loops=1)
                    Recheck Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                    Filter: is_fixture_base
                    Heap Blocks: exact=97
                    Buffers: shared hit=84 read=16
                    ->  Bitmap Index Scan on idx_traces_status_svc  (cost=0.00..9.43 rows=114 width=0) (actual time=1.197..1.197 rows=123.00 loops=1)
                          Index Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                          Index Searches: 1
                          Buffers: shared hit=2 read=1
              ->  Hash  (cost=13.67..13.67 rows=3 width=16) (actual time=0.013..0.014 rows=0.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=2
                    ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=3 width=16) (actual time=0.013..0.013 rows=0.00 loops=1)
                          Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Filter: deleted
                          Buffers: shared hit=2
                          ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.006..0.006 rows=0.00 loops=1)
                                Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Index Searches: 1
                                Buffers: shared hit=2
Planning:
  Buffers: shared hit=9
Planning Time: 0.626 ms
Execution Time: 1.554 ms
```

## 3. Signed-In Organization Faceted Trace Lookup (LIMIT 101)

- Target index: `idx_traces_org_status_svc (org_id, status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)`

```text
Limit  (cost=8.16..8.16 rows=1 width=61) (actual time=0.015..0.015 rows=0.00 loops=1)
  Buffers: shared hit=5
  ->  Sort  (cost=8.16..8.16 rows=1 width=61) (actual time=0.014..0.014 rows=0.00 loops=1)
        Sort Key: started_at DESC NULLS LAST, id DESC NULLS LAST
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=5
        ->  Index Scan using idx_traces_org_cost_desc on traces  (cost=0.12..8.15 rows=1 width=61) (actual time=0.010..0.010 rows=0.00 loops=1)
              Index Cond: (org_id = 'org_explain_probe'::text)
              Filter: ((status = 'ok'::text) AND (service_name = 'refund-agent'::text))
              Index Searches: 1
              Buffers: shared hit=5
Planning:
  Buffers: shared hit=4
Planning Time: 0.168 ms
Execution Time: 0.034 ms
```

## 4a. Live Queue Poll, Up To Date (getHitlCheckpointsDelta: change_seq > $1, 10 new rows)

- Target index: `hitl_checkpoints_change_seq_unique (change_seq): near the end, reading a few rows of other workspaces is cheapest`

```text
Limit  (cost=0.29..25.69 rows=10 width=798) (actual time=0.019..0.052 rows=10.00 loops=1)
  Buffers: shared hit=8
  ->  Index Scan using hitl_checkpoints_change_seq_unique on hitl_checkpoints  (cost=0.29..25.69 rows=10 width=798) (actual time=0.018..0.051 rows=10.00 loops=1)
        Index Cond: (change_seq > '143114'::bigint)
        Filter: (org_id = 'org_explain_probe'::text)
        Rows Removed by Filter: 204
        Index Searches: 1
        Buffers: shared hit=8
Planning:
  Buffers: shared hit=100
Planning Time: 0.261 ms
Execution Time: 0.074 ms
```

## 4b. Live Queue Poll, From The Start (getHitlCheckpointsDelta: change_seq > 0)

- Target index: `idx_hitl_org_change (org_id, change_seq); at this size Postgres prefers hitl_checkpoints_change_seq_unique and skips the rows of other workspaces`

```text
Limit  (cost=0.29..105.84 rows=50 width=798) (actual time=0.101..0.270 rows=50.00 loops=1)
  Buffers: shared hit=136
  ->  Index Scan using hitl_checkpoints_change_seq_unique on hitl_checkpoints  (cost=0.29..1005.14 rows=476 width=798) (actual time=0.101..0.265 rows=50.00 loops=1)
        Index Cond: (change_seq > 0)
        Filter: (org_id = 'org_explain_probe'::text)
        Rows Removed by Filter: 1235
        Index Searches: 1
        Buffers: shared hit=136
Planning:
  Buffers: shared hit=9
Planning Time: 0.164 ms
Execution Time: 0.296 ms
```

## 5. Trigram Substring Search (ILIKE '%tr_fx_0099%', LIMIT 101)

- Target index: `idx_traces_svc_trgm / idx_traces_ext_trgm / idx_traces_model_trgm (pg_trgm GIN)`

```text
Limit  (cost=441.58..441.83 rows=101 width=63) (actual time=19.049..19.065 rows=100.00 loops=1)
  Buffers: shared hit=32 read=27
  ->  Sort  (cost=441.58..441.83 rows=101 width=63) (actual time=19.047..19.055 rows=100.00 loops=1)
        Sort Key: started_at DESC NULLS LAST, id DESC NULLS LAST
        Sort Method: quicksort  Memory: 38kB
        Buffers: shared hit=32 read=27
        ->  Bitmap Heap Scan on traces  (cost=222.11..438.21 rows=101 width=63) (actual time=18.966..19.029 rows=100.00 loops=1)
              Recheck Cond: ((external_trace_id ~~* '%tr_fx_0099%'::text) OR (service_name ~~* '%tr_fx_0099%'::text) OR (model ~~* '%tr_fx_0099%'::text))
              Rows Removed by Index Recheck: 12
              Filter: is_fixture_base
              Heap Blocks: exact=6
              Buffers: shared hit=32 read=27
              ->  BitmapOr  (cost=222.11..222.11 rows=103 width=0) (actual time=18.934..18.936 rows=0.00 loops=1)
                    Buffers: shared hit=27 read=26
                    ->  Bitmap Index Scan on idx_traces_ext_trgm  (cost=0.00..102.76 rows=103 width=0) (actual time=10.041..10.041 rows=112.00 loops=1)
                          Index Cond: (external_trace_id ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=11 read=13
                    ->  Bitmap Index Scan on idx_traces_svc_trgm  (cost=0.00..55.33 rows=1 width=0) (actual time=4.027..4.027 rows=0.00 loops=1)
                          Index Cond: (service_name ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=8 read=6
                    ->  Bitmap Index Scan on idx_traces_model_trgm  (cost=0.00..63.95 rows=1 width=0) (actual time=4.863..4.863 rows=0.00 loops=1)
                          Index Cond: (model ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=8 read=7
Planning:
  Buffers: shared hit=11 dirtied=1
Planning Time: 0.211 ms
Execution Time: 19.150 ms
```

## 6. Overdue Requests In Every Workspace (expireOverdueEverywhere)

- Target index: `idx_hitl_overdue (expires_at) WHERE state = 'PENDING_APPROVAL' AND expires_at IS NOT NULL`

```text
Limit  (cost=98.89..99.14 rows=33 width=36) (actual time=0.068..0.076 rows=13.00 loops=1)
  Buffers: shared hit=31
  ->  Unique  (cost=98.89..99.14 rows=33 width=36) (actual time=0.068..0.073 rows=13.00 loops=1)
        Buffers: shared hit=31
        ->  Sort  (cost=98.89..98.97 rows=34 width=36) (actual time=0.067..0.069 rows=30.00 loops=1)
              Sort Key: org_id, sandbox_id
              Sort Method: quicksort  Memory: 26kB
              Buffers: shared hit=31
              ->  Bitmap Heap Scan on hitl_checkpoints  (cost=4.41..98.02 rows=34 width=36) (actual time=0.017..0.051 rows=30.00 loops=1)
                    Recheck Cond: ((expires_at <= statement_timestamp()) AND (state = 'PENDING_APPROVAL'::text))
                    Heap Blocks: exact=30
                    Buffers: shared hit=31
                    ->  Bitmap Index Scan on idx_hitl_overdue  (cost=0.00..4.40 rows=34 width=0) (actual time=0.007..0.007 rows=30.00 loops=1)
                          Index Cond: (expires_at <= statement_timestamp())
                          Index Searches: 1
                          Buffers: shared hit=1
Planning:
  Buffers: shared hit=4
Planning Time: 0.143 ms
Execution Time: 0.100 ms
```

## 7. Messages That Are Due (sendDueMessages)

- Target index: `idx_hitl_delivery_due (next_attempt_at) WHERE status = 'pending'`

```text
Limit  (cost=439.15..439.16 rows=1 width=70) (actual time=2.083..2.092 rows=10.00 loops=1)
  Buffers: shared hit=469
  ->  LockRows  (cost=439.15..439.16 rows=1 width=70) (actual time=2.082..2.090 rows=10.00 loops=1)
        Buffers: shared hit=469
        ->  Sort  (cost=439.15..439.15 rows=1 width=70) (actual time=2.076..2.079 rows=10.00 loops=1)
              Sort Key: hitl_deliveries.next_attempt_at
              Sort Method: quicksort  Memory: 25kB
              Buffers: shared hit=459
              ->  Hash Semi Join  (cost=420.97..439.14 rows=1 width=70) (actual time=1.960..2.074 rows=10.00 loops=1)
                    Hash Cond: (hitl_deliveries.id = "ANY_subquery".id)
                    Buffers: shared hit=459
                    ->  Index Scan using idx_hitl_delivery_due on hitl_deliveries  (cost=0.15..17.83 rows=184 width=30) (actual time=0.025..0.132 rows=184.00 loops=1)
                          Index Cond: (next_attempt_at <= statement_timestamp())
                          Filter: (status = 'pending'::text)
                          Index Searches: 1
                          Buffers: shared hit=109
                    ->  Hash  (cost=420.70..420.70 rows=10 width=56) (actual time=1.922..1.924 rows=10.00 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 9kB
                          Buffers: shared hit=350
                          ->  Subquery Scan on "ANY_subquery"  (cost=420.58..420.70 rows=10 width=56) (actual time=1.917..1.921 rows=10.00 loops=1)
                                Buffers: shared hit=350
                                ->  Limit  (cost=420.58..420.60 rows=10 width=33) (actual time=1.910..1.913 rows=10.00 loops=1)
                                      Buffers: shared hit=350
                                      ->  Sort  (cost=420.58..421.04 rows=184 width=33) (actual time=1.909..1.911 rows=10.00 loops=1)
                                            Sort Key: q.place, q.demo, q.next_attempt_at
                                            Sort Method: top-N heapsort  Memory: 26kB
                                            Buffers: shared hit=350
                                            ->  Subquery Scan on q  (cost=410.16..416.60 rows=184 width=33) (actual time=1.859..1.901 rows=42.00 loops=1)
                                                  Buffers: shared hit=350
                                                  ->  WindowAgg  (cost=410.16..414.76 rows=184 width=69) (actual time=1.858..1.896 rows=42.00 loops=1)
                                                        Window: w1 AS (PARTITION BY c.org_id, c.sandbox_id ORDER BY d.next_attempt_at, d.id ROWS UNBOUNDED PRECEDING)
                                                        Run Condition: (row_number() OVER w1 <= 2)
                                                        Storage: Memory  Maximum Storage: 17kB
                                                        Buffers: shared hit=350
                                                        ->  Sort  (cost=410.16..410.62 rows=184 width=60) (actual time=1.852..1.861 rows=184.00 loops=1)
                                                              Sort Key: c.org_id, c.sandbox_id, d.next_attempt_at, d.id
                                                              Sort Method: quicksort  Memory: 36kB
                                                              Buffers: shared hit=350
                                                              ->  Hash Join  (cost=19.67..403.24 rows=184 width=60) (actual time=0.151..1.772 rows=184.00 loops=1)
                                                                    Hash Cond: (c.id = d.checkpoint_id)
                                                                    Buffers: shared hit=350
                                                                    ->  Seq Scan on hitl_checkpoints c  (cost=0.00..343.35 rows=10235 width=52) (actual time=0.007..0.823 rows=10235.00 loops=1)
                                                                          Buffers: shared hit=241
                                                                    ->  Hash  (cost=17.37..17.37 rows=184 width=40) (actual time=0.130..0.130 rows=184.00 loops=1)
                                                                          Buckets: 1024  Batches: 1  Memory Usage: 21kB
                                                                          Buffers: shared hit=109
                                                                          ->  Index Scan using idx_hitl_delivery_due on hitl_deliveries d  (cost=0.15..17.37 rows=184 width=40) (actual time=0.007..0.108 rows=184.00 loops=1)
                                                                                Index Cond: (next_attempt_at <= statement_timestamp())
                                                                                Index Searches: 1
                                                                                Buffers: shared hit=109
Planning:
  Buffers: shared hit=111
Planning Time: 0.474 ms
Execution Time: 2.178 ms
```
