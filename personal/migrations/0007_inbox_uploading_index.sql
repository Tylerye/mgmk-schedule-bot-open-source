-- The Mini App upload reservation checks for an active upload of the user.
-- Without this partial index that check scanned the whole inbox table on every
-- photo; with it the lookup reads only the user's 'uploading' rows.
CREATE INDEX IF NOT EXISTS inbox_uploading ON inbox(user_id,received_at) WHERE status='uploading';
