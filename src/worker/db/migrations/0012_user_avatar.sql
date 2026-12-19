-- Store user profile avatar (data URL or remote URL).
ALTER TABLE users ADD COLUMN avatar_url TEXT NOT NULL DEFAULT '';
