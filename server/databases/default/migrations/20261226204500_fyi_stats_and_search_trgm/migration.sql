-- Maintain an exact O(1) count of listed projects so gallery reads avoid a full-table COUNT(*).
CREATE TABLE fyi_stats (
  key   text PRIMARY KEY,
  value integer NOT NULL
);

CREATE OR REPLACE FUNCTION fyi_projects_sync_listed_count() RETURNS trigger AS $$
DECLARE
  delta integer := 0;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'listed' THEN
      delta := 1;
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status = 'listed' THEN
      delta := -1;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'listed' AND NEW.status = 'listed' THEN
      delta := 1;
    ELSIF OLD.status = 'listed' AND NEW.status IS DISTINCT FROM 'listed' THEN
      delta := -1;
    END IF;
  ELSIF TG_OP = 'TRUNCATE' THEN
    INSERT INTO fyi_stats (key, value) VALUES ('listed_count', 0)
    ON CONFLICT (key) DO UPDATE SET value = 0;
    RETURN NULL;
  END IF;

  IF delta <> 0 THEN
    INSERT INTO fyi_stats (key, value)
    VALUES ('listed_count', GREATEST(0, delta))
    ON CONFLICT (key) DO UPDATE SET value = GREATEST(0, fyi_stats.value + delta);
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Keep writers out between the count snapshot and trigger installation.
DO $$
BEGIN
  LOCK TABLE fyi_projects IN SHARE ROW EXCLUSIVE MODE;

  INSERT INTO fyi_stats (key, value)
  VALUES ('listed_count', (SELECT count(*)::int FROM fyi_projects WHERE status = 'listed'));

  CREATE TRIGGER fyi_projects_listed_count_row_trg
    AFTER INSERT OR UPDATE OF status OR DELETE ON fyi_projects
    FOR EACH ROW
    EXECUTE FUNCTION fyi_projects_sync_listed_count();

  CREATE TRIGGER fyi_projects_listed_count_truncate_trg
    AFTER TRUNCATE ON fyi_projects
    FOR EACH STATEMENT
    EXECUTE FUNCTION fyi_projects_sync_listed_count();
END $$;

-- Accelerate substring search on listed projects when the database provides pg_trgm.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS fyi_projects_listed_search_trgm_idx
    ON fyi_projects USING gin (lower(domain) gin_trgm_ops, lower(title) gin_trgm_ops)
    WHERE status = 'listed';
EXCEPTION WHEN OTHERS THEN
  -- PGlite and restricted Postgres roles without pg_trgm still migrate cleanly.
  NULL;
END $$;
