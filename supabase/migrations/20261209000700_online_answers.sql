-- The exam inside the student link (owner, 2026-12-09): a student who opens
-- /s/<code> sees the exam's questions and may answer them right in the page,
-- instead of (or as well as) photographing a handwritten paper.
--
-- The typed answers live on the submission: [{ "number": 3, "answer": "ب) ١٢" }, ...]
-- (number = questions.number of the exam). Null = a paper sent as photos only.
-- Same privacy as the photos: only the exam's organization reads submissions (RLS).
alter table public.submissions add column if not exists online_answers jsonb;

alter table public.submissions drop constraint if exists submissions_online_answers_array;
alter table public.submissions add constraint submissions_online_answers_array
  check (online_answers is null or jsonb_typeof(online_answers) = 'array');

comment on column public.submissions.online_answers is
  'Answers the student typed in the submission link page: [{number, answer}]. Null = photos only.';
