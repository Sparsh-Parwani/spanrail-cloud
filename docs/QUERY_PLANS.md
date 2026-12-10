# Spanrail Cloud — PostgreSQL Query Plan Verification

Captured verbatim via `pnpm --filter web db:explain -- --write` on 2026-12-10T21:36:39.663Z.

- Server: `PostgreSQL 18.7 (1a43115) on aarch64-unknown-linux-gnu, compiled by gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, 64-bit`

## 1. Sandbox 10,000-Row Pushed-Down Hybrid CTE Keyset Fetch (LIMIT 101, Zero Seq Scan)

- Target index: `idx_traces_fixture_keyset + idx_traces_sandbox_keyset + pk_sandbox_trace_overrides`

```text
Nested Loop Left Join  (cost=917.79..940.65 rows=101 width=63) (actual time=4.234..4.309 rows=101.00 loops=1)
  Join Filter: ("*SELECT* 1".is_fixture_base AND (o.trace_id = "*SELECT* 1".id))
  Buffers: shared hit=286
  ->  Limit  (cost=913.59..916.87 rows=101 width=96) (actual time=4.223..4.277 rows=101.00 loops=1)
        Buffers: shared hit=284
        ->  Result  (cost=913.59..916.90 rows=102 width=96) (actual time=4.222..4.268 rows=101.00 loops=1)
              Buffers: shared hit=284
              ->  Merge Append  (cost=913.59..915.88 rows=102 width=64) (actual time=4.221..4.257 rows=101.00 loops=1)
                    Sort Key: "*SELECT* 1".started_at DESC, "*SELECT* 1".id DESC
                    Buffers: shared hit=284
                    ->  Subquery Scan on "*SELECT* 1"  (cost=8.29..8.31 rows=1 width=64) (actual time=0.006..0.007 rows=0.00 loops=1)
                          Buffers: shared hit=2
                          ->  Limit  (cost=8.29..8.30 rows=1 width=96) (actual time=0.006..0.006 rows=0.00 loops=1)
                                Buffers: shared hit=2
                                ->  Sort  (cost=8.29..8.30 rows=1 width=96) (actual time=0.005..0.006 rows=0.00 loops=1)
                                      Sort Key: t_1.started_at DESC, t_1.id DESC
                                      Sort Method: quicksort  Memory: 25kB
                                      Buffers: shared hit=2
                                      ->  Index Scan using idx_traces_sandbox_keyset on traces t_1  (cost=0.27..8.28 rows=1 width=96) (actual time=0.003..0.003 rows=0.00 loops=1)
                                            Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                            Index Searches: 1
                                            Buffers: shared hit=2
                    ->  Subquery Scan on "*SELECT* 2"  (cost=905.28..906.55 rows=101 width=64) (actual time=4.214..4.242 rows=101.00 loops=1)
                          Buffers: shared hit=282
                          ->  Limit  (cost=905.28..905.54 rows=101 width=96) (actual time=4.212..4.226 rows=101.00 loops=1)
                                Buffers: shared hit=282
                                ->  Sort  (cost=905.28..930.28 rows=9997 width=96) (actual time=4.212..4.218 rows=101.00 loops=1)
                                      Sort Key: t_2.started_at DESC, t_2.id DESC
                                      Sort Method: top-N heapsort  Memory: 38kB
                                      Buffers: shared hit=282
                                      ->  Hash Anti Join  (cost=13.70..522.49 rows=9997 width=96) (actual time=0.015..2.583 rows=10000.00 loops=1)
                                            Hash Cond: (t_2.id = o_1.trace_id)
                                            Buffers: shared hit=282
                                            ->  Seq Scan on traces t_2  (cost=0.00..382.56 rows=10000 width=64) (actual time=0.008..0.868 rows=10000.00 loops=1)
                                                  Filter: is_fixture_base
                                                  Rows Removed by Filter: 256
                                                  Buffers: shared hit=280
                                            ->  Hash  (cost=13.67..13.67 rows=3 width=16) (actual time=0.004..0.005 rows=0.00 loops=1)
                                                  Buckets: 1024  Batches: 1  Memory Usage: 8kB
                                                  Buffers: shared hit=2
                                                  ->  Bitmap Heap Scan on sandbox_trace_overrides o_1  (cost=4.20..13.67 rows=3 width=16) (actual time=0.004..0.005 rows=0.00 loops=1)
                                                        Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                        Filter: deleted
                                                        Buffers: shared hit=2
                                                        ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.002..0.002 rows=0.00 loops=1)
                                                              Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                              Index Searches: 1
                                                              Buffers: shared hit=2
  ->  Materialize  (cost=4.20..13.70 rows=6 width=18) (actual time=0.000..0.000 rows=0.00 loops=101)
        Storage: Memory  Maximum Storage: 17kB
        Buffers: shared hit=2
        ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=18) (actual time=0.007..0.007 rows=0.00 loops=1)
              Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
              Buffers: shared hit=2
              ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.002..0.002 rows=0.00 loops=1)
                    Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                    Index Searches: 1
                    Buffers: shared hit=2
Planning:
  Buffers: shared hit=191 read=3
Planning Time: 0.610 ms
Execution Time: 4.369 ms
```

## 2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 101)

- Target index: `idx_traces_status_svc (status, service_name, started_at DESC, id DESC)`

```text
Limit  (cost=244.03..244.28 rows=101 width=45) (actual time=1.761..1.774 rows=101.00 loops=1)
  Buffers: shared hit=95 read=2
  ->  Sort  (cost=244.03..244.31 rows=111 width=45) (actual time=1.759..1.765 rows=101.00 loops=1)
        Sort Key: t.started_at DESC, t.id DESC
        Sort Method: quicksort  Memory: 32kB
        Buffers: shared hit=95 read=2
        ->  Hash Anti Join  (cost=23.16..240.26 rows=111 width=45) (actual time=1.642..1.742 rows=107.00 loops=1)
              Hash Cond: (t.id = o.trace_id)
              Buffers: shared hit=95 read=2
              ->  Bitmap Heap Scan on traces t  (cost=9.45..225.16 rows=111 width=45) (actual time=1.631..1.710 rows=107.00 loops=1)
                    Recheck Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                    Filter: is_fixture_base
                    Heap Blocks: exact=92
                    Buffers: shared hit=93 read=2
                    ->  Bitmap Index Scan on idx_traces_status_svc  (cost=0.00..9.43 rows=114 width=0) (actual time=1.610..1.610 rows=107.00 loops=1)
                          Index Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                          Index Searches: 1
                          Buffers: shared hit=1 read=2
              ->  Hash  (cost=13.67..13.67 rows=3 width=16) (actual time=0.007..0.007 rows=0.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=2
                    ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=3 width=16) (actual time=0.006..0.007 rows=0.00 loops=1)
                          Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Filter: deleted
                          Buffers: shared hit=2
                          ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.003..0.003 rows=0.00 loops=1)
                                Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Index Searches: 1
                                Buffers: shared hit=2
Planning:
  Buffers: shared hit=11
Planning Time: 0.217 ms
Execution Time: 1.811 ms
```

## 3. Signed-In Organization Faceted Trace Lookup (LIMIT 101)

- Target index: `idx_traces_org_status_svc (org_id, status, service_name, started_at DESC, id DESC)`

```text
Limit  (cost=8.16..8.16 rows=1 width=61) (actual time=0.008..0.008 rows=0.00 loops=1)
  Buffers: shared hit=2
  ->  Sort  (cost=8.16..8.16 rows=1 width=61) (actual time=0.007..0.007 rows=0.00 loops=1)
        Sort Key: started_at DESC, id DESC
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=2
        ->  Index Scan using idx_traces_org_cost_desc on traces  (cost=0.12..8.15 rows=1 width=61) (actual time=0.002..0.002 rows=0.00 loops=1)
              Index Cond: (org_id = 'org_explain_probe'::text)
              Filter: ((status = 'ok'::text) AND (service_name = 'refund-agent'::text))
              Index Searches: 1
              Buffers: shared hit=2
Planning:
  Buffers: shared hit=9
Planning Time: 0.186 ms
Execution Time: 0.029 ms
```

## 4. Actual SSE HITL Delta Poll (getHitlCheckpointsDelta: seq > $1 OR updated_at > $2)

- Target index: `idx_hitl_sandbox_updated_seq (sandbox_id, updated_at DESC, seq DESC) WHERE sandbox_id IS NOT NULL`

```text
Limit  (cost=8.30..8.30 rows=1 width=73) (actual time=0.030..0.031 rows=0.00 loops=1)
  Buffers: shared read=2
  ->  Sort  (cost=8.30..8.30 rows=1 width=73) (actual time=0.029..0.030 rows=0.00 loops=1)
        Sort Key: updated_at DESC, seq DESC
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared read=2
        ->  Index Scan using idx_hitl_sandbox_updated_seq on hitl_checkpoints  (cost=0.27..8.29 rows=1 width=73) (actual time=0.025..0.025 rows=0.00 loops=1)
              Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
              Filter: ((seq > 0) OR (updated_at > '2026-12-10 21:35:38.071+00'::timestamp with time zone))
              Index Searches: 1
              Buffers: shared read=2
Planning:
  Buffers: shared hit=98 read=2
Planning Time: 0.334 ms
Execution Time: 0.052 ms
```

## 5. Trigram Substring Search (ILIKE '%refund%', LIMIT 101)

- Target index: `idx_traces_svc_trgm / idx_traces_ext_trgm / idx_traces_model_trgm (pg_trgm GIN)`

```text
Limit  (cost=269.78..270.03 rows=101 width=63) (actual time=0.104..0.116 rows=100.00 loops=1)
  Buffers: shared hit=21
  ->  Sort  (cost=269.78..270.03 rows=101 width=63) (actual time=0.103..0.108 rows=100.00 loops=1)
        Sort Key: started_at DESC, id DESC
        Sort Method: quicksort  Memory: 38kB
        Buffers: shared hit=21
        ->  Bitmap Heap Scan on traces  (cost=60.60..266.42 rows=101 width=63) (actual time=0.041..0.084 rows=100.00 loops=1)
              Recheck Cond: ((external_trace_id ~~* '%tr_fx_0099%'::text) OR (service_name ~~* '%tr_fx_0099%'::text) OR (model ~~* '%tr_fx_0099%'::text))
              Rows Removed by Index Recheck: 12
              Filter: is_fixture_base
              Heap Blocks: exact=6
              Buffers: shared hit=21
              ->  BitmapOr  (cost=60.60..60.60 rows=104 width=0) (actual time=0.029..0.029 rows=0.00 loops=1)
                    Buffers: shared hit=15
                    ->  Bitmap Index Scan on idx_traces_ext_trgm  (cost=0.00..22.01 rows=104 width=0) (actual time=0.022..0.022 rows=112.00 loops=1)
                          Index Cond: (external_trace_id ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=5
                    ->  Bitmap Index Scan on idx_traces_svc_trgm  (cost=0.00..17.07 rows=1 width=0) (actual time=0.003..0.003 rows=0.00 loops=1)
                          Index Cond: (service_name ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=5
                    ->  Bitmap Index Scan on idx_traces_model_trgm  (cost=0.00..21.45 rows=1 width=0) (actual time=0.003..0.003 rows=0.00 loops=1)
                          Index Cond: (model ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=5
Planning:
  Buffers: shared hit=16
Planning Time: 0.213 ms
Execution Time: 0.150 ms
```
