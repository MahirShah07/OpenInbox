-- Optional logo URL per mailbox, included automatically in outgoing mail from that mailbox.
ALTER TABLE mailboxes ADD COLUMN logo_url TEXT NOT NULL DEFAULT '';
