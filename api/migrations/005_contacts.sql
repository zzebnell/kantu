CREATE TABLE contacts (
    business_id uuid NOT NULL REFERENCES businesses(id),
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('customer', 'supplier')),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    phone text CHECK (length(phone) BETWEEN 1 AND 40),
    archived boolean NOT NULL DEFAULT false,
    PRIMARY KEY (business_id, id)
);
CREATE INDEX active_contacts ON contacts (business_id, kind, name, id) WHERE NOT archived;

GRANT SELECT, INSERT, UPDATE (name, phone, archived) ON contacts TO kantu_runtime;
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_read ON contacts FOR SELECT
    USING (business_id=current_business() AND catalog_access(kind='supplier'));
CREATE POLICY contacts_create ON contacts FOR INSERT
    WITH CHECK (business_id=current_business() AND catalog_access(kind='supplier'));
CREATE POLICY contacts_edit ON contacts FOR UPDATE
    USING (business_id=current_business() AND catalog_access(true));
