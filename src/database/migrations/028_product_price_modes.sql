-- How a product is priced on a sale:
--   fixed  - products.price (the default, as before);
--   open   - "preço combinado": the price is typed at the sale (products.price is only a suggestion);
--   tiered - "atacado": the price of the tier reached by the quantity of the product in the sale (product_price_tiers).
ALTER TABLE products ADD COLUMN IF NOT EXISTS price_mode VARCHAR(10) NOT NULL DEFAULT 'fixed';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_products_price_mode') THEN
    ALTER TABLE products ADD CONSTRAINT chk_products_price_mode CHECK (price_mode IN ('fixed', 'open', 'tiered'));
  END IF;
END $$;

-- Wholesale tiers: "from min_quantity units, unit_price each". Kept whatever the mode, used only when it is 'tiered'.
CREATE TABLE IF NOT EXISTS product_price_tiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  min_quantity INT NOT NULL,
  unit_price DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_product_price_tiers_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT uq_product_price_tiers UNIQUE (product_id, min_quantity),
  CONSTRAINT chk_product_price_tiers_min_quantity CHECK (min_quantity >= 2),
  CONSTRAINT chk_product_price_tiers_unit_price CHECK (unit_price >= 0)
);

CREATE INDEX IF NOT EXISTS idx_product_price_tiers_product ON product_price_tiers(product_id);
