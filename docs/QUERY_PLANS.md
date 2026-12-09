# Spanrail Cloud — PostgreSQL Query Plan Verification

Captured verbatim via `pnpm --filter web db:explain -- --write` on 2026-12-09T10:27:51.253Z.

- Server: `PostgreSQL 18.7 (1a43115) on aarch64-unknown-linux-gnu, compiled by gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, 64-bit`

## 1. Sandbox 10,000-Row Hybrid CTE Keyset Page Fetch (LIMIT 100)

- Target index: `idx_traces_fixture_keyset (started_at DESC, id DESC) WHERE is_fixture_base = true + idx_traces_sandbox_keyset`

```text
Limit  (cost=635.30..635.55 rows=100 width=76) (actual time=31.150..31.166 rows=100.00 loops=1)
  Buffers: shared hit=6 read=273 dirtied=1
  ->  Sort  (cost=635.30..647.81 rows=5001 width=76) (actual time=31.148..31.156 rows=100.00 loops=1)
        Sort Key: t.started_at DESC, t.id DESC
        Sort Method: top-N heapsort  Memory: 38kB
        Buffers: shared hit=6 read=273 dirtied=1
        ->  Append  (cost=0.14..444.17 rows=5001 width=76) (actual time=2.642..29.397 rows=10000.00 loops=1)
              Buffers: shared read=273 dirtied=1
              ->  Index Scan using idx_traces_sandbox_keyset on traces t  (cost=0.14..8.16 rows=1 width=76) (actual time=0.587..0.588 rows=0.00 loops=1)
                    Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                    Index Searches: 1
                    Buffers: shared read=1
              ->  Hash Left Join  (cost=13.74..411.00 rows=5000 width=76) (actual time=2.054..28.028 rows=10000.00 loops=1)
                    Hash Cond: (t_1.id = o.trace_id)
                    Filter: (NOT COALESCE(o.deleted, false))
                    Buffers: shared read=272 dirtied=1
                    ->  Seq Scan on traces t_1  (cost=0.00..371.00 rows=10000 width=76) (actual time=1.062..25.115 rows=10000.00 loops=1)
                          Filter: is_fixture_base
                          Rows Removed by Filter: 13
                          Buffers: shared read=271 dirtied=1
                    ->  Hash  (cost=13.67..13.67 rows=6 width=19) (actual time=0.976..0.977 rows=0.00 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 8kB
                          Buffers: shared read=1
                          ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=19) (actual time=0.975..0.976 rows=0.00 loops=1)
                                Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Buffers: shared read=1
                                ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.965..0.965 rows=0.00 loops=1)
                                      Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                      Index Searches: 1
                                      Buffers: shared read=1
Planning:
  Buffers: shared hit=366 read=18 dirtied=1
Planning Time: 11.161 ms
Execution Time: 31.246 ms
```

## 2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 100)

- Target index: `idx_traces_status_svc (status, service_name, started_at DESC, id DESC)`

```text
Limit  (cost=236.72..236.86 rows=56 width=45) (actual time=2.673..2.704 rows=100.00 loops=1)
  Buffers: shared hit=93 read=3 dirtied=92
  ->  Sort  (cost=236.72..236.86 rows=56 width=45) (actual time=2.672..2.695 rows=100.00 loops=1)
        Sort Key: t.started_at DESC, t.id DESC
        Sort Method: quicksort  Memory: 32kB
        Buffers: shared hit=93 read=3 dirtied=92
        ->  Hash Left Join  (cost=23.19..235.09 rows=56 width=45) (actual time=2.544..2.655 rows=107.00 loops=1)
              Hash Cond: (t.id = o.trace_id)
              Filter: (NOT COALESCE(o.deleted, false))
              Buffers: shared hit=93 read=3 dirtied=92
              ->  Bitmap Heap Scan on traces t  (cost=9.44..221.05 rows=113 width=45) (actual time=2.530..2.618 rows=107.00 loops=1)
                    Recheck Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                    Filter: is_fixture_base
                    Heap Blocks: exact=92
                    Buffers: shared hit=92 read=3 dirtied=92
                    ->  Bitmap Index Scan on idx_traces_status_svc  (cost=0.00..9.42 rows=113 width=0) (actual time=2.498..2.498 rows=107.00 loops=1)
                          Index Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                          Index Searches: 1
                          Buffers: shared read=3
              ->  Hash  (cost=13.67..13.67 rows=6 width=17) (actual time=0.009..0.009 rows=0.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=1
                    ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=17) (actual time=0.008..0.008 rows=0.00 loops=1)
                          Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Buffers: shared hit=1
                          ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.005..0.005 rows=0.00 loops=1)
                                Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Index Searches: 1
                                Buffers: shared hit=1
Planning:
  Buffers: shared hit=5
Planning Time: 0.183 ms
Execution Time: 2.744 ms
```

## 3. Signed-In Organization Trace Lookup (LIMIT 100)

- Target index: `idx_traces_org_keyset (org_id, started_at DESC, id DESC) WHERE org_id IS NOT NULL`

```text
Limit  (cost=8.15..8.16 rows=1 width=61) (actual time=0.007..0.008 rows=0.00 loops=1)
  Buffers: shared hit=2
  ->  Sort  (cost=8.15..8.16 rows=1 width=61) (actual time=0.007..0.007 rows=0.00 loops=1)
        Sort Key: started_at DESC, id DESC
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=2
        ->  Index Scan using idx_traces_org_keyset on traces  (cost=0.12..8.14 rows=1 width=61) (actual time=0.003..0.003 rows=0.00 loops=1)
              Index Cond: (org_id = 'org_explain_probe'::text)
              Index Searches: 1
              Buffers: shared hit=2
Planning:
  Buffers: shared hit=5
Planning Time: 0.128 ms
Execution Time: 0.028 ms
```

## 4. SSE HITL Cursor Poll (seq > 0, LIMIT 50)

- Target index: `idx_hitl_sandbox_state_seq (sandbox_id, state, seq DESC) WHERE sandbox_id IS NOT NULL`

```text
Limit  (cost=8.17..8.18 rows=1 width=128) (actual time=0.735..0.736 rows=0.00 loops=1)
  Buffers: shared hit=3 read=1
  ->  Sort  (cost=8.17..8.18 rows=1 width=128) (actual time=0.734..0.735 rows=0.00 loops=1)
        Sort Key: seq DESC
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=3 read=1
        ->  Index Scan using idx_hitl_sandbox_state_seq on hitl_checkpoints  (cost=0.14..8.16 rows=1 width=128) (actual time=0.720..0.720 rows=0.00 loops=1)
              Index Cond: ((sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid) AND (state = 'PENDING_APPROVAL'::text) AND (seq > 0))
              Index Searches: 1
              Buffers: shared read=1
Planning:
  Buffers: shared hit=165 read=6
Planning Time: 3.718 ms
Execution Time: 0.768 ms
```
