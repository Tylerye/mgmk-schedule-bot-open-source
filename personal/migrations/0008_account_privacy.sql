CREATE TABLE privacy_accounts (
  user_id INTEGER PRIMARY KEY,
  consent_version INTEGER,
  consented_at INTEGER,
  bot_notice_version INTEGER,
  app_notice_version INTEGER,
  last_active_at INTEGER NOT NULL,
  deleting INTEGER NOT NULL DEFAULT 0,
  main_erased INTEGER NOT NULL DEFAULT 0,
  inbox_cursor INTEGER,
  inbox_swept INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX privacy_inactive ON privacy_accounts(last_active_at,user_id) WHERE deleting=0;
CREATE INDEX privacy_delete_pending ON privacy_accounts(user_id) WHERE deleting=1;
