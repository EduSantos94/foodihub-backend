-- aiqfome orders corrected by hand: the next import of the order report leaves them alone.
-- Items and the customer added by hand are not marked here (the file never carries them).
ALTER TABLE sale_integrations ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP NULL;
