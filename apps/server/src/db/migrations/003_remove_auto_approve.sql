-- 003: auto-approving guest photos was removed on purpose: every photo is checked by a person
-- before it can reach the screen. The setting row is no longer used.
DELETE FROM settings WHERE key = 'auto_approve_photos';
