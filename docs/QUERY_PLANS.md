# Spanrail Cloud — PostgreSQL Query Plan Verification

Captured verbatim via `pnpm --filter web db:explain -- --write` on 2026-12-11T10:12:08.291Z.

- Server: `PostgreSQL 18.7 (1a43115) on aarch64-unknown-linux-gnu, compiled by gcc (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0, 64-bit`

## 1. Sandbox 10,000-Row Pushed-Down Hybrid CTE Keyset Fetch (LIMIT 101, Zero Seq Scan)

- Target index: `idx_traces_fixture_keyset + idx_traces_sandbox_keyset + pk_sandbox_trace_overrides`

```text
Sort  (cost=48.97..49.22 rows=101 width=63) (actual time=2.951..2.960 rows=101.00 loops=1)
  Sort Key: "*SELECT* 1".started_at DESC NULLS LAST, "*SELECT* 1".id DESC NULLS LAST
  Sort Method: quicksort  Memory: 33kB
  Buffers: shared hit=4 read=7
  ->  Hash Left Join  (cost=18.50..45.60 rows=101 width=63) (actual time=2.795..2.926 rows=101.00 loops=1)
        Hash Cond: ("*SELECT* 1".id = o.trace_id)
        Join Filter: "*SELECT* 1".is_fixture_base
        Buffers: shared hit=4 read=7
        ->  Limit  (cost=4.76..30.59 rows=101 width=96) (actual time=2.780..2.895 rows=101.00 loops=1)
              Buffers: shared hit=2 read=7
              ->  Result  (cost=4.76..30.84 rows=102 width=96) (actual time=2.779..2.887 rows=101.00 loops=1)
                    Buffers: shared hit=2 read=7
                    ->  Merge Append  (cost=4.76..29.82 rows=102 width=64) (actual time=2.778..2.875 rows=101.00 loops=1)
                          Sort Key: "*SELECT* 1".started_at DESC NULLS LAST, "*SELECT* 1".id DESC NULLS LAST
                          Buffers: shared hit=2 read=7
                          ->  Subquery Scan on "*SELECT* 1"  (cost=0.27..8.29 rows=1 width=64) (actual time=1.399..1.399 rows=0.00 loops=1)
                                Buffers: shared read=2
                                ->  Limit  (cost=0.27..8.28 rows=1 width=96) (actual time=1.398..1.399 rows=0.00 loops=1)
                                      Buffers: shared read=2
                                      ->  Index Scan using idx_traces_sandbox_keyset on traces t_1  (cost=0.27..8.28 rows=1 width=96) (actual time=1.398..1.398 rows=0.00 loops=1)
                                            Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                            Index Searches: 1
                                            Buffers: shared read=2
                          ->  Subquery Scan on "*SELECT* 2"  (cost=4.48..20.50 rows=101 width=64) (actual time=1.377..1.466 rows=101.00 loops=1)
                                Buffers: shared hit=2 read=5
                                ->  Limit  (cost=4.48..19.49 rows=101 width=96) (actual time=1.376..1.455 rows=101.00 loops=1)
                                      Buffers: shared hit=2 read=5
                                      ->  Nested Loop Anti Join  (cost=4.48..1489.82 rows=9997 width=96) (actual time=1.374..1.446 rows=101.00 loops=1)
                                            Join Filter: (o_1.trace_id = t_2.id)
                                            Buffers: shared hit=2 read=5
                                            ->  Index Scan using idx_traces_fixture_keyset on traces t_2  (cost=0.29..1026.15 rows=10000 width=64) (actual time=1.341..1.385 rows=101.00 loops=1)
                                                  Index Searches: 1
                                                  Buffers: shared read=5
                                            ->  Materialize  (cost=4.20..13.68 rows=3 width=16) (actual time=0.000..0.000 rows=0.00 loops=101)
                                                  Storage: Memory  Maximum Storage: 17kB
                                                  Buffers: shared hit=2
                                                  ->  Bitmap Heap Scan on sandbox_trace_overrides o_1  (cost=4.20..13.67 rows=3 width=16) (actual time=0.017..0.017 rows=0.00 loops=1)
                                                        Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                        Filter: deleted
                                                        Buffers: shared hit=2
                                                        ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.005..0.005 rows=0.00 loops=1)
                                                              Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                                              Index Searches: 1
                                                              Buffers: shared hit=2
        ->  Hash  (cost=13.67..13.67 rows=6 width=18) (actual time=0.006..0.007 rows=0.00 loops=1)
              Buckets: 1024  Batches: 1  Memory Usage: 8kB
              Buffers: shared hit=2
              ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=6 width=18) (actual time=0.006..0.006 rows=0.00 loops=1)
                    Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                    Buffers: shared hit=2
                    ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.001..0.001 rows=0.00 loops=1)
                          Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Index Searches: 1
                          Buffers: shared hit=2
Planning:
  Buffers: shared hit=254 read=15
Planning Time: 11.147 ms
Execution Time: 3.018 ms
```

## 2. Sandbox Faceted Filter (status = 'blocked' AND service_name = 'refund-agent', LIMIT 101)

- Target index: `idx_traces_status_svc (status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)`

```text
Limit  (cost=244.14..244.39 rows=101 width=45) (actual time=2.796..2.810 rows=101.00 loops=1)
  Buffers: shared hit=86 read=11
  ->  Sort  (cost=244.14..244.42 rows=113 width=45) (actual time=2.794..2.800 rows=101.00 loops=1)
        Sort Key: t.started_at DESC NULLS LAST, t.id DESC NULLS LAST
        Sort Method: quicksort  Memory: 32kB
        Buffers: shared hit=86 read=11
        ->  Hash Anti Join  (cost=23.16..240.29 rows=113 width=45) (actual time=2.613..2.776 rows=107.00 loops=1)
              Hash Cond: (t.id = o.trace_id)
              Buffers: shared hit=86 read=11
              ->  Bitmap Heap Scan on traces t  (cost=9.45..225.16 rows=113 width=45) (actual time=2.598..2.741 rows=107.00 loops=1)
                    Recheck Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                    Filter: is_fixture_base
                    Heap Blocks: exact=92
                    Buffers: shared hit=84 read=11
                    ->  Bitmap Index Scan on idx_traces_status_svc  (cost=0.00..9.43 rows=114 width=0) (actual time=2.574..2.574 rows=107.00 loops=1)
                          Index Cond: ((status = 'blocked'::text) AND (service_name = 'refund-agent'::text))
                          Index Searches: 1
                          Buffers: shared read=3
              ->  Hash  (cost=13.67..13.67 rows=3 width=16) (actual time=0.009..0.010 rows=0.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 8kB
                    Buffers: shared hit=2
                    ->  Bitmap Heap Scan on sandbox_trace_overrides o  (cost=4.20..13.67 rows=3 width=16) (actual time=0.008..0.009 rows=0.00 loops=1)
                          Recheck Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                          Filter: deleted
                          Buffers: shared hit=2
                          ->  Bitmap Index Scan on pk_sandbox_trace_overrides  (cost=0.00..4.20 rows=6 width=0) (actual time=0.005..0.005 rows=0.00 loops=1)
                                Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
                                Index Searches: 1
                                Buffers: shared hit=2
Planning:
  Buffers: shared hit=12 read=2 dirtied=1
Planning Time: 3.071 ms
Execution Time: 2.862 ms
```

## 3. Signed-In Organization Faceted Trace Lookup (LIMIT 101)

- Target index: `idx_traces_org_status_svc (org_id, status, service_name, started_at DESC NULLS LAST, id DESC NULLS LAST)`

```text
Limit  (cost=0.12..8.15 rows=1 width=61) (actual time=0.004..0.004 rows=0.00 loops=1)
  Buffers: shared hit=2
  ->  Index Scan using idx_traces_org_status_svc on traces  (cost=0.12..8.15 rows=1 width=61) (actual time=0.003..0.003 rows=0.00 loops=1)
        Index Cond: ((org_id = 'org_explain_probe'::text) AND (status = 'ok'::text) AND (service_name = 'refund-agent'::text))
        Index Searches: 1
        Buffers: shared hit=2
Planning:
  Buffers: shared hit=9
Planning Time: 0.171 ms
Execution Time: 0.023 ms
```

## 4. Actual SSE HITL Delta Poll (getHitlCheckpointsDelta: seq > $1 OR updated_at > $2)

- Target index: `idx_hitl_sandbox_updated_seq (sandbox_id, updated_at DESC NULLS LAST, seq DESC NULLS LAST)`

```text
Limit  (cost=0.27..7.78 rows=1 width=73) (actual time=1.138..1.139 rows=0.00 loops=1)
  Buffers: shared read=2
  ->  Index Scan using idx_hitl_sandbox_updated_seq on hitl_checkpoints  (cost=0.27..7.78 rows=1 width=73) (actual time=1.136..1.137 rows=0.00 loops=1)
        Index Cond: (sandbox_id = '00000000-0000-4000-8000-000000000001'::uuid)
        Filter: ((seq > 0) OR (updated_at > '2026-12-11 10:11:06.612+00'::timestamp with time zone))
        Index Searches: 1
        Buffers: shared read=2
Planning:
  Buffers: shared hit=51 read=11
Planning Time: 8.002 ms
Execution Time: 1.168 ms
```

## 5. Trigram Substring Search (ILIKE '%tr_fx_0099%', LIMIT 101)

- Target index: `idx_traces_svc_trgm / idx_traces_ext_trgm / idx_traces_model_trgm (pg_trgm GIN)`

```text
Limit  (cost=283.73..283.99 rows=101 width=63) (actual time=6.607..6.621 rows=100.00 loops=1)
  Buffers: shared hit=14 read=11
  ->  Sort  (cost=283.73..283.99 rows=101 width=63) (actual time=6.606..6.612 rows=100.00 loops=1)
        Sort Key: started_at DESC NULLS LAST, id DESC NULLS LAST
        Sort Method: quicksort  Memory: 38kB
        Buffers: shared hit=14 read=11
        ->  Bitmap Heap Scan on traces  (cost=77.59..280.37 rows=101 width=63) (actual time=6.543..6.586 rows=100.00 loops=1)
              Recheck Cond: ((external_trace_id ~~* '%tr_fx_0099%'::text) OR (service_name ~~* '%tr_fx_0099%'::text) OR (model ~~* '%tr_fx_0099%'::text))
              Rows Removed by Index Recheck: 12
              Filter: is_fixture_base
              Heap Blocks: exact=6
              Buffers: shared hit=14 read=11
              ->  BitmapOr  (cost=77.59..77.59 rows=101 width=0) (actual time=6.518..6.519 rows=0.00 loops=1)
                    Buffers: shared hit=8 read=11
                    ->  Bitmap Index Scan on idx_traces_ext_trgm  (cost=0.00..30.50 rows=101 width=0) (actual time=2.917..2.917 rows=112.00 loops=1)
                          Index Cond: (external_trace_id ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=2 read=5
                    ->  Bitmap Index Scan on idx_traces_svc_trgm  (cost=0.00..21.32 rows=1 width=0) (actual time=1.853..1.853 rows=0.00 loops=1)
                          Index Cond: (service_name ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=3 read=3
                    ->  Bitmap Index Scan on idx_traces_model_trgm  (cost=0.00..25.70 rows=1 width=0) (actual time=1.745..1.745 rows=0.00 loops=1)
                          Index Cond: (model ~~* '%tr_fx_0099%'::text)
                          Index Searches: 1
                          Buffers: shared hit=3 read=3
Planning:
  Buffers: shared hit=14 read=2
Planning Time: 1.783 ms
Execution Time: 8.096 ms
```
