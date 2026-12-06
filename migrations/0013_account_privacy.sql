CREATE INDEX privacy_attention_member ON attention_members(user_id);
CREATE INDEX privacy_announcement_audience ON announcement_audience(user_id);
CREATE INDEX privacy_recruitment_member ON recruitment_members(user_id);
CREATE INDEX privacy_teacher_inbox ON teacher_inbox(teacher_id);
CREATE INDEX privacy_attention_actor ON attention_requests(actor_id);
CREATE INDEX privacy_announcement_actor ON announcement_reminders(actor_id);
CREATE INDEX privacy_recruitment_actor ON recruitments(actor_id);
CREATE INDEX privacy_event_actor ON event_reminders(actor_id);

CREATE TABLE privacy_retention_cursors (
  name TEXT PRIMARY KEY,
  row_cursor INTEGER NOT NULL
);
