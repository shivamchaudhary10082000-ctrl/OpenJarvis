-- Existing enrolled devices remain trusted. New devices are assigned pending/approved
-- by the Worker based on whether an approved device already exists for the account.
ALTER TABLE devices ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'
  CHECK (approval_status IN ('pending', 'approved', 'rejected'));
ALTER TABLE devices ADD COLUMN approved_at INTEGER;
ALTER TABLE devices ADD COLUMN approved_by_device_id TEXT;
ALTER TABLE devices ADD COLUMN rejected_at INTEGER;
ALTER TABLE devices ADD COLUMN rejected_by_device_id TEXT;
UPDATE devices SET approved_at = created_at WHERE approval_status = 'approved';
CREATE INDEX IF NOT EXISTS devices_by_account_approval
  ON devices(account_id, approval_status, revoked_at);
