# Spanrail Cloud — PostgreSQL Query Plan Verification

Captured verbatim via `pnpm --filter web db:explain -- --write` on 2026-12-09T18:07:09.678Z.

- Server: `PostgreSQL 18.7 (1a43115) on aarch64-unknown-linux-gnu, compiled by gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, 64-bit`

## 1. Sandbox 10,000-Row Hybrid CTE Keyset Page Fetch (LIMIT 100)

- Target index: `idx_traces_fixture_keyset (started_at DESC, id DESC) WHERE is_fixture_base = true + idx_traces_sandbox_keyset`

```text
Limit  (cost=646.05..646.30 rows=100 width=76) (actual time=5.822..5.842 rows=100.00 loops=1)
  Buffers: shared hit=279
  ->  Sort  (cost=646.05..658.77 rows=5085 width=76) (actual time=5.821..5.832 rows=100.00 loops=1)
        Sort Key: t.started_at DESC, t.id DESC
        Sort Method: top-N heapsort  Memory: 38kB
        Buffers: shared hit=279
        ->  Append  (cost=0.14..451.71 rows=5085 width=76) (actual time=0.057..3.838 rows=10000.00 loops=1)
              Buffers: shared hit=279
              ->  Index Scan using idx_traces_sandbox_keyset on traces t  (cost=0.14..8.16 rows=1 width=76) (actual time=0.025..0.025 rows=0.00 loops=1)
                    Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                    Index Searches: 1
                    Buffers: shared hit=1
              ->  Hash Left Join  (cost=13.74..418.12 rows=5084 width=76) (actual time=0.031..2.981 rows=10000.00 loops=1)
                    Hash Cond: (t_1.id = o.trace_id)
                    Filter: (NOT COALESCE(o.deleted, false))
                    Buffers: shared hit=278
                    ->  Seq Scan on traces t_1  (cost=0.00..377.68 rows=10168 width=76) (actual time=0.014..0.963 rows=10000.00 loops=1)
                          Filter: is_fixture_base
                          Rows Removed by Filter: 144
                          Buffers: shared hit=276
                    ->  Hash  (cost=13.67..13.67 rows=6 width=19) (actual time=0.010..0.011 rows=0.00 loops=1)
                          Buckets: 1024  Batches: 1  Memory Usage: 8kB
                          Buffers: shared hit=2
                          ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=19) (actual time=0.009..0.010 rows=0.00 loops=1)
                                Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Buffers: shared hit=2
                                ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.002..0.002 rows=0.00 loops=1)
                                      Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                      Index Searches: 1
                                      Buffers: shared hit=2
Planning:
  Buffers: shared hit=6
Planning Time: 0.256 ms
Execution Time: 5.900 ms
```

## 2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 100)

- Target index: `idx_traces_status_svc (status, service_name, started_at DESC, id DESC)`

```text
Limit  (cost=241.08..241.22 rows=58 width=45) (actual time=2.704..2.722 rows=100.00 loops=1)
  Buffers: shared hit=95 read=2 dirtied=92
  ->  Sort  (cost=241.08..241.22 rows=58 width=45) (actual time=2.703..2.713 rows=100.00 loops=1)
        Sort Key: t.started_at DESC, t.id DESC
        Sort Method: quicksort  Memory: 32kB
        Buffers: shared hit=95 read=2 dirtied=92
        ->  Hash Left Join  (cost=23.21..239.38 rows=58 width=45) (actual time=2.565..2.685 rows=107.00 loops=1)
              Hash Cond: (t.id = o.trace_id)
              Filter: (NOT COALESCE(o.deleted, false))
              Buffers: shared hit=95 read=2 dirtied=92
              ->  Bitmap Heap Scan on traces t  (cost=9.46..225.34 rows=115 width=45) (actual time=2.528..2.625 rows=107.00 loops=1)
                    Recheck Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                    Filter: is_fixture_base
                    Heap Blocks: exact=92
                    Buffers: shared hit=93 read=2 dirtied=92
                    ->  Bitmap Index Scan on idx_traces_status_svc  (cost=0.00..9.44 rows=115 width=0) (actual time=2.499..2.500 rows=107.00 loops=1)
                          Index Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                          Index Searches: 1
                          Buffers: shared hit=1 read=2
              ->  Hash  (cost=13.67..13.67 rows=6 width=17) (actual time=0.030..0.031 rows=0.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=2
                    ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=17) (actual time=0.030..0.030 rows=0.00 loops=1)
                          Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Buffers: shared hit=2
                          ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.026..0.026 rows=0.00 loops=1)
                                Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Index Searches: 1
                                Buffers: shared hit=2
Planning:
  Buffers: shared hit=7
Planning Time: 0.219 ms
Execution Time: 2.764 ms
```

## 3. Signed-In Organization Trace Lookup (LIMIT 100)

- Target index: `idx_traces_org_keyset (org_id, started_at DESC, id DESC) WHERE org_id IS NOT NULL`

```text
Limit  (cost=8.15..8.16 rows=1 width=61) (actual time=0.012..0.012 rows=0.00 loops=1)
  Buffers: shared hit=2
  ->  Sort  (cost=8.15..8.16 rows=1 width=61) (actual time=0.011..0.011 rows=0.00 loops=1)
        Sort Key: started_at DESC, id DESC
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=2
        ->  Index Scan using idx_traces_org_keyset on traces  (cost=0.12..8.14 rows=1 width=61) (actual time=0.006..0.006 rows=0.00 loops=1)
              Index Cond: (org_id = 'org_explain_probe'::text)
              Index Searches: 1
              Buffers: shared hit=2
Planning:
  Buffers: shared hit=2
Planning Time: 0.116 ms
Execution Time: 0.044 ms
```

## 4. SSE HITL Cursor Poll (seq > 0, LIMIT 50)

- Target index: `idx_hitl_sandbox_state_seq (sandbox_id, state, seq DESC) WHERE sandbox_id IS NOT NULL`

```text
Limit  (cost=8.30..8.31 rows=1 width=73) (actual time=0.009..0.009 rows=0.00 loops=1)
  Buffers: shared hit=2
  ->  Sort  (cost=8.30..8.31 rows=1 width=73) (actual time=0.008..0.009 rows=0.00 loops=1)
        Sort Key: seq DESC
        Sort Method: quicksort  Memory: 25kB
        Buffers: shared hit=2
        ->  Index Scan using idx_hitl_sandbox_state_seq on hitl_checkpoints  (cost=0.27..8.29 rows=1 width=73) (actual time=0.005..0.005 rows=0.00 loops=1)
              Index Cond: ((sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid) AND (state = 'PENDING_APPROVAL'::text) AND (seq > 0))
              Index Searches: 1
              Buffers: shared hit=2
Planning:
  Buffers: shared hit=6
Planning Time: 0.128 ms
Execution Time: 0.033 ms
```
