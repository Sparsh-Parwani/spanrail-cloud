ALTER TABLE "hitl_checkpoints" ADD COLUMN "change_seq" bigserial NOT NULL;--> statement-breakpoint
ALTER TABLE "spans" ADD COLUMN "source_span_id" uuid;--> statement-breakpoint
ALTER TABLE "spans" ADD COLUMN "source_parent_span_id" uuid;--> statement-breakpoint
CREATE INDEX "idx_hitl_org_change" ON "hitl_checkpoints" USING btree ("org_id","change_seq");--> statement-breakpoint
CREATE INDEX "idx_hitl_sandbox_change" ON "hitl_checkpoints" USING btree ("sandbox_id","change_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_spans_trace_source" ON "spans" USING btree ("trace_id","source_span_id");--> statement-breakpoint
ALTER TABLE "hitl_checkpoints" ADD CONSTRAINT "hitl_checkpoints_change_seq_unique" UNIQUE("change_seq");
--> statement-breakpoint
-- Serialize checkpoint changes per tenant before assigning the resume sequence.
-- A later committed change cannot hide an earlier uncommitted tenant change.
CREATE FUNCTION spanrail_checkpoint_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(COALESCE(NEW.org_id, NEW.sandbox_id::text), 0));
  NEW.change_seq := nextval(pg_get_serial_sequence('hitl_checkpoints', 'change_seq'));
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER checkpoint_change BEFORE INSERT OR UPDATE ON hitl_checkpoints
FOR EACH ROW EXECUTE FUNCTION spanrail_checkpoint_change();
