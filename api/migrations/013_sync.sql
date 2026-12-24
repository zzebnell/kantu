GRANT INSERT, UPDATE (cursor) ON sync_cursors TO kantu_runtime;

CREATE TABLE sync_events (
    business_id uuid NOT NULL DEFAULT current_business() REFERENCES businesses,
    cursor bigint NOT NULL,
    branch_id uuid,
    kind text NOT NULL,
    operation_id uuid,
    PRIMARY KEY (business_id,cursor),
    FOREIGN KEY (business_id,branch_id) REFERENCES branches
);
ALTER TABLE sync_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_events FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT ON sync_events TO kantu_runtime;
CREATE POLICY read_events ON sync_events FOR SELECT USING (
    business_id=current_business() AND catalog_access(false)
    AND (branch_id IS NULL OR branch_id=current_branch())
);
-- A transfer publishes both authorized legs in one transaction.
CREATE POLICY publish_events ON sync_events FOR INSERT WITH CHECK (
    business_id=current_business() AND catalog_access(false)
    AND (branch_id IS NULL OR EXISTS (
        SELECT FROM branches b WHERE b.business_id=current_business() AND b.id=sync_events.branch_id
    ))
);

-- Take the business counter lock only after acquiring all domain locks.
-- A rollback removes both the events and the cursor advance.
CREATE FUNCTION publish_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    n bigint;
    branch uuid;
    operation uuid;
    event_kind text := TG_TABLE_NAME;
BEGIN
    IF TG_TABLE_NAME IN ('stock_balances','operation_receipts','shifts','cash_entries') THEN
        branch := NEW.branch_id;
    END IF;
    -- Accepting an invitation (or changing one's own role) may leave
    -- the writer without a selected branch. Use their new assignment.
    IF TG_TABLE_NAME='memberships' THEN
        IF NEW.user_id=current_account() THEN
            PERFORM set_config('kantu.branch_id',NEW.branch_id::text,true);
        END IF;
    END IF;
    IF TG_TABLE_NAME='operation_receipts' THEN
        operation := NEW.operation_id;
        event_kind := NEW.kind;
    END IF;
    INSERT INTO sync_cursors (business_id,cursor) VALUES (NEW.business_id,1)
        ON CONFLICT (business_id) DO UPDATE SET cursor=sync_cursors.cursor+1 RETURNING cursor INTO n;
    INSERT INTO sync_events (business_id,cursor,branch_id,kind,operation_id)
        VALUES (NEW.business_id,n,branch,event_kind,operation);
    RETURN NULL;
END $$;
DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['products','variants','contacts','stock_balances','shifts','operation_receipts','cash_entries','memberships'] LOOP
        EXECUTE format('CREATE CONSTRAINT TRIGGER publish AFTER INSERT OR UPDATE ON %I
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publish_change()',target);
    END LOOP;
END $$;

-- A revoked account can deposit a command only for its own previously
-- registered device. The composite FK enforces this without granting reads.
CREATE TABLE sync_reviews (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    device_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    command jsonb NOT NULL,
    reason text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id,branch_id,user_id,device_id,operation_id),
    FOREIGN KEY (business_id,branch_id,user_id,device_id) REFERENCES devices(business_id,branch_id,user_id,id)
);
ALTER TABLE sync_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_reviews FORCE ROW LEVEL SECURITY;
GRANT SELECT,INSERT ON sync_reviews TO kantu_runtime;
CREATE POLICY submit_review ON sync_reviews FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND user_id=current_account()
);
CREATE POLICY owner_reviews ON sync_reviews FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
    AND EXISTS (SELECT FROM memberships WHERE business_id=current_business() AND user_id=current_account() AND role='owner')
);
-- Check replay only while the account still has branch access.
CREATE POLICY own_review ON sync_reviews FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND user_id=current_account() AND catalog_access(false)
);

-- A revoked submitter can only test an exact replay of their own command.
-- No branch data or other commands are made visible.
CREATE POLICY match_review ON sync_reviews FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND user_id=current_account()
    AND command=nullif(current_setting('kantu.review_match',true),'')::jsonb
);
