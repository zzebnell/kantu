CREATE FUNCTION inventory_owner() RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT catalog_access(false) AND EXISTS (
        SELECT FROM memberships WHERE business_id=current_business()
        AND user_id=current_account() AND role='owner')
$$;

-- Existing installations must reconcile legacy copies before enabling strict mode.
ALTER TABLE devices ADD COLUMN copy_token uuid,
    ADD COLUMN lost_at timestamptz, ADD COLUMN lost_by uuid REFERENCES users,
    ADD COLUMN lost_reason text;
ALTER TABLE devices ADD COLUMN legacy_copy boolean NOT NULL DEFAULT true;
ALTER TABLE devices ALTER COLUMN legacy_copy SET DEFAULT false;
GRANT UPDATE(copy_token,legacy_copy,lost_at,lost_by,lost_reason) ON devices TO kantu_runtime;
CREATE CONSTRAINT TRIGGER publish_loss AFTER UPDATE ON devices
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.lost_at IS DISTINCT FROM NEW.lost_at) EXECUTE FUNCTION publish_change();
CREATE POLICY inventory_devices ON devices FOR SELECT USING (
    business_id=current_business() AND inventory_owner()
);
CREATE POLICY recover_devices ON devices FOR UPDATE USING (
    business_id=current_business() AND branch_id=current_branch() AND inventory_owner()
);

CREATE TABLE inventory_policies (
    business_id uuid NOT NULL DEFAULT current_business() REFERENCES businesses,
    variant_id uuid,
    mode text NOT NULL CHECK(mode IN ('strict','optimistic')),
    UNIQUE NULLS NOT DISTINCT (business_id,variant_id),
    FOREIGN KEY(business_id,variant_id) REFERENCES variants
);
CREATE TABLE quotas (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    id uuid NOT NULL,
    device_id uuid NOT NULL,
    user_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    qty numeric NOT NULL CHECK(qty>0),
    remaining numeric NOT NULL CHECK(remaining BETWEEN 0 AND qty),
    released_at timestamptz,
    PRIMARY KEY(business_id,id),
    FOREIGN KEY(business_id,variant_id) REFERENCES variants,
    FOREIGN KEY(business_id,branch_id,user_id,device_id) REFERENCES devices(business_id,branch_id,user_id,id)
);
CREATE UNIQUE INDEX active_quota ON quotas(business_id,branch_id,variant_id,device_id) WHERE released_at IS NULL;

CREATE TABLE shortage_alerts (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    variant_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    balance numeric NOT NULL CHECK(balance<0),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(business_id,branch_id,sale_id,variant_id),
    FOREIGN KEY(business_id,branch_id,sale_id) REFERENCES sales,
    FOREIGN KEY(business_id,variant_id) REFERENCES variants,
    FOREIGN KEY(business_id,branch_id) REFERENCES branches
);

DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['inventory_policies','quotas','shortage_alerts'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',target);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',target);
    END LOOP;
    FOREACH target IN ARRAY ARRAY['inventory_policies','quotas'] LOOP
        EXECUTE format('CREATE CONSTRAINT TRIGGER publish AFTER INSERT OR UPDATE ON %I
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publish_change()',target);
    END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE(mode) ON inventory_policies TO kantu_runtime;
GRANT SELECT,INSERT,UPDATE(remaining,released_at) ON quotas TO kantu_runtime;
GRANT SELECT,INSERT ON shortage_alerts TO kantu_runtime;
CREATE POLICY policy_read ON inventory_policies FOR SELECT USING (business_id=current_business() AND catalog_access(false));
CREATE POLICY policy_write ON inventory_policies USING (business_id=current_business() AND inventory_owner());
CREATE POLICY quota_read ON quotas FOR SELECT USING (
    business_id=current_business() AND ((branch_id=current_branch() AND catalog_access(false)) OR inventory_owner())
);
CREATE POLICY quota_manage ON quotas USING (
    business_id=current_business() AND branch_id=current_branch() AND inventory_owner()
);
CREATE POLICY quota_consume ON quotas FOR UPDATE USING (
    business_id=current_business() AND branch_id=current_branch() AND user_id=current_account() AND catalog_access(false)
);
CREATE POLICY alert_create ON shortage_alerts FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
);
CREATE POLICY alert_read ON shortage_alerts FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND inventory_owner()
);

CREATE FUNCTION inventory_mode(v uuid) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce((SELECT mode FROM inventory_policies WHERE business_id=current_business()
        AND (variant_id=v OR variant_id IS NULL) ORDER BY variant_id NULLS LAST LIMIT 1),'optimistic')
$$;
CREATE FUNCTION available_stock(v uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
    SELECT coalesce((SELECT on_hand FROM stock_balances WHERE business_id=current_business()
        AND branch_id=current_branch() AND variant_id=v),0) -
        coalesce((SELECT sum(remaining) FROM quotas WHERE business_id=current_business()
        AND branch_id=current_branch() AND variant_id=v AND released_at IS NULL),0)
$$;
