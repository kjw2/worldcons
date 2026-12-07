-- Bound generation lookups by indexed identity, including older Worker versions.
-- @d1-verify {"type":"index","name":"e2e_search_repair_generation_idx","sqlIncludes":["generation_id"]}
CREATE INDEX IF NOT EXISTS e2e_search_repair_generation_idx
  ON e2e_search_repair_outbox_v1(generation_id);
-- @d1-verify {"type":"index","name":"e2e_generation_heads_generation_idx","sqlIncludes":["generation_id"]}
CREATE INDEX IF NOT EXISTS e2e_generation_heads_generation_idx
  ON e2e_generation_heads_v1(generation_id);
