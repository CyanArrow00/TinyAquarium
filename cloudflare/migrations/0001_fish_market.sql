CREATE TABLE fish (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  author_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  stages TEXT NOT NULL,
  facing TEXT NOT NULL CHECK (facing IN ('left', 'right')),
  price INTEGER NOT NULL CHECK (price BETWEEN 0 AND 999),
  random_key INTEGER NOT NULL,
  review_count INTEGER NOT NULL DEFAULT 0 CHECK (review_count >= 0)
);

CREATE INDEX fish_by_popularity ON fish(review_count DESC, id DESC);
CREATE INDEX fish_by_random_key ON fish(random_key, id);

CREATE TABLE reviews (
  fish_id INTEGER NOT NULL REFERENCES fish(id) ON DELETE CASCADE,
  reviewer_hash TEXT NOT NULL,
  comment TEXT NOT NULL,
  random_key INTEGER NOT NULL,
  PRIMARY KEY (fish_id, reviewer_hash)
);

CREATE INDEX reviews_by_random_key ON reviews(fish_id, random_key);

CREATE TRIGGER count_new_review AFTER INSERT ON reviews
BEGIN
  UPDATE fish SET review_count = review_count + 1 WHERE id = NEW.fish_id;
END;

CREATE TRIGGER count_removed_review AFTER DELETE ON reviews
BEGIN
  UPDATE fish SET review_count = review_count - 1 WHERE id = OLD.fish_id;
END;
