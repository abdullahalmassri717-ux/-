-- ورقة الامتحان كامتحان مدرسي حقيقي: الأسئلة الرئيسية (السؤال الأول، الثاني…)
-- لكل منها تعليمات، وتحتها بنود مرقّمة. كل بند يبقى سؤالاً يُصحَّح وحده
-- (صف في questions)، والبنود المتتالية التي لها نفس section تُطبع كسؤال رئيسي واحد.
-- section = سطر التعليمات، ثم (اختياري) نص القراءة أو الجدول المشترك في الأسطر التالية.
-- null = البند سؤال رئيسي وحده (كل الامتحانات القديمة).

alter table public.questions
  add column if not exists section text;

alter table public.questions
  drop constraint if exists questions_section_len;
alter table public.questions
  add constraint questions_section_len check (section is null or char_length(section) <= 4000);
