-- The old teacher pilot was retired; approved teachers live on Personal.
-- teacher_settings stays: it holds teacher applications and homework batches.
DROP INDEX IF EXISTS privacy_teacher_inbox;
DROP INDEX IF EXISTS teacher_inbox_pending_retry;
DROP TABLE IF EXISTS teacher_inbox;
DROP TABLE IF EXISTS teacher_notices;
DROP TABLE IF EXISTS teacher_publications;
DROP TABLE IF EXISTS teacher_schedules;
DROP TABLE IF EXISTS teacher_documents;
DROP TABLE IF EXISTS teacher_users;
DELETE FROM teacher_settings WHERE key >= 'health:teacher-' AND key < 'health:teacher.';
