-- The language each subject is taught in, as in its textbook, so the AI writes
-- questions, model answers, criteria and the student's notes in it: English
-- questions for the English subject, Arabic for Arabic-taught subjects, and so
-- on. Curriculum data: the platform admin can change it per subject in the
-- curriculum screen. Codes are ISO 639-1 ('ar', 'en', 'fr', ...).
alter table public.subjects
  add column if not exists language text not null default 'ar'
  check (language ~ '^[a-z]{2}$');

comment on column public.subjects.language is
  'Language the subject is taught in (ISO 639-1). The AI tools and grading write exam content and student notes in it.';

-- Language subjects already in the database (every curriculum): the English
-- textbooks are written in English, French ones in French.
update public.subjects set language = 'en', numerals = 'latin' where name like 'اللغة الإنجليزية%';
update public.subjects set language = 'fr', numerals = 'latin' where name like 'اللغة الفرنسية%';
