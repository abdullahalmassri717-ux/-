-- «نسيت رمزي؟» on the student link (owner's rule, 2026-12-09): a student may
-- find their code by typing their full name only the FIRST time. Once the code
-- was shown that way, or the student handed in a paper with it, they must use
-- the code (kept, or from the weekly report SMS, or from the teacher).
-- The teacher can allow it once more by setting this back to null.
alter table public.students add column if not exists code_known_at timestamptz;

comment on column public.students.code_known_at is
  'When the student first knew their code (shown by name on the link, or first paper sent with it). Null = may still find it by name once.';

-- Students who already handed in from the link know their code.
update public.students s
set code_known_at = x.first_at
from (
  select student_id, min(coalesce(submitted_at, created_at)) as first_at
  from public.submissions
  where source = 'student_link' and student_id is not null
  group by student_id
) x
where x.student_id = s.id and s.code_known_at is null;
