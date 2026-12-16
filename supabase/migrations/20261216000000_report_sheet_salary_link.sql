-- A monthly report sheet published from the Salaries page can stay linked
-- to it: the columns picked there (and the computed columns among them),
-- plus a fingerprint of the rows last written. The Salaries page re-syncs
-- the sheet whenever what it would publish differs from that fingerprint.
alter table public.report_sheets add column if not exists salary_link jsonb;
