-- Optional recipe ("ficha técnica") of a product: which supplies it takes and how much, in the supply's own unit
-- (the unit it is bought in). The product cost is the sum of quantity x the unit price of the supply's last purchase.
CREATE TABLE IF NOT EXISTS product_supplies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  product_id UUID NOT NULL,
  supply_id UUID NOT NULL,
  quantity DECIMAL(12,4) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_product_supplies_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_product_supplies_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  -- A supply in a recipe cannot be deleted (deactivate it instead), as with one that was purchased
  CONSTRAINT fk_product_supplies_supply FOREIGN KEY (supply_id) REFERENCES supplies(id),
  CONSTRAINT uq_product_supplies UNIQUE (product_id, supply_id),
  CONSTRAINT chk_product_supplies_quantity CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_product_supplies_store ON product_supplies(store_id);
CREATE INDEX IF NOT EXISTS idx_product_supplies_supply ON product_supplies(supply_id);

-- Profit the store wants over the cost, in percent; the screen suggests price = cost x (1 + markup / 100)
ALTER TABLE products ADD COLUMN IF NOT EXISTS markup_percent DECIMAL(7,2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_products_markup_percent') THEN
    ALTER TABLE products ADD CONSTRAINT chk_products_markup_percent CHECK (markup_percent IS NULL OR markup_percent >= 0);
  END IF;
END $$;

-- Cost of one unit when it was sold (snapshot, like unit_price): a later purchase at another price does not change
-- old sales. NULL when the product had no complete recipe then.
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS unit_cost DECIMAL(12,4);
