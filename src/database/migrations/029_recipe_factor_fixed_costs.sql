-- Recipe by size: a size uses the product's recipe times this factor (P = 0.5, M = 1, G = 1.5). It scales the cost of
-- an item sold in that size and the supplies a production of that size uses.
ALTER TABLE product_sizes ADD COLUMN IF NOT EXISTS recipe_factor DECIMAL(6,3) NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_product_sizes_recipe_factor') THEN
    ALTER TABLE product_sizes ADD CONSTRAINT chk_product_sizes_recipe_factor CHECK (recipe_factor > 0 AND recipe_factor <= 100);
  END IF;
END $$;

-- Monthly fixed costs of the store (gas, rent, labor). The profit report subtracts the active ones, prorated by day.
CREATE TABLE IF NOT EXISTS fixed_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  name VARCHAR(100) NOT NULL,
  monthly_amount DECIMAL(12,2) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_fixed_costs_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT chk_fixed_costs_monthly_amount CHECK (monthly_amount >= 0)
);

CREATE INDEX IF NOT EXISTS idx_fixed_costs_store ON fixed_costs(store_id);
