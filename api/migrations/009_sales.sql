CREATE TABLE branch_qr (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    photo_id uuid NOT NULL,
    PRIMARY KEY (business_id,branch_id),
    FOREIGN KEY (business_id,branch_id) REFERENCES branches,
    FOREIGN KEY (business_id,photo_id) REFERENCES media
);
ALTER TABLE branch_qr ENABLE ROW LEVEL SECURITY;
ALTER TABLE branch_qr FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE (photo_id) ON branch_qr TO kantu_runtime;
CREATE POLICY qr_read ON branch_qr FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
);
CREATE POLICY qr_write ON branch_qr USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
);

-- FOR SHARE locks prices, availability and customer status even for a cashier.
CREATE POLICY lock_product ON products FOR UPDATE USING (
    business_id=current_business() AND catalog_access(false)
) WITH CHECK (false);
CREATE POLICY lock_variant ON variants FOR UPDATE USING (
    business_id=current_business() AND catalog_access(false)
) WITH CHECK (false);
CREATE POLICY lock_customer ON contacts FOR UPDATE USING (
    business_id=current_business() AND kind='customer' AND catalog_access(false)
) WITH CHECK (false);

CREATE TABLE sales (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    id uuid NOT NULL,
    shift_id uuid NOT NULL,
    customer_id uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    total bigint NOT NULL CHECK (total BETWEEN 0 AND 9007199254740991),
    due bigint NOT NULL CHECK (due BETWEEN 0 AND total),
    credit bigint NOT NULL CHECK (credit BETWEEN 0 AND due AND (credit=0 OR customer_id IS NOT NULL)),
    PRIMARY KEY (business_id,branch_id,id),
    FOREIGN KEY (business_id,branch_id,user_id,shift_id) REFERENCES shifts(business_id,branch_id,user_id,id),
    FOREIGN KEY (business_id,customer_id) REFERENCES contacts
);
CREATE INDEX sales_per_shift ON sales (business_id,shift_id);
CREATE TABLE sale_lines (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    sale_id uuid NOT NULL,
    position integer NOT NULL,
    variant_id uuid NOT NULL,
    name text NOT NULL,
    sku text NOT NULL,
    qty numeric NOT NULL CHECK (qty>0 AND qty<1e15 AND scale(qty)<=3),
    price bigint NOT NULL CHECK (price BETWEEN 0 AND 9007199254740991),
    total bigint NOT NULL CHECK (total=round(price*qty) AND total BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (business_id,branch_id,sale_id,variant_id),
    FOREIGN KEY (business_id,branch_id,sale_id) REFERENCES sales,
    FOREIGN KEY (business_id,variant_id) REFERENCES variants
);
CREATE TABLE sale_payments (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    sale_id uuid NOT NULL,
    position integer NOT NULL,
    method text NOT NULL CHECK (method IN ('cash','qr','card','transfer')),
    amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    verified boolean NOT NULL,
    PRIMARY KEY (business_id,branch_id,sale_id,position),
    FOREIGN KEY (business_id,branch_id,sale_id) REFERENCES sales
);

GRANT SELECT, INSERT ON sales, sale_lines, sale_payments TO kantu_runtime;
ALTER TABLE sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales FORCE ROW LEVEL SECURITY;
CREATE POLICY sales_read ON sales FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(user_id<>current_account())
);
CREATE POLICY sales_write ON sales FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch()
    AND user_id=current_account() AND catalog_access(credit>0)
    AND EXISTS (SELECT FROM shifts WHERE id=shift_id AND closed_at IS NULL)
);
DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['sale_lines','sale_payments'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',target);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',target);
        EXECUTE format('CREATE POLICY sale_detail ON %I USING (
            business_id=current_business() AND branch_id=current_branch()
            AND EXISTS (SELECT FROM sales WHERE id=sale_id)
        ) WITH CHECK (
            business_id=current_business() AND branch_id=current_branch()
            AND EXISTS (SELECT FROM sales WHERE id=sale_id AND user_id=current_account())
        )',target);
    END LOOP;
END $$;

ALTER TABLE cash_entries
    DROP CONSTRAINT cash_entries_check,
    ADD COLUMN sale_id uuid,
    ADD FOREIGN KEY (business_id,branch_id,sale_id) REFERENCES sales,
    ADD CONSTRAINT cash_source CHECK (
        (origin='expense' AND sale_id IS NULL AND amount<0 AND coalesce(trim(reason),'')<>'')
        OR (origin='sale' AND sale_id IS NOT NULL AND amount>0 AND reason IS NULL)
    );
CREATE UNIQUE INDEX cash_sale ON cash_entries (business_id,branch_id,sale_id) WHERE origin='sale';

ALTER TABLE stock_movements
    ADD COLUMN sale_id uuid,
    ADD FOREIGN KEY (business_id,branch_id,sale_id,variant_id) REFERENCES sale_lines,
    DROP CONSTRAINT movement_source,
    ADD CONSTRAINT movement_source CHECK (
        (sale_id IS NULL AND (
            (origin='purchase' AND transfer_id IS NULL AND purchase_id IS NOT NULL AND qty>0 AND cost IS NOT NULL AND reason IS NULL)
            OR (origin='adjustment' AND transfer_id IS NULL AND purchase_id IS NULL AND cost IS NULL AND reason IS NOT NULL)
            OR (origin='transfer' AND transfer_id IS NOT NULL AND purchase_id IS NULL AND cost IS NULL AND reason IS NULL)
        ))
        OR (origin='sale' AND sale_id IS NOT NULL AND transfer_id IS NULL AND purchase_id IS NULL
            AND qty<0 AND cost IS NULL AND reason IS NULL)
    );
CREATE UNIQUE INDEX stock_sale ON stock_movements (business_id,branch_id,sale_id,variant_id) WHERE origin='sale';
CREATE POLICY sale_movement ON stock_movements FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND user_id=current_account()
    AND origin='sale' AND EXISTS (
        SELECT FROM sale_lines l WHERE l.sale_id=stock_movements.sale_id
        AND l.variant_id=stock_movements.variant_id AND l.qty=-stock_movements.qty
    )
);
ALTER POLICY balances_write ON stock_balances USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
    AND pg_trigger_depth()>0
);
