-- Allow Admin to unlock a Converted CRF so an allowed role can fix typos.
alter table crf add column if not exists edit_unlocked boolean default false;
