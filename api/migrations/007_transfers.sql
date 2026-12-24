CREATE TABLE transfers (
    business_id uuid NOT NULL DEFAULT current_business(),
    id uuid NOT NULL,
    operation_id uuid NOT NULL,
    from_branch_id uuid NOT NULL DEFAULT current_branch(),
    to_branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    qty numeric NOT NULL CHECK (qty>0 AND qty<1e15 AND scale(qty)<=3),
    PRIMARY KEY (business_id,id),
    UNIQUE (business_id,operation_id),
    CHECK (from_branch_id<>to_branch_id),
    FOREIGN KEY (business_id,from_branch_id) REFERENCES branches,
    FOREIGN KEY (business_id,to_branch_id) REFERENCES branches,
    FOREIGN KEY (business_id,variant_id) REFERENCES variants
);
ALTER TABLE transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfers FORCE ROW LEVEL SECURITY;
GRANT INSERT, SELECT ON transfers TO kantu_runtime;
CREATE POLICY transfers_scope ON transfers USING (
    business_id=current_business() AND catalog_access(true)
    AND current_branch() IN (from_branch_id,to_branch_id)
    AND EXISTS (SELECT FROM branches WHERE id=from_branch_id)
    AND EXISTS (SELECT FROM branches WHERE id=to_branch_id)
) WITH CHECK (
    business_id=current_business() AND catalog_access(true)
    AND from_branch_id=current_branch()
    AND EXISTS (SELECT FROM branches WHERE id=to_branch_id)
);

ALTER TABLE stock_movements
    ADD COLUMN transfer_id uuid,
    ADD FOREIGN KEY (business_id, transfer_id) REFERENCES transfers,
    DROP CONSTRAINT movement_source,
    ADD CONSTRAINT movement_source CHECK (
        (origin='purchase' AND transfer_id IS NULL AND purchase_id IS NOT NULL AND qty>0 AND cost IS NOT NULL AND reason IS NULL)
        OR (origin='adjustment' AND transfer_id IS NULL AND purchase_id IS NULL AND cost IS NULL AND reason IS NOT NULL)
        OR (origin='transfer' AND transfer_id IS NOT NULL AND purchase_id IS NULL AND cost IS NULL AND reason IS NULL)
    );
CREATE UNIQUE INDEX transfer_leg ON stock_movements (business_id,branch_id,transfer_id)
    WHERE transfer_id IS NOT NULL;
CREATE POLICY transfer_matches ON stock_movements AS RESTRICTIVE FOR INSERT WITH CHECK (
    transfer_id IS NULL OR EXISTS (
        SELECT FROM transfers t WHERE t.business_id=stock_movements.business_id
        AND t.id=transfer_id AND t.variant_id=stock_movements.variant_id
        AND ((t.from_branch_id=stock_movements.branch_id AND -t.qty=stock_movements.qty)
          OR (t.to_branch_id=stock_movements.branch_id AND t.qty=stock_movements.qty))
    )
);
