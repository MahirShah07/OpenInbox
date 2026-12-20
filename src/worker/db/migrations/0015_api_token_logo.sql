-- Store optional logo thumbnail on API / SMTP tokens.
ALTER TABLE api_tokens ADD COLUMN logo_url TEXT NOT NULL DEFAULT '';
