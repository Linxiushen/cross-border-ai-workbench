-- Add agentic-pipeline audit fields to OpportunityNiche
--
-- The new 7-stage opportunity-finder pipeline (Stage 4 six-axis scoring,
-- Stage 6 forecast + confidence, Stage 7 reflexion) writes richer per-niche
-- audit data that the original 4-axis flat columns can't represent.
--
--   score_breakdown : JSONB — per-axis rationales, raw six-axis scores,
--                     forecast.{sevenDayUnits, thirtyDayRevenueCents,
--                     ninetyDayRevenueCents}, reflection caveats.
--   confidence      : 0..1 — sample-size + variance-driven confidence.
--   reasoning       : long-form Reflexion critique (>=80 chars typical).
--
-- All three are nullable so legacy rows (and the heuristic fallback path)
-- continue to validate without backfill.

-- Older databases already have the niche table; fresh installs create it in
-- the later schema catch-up migration. Apply these fields only when it exists.
DO $$
BEGIN
  IF to_regclass('public.opportunity_niches') IS NOT NULL THEN
    ALTER TABLE "opportunity_niches"
      ADD COLUMN IF NOT EXISTS "score_breakdown" JSONB,
      ADD COLUMN IF NOT EXISTS "confidence" DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS "reasoning" TEXT;
  END IF;
END $$;
