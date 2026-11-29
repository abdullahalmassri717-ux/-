-- «تدريب الذكاء على مصادري»: كل مدرّس يضيف مصادره الخاصة (ملخصات، أوراق عمل،
-- ملاحظات، امتحانات سابقة) مربوطة بمادة وبدروس منها، فيعتمد عليها الذكاء
-- الاصطناعي عند توليد الأسئلة إضافة لمحتوى المنهاج.
--
-- نحفظ النص المستخرج فقط، لا الملف الأصلي: لا يستهلك مساحة التخزين، ويدخل في
-- النسخة الاحتياطية اليومية مع قاعدة البيانات، والمدرّس يرى ما يقرؤه الذكاء ويعدّله.
--
-- المصدر خاص بصاحبه فقط (حتى مدير المدرسة لا يراه)، وداخل الجهة التي أضافه فيها.
create table if not exists public.teacher_sources (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  user_id          uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  subject_id       uuid not null references public.subjects (id) on delete cascade,
  -- فارغة = المصدر للمادة كلها.
  lesson_ids       uuid[] not null default '{}',
  title            text not null check (length(btrim(title)) between 1 and 200),
  kind             text not null default 'summary' check (kind in ('summary', 'worksheet', 'notes', 'exam', 'other')),
  -- من أين جاء النص: ملف نصي/PDF/Word، أو قراءة صور بالذكاء الاصطناعي، أو كتابة يدوية.
  origin           text not null default 'typed' check (origin in ('typed', 'file', 'ai_read')),
  file_name        text check (file_name is null or length(file_name) <= 200),
  content          text not null check (length(btrim(content)) between 1 and 60000),
  use_in_generation boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists teacher_sources_owner_idx on public.teacher_sources (user_id, organization_id, subject_id);

alter table public.teacher_sources enable row level security;
drop policy if exists teacher_sources_own on public.teacher_sources;
create policy teacher_sources_own on public.teacher_sources for all to authenticated
  using (user_id = (select auth.uid()) and private.is_org_member(organization_id))
  with check (user_id = (select auth.uid()) and private.is_org_member(organization_id));
revoke all on public.teacher_sources from anon;

-- حد لكل مدرّس في كل جهة (يحمي قاعدة البيانات المجانية من الامتلاء).
-- القيمة من الإعدادات: teacher_sources.max_per_teacher (الافتراضي 60).
insert into public.platform_settings (key, value, is_public)
values ('teacher_sources', '{"max_per_teacher": 60, "max_chars": 60000}', false)
on conflict (key) do nothing;

create or replace function private.teacher_sources_guard()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_limit int;
  v_count int;
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    -- لا يُنقل مصدر لمدرّس آخر أو جهة أخرى.
    new.user_id := old.user_id;
    new.organization_id := old.organization_id;
    return new;
  end if;
  select coalesce((value->>'max_per_teacher')::int, 60) into v_limit
    from public.platform_settings where key = 'teacher_sources';
  select count(*) into v_count from public.teacher_sources
    where user_id = new.user_id and organization_id = new.organization_id;
  if v_count >= coalesce(v_limit, 60) then
    raise exception 'وصلت للحد الأقصى من المصادر (%). احذف مصدراً قديماً أولاً.', coalesce(v_limit, 60)
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists teacher_sources_guard on public.teacher_sources;
create trigger teacher_sources_guard
  before insert or update on public.teacher_sources
  for each row execute function private.teacher_sources_guard();
