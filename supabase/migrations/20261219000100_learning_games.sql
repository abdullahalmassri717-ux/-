-- ============================================================================
-- دقة — الألعاب التعليمية.
--
-- المدرّس يختار مجموعة ودروساً ونوع لعبة (سلّم الأسئلة، الحروف، سباق السيارات،
-- الركض، الحلوى). الذكاء الاصطناعي يكتب محتوى اللعبة من الدروس (أسئلة اختيار
-- قصيرة + مصطلحات مع تلميح) والمدرّس يراجعه ويحفظه.
--
-- تُلعب اللعبة:
--   (أ) في الصف على جوال/شاشة المدرّس بفرق (تُحفظ النتيجة باسم الفرق فقط)،
--   (ب) في البيت من رابط /g/<code> على جوال الأهل، بعد رمز الطالب (4 أرقام).
-- كل لعبة تحفظ: الدرجة، ولكل سؤال هل أصاب الطالب أم لا، فيعرف المدرّس أين الضعف.
--
-- الطالب لا يملك حساباً: الرابط يمر بوظيفة الخادم student-game فقط، ولا يُعرض
-- فيه أي اسم طالب آخر.
-- ============================================================================

create table if not exists public.learning_games (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  group_id         uuid not null,
  subject_id       uuid references public.subjects (id) on delete set null,
  lesson_ids       uuid[] not null default '{}',
  title            text not null check (length(btrim(title)) between 1 and 200),
  game_type        text not null check (game_type in ('ladder', 'letters', 'race', 'runner', 'candy')),
  -- { questions: [{ text, options[], correct, lessonId, difficulty, explain }], words: [{ word, clue, lessonId }] }
  content          jsonb not null check (jsonb_typeof(content) = 'object' and pg_column_size(content) < 200000),
  play_code        text unique,
  -- رابط البيت مفتوح أم مغلق (المدرّس يغلقه متى شاء).
  link_open        boolean not null default true,
  created_by       uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at       timestamptz not null default now(),
  foreign key (group_id, organization_id) references public.groups (id, organization_id) on delete cascade
);
create index if not exists learning_games_group_idx on public.learning_games (organization_id, group_id, created_at desc);

-- رمز الرابط (10 أحرف بلا أحرف متشابهة)، مثل رابط التسليم.
create or replace function private.assign_game_code()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_alphabet constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
  v_code text;
begin
  if tg_op = 'UPDATE' then
    -- لا تُنقل لعبة لجهة أخرى ولا يتغير رابطها.
    new.organization_id := old.organization_id;
    new.play_code := old.play_code;
    new.created_by := old.created_by;
    return new;
  end if;
  loop
    select string_agg(substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::int, 1), '')
      into v_code from generate_series(1, 10);
    exit when not exists (select 1 from public.learning_games where play_code = v_code)
      and not exists (select 1 from public.assessments where submission_code = v_code);
  end loop;
  new.play_code := v_code;
  return new;
end $$;
drop trigger if exists learning_games_code on public.learning_games;
create trigger learning_games_code before insert or update on public.learning_games
  for each row execute function private.assign_game_code();

alter table public.learning_games enable row level security;
drop policy if exists learning_games_access on public.learning_games;
create policy learning_games_access on public.learning_games for all to authenticated
  using (organization_id in (select private.managed_org_ids()) or group_id in (select private.taught_group_ids()))
  with check (organization_id in (select private.managed_org_ids()) or group_id in (select private.taught_group_ids()));
revoke all on public.learning_games from anon;

-- كل مرة لُعبت فيها اللعبة.
create table if not exists public.learning_game_plays (
  id               uuid primary key default gen_random_uuid(),
  game_id          uuid not null references public.learning_games (id) on delete cascade,
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  -- في البيت: الطالب. في الصف: فارغ (اللعب بالفرق).
  student_id       uuid,
  mode             text not null check (mode in ('home', 'class')),
  -- في الصف: [{ name, score }]
  teams            jsonb check (teams is null or (jsonb_typeof(teams) = 'array' and jsonb_array_length(teams) <= 8)),
  score            int not null default 0 check (score >= 0),
  total            int not null default 0 check (total >= 0),
  -- [{ kind: 'q' | 'w', i: رقم السؤال/الكلمة في المحتوى, ok: true|false }]
  results          jsonb not null default '[]' check (jsonb_typeof(results) = 'array' and jsonb_array_length(results) <= 400),
  duration_seconds int check (duration_seconds is null or duration_seconds between 0 and 86400),
  created_at       timestamptz not null default now(),
  foreign key (student_id, organization_id) references public.students (id, organization_id) on delete cascade
);
create index if not exists learning_game_plays_game_idx on public.learning_game_plays (game_id, created_at desc);

-- جهة اللعبة هي جهة النتيجة دائماً.
create or replace function private.learning_game_play_org()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select g.organization_id into new.organization_id from public.learning_games g where g.id = new.game_id;
  if new.organization_id is null then
    raise exception 'game not found';
  end if;
  return new;
end $$;
drop trigger if exists learning_game_plays_org on public.learning_game_plays;
create trigger learning_game_plays_org before insert on public.learning_game_plays
  for each row execute function private.learning_game_play_org();

alter table public.learning_game_plays enable row level security;
-- المدرّس يقرأ نتائج ألعابه، ويحفظ لعب الصف (بلا طالب) من جواله.
drop policy if exists learning_game_plays_select on public.learning_game_plays;
create policy learning_game_plays_select on public.learning_game_plays for select to authenticated
  using (game_id in (select g.id from public.learning_games g
                     where g.organization_id in (select private.managed_org_ids())
                        or g.group_id in (select private.taught_group_ids())));
drop policy if exists learning_game_plays_class_insert on public.learning_game_plays;
create policy learning_game_plays_class_insert on public.learning_game_plays for insert to authenticated
  with check (mode = 'class' and student_id is null
              and game_id in (select g.id from public.learning_games g
                              where g.organization_id in (select private.managed_org_ids())
                                 or g.group_id in (select private.taught_group_ids())));
drop policy if exists learning_game_plays_delete on public.learning_game_plays;
create policy learning_game_plays_delete on public.learning_game_plays for delete to authenticated
  using (game_id in (select g.id from public.learning_games g
                     where g.organization_id in (select private.managed_org_ids())
                        or g.group_id in (select private.taught_group_ids())));
revoke all on public.learning_game_plays from anon;
grant select, insert, delete on public.learning_game_plays to authenticated;
grant select, insert, update, delete on public.learning_games to authenticated;

-- محاولات الرمز الخاطئ على رابط اللعبة (حماية من التخمين). الخادم فقط.
create table if not exists public.learning_game_attempts (
  id           bigint generated always as identity primary key,
  game_id      uuid not null references public.learning_games (id) on delete cascade,
  client_hash  text not null,
  succeeded    boolean not null,
  created_at   timestamptz not null default now()
);
create index if not exists learning_game_attempts_idx on public.learning_game_attempts (game_id, client_hash, created_at desc);
alter table public.learning_game_attempts enable row level security;
revoke all on public.learning_game_attempts from anon, authenticated;
