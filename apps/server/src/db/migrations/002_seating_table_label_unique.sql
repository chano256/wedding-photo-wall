-- 002: a table label ("Table 7", "Head table") identifies one printed QR card, so it must be unique.
-- This also makes seeding idempotent: running it again never creates a second "Table 7".
CREATE UNIQUE INDEX idx_seating_tables_label ON seating_tables (label);
