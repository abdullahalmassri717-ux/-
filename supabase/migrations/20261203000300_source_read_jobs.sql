-- ============================================================================
-- قراءة كتب المدرّس المصوّرة على الخادم (طلب صاحب المشروع 2026-12-03):
-- كانت القراءة تجري في جوال المدرّس فتتوقف إذا خرج من المنصة أو أقفل الشاشة.
-- الآن يرفع المتصفح الملف مقسوماً لقطع صغيرة (6 صفحات لكل قطعة) إلى تخزين خاص،
-- ويقرؤها الخادم قطعة قطعة، ويكمل وحده كل دقيقة حتى ينتهي، ثم يحفظ النص مصادرَ
-- (أجزاء إن كان طويلاً) ويحذف الملف ويرسل إشعاراً للمدرّس.
-- الملف الأصلي لا يبقى: يُحذف بعد القراءة (أو بعد 7 أيام إن فشلت).
-- ============================================================================

create table if not exists public.source_read_jobs (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  user_id           uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  subject_id        uuid not null references public.subjects (id) on delete cascade,
  lesson_ids        uuid[] not null default '{}',
  title             text not null check (length(btrim(title)) between 1 and 200),
  kind              text not null default 'summary' check (kind in ('summary', 'worksheet', 'notes', 'exam', 'other')),
  file_name         text check (file_name is null or length(file_name) <= 200),
  use_in_generation boolean not null default true,
  -- القطع بالترتيب: [{ "files": ["<org>/<user>/<job>/0-0.pdf"], "from": 1, "pages": 6 }, ...]
  chunks            jsonb not null check (jsonb_typeof(chunks) = 'array' and jsonb_array_length(chunks) between 1 and 60),
  total_pages       int not null check (total_pages between 1 and 300),
  -- نص كل قطعة بعد قراءتها: { "0": "...", "1": "" } (فارغ = غير مقروءة)
  texts             jsonb not null default '{}'::jsonb,
  pages_done        int not null default 0,
  status            text not null default 'uploading' check (status in ('uploading', 'queued', 'reading', 'done', 'failed')),
  error             text,
  attempts          int not null default 0,
  lease_until       timestamptz,
  source_ids        uuid[] not null default '{}',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists source_read_jobs_user_idx on public.source_read_jobs (user_id, created_at desc);
create index if not exists source_read_jobs_active_idx on public.source_read_jobs (status, lease_until) where status in ('queued', 'reading');

alter table public.source_read_jobs enable row level security;
revoke all on public.source_read_jobs from anon, authenticated;
grant select, insert, delete on public.source_read_jobs to authenticated;

-- المدرّس يرى طلباته فقط، وينشئها لنفسه بحالة «يُرفع» فقط، ويحذفها (إلغاء).
-- النص والتقدّم والحالة يكتبها الخادم وحده.
drop policy if exists source_read_jobs_select on public.source_read_jobs;
create policy source_read_jobs_select on public.source_read_jobs for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists source_read_jobs_insert on public.source_read_jobs;
create policy source_read_jobs_insert on public.source_read_jobs for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and private.is_org_member(organization_id)
    and status = 'uploading' and texts = '{}'::jsonb and pages_done = 0 and source_ids = '{}'
  );
-- أثناء الرفع فقط: يكتب المتصفح أسماء الملفات التي رفعها لكل قطعة.
grant update (chunks) on public.source_read_jobs to authenticated;
drop policy if exists source_read_jobs_update on public.source_read_jobs;
create policy source_read_jobs_update on public.source_read_jobs for update to authenticated
  using (user_id = (select auth.uid()) and status = 'uploading')
  with check (user_id = (select auth.uid()) and status = 'uploading');
drop policy if exists source_read_jobs_delete on public.source_read_jobs;
create policy source_read_jobs_delete on public.source_read_jobs for delete to authenticated
  using (user_id = (select auth.uid()));

-- حدود تحمي التكلفة: 3 كتب قيد القراءة معاً، و1000 صفحة في اليوم لكل مدرّس.
create or replace function private.source_read_jobs_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.source_read_jobs j
       where j.user_id = new.user_id and j.status in ('uploading', 'queued', 'reading')) >= 3 then
    raise exception 'تُقرأ الآن 3 كتب. انتظر حتى ينتهي أحدها ثم أضف الكتاب.' using errcode = 'check_violation';
  end if;
  if coalesce((select sum(j.total_pages) from public.source_read_jobs j
       where j.user_id = new.user_id and j.created_at > now() - interval '24 hours'), 0) + new.total_pages > 1000 then
    raise exception 'وصلت لحد قراءة الكتب المصوّرة اليوم (1000 صفحة). أكمل غداً.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists source_read_jobs_guard on public.source_read_jobs;
create trigger source_read_jobs_guard before insert on public.source_read_jobs
  for each row execute function private.source_read_jobs_guard();

-- يحفظ نص قطعة واحدة (للخادم فقط). القطع تُقرأ بالتوازي فنضيفها بدمج ذرّي.
create or replace function public.save_source_read_chunk(p_job uuid, p_index int, p_text text, p_pages int)
returns void language sql security definer set search_path = '' as $$
  update public.source_read_jobs
     set texts = texts || jsonb_build_object(p_index::text, coalesce(p_text, '')),
         pages_done = case when texts ? p_index::text then pages_done else pages_done + greatest(p_pages, 0) end,
         lease_until = greatest(lease_until, now() + interval '2 minutes'),
         error = null,
         updated_at = now()
   where id = p_job
$$;
revoke execute on function public.save_source_read_chunk(uuid, int, text, int) from public, anon, authenticated;
grant execute on function public.save_source_read_chunk(uuid, int, text, int) to service_role;

-- يحجز طلباً ليقرأه خادم واحد فقط (حتى ينتهي وقت الحجز).
create or replace function public.claim_source_read_jobs(p_job uuid default null, p_limit int default 2)
returns setof uuid language plpgsql security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select j.id from public.source_read_jobs j
     where j.status in ('queued', 'reading')
       and (j.lease_until is null or j.lease_until < now())
       and (p_job is null or j.id = p_job)
     order by j.created_at
     limit greatest(1, least(p_limit, 5))
     for update skip locked
  )
  update public.source_read_jobs j
     set status = 'reading', lease_until = now() + interval '3 minutes', updated_at = now()
    from picked where j.id = picked.id
  returning j.id;
end $$;
revoke execute on function public.claim_source_read_jobs(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_source_read_jobs(uuid, int) to service_role;

-- ---------------------------------------------------------------------------
-- التخزين المؤقت للملفات: <org_id>/<user_id>/<job_id>/<n>.pdf|jpg
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('source-uploads', 'source-uploads', false, 20971520, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "source uploads: own" on storage.objects;
create policy "source uploads: own" on storage.objects for all to authenticated
  using (bucket_id = 'source-uploads'
         and (storage.foldername(name))[2] = (select auth.uid())::text
         and private.is_org_member(private.try_uuid((storage.foldername(name))[1])))
  with check (bucket_id = 'source-uploads'
         and (storage.foldername(name))[2] = (select auth.uid())::text
         and private.is_org_member(private.try_uuid((storage.foldername(name))[1])));

-- ---------------------------------------------------------------------------
-- كل دقيقة: إن كان هناك كتاب ينتظر أو توقفت قراءته، نوقظ وظيفة الخادم.
-- ---------------------------------------------------------------------------
create or replace function private.run_source_reads()
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_url text;
  v_token text;
begin
  select value into v_url from private.app_secrets where name = 'functions_url';
  select value into v_token from private.app_secrets where name = 'weekly_reports_token';
  if v_url is null or to_regnamespace('net') is null then
    return;
  end if;
  if not exists (
    select 1 from public.source_read_jobs j
     where (j.status in ('queued', 'reading') and (j.lease_until is null or j.lease_until < now()))
        or (j.status in ('done', 'failed', 'uploading') and j.updated_at < now() - interval '7 days')
  ) then
    return;
  end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3)'
    using v_url || '/read-sources',
          jsonb_build_object('Content-Type', 'application/json', 'x-daqa-cron', v_token),
          '{}'::jsonb;
end $$;
revoke execute on function private.run_source_reads() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute $cmd$select cron.schedule('daqa-source-reads', '* * * * *', 'select private.run_source_reads()')$cmd$;
  end if;
exception when others then
  raise warning 'source reads schedule not created: %', sqlerrm;
end $$;
