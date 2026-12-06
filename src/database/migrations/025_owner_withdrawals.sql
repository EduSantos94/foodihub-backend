-- Owner withdrawals (pró-labore): money the owners take out of the store (profit share, personal bills).
-- Kept apart from purchases so the cost of goods stays right; the cash of a period is sales - purchases - withdrawals.
CREATE TABLE IF NOT EXISTS owner_withdrawals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL,
  withdrawn_on DATE NOT NULL,
  description VARCHAR(255) NOT NULL,
  category VARCHAR(100),
  amount DECIMAL(12,2) NOT NULL,
  notes TEXT,
  import_batch_id UUID,
  created_by UUID,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_owner_withdrawals_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_owner_withdrawals_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_owner_withdrawals_amount CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_owner_withdrawals_store_date ON owner_withdrawals(store_id, withdrawn_on);
CREATE INDEX IF NOT EXISTS idx_owner_withdrawals_batch ON owner_withdrawals(import_batch_id) WHERE import_batch_id IS NOT NULL;
