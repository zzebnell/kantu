-- The migration account owns the schema. API queries run as a restricted role.
DO $$
BEGIN
    PERFORM pg_advisory_xact_lock(87321503);
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kantu_runtime') THEN
        CREATE ROLE kantu_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO kantu_runtime', current_schema());
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, account_tokens, auth_attempts TO kantu_runtime;

CREATE TABLE businesses (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120)
);
CREATE TABLE branches (
    business_id uuid NOT NULL REFERENCES businesses(id),
    id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    PRIMARY KEY (business_id, id)
);
CREATE TABLE memberships (
    business_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id),
    branch_id uuid NOT NULL,
    role text NOT NULL CHECK (role IN ('owner', 'admin', 'cashier')),
    PRIMARY KEY (business_id, user_id),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches(business_id, id)
);
CREATE INDEX memberships_user ON memberships(user_id);
GRANT SELECT, INSERT ON businesses, branches, memberships TO kantu_runtime;
GRANT UPDATE (id) ON branches TO kantu_runtime;
GRANT UPDATE (user_id) ON memberships TO kantu_runtime;

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
ALTER TABLE branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE branches FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

CREATE FUNCTION current_business() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('kantu.business_id', true), '')::uuid
$$;
CREATE FUNCTION current_account() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('kantu.user_id', true), '')::uuid
$$;

-- Before selection only the account's own memberships and business names are visible.
CREATE POLICY own_memberships ON memberships FOR SELECT USING (
    user_id = current_account() AND (current_business() IS NULL OR business_id = current_business())
);
CREATE POLICY add_owner ON memberships FOR INSERT WITH CHECK (
    business_id = current_business() AND user_id = current_account() AND role = 'owner'
);
CREATE POLICY list_businesses ON businesses FOR SELECT USING (
    EXISTS (SELECT FROM memberships m WHERE m.business_id = businesses.id)
);
CREATE POLICY create_business ON businesses FOR INSERT WITH CHECK (
    id = current_business() AND current_account() IS NOT NULL
);
CREATE POLICY tenant_branches ON branches FOR SELECT USING (
    business_id = current_business() AND EXISTS (SELECT FROM memberships m WHERE m.business_id = branches.business_id)
);
CREATE POLICY insert_branch ON branches FOR INSERT WITH CHECK (business_id = current_business() AND current_account() IS NOT NULL);
CREATE POLICY lock_branch ON branches FOR UPDATE USING (business_id = current_business()) WITH CHECK (false);

-- SELECT FOR SHARE also checks UPDATE policies. Allow locks but reject writes.
CREATE POLICY lock_membership ON memberships FOR UPDATE USING (
    user_id = current_account() AND business_id = current_business()
) WITH CHECK (false);
