-- Keep archived/deleted mailboxes with their owner as read-only/unusable.
ALTER TABLE mailboxes ADD COLUMN archived_at INTEGER;
