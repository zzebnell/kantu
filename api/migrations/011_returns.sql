-- Allow administrators to serialize returns without ever editing a receipt.
GRANT UPDATE (due) ON sales TO kantu_runtime;
CREATE POLICY lock_sale ON sales FOR UPDATE USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
) WITH CHECK (false);

CREATE TABLE sale_returns (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    shift_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    id uuid NOT NULL,
    operation_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    kind text NOT NULL CHECK (kind IN ('return','void')),
    reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 240),
    total bigint NOT NULL CHECK (total BETWEEN 0 AND 9007199254740991),
    debt_offset bigint NOT NULL CHECK (debt_offset BETWEEN 0 AND total),
    refunds jsonb NOT NULL CHECK (jsonb_typeof(refunds)='object'),
    PRIMARY KEY (business_id,branch_id,sale_id,id),
    UNIQUE (business_id,operation_id),
    FOREIGN KEY (business_id,operation_id) REFERENCES operation_receipts,
    FOREIGN KEY (business_id,branch_id,sale_id) REFERENCES sales,
    FOREIGN KEY (business_id,branch_id,user_id,shift_id) REFERENCES shifts(business_id,branch_id,user_id,id)
);
ALTER TABLE sale_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_returns FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON sale_returns TO kantu_runtime;
CREATE POLICY returns_scope ON sale_returns USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
) WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(true)
    AND user_id=current_account() AND EXISTS (SELECT FROM shifts WHERE id=shift_id AND closed_at IS NULL)
);

ALTER TABLE stock_movements
    ADD COLUMN return_id uuid,
    ADD FOREIGN KEY (business_id,branch_id,sale_id,return_id) REFERENCES sale_returns,
    DROP CONSTRAINT movement_source,
    ADD CONSTRAINT movement_source CHECK (
        (sale_id IS NULL AND return_id IS NULL AND (
            (origin='purchase' AND transfer_id IS NULL AND purchase_id IS NOT NULL AND qty>0 AND cost IS NOT NULL AND reason IS NULL)
            OR (origin='adjustment' AND transfer_id IS NULL AND purchase_id IS NULL AND cost IS NULL AND reason IS NOT NULL)
            OR (origin='transfer' AND transfer_id IS NOT NULL AND purchase_id IS NULL AND cost IS NULL AND reason IS NULL)
        ))
        OR (sale_id IS NOT NULL AND transfer_id IS NULL AND purchase_id IS NULL AND cost IS NULL AND (
            (origin='sale' AND qty<0 AND reason IS NULL AND return_id IS NULL)
            OR (origin IN ('return','void') AND qty>0 AND reason IS NOT NULL AND return_id IS NOT NULL)
        ))
    );
CREATE UNIQUE INDEX stock_return ON stock_movements (business_id,branch_id,sale_id,variant_id,return_id)
    WHERE return_id IS NOT NULL;

ALTER TABLE cash_entries DROP CONSTRAINT cash_source,
    ADD COLUMN return_id uuid,
    ADD FOREIGN KEY (business_id,branch_id,sale_id,return_id) REFERENCES sale_returns,
    ADD CONSTRAINT cash_source CHECK (
        (origin='expense' AND sale_id IS NULL AND return_id IS NULL AND amount<0 AND coalesce(trim(reason),'')<>'')
        OR (origin IN ('sale','debt_payment') AND sale_id IS NOT NULL AND return_id IS NULL AND amount>0 AND reason IS NULL)
        OR (origin='refund' AND sale_id IS NOT NULL AND return_id IS NOT NULL AND amount<0 AND reason IS NOT NULL)
    );
CREATE UNIQUE INDEX cash_return ON cash_entries (business_id,branch_id,sale_id,return_id) WHERE origin='refund';
CREATE POLICY refund_permission ON cash_entries AS RESTRICTIVE FOR INSERT
    WITH CHECK (origin<>'refund' OR catalog_access(true));

CREATE FUNCTION apply_sale_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.debt_offset>0 THEN
        UPDATE debts SET due=due-NEW.debt_offset, credit=least(credit,due-NEW.debt_offset)
        WHERE business_id=NEW.business_id AND branch_id=NEW.branch_id AND sale_id=NEW.sale_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'missing debt'; END IF;
    END IF;
    IF NEW.refunds ? 'cash' THEN
        INSERT INTO cash_entries (id,shift_id,origin,sale_id,return_id,amount,reason)
        VALUES (gen_random_uuid(),NEW.shift_id,'refund',NEW.sale_id,NEW.id,-(NEW.refunds->>'cash')::bigint,NEW.reason);
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER apply_sale_return AFTER INSERT ON sale_returns
FOR EACH ROW EXECUTE FUNCTION apply_sale_return();

-- A client-supplied operation key can coincide with an existing cash entry.
CREATE OR REPLACE FUNCTION apply_debt_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Settle pending tenders first, then authorized credit. The sale stays unchanged.
    UPDATE debts SET due=due-NEW.amount, credit=least(credit,due-NEW.amount)
    WHERE business_id=NEW.business_id AND branch_id=NEW.branch_id AND sale_id=NEW.sale_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing debt'; END IF;
    IF NEW.method='cash' THEN
        INSERT INTO cash_entries (id,shift_id,origin,sale_id,amount)
        VALUES (gen_random_uuid(),NEW.shift_id,'debt_payment',NEW.sale_id,NEW.amount);
    END IF;
    RETURN NEW;
END
$$;
