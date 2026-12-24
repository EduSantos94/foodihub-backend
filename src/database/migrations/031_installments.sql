-- Installments ("parcelas").
-- 1) A purchase is paid in one or more monthly installments (contas a pagar). Its payment_status, paid_amount and
--    payment_date are derived from them. Every purchase has at least one installment.
CREATE TABLE IF NOT EXISTS purchase_installments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  purchase_id UUID NOT NULL,
  number SMALLINT NOT NULL,
  due_date DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  paid_at DATE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_purchase_installments_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_purchase_installments_purchase FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
  CONSTRAINT chk_purchase_installments_amount CHECK (amount >= 0),
  CONSTRAINT chk_purchase_installments_number CHECK (number >= 1),
  CONSTRAINT uq_purchase_installments_number UNIQUE (purchase_id, number)
);

CREATE INDEX IF NOT EXISTS idx_purchase_installments_store_due ON purchase_installments(store_id, due_date);

-- Backfill: each purchase without installments gets one, for its total, due on the purchase date (paid when the
-- purchase is paid). Running it again changes nothing.
INSERT INTO purchase_installments (store_id, purchase_id, number, due_date, amount, paid_at)
SELECT p.store_id, p.id, 1, p.purchase_date, p.total_amount,
       CASE WHEN p.payment_status = 'paid' THEN COALESCE(p.payment_date, p.purchase_date) END
  FROM purchases p
 WHERE NOT EXISTS (SELECT 1 FROM purchase_installments i WHERE i.purchase_id = p.id);

-- 2) A credit card sale can be split in N installments; the card machine pays one per month (recebíveis).
ALTER TABLE sales ADD COLUMN IF NOT EXISTS installments SMALLINT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_installments') THEN
    ALTER TABLE sales ADD CONSTRAINT chk_sales_installments CHECK (installments BETWEEN 1 AND 24);
  END IF;
END $$;
