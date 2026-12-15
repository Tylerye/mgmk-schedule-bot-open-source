-- Anonymous to readers. Account deletion removes authored reviews and votes.
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES privacy_accounts(user_id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  text TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1,
  votes INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id,day)
);
CREATE INDEX reviews_visible ON reviews(id DESC) WHERE visible=1;
CREATE INDEX reviews_age ON reviews(day);
CREATE TABLE review_votes (
  review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES privacy_accounts(user_id) ON DELETE CASCADE,
  PRIMARY KEY(review_id,user_id)
);
CREATE INDEX review_votes_user ON review_votes(user_id);
INSERT INTO security_storage_counts(name,rows) VALUES('reviews',0),('review_votes',0);
CREATE TRIGGER review_limit BEFORE INSERT ON reviews WHEN (SELECT rows FROM security_storage_counts WHERE name='reviews')>=5000 BEGIN SELECT RAISE(ABORT,'review storage limit'); END;
CREATE TRIGGER review_added AFTER INSERT ON reviews BEGIN UPDATE security_storage_counts SET rows=rows+1 WHERE name='reviews'; END;
CREATE TRIGGER review_removed AFTER DELETE ON reviews BEGIN UPDATE security_storage_counts SET rows=rows-1 WHERE name='reviews'; END;
CREATE TRIGGER review_vote_limit BEFORE INSERT ON review_votes WHEN (SELECT rows FROM security_storage_counts WHERE name='review_votes')>=50000 BEGIN SELECT RAISE(ABORT,'review vote storage limit'); END;
CREATE TRIGGER review_vote_added AFTER INSERT ON review_votes BEGIN UPDATE security_storage_counts SET rows=rows+1 WHERE name='review_votes'; END;
CREATE TRIGGER review_vote_removed AFTER DELETE ON review_votes BEGIN UPDATE security_storage_counts SET rows=rows-1 WHERE name='review_votes'; END;
CREATE TRIGGER review_like AFTER INSERT ON review_votes BEGIN UPDATE reviews SET votes=votes+1 WHERE id=NEW.review_id; END;
CREATE TRIGGER review_unlike AFTER DELETE ON review_votes BEGIN UPDATE reviews SET votes=max(0,votes-1) WHERE id=OLD.review_id; END;
