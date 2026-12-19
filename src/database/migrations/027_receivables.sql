-- Migration 027: Receivables (aiqfome weekly payouts and card machine settlements)
-- Description: aiqfome pays every Wednesday the orders of the previous week (Sunday to Saturday); the store records
-- the payout that actually arrived, to compare with the expected one. Each store also sets when its card machine
-- pays debit and credit sales (D+N) and the fee it keeps, so the API can project the money still to come in.

-- ==================== stores: card machine settings ====================

ALTER TABLE stores ADD COLUMN IF NOT EXISTS card_debit_days INT NOT NULL DEFAULT 1;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS card_debit_fee_percent DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS card_credit_days INT NOT NULL DEFAULT 30;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS card_credit_fee_percent DECIMAL(5,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_stores_card_debit_days') THEN
    ALTER TABLE stores ADD CONSTRAINT chk_stores_card_debit_days CHECK (card_debit_days BETWEEN 0 AND 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_stores_card_debit_fee_percent') THEN
    ALTER TABLE stores ADD CONSTRAINT chk_stores_card_debit_fee_percent CHECK (card_debit_fee_percent BETWEEN 0 AND 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_stores_card_credit_days') THEN
    ALTER TABLE stores ADD CONSTRAINT chk_stores_card_credit_days CHECK (card_credit_days BETWEEN 0 AND 365);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_stores_card_credit_fee_percent') THEN
    ALTER TABLE stores ADD CONSTRAINT chk_stores_card_credit_fee_percent CHECK (card_credit_fee_percent BETWEEN 0 AND 100);
  END IF;
END $$;

COMMENT ON COLUMN stores.card_debit_days IS 'Card machine: days until a debit sale is paid to the store (D+N)';
COMMENT ON COLUMN stores.card_debit_fee_percent IS 'Card machine: fee kept on a debit sale, in percent';
COMMENT ON COLUMN stores.card_credit_days IS 'Card machine: days until a credit sale is paid to the store (D+N)';
COMMENT ON COLUMN stores.card_credit_fee_percent IS 'Card machine: fee kept on a credit sale, in percent';

-- ==================== marketplace_payouts ====================

CREATE TABLE IF NOT EXISTS marketplace_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  origin VARCHAR(20) NOT NULL,
  week_start DATE NOT NULL,
  paid_on DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_marketplace_payouts_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_marketplace_payouts_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_marketplace_payouts_origin CHECK (origin IN ('aiqfome')),
  CONSTRAINT chk_marketplace_payouts_week_start CHECK (EXTRACT(DOW FROM week_start) = 0),
  CONSTRAINT uq_marketplace_payouts_week UNIQUE (store_id, origin, week_start)
);

CREATE INDEX IF NOT EXISTS idx_marketplace_payouts_store_week ON marketplace_payouts(store_id, week_start);

COMMENT ON TABLE marketplace_payouts IS 'Payouts a marketplace actually made to the store, one per week, to compare with the expected value';
COMMENT ON COLUMN marketplace_payouts.week_start IS 'Sunday that starts the week (Sunday to Saturday) the payout covers';
COMMENT ON COLUMN marketplace_payouts.paid_on IS 'Day the money arrived';
COMMENT ON COLUMN marketplace_payouts.amount IS 'Amount paid; negative when the store owed commission for the week';
