ALTER TABLE shifts ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT '確定';
ALTER TABLE shifts ADD CONSTRAINT shifts_status_chk CHECK (status IN ('計画','確定'));
