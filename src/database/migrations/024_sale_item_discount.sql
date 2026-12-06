-- Discount of an item, in percent (aiqfome promotions on a product). unit_price stays the catalog price;
-- total_price = unit_price x quantity less the discount.
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sale_items_discount_percent') THEN
    ALTER TABLE sale_items ADD CONSTRAINT chk_sale_items_discount_percent CHECK (discount_percent >= 0 AND discount_percent <= 100);
  END IF;
END $$;
