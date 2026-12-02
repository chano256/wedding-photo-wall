-- 004_users_and_moderation_actor: named moderator accounts + last moderation actor on media.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('super', 'moderator')),
  password_hash TEXT,
  disabled_at   INTEGER,
  created_at    INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
);

-- Built-in shared super-admin account for the couple (verified via ADMIN_PASSCODE).
INSERT INTO users (id, username, display_name, role, password_hash)
VALUES (1, 'couple', 'Couple', 'super', NULL);

ALTER TABLE media ADD COLUMN moderated_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE media ADD COLUMN moderated_at INTEGER;
