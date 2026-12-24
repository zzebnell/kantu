CREATE TABLE devices (
    id uuid PRIMARY KEY,
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account() REFERENCES users,
    registered_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (business_id,branch_id) REFERENCES branches,
    UNIQUE (business_id,branch_id,user_id,id)
);

CREATE TABLE shifts (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    device_id uuid NOT NULL,
    id uuid NOT NULL,
    opening bigint NOT NULL CHECK (opening BETWEEN 0 AND 9007199254740991),
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    closed_at timestamptz,
    counted bigint CHECK (counted BETWEEN 0 AND 9007199254740991),
    expected bigint,
    difference bigint GENERATED ALWAYS AS (counted-expected) STORED,
    reason text,
    PRIMARY KEY (business_id,id),
    UNIQUE (business_id,branch_id,user_id,id),
    FOREIGN KEY (business_id,branch_id,user_id,device_id) REFERENCES devices(business_id,branch_id,user_id,id),
    CHECK ((closed_at IS NULL AND counted IS NULL AND expected IS NULL AND reason IS NULL)
        OR (closed_at IS NOT NULL AND counted IS NOT NULL AND expected IS NOT NULL
            AND (counted=expected OR coalesce(trim(reason),'')<>'')))
);
CREATE UNIQUE INDEX active_shift ON shifts (device_id) WHERE closed_at IS NULL;

CREATE TABLE cash_entries (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    shift_id uuid NOT NULL,
    id uuid NOT NULL,
    amount bigint NOT NULL CHECK (amount<>0 AND amount BETWEEN -9007199254740991 AND 9007199254740991),
    origin text NOT NULL,
    reason text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (business_id,id),
    FOREIGN KEY (business_id,branch_id,user_id,shift_id) REFERENCES shifts(business_id,branch_id,user_id,id),
    CHECK (origin='expense' AND amount<0 AND coalesce(trim(reason),'')<>'')
);
CREATE INDEX cash_per_shift ON cash_entries (business_id,shift_id);

CREATE TABLE operation_receipts (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    shift_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (business_id,operation_id),
    FOREIGN KEY (business_id,branch_id,user_id,shift_id) REFERENCES shifts(business_id,branch_id,user_id,id)
);

GRANT SELECT, INSERT ON devices, shifts, cash_entries, operation_receipts TO kantu_runtime;
GRANT UPDATE (closed_at,counted,expected,reason) ON shifts TO kantu_runtime;

DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['devices','shifts','cash_entries','operation_receipts'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',target);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',target);
        EXECUTE format('CREATE POLICY register_scope ON %I USING (
            business_id=current_business() AND branch_id=current_branch()
            AND user_id=current_account() AND catalog_access(false))',target);
    END LOOP;
END $$;
CREATE POLICY expense_permission ON cash_entries AS RESTRICTIVE FOR INSERT
    WITH CHECK (origin<>'expense' OR catalog_access(true));

CREATE FUNCTION expected_cash(shift uuid, opening bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT (opening + coalesce(sum(amount),0))::bigint FROM cash_entries
    WHERE business_id=current_business() AND shift_id=shift
$$;
