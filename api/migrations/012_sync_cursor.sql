-- No row until the first published event. Publishers advance this counter
-- in the event transaction, serializing commits within each business.
CREATE TABLE sync_cursors (
    business_id uuid PRIMARY KEY DEFAULT current_business() REFERENCES businesses,
    cursor bigint NOT NULL CHECK (cursor BETWEEN 0 AND 9007199254740991)
);
ALTER TABLE sync_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_cursors FORCE ROW LEVEL SECURITY;
CREATE POLICY cursor_scope ON sync_cursors USING (
    business_id=current_business() AND catalog_access(false)
);
GRANT SELECT ON sync_cursors TO kantu_runtime;
