-- Branch-wide receivables, without granting cashiers access to other sellers' receipts.
CREATE TABLE debts (
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    customer_id uuid,
    created_at timestamptz NOT NULL,
    due bigint NOT NULL CHECK (due BETWEEN 0 AND 9007199254740991),
    credit bigint NOT NULL CHECK (credit BETWEEN 0 AND due AND (credit=0 OR customer_id IS NOT NULL)),
    PRIMARY KEY (business_id,branch_id,sale_id),
    FOREIGN KEY (business_id,branch_id,sale_id) REFERENCES sales,
    FOREIGN KEY (business_id,customer_id) REFERENCES contacts
);
CREATE INDEX open_debts ON debts (business_id,branch_id,created_at,sale_id) WHERE due>0;

-- The migration owner backfills pre-existing sales under the same DDL lock and transaction.
ALTER TABLE sales NO FORCE ROW LEVEL SECURITY;
INSERT INTO debts (business_id,branch_id,sale_id,customer_id,created_at,due,credit)
SELECT business_id,branch_id,id,customer_id,created_at,due,credit FROM sales WHERE due>0;
ALTER TABLE sales FORCE ROW LEVEL SECURITY;

ALTER TABLE debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE debts FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE (due,credit) ON debts TO kantu_runtime;
CREATE POLICY debt_read ON debts FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
);
CREATE POLICY debt_open ON debts FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(credit>0)
    AND pg_trigger_depth()>0
);
-- FOR UPDATE locks are allowed. Only ledger triggers may change a balance.
CREATE POLICY debt_lock ON debts FOR UPDATE USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(false)
) WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND pg_trigger_depth()>0
);

CREATE FUNCTION open_debt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO debts (business_id,branch_id,sale_id,customer_id,created_at,due,credit)
    VALUES (NEW.business_id,NEW.branch_id,NEW.id,NEW.customer_id,NEW.created_at,NEW.due,NEW.credit);
    RETURN NEW;
END
$$;
CREATE TRIGGER open_debt AFTER INSERT ON sales
FOR EACH ROW WHEN (NEW.due>0) EXECUTE FUNCTION open_debt();

CREATE TABLE debt_payments (
    business_id uuid NOT NULL DEFAULT current_business(),
    branch_id uuid NOT NULL DEFAULT current_branch(),
    user_id uuid NOT NULL DEFAULT current_account(),
    shift_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
    method text NOT NULL CHECK (method IN ('cash','qr','card','transfer')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (business_id,operation_id),
    FOREIGN KEY (business_id,branch_id,sale_id) REFERENCES debts,
    FOREIGN KEY (business_id,branch_id,user_id,shift_id) REFERENCES shifts(business_id,branch_id,user_id,id)
);
CREATE INDEX payments_per_debt ON debt_payments (business_id,branch_id,sale_id);
ALTER TABLE debt_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE debt_payments FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON debt_payments TO kantu_runtime;
CREATE POLICY debt_payment_read ON debt_payments FOR SELECT USING (
    business_id=current_business() AND branch_id=current_branch() AND catalog_access(user_id<>current_account())
);
CREATE POLICY debt_payment_write ON debt_payments FOR INSERT WITH CHECK (
    business_id=current_business() AND branch_id=current_branch() AND user_id=current_account()
    AND catalog_access(false) AND EXISTS (SELECT FROM shifts WHERE id=shift_id AND closed_at IS NULL)
);

ALTER TABLE cash_entries DROP CONSTRAINT cash_source,
    ADD CONSTRAINT cash_source CHECK (
        (origin='expense' AND sale_id IS NULL AND amount<0 AND coalesce(trim(reason),'')<>'')
        OR (origin IN ('sale','debt_payment') AND sale_id IS NOT NULL AND amount>0 AND reason IS NULL)
    );

CREATE FUNCTION apply_debt_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- Settle pending tenders first, then authorized credit. The sale stays unchanged.
    UPDATE debts SET due=due-NEW.amount, credit=least(credit,due-NEW.amount)
    WHERE business_id=NEW.business_id AND branch_id=NEW.branch_id AND sale_id=NEW.sale_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing debt'; END IF;
    IF NEW.method='cash' THEN
        INSERT INTO cash_entries (id,shift_id,origin,sale_id,amount)
        VALUES (NEW.operation_id,NEW.shift_id,'debt_payment',NEW.sale_id,NEW.amount);
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER apply_debt_payment AFTER INSERT ON debt_payments
FOR EACH ROW EXECUTE FUNCTION apply_debt_payment();
