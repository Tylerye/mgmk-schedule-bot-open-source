CREATE TABLE privacy_accounts (
  user_id INTEGER PRIMARY KEY,
  consent_version INTEGER,
  consented_at INTEGER,
  bot_notice_version INTEGER,
  app_notice_version INTEGER,
  last_active_at INTEGER NOT NULL,
  deleting INTEGER NOT NULL DEFAULT 0
);
INSERT INTO privacy_accounts(user_id,last_active_at)
  SELECT user_id,unixepoch()*1000 FROM users WHERE user_id>0;
CREATE INDEX privacy_inactive ON privacy_accounts(last_active_at,user_id) WHERE deleting=0;
CREATE INDEX privacy_delete_pending ON privacy_accounts(user_id) WHERE deleting=1;

CREATE INDEX privacy_inbox_user ON inbox(user_id);
CREATE INDEX privacy_owner_jobs ON jobs(user_id) WHERE kind='owner_alert';
CREATE INDEX privacy_operations_age ON operations(started_at)
  WHERE status IN ('succeeded','failed','retry') AND instr(id, ':alert:')=0;
DROP INDEX jobs_retention;
CREATE INDEX jobs_retention ON jobs(completed_at)
  WHERE status IN ('done','superseded','cancelled') AND kind NOT IN ('alert','owner_alert');
CREATE INDEX privacy_upload_age ON inbox(received_at) WHERE status='uploading';
