CREATE TABLE media (
    business_id uuid NOT NULL REFERENCES businesses(id),
    id uuid NOT NULL,
    mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg')),
    bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 2097152),
    PRIMARY KEY (business_id,id)
);
CREATE TABLE products (
    business_id uuid NOT NULL REFERENCES businesses(id),
    id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    category text NOT NULL CHECK (length(category) BETWEEN 1 AND 120),
    photo_id uuid,
    archived boolean NOT NULL DEFAULT false,
    PRIMARY KEY (business_id,id),
    FOREIGN KEY (business_id,photo_id) REFERENCES media(business_id,id)
);
CREATE TABLE variants (
    business_id uuid NOT NULL,
    id uuid NOT NULL,
    product_id uuid NOT NULL,
    sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 120),
    barcode text CHECK (length(barcode) BETWEEN 1 AND 120),
    price bigint NOT NULL CHECK (price BETWEEN 0 AND 9007199254740991),
    cost bigint NOT NULL CHECK (cost BETWEEN 0 AND 9007199254740991),
    channels text[] NOT NULL CHECK (channels <@ ARRAY['pos','web']),
    PRIMARY KEY (business_id,id),
    UNIQUE (business_id,sku),
    FOREIGN KEY (business_id,product_id) REFERENCES products(business_id,id)
);
CREATE INDEX variants_product ON variants (business_id, product_id);
GRANT SELECT, INSERT ON media TO kantu_runtime;
GRANT SELECT, INSERT, UPDATE ON products, variants TO kantu_runtime;

CREATE FUNCTION catalog_access(edit boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT FROM memberships m JOIN branches b USING (business_id)
        WHERE business_id=current_business() AND m.user_id=current_account()
        AND b.id=nullif(current_setting('kantu.branch_id',true),'')::uuid
        AND (NOT edit OR m.role IN ('owner','admin'))
    )
$$;
ALTER TABLE media ENABLE ROW LEVEL SECURITY;
ALTER TABLE media FORCE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
ALTER TABLE variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE variants FORCE ROW LEVEL SECURITY;
CREATE POLICY media_read ON media FOR SELECT USING (business_id=current_business() AND catalog_access(false));
CREATE POLICY media_write ON media FOR INSERT WITH CHECK (business_id=current_business() AND catalog_access(true));
CREATE POLICY products_read ON products FOR SELECT USING (business_id=current_business() AND catalog_access(false));
CREATE POLICY products_write ON products USING (business_id=current_business() AND catalog_access(true));
CREATE POLICY variants_read ON variants FOR SELECT USING (business_id=current_business() AND catalog_access(false));
CREATE POLICY variants_write ON variants USING (business_id=current_business() AND catalog_access(true));
