CREATE FUNCTION current_branch() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('kantu.branch_id', true), '')::uuid
$$;

CREATE TABLE purchases (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    id uuid NOT NULL,
    supplier_id uuid NOT NULL,
    PRIMARY KEY (business_id, branch_id, id),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches,
    FOREIGN KEY (business_id, supplier_id) REFERENCES contacts
);

CREATE TABLE stock_movements (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    id uuid NOT NULL,
    variant_id uuid NOT NULL,
    user_id uuid NOT NULL DEFAULT current_account() REFERENCES users,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    qty numeric NOT NULL CHECK (qty <> 0 AND scale(qty) <= 3 AND abs(qty) < 1e15),
    origin text NOT NULL,
    purchase_id uuid,
    cost bigint CHECK (cost BETWEEN 0 AND 9007199254740991),
    reason text CHECK (length(trim(reason)) BETWEEN 1 AND 500),
    CONSTRAINT movement_source CHECK (
        (origin='purchase' AND purchase_id IS NOT NULL AND qty>0 AND cost IS NOT NULL AND reason IS NULL)
        OR (origin='adjustment' AND purchase_id IS NULL AND cost IS NULL AND reason IS NOT NULL)
    ),
    PRIMARY KEY (business_id, branch_id, id),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches,
    FOREIGN KEY (business_id, variant_id) REFERENCES variants,
    FOREIGN KEY (business_id, branch_id, purchase_id) REFERENCES purchases
);
CREATE INDEX movement_history ON stock_movements (business_id, branch_id, variant_id, created_at DESC, id DESC);

CREATE TABLE stock_balances (
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    on_hand numeric NOT NULL,
    PRIMARY KEY (business_id, branch_id, variant_id),
    FOREIGN KEY (business_id, branch_id) REFERENCES branches,
    FOREIGN KEY (business_id, variant_id) REFERENCES variants
);

ALTER TABLE purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchases FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_balances FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON purchases, stock_movements TO kantu_runtime;
GRANT SELECT, INSERT, UPDATE (on_hand) ON stock_balances TO kantu_runtime;
CREATE POLICY purchases_scope ON purchases USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
);
CREATE POLICY movements_read ON stock_movements FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
);
CREATE POLICY movements_write ON stock_movements FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
    AND user_id=current_account()
);
CREATE POLICY balances_read ON stock_balances FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
);
CREATE POLICY balances_write ON stock_balances USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
    AND pg_trigger_depth() > 0
);

CREATE FUNCTION project_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO stock_balances (business_id, branch_id, variant_id, on_hand)
    VALUES (NEW.business_id, NEW.branch_id, NEW.variant_id, NEW.qty)
    ON CONFLICT (business_id, branch_id, variant_id) DO UPDATE
    SET on_hand=stock_balances.on_hand+excluded.on_hand;
    RETURN NEW;
END
$$;
CREATE TRIGGER project_stock AFTER INSERT ON stock_movements
FOR EACH ROW EXECUTE FUNCTION project_stock();
