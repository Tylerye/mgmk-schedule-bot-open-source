-- Idea wall in the Mini App: short public suggestions and one vote per user.
-- Authors are never shown to other users; user_id is kept for "mine", the
-- daily limit and account deletion.
CREATE TABLE ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','planned','done','hidden')),
  votes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
-- The wall reads at most a page from each partial index, never the whole table.
CREATE INDEX ideas_active ON ideas(votes DESC, id DESC) WHERE status IN ('open','planned');
CREATE INDEX ideas_done ON ideas(id) WHERE status='done';
CREATE INDEX ideas_author ON ideas(user_id, created_at);
CREATE UNIQUE INDEX ideas_author_text ON ideas(user_id, text);

CREATE TABLE idea_votes (
  idea_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (idea_id, user_id)
);
CREATE INDEX idea_votes_user ON idea_votes(user_id);
