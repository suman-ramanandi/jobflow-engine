-- Job search is ILIKE '%term%', which no btree can serve. A trigram index lets a search
-- with no matches stop early instead of reading the whole tenant.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "Job_name_idx" ON "Job" USING GIN ("name" gin_trgm_ops);
