-- Migration 022: Orders imported from the aiqfome "relatório de pedidos"
-- Description: The store exports its orders report from the aiqfome seller panel and imports the file. Each order
-- becomes a sale (total = products + delivery, the "base de cálculo") with a sale_integrations row that keeps the
-- marketplace money: what the customer paid, the convenience fee, the coupon paid by aiqfome, the commission and the
-- net amount (negative for a cancelled order that was still charged). Re-importing an order updates it, so the
-- external id must be unique per integration.

-- ==================== sales ====================

ALTER TABLE sales ADD COLUMN IF NOT EXISTS delivery_fee DECIMAL(12, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_delivery_fee') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_delivery_fee CHECK (delivery_fee >= 0);
  END IF;
END $$;

-- payment_method gains 'other' (meal vouchers, digital wallets, "pagamento online"...). The original CHECK has no
-- name, so it is found by its definition and replaced by a named one.
DO $$
DECLARE
  old_name TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_payment_method') THEN
    SELECT conname INTO old_name
      FROM pg_constraint
     WHERE conrelid = 'sales'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%payment_method%';
    IF old_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE sales DROP CONSTRAINT %I', old_name);
    END IF;
    ALTER TABLE sales ADD CONSTRAINT chk_sales_payment_method
      CHECK (payment_method IN ('cash', 'credit_card', 'debit_card', 'pix', 'bank_transfer', 'other'));
  END IF;
END $$;

COMMENT ON COLUMN sales.delivery_fee IS 'Delivery fee charged to the customer; part of total_amount';

-- ==================== sale_integrations ====================

ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS customer_paid DECIMAL(12, 2);
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS service_fee DECIMAL(12, 2);
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS platform_discount DECIMAL(12, 2);
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS platform_fee_rate DECIMAL(5, 2);
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS platform_fee DECIMAL(12, 2);
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS net_amount DECIMAL(12, 2);
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS paid_online BOOLEAN;

-- One sale per external order in each integration: a re-import finds the order instead of creating it again.
-- Before this migration nothing stopped a repeated external_id; say so clearly instead of failing on the index.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'uq_sale_integrations_external')
     AND EXISTS (SELECT 1 FROM sale_integrations WHERE external_id IS NOT NULL
                  GROUP BY integration_id, external_id HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'sale_integrations has repeated (integration_id, external_id); fix those rows before migration 022: SELECT integration_id, external_id, COUNT(*) FROM sale_integrations WHERE external_id IS NOT NULL GROUP BY 1, 2 HAVING COUNT(*) > 1';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_integrations_external
  ON sale_integrations(integration_id, external_id)
  WHERE external_id IS NOT NULL;

COMMENT ON COLUMN sale_integrations.customer_paid IS 'What the customer paid on the platform (with its fees, minus its coupons)';
COMMENT ON COLUMN sale_integrations.service_fee IS 'Convenience fee charged by the platform to the customer (not the store''s money)';
COMMENT ON COLUMN sale_integrations.platform_discount IS 'Coupon paid by the platform (not taken from the store)';
COMMENT ON COLUMN sale_integrations.platform_fee_rate IS 'Platform commission in percent';
COMMENT ON COLUMN sale_integrations.platform_fee IS 'Platform commission charged on the order (also on cancelled orders)';
COMMENT ON COLUMN sale_integrations.net_amount IS 'What the store receives from the platform: base minus commission; negative when a cancelled order was charged';
COMMENT ON COLUMN sale_integrations.paid_online IS 'Paid online through the platform (true) or to the store on delivery (false)';
COMMENT ON INDEX uq_sale_integrations_external IS 'One sale per external order in each integration';
