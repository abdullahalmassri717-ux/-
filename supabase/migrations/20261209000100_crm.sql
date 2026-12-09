-- =============================================================================
-- متابعة العملاء (CRM) في لوحة مدير المنصة — 2026-12-09
--
-- طلب صاحب المنصة:
--   * التسجيل لا يحتاج موافقة مدير المنصة: الجهة الجديدة تُفعَّل فوراً (مع الفترة التجريبية)،
--     لكن المدير يرى «مسجّل جديد» ويرسل له رسالة ترحيب جاهزة.
--   * تاريخ ميلاد اختياري للمدرّس، وتهنئة جاهزة في يوم ميلاده.
--   * متابعة الغائبين طويلاً، ومن تنتهي تجربته أو انتهت بلا دفع، برسائل تذكير جاهزة.
--   * تقسيم المسجّلين (في التجربة، انتهت تجربته، مشترك، غائب، مدرسة/مدرّس...) وملاحظات لكل شخص.
--
-- الإرسال نفسه من واتساب المدير الشخصي (رابط wa.me، لأن واتساب المنصة موقوف)
-- أو SMS من رصيد المنصة (وظيفة crm-sms). هنا نحفظ فقط سجل التواصل والملاحظات.
--
-- قسم صلاحيات جديد «crm» لطاقم الإدارة.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1) قسم صلاحية جديد: متابعة العملاء
-- ---------------------------------------------------------------------------
create or replace function private.admin_permission_keys()
returns text[] language sql immutable set search_path = '' as $$
  select array['orgs','finance','plans','quality','support','curricula','landing','settings','crm']::text[]
$$;

-- ---------------------------------------------------------------------------
-- 2) التسجيل بلا موافقة: الجهة الجديدة نشطة فوراً
-- ---------------------------------------------------------------------------
create or replace function public.create_organization(p_name text, p_type text, p_full_name text, p_device text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_org uuid;
  v_device text := case when p_device ~ '^[0-9a-zA-Z-]{8,64}$' then p_device end;
begin
  if v_uid is null then
    raise exception 'يجب تسجيل الدخول أولاً' using errcode = '42501';
  end if;

  insert into public.profiles (id, full_name)
  values (v_uid, nullif(trim(p_full_name), ''))
  on conflict (id) do update
    set full_name = coalesce(nullif(trim(excluded.full_name), ''), public.profiles.full_name);

  insert into public.organizations (name, kind, created_by, status, approved_at, signup_device)
  values (trim(p_name), p_type::public.org_kind, v_uid, 'active', now(), v_device)
  returning id into v_org;

  insert into public.memberships (organization_id, user_id, role, status)
  values (v_org, v_uid, 'owner', 'active');

  return v_org;
end $$;
revoke execute on function public.create_organization(text, text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text, text) to authenticated;

-- من سجّل قبل هذا التعديل وما زال ينتظر: يُفعَّل الآن وتبدأ تجربته من اليوم (كما كانت الموافقة تفعل).
do $$
declare
  v_days int := coalesce((select (value ->> 'days')::int from public.platform_settings where key = 'trial'), 14);
begin
  update public.subscriptions s
     set trial_ends_on = current_date + v_days, started_on = current_date, current_period_start = current_date
    from public.organizations o
   where o.id = s.organization_id and o.status = 'pending' and s.status = 'trial';
  update public.organizations set status = 'active', approved_at = coalesce(approved_at, now())
   where status = 'pending';
end $$;

-- إشعار فوري لطاقم المتابعة عند كل تسجيل جديد (بدل «بانتظار موافقتك»).
create or replace function private.notify_on_org_pending()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' and not new.is_demo then
    perform private.add_notification(s, null, 'crm_new', 'مسجّل جديد على دقة: أرسل له رسالة ترحيب',
      new.name || ' · ' || case new.kind when 'individual_teacher' then 'مدرّس خصوصي'
                                          when 'school' then 'مدرسة' else 'مركز تعليمي' end,
      '/admin/crm', 'crm_new:' || new.id::text)
    from private.staff_with('crm', 'orgs') s;
  elsif new.status = 'pending' and (tg_op = 'INSERT' or old.status is distinct from 'pending') then
    perform private.add_notification(s, null, 'org_pending', 'جهة جديدة بانتظار موافقتك',
      new.name, '/admin', 'org_pending:' || new.id::text)
    from private.staff_with('orgs') s;
  end if;
  return null;
exception when others then
  raise warning 'notify_on_org_pending: %', sqlerrm;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- 3) تاريخ الميلاد (اختياري) وآخر ظهور في المنصة
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists birth_date date;
alter table public.profiles add column if not exists last_seen_at timestamptz;
alter table public.profiles drop constraint if exists profiles_birth_date_check;
alter table public.profiles add constraint profiles_birth_date_check
  check (birth_date is null or (birth_date >= date '1930-01-01' and birth_date <= date '2015-12-31'));
grant update (full_name, birth_date) on public.profiles to authenticated;

-- يستدعيها التطبيق عند كل فتح (مرة كل نصف ساعة على الأكثر).
create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = '' as $$
  update public.profiles set last_seen_at = now()
   where id = (select auth.uid())
     and (last_seen_at is null or last_seen_at < now() - interval '30 minutes')
$$;
revoke execute on function public.touch_last_seen() from public, anon;
grant execute on function public.touch_last_seen() to authenticated;

-- ---------------------------------------------------------------------------
-- 4) سجل التواصل والملاحظات
--    kind: welcome ترحيب | birthday عيد ميلاد | inactive غائب | trial الفترة التجريبية | note ملاحظة | other رسالة أخرى
--    channel: whatsapp | sms | call | skip (تخطّي بلا رسالة) | note
-- ---------------------------------------------------------------------------
create table if not exists public.crm_events (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  organization_id uuid references public.organizations (id) on delete set null,
  kind            text not null check (kind in ('welcome', 'birthday', 'inactive', 'trial', 'note', 'other')),
  channel         text not null check (channel in ('whatsapp', 'sms', 'call', 'skip', 'note')),
  body            text check (body is null or length(body) <= 2000),
  created_by      uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now()
);
create index if not exists crm_events_user_idx on public.crm_events (user_id, created_at desc);

alter table public.crm_events enable row level security;
drop policy if exists crm_events_select on public.crm_events;
create policy crm_events_select on public.crm_events for select to authenticated
  using (private.admin_can('crm'));
drop policy if exists crm_events_insert on public.crm_events;
create policy crm_events_insert on public.crm_events for insert to authenticated
  with check (private.admin_can('crm') and created_by = (select auth.uid()));
-- الحذف للتراجع عن «أُرسلت» بالخطأ أو حذف ملاحظة.
drop policy if exists crm_events_delete on public.crm_events;
create policy crm_events_delete on public.crm_events for delete to authenticated
  using (private.admin_can('crm'));
revoke all on public.crm_events from anon;
grant select, insert, delete on public.crm_events to authenticated;

-- ---------------------------------------------------------------------------
-- 5) الإعدادات والرسائل الجاهزة (يعدّلها طاقم المتابعة من الشاشة نفسها)
--    المتغيرات: {الاسم} الاسم الأول، {الجهة}، {الأيام}، {الرابط}
-- ---------------------------------------------------------------------------
insert into public.platform_settings (key, value, is_public)
values ('crm', jsonb_build_object(
  'inactive_days', 14,
  'trial_soon_days', 3,
  'link', 'https://dequa.study',
  'templates', jsonb_build_object(
    'welcome_tutor', E'أهلاً {الاسم} 🌷\nنوّرت منصة دقة! حسابك جاهز وتقدر تبدأ فوراً: أضف طلابك، جهّز امتحانك، وصوّر الأوراق وخلّي دقة تصححها.\nإذا احتجت أي مساعدة احكيلي هون، أنا معك خطوة بخطوة.\n{الرابط}',
    'welcome_school', E'أهلاً {الاسم} 🌷\nسعداء بانضمام {الجهة} لمنصة دقة! الحساب جاهز: أضف الطلاب حسب الصفوف، ثم أضف المعلمين ووزّع عليهم الصفوف والمواد.\nبنحب نساعدكم بالتجهيز خطوة بخطوة، احكولي أي وقت يناسبكم.\n{الرابط}',
    'welcome_teacher', E'أهلاً {الاسم} 🌷\nأهلاً فيك ضمن فريق {الجهة} على منصة دقة. صفوفك وموادك جاهزة بحسابك، وإذا احتجت أي مساعدة بتجهيز امتحان أو تصحيح الأوراق احكيلي هون.\n{الرابط}',
    'birthday', E'كل عام وأنت بخير {الاسم} 🎉\nفريق دقة بيتمنالك سنة مليانة نجاح وفرح، ولطلابك علامات عالية 🌷',
    'inactive', E'مرحباً {الاسم} 👋\nاشتقنالك على دقة! صار لك {الأيام} يوم ما دخلت. إذا في شي واقف معك أو محتاج مساعدة بتجهيز امتحان أو رفع الأوراق، احكيلي وبساعدك.\n{الرابط}',
    'trial_soon', E'مرحباً {الاسم} 🌷\nفترتك التجريبية على دقة بتخلص بعد {الأيام} أيام. إذا عجبتك التجربة بتقدر تشترك من صفحة «الاشتراك» داخل المنصة، وإذا عندك أي سؤال أنا جاهز.\n{الرابط}',
    'trial_ended', E'مرحباً {الاسم} 🌷\nخلصت فترتك التجريبية على دقة. حابين نعرف رأيك بالتجربة 🙏 وإذا حاب تكمل، الاشتراك من صفحة «الاشتراك» داخل المنصة، وبياناتك كلها محفوظة.\n{الرابط}'
  )), false)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 6) قائمة الأشخاص مع حالتهم (مصدر واحد للشاشة وللملخص اليومي)
-- ---------------------------------------------------------------------------
create or replace function private.crm_people()
returns table (
  user_id uuid, full_name text, phone text, birth_date date, joined_at timestamptz, last_seen timestamptz,
  orgs jsonb, events jsonb,
  is_new boolean, needs_welcome boolean, welcome_kind text,
  birthday_in int, birthday_due boolean,
  inactive_days int, inactive_due boolean,
  trial_state text, trial_days int, trial_org uuid, trial_due boolean,
  paying boolean, segment text
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Gaza')::date;
  v_cfg jsonb := coalesce((select value from public.platform_settings where key = 'crm'), '{}'::jsonb);
  v_inactive int := greatest(3, coalesce((v_cfg ->> 'inactive_days')::int, 14));
  v_soon int := greatest(0, coalesce((v_cfg ->> 'trial_soon_days')::int, 3));
begin
  return query
  with m as (
    select mb.user_id, mb.role, mb.created_at as joined, o.id as org_id, o.name, o.kind, o.status,
           s.status as sub_status, s.trial_ends_on,
           exists (select 1 from public.invoices i
                    where i.organization_id = o.id and i.status = 'paid' and i.amount > 0) as paid,
           (select count(*) from public.students st where st.organization_id = o.id and st.status = 'active')::int as students,
           (select count(*) from public.submissions sb
             where sb.organization_id = o.id and sb.created_at > now() - interval '30 days')::int as papers_30d
      from public.memberships mb
      join public.organizations o on o.id = mb.organization_id
      left join lateral (select ss.status::text as status, ss.trial_ends_on from public.subscriptions ss
                          where ss.organization_id = o.id order by ss.created_at desc limit 1) s on true
     where mb.status = 'active' and not o.is_demo
  ),
  p as (
    select pr.id, pr.full_name, pr.phone, pr.birth_date, pr.created_at,
           greatest(pr.last_seen_at, (select u.last_sign_in_at from auth.users u where u.id = pr.id)) as seen
      from public.profiles pr
     where exists (select 1 from m where m.user_id = pr.id)
       and not exists (select 1 from public.platform_admins a where a.user_id = pr.id)
  ),
  base as (
    select p.*,
           (select jsonb_agg(jsonb_build_object(
                      'id', m.org_id, 'name', m.name, 'kind', m.kind, 'role', m.role, 'status', m.status,
                      'sub_status', m.sub_status, 'trial_ends_on', m.trial_ends_on, 'paid', m.paid,
                      'students', m.students, 'papers_30d', m.papers_30d) order by m.joined)
              from m where m.user_id = p.id) as orgs,
           (select coalesce(jsonb_agg(jsonb_build_object(
                      'id', e.id, 'kind', e.kind, 'channel', e.channel, 'body', e.body, 'at', e.created_at,
                      'by', (select bp.full_name from public.profiles bp where bp.id = e.created_by)) order by e.created_at desc), '[]'::jsonb)
              from (select * from public.crm_events e0 where e0.user_id = p.id order by e0.created_at desc limit 15) e) as events,
           -- أول جهة يملكها الشخص، وإلا أول جهة يعمل فيها
           (select m.kind::text from m where m.user_id = p.id order by (m.role = 'owner') desc, m.joined limit 1) as main_kind,
           (select m.role::text from m where m.user_id = p.id order by (m.role = 'owner') desc, m.joined limit 1) as main_role,
           exists (select 1 from m where m.user_id = p.id and m.paid) as paid_any,
           -- أقرب تجربة لجهة يملكها ولم تُدفع
           t.org_id as t_org, t.trial_ends_on as t_end,
           case when p.birth_date is not null then
             (select case when nb < v_today then (nb + interval '1 year')::date else nb end
                from (select (p.birth_date + make_interval(years => extract(year from v_today)::int - extract(year from p.birth_date)::int))::date as nb) x)
           end as next_bd
      from p
      left join lateral (
        select m.org_id, m.trial_ends_on from m
         where m.user_id = p.id and m.role = 'owner' and not m.paid and m.trial_ends_on is not null
           and m.trial_ends_on >= v_today - 60
         order by m.trial_ends_on desc limit 1) t on true
  ),
  calc as (
    select b.*, coalesce(b.seen, b.created_at) as seen_or_joined
      from base b
  )
  select c.id, c.full_name, c.phone, c.birth_date, c.created_at, c.seen, c.orgs, c.events,
         c.created_at > now() - interval '14 days',
         -- ترحيب: من انضم خلال آخر 60 يوماً ولم نرحّب به بعد
         c.created_at > now() - interval '60 days'
           and not exists (select 1 from public.crm_events e where e.user_id = c.id and e.kind = 'welcome'),
         case when c.main_role = 'teacher' then 'welcome_teacher'
              when c.main_kind = 'individual_teacher' then 'welcome_tutor' else 'welcome_school' end,
         (c.next_bd - v_today),
         c.next_bd is not null and c.next_bd - v_today between 0 and 7
           and not exists (select 1 from public.crm_events e where e.user_id = c.id and e.kind = 'birthday'
                            and e.created_at > (c.next_bd - 20)::timestamptz),
         (v_today - (c.seen_or_joined at time zone 'Asia/Gaza')::date),
         c.seen_or_joined < now() - make_interval(days => v_inactive)
           and not exists (select 1 from public.crm_events e where e.user_id = c.id and e.kind = 'inactive'
                            and e.created_at > c.seen_or_joined and e.created_at > now() - interval '30 days'),
         case when c.t_end is null then null when c.t_end >= v_today then 'trial' else 'ended' end,
         (c.t_end - v_today),
         c.t_org,
         c.t_end is not null and (
           (c.t_end >= v_today and c.t_end - v_today <= v_soon
              and not exists (select 1 from public.crm_events e where e.user_id = c.id and e.kind = 'trial'
                               and e.created_at > (c.t_end - v_soon - 1)::timestamptz))
           or (c.t_end < v_today
              and not exists (select 1 from public.crm_events e where e.user_id = c.id and e.kind = 'trial'
                               and e.created_at >= c.t_end::timestamptz))),
         c.paid_any,
         case when c.main_role = 'teacher' then 'school_teacher'
              when c.main_kind = 'individual_teacher' then 'tutor' else 'school' end
    from calc c;
end $$;
revoke execute on function private.crm_people() from public, anon, authenticated;

-- الشاشة: الأشخاص + الإعدادات والرسائل الجاهزة.
create or replace function public.admin_crm_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.admin_can('crm') then
    raise exception 'هذا القسم لطاقم متابعة العملاء فقط' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'settings', coalesce((select value from public.platform_settings where key = 'crm'), '{}'::jsonb),
    'today', (now() at time zone 'Asia/Gaza')::date,
    'people', coalesce((select jsonb_agg(to_jsonb(x) order by x.joined_at desc) from private.crm_people() x), '[]'::jsonb));
end $$;
revoke execute on function public.admin_crm_overview() from public, anon;
grant execute on function public.admin_crm_overview() to authenticated;

-- حفظ الرسائل الجاهزة وأيام المتابعة.
create or replace function public.admin_crm_save_settings(p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.admin_can('crm') then
    raise exception 'هذا القسم لطاقم متابعة العملاء فقط' using errcode = '42501';
  end if;
  if jsonb_typeof(p_value) <> 'object' or jsonb_typeof(p_value -> 'templates') <> 'object'
     or coalesce((p_value ->> 'inactive_days')::int, 0) not between 3 and 365
     or coalesce((p_value ->> 'trial_soon_days')::int, -1) not between 0 and 30 then
    raise exception 'إعدادات غير صالحة' using errcode = '22023';
  end if;
  insert into public.platform_settings (key, value, is_public, updated_by)
  values ('crm', p_value, false, (select auth.uid()))
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;
revoke execute on function public.admin_crm_save_settings(jsonb) from public, anon;
grant execute on function public.admin_crm_save_settings(jsonb) to authenticated;

-- رقم الشخص لإرسال SMS من الخادم (وظيفة crm-sms تستدعيها باسم المدير نفسه).
create or replace function public.admin_crm_phone(p_user uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.admin_can('crm') then
    raise exception 'هذا القسم لطاقم متابعة العملاء فقط' using errcode = '42501';
  end if;
  return (select phone from public.profiles where id = p_user);
end $$;
revoke execute on function public.admin_crm_phone(uuid) from public, anon;
grant execute on function public.admin_crm_phone(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 7) ملخص صباحي لطاقم المتابعة: كم شخصاً يحتاج رسالة اليوم
-- ---------------------------------------------------------------------------
create or replace function private.crm_daily_digest()
returns void language plpgsql security definer set search_path = '' as $$
declare
  w int; b int; i int; t int;
  v_body text;
begin
  select count(*) filter (where needs_welcome),
         count(*) filter (where birthday_due),
         count(*) filter (where inactive_due),
         count(*) filter (where trial_due)
    into w, b, i, t
    from private.crm_people();
  if w + b + i + t = 0 then
    return;
  end if;
  v_body := concat_ws(' · ',
    case when w > 0 then 'ترحيب: ' || w end,
    case when b > 0 then 'أعياد ميلاد: ' || b end,
    case when t > 0 then 'الفترة التجريبية: ' || t end,
    case when i > 0 then 'غائبون: ' || i end);
  perform private.add_notification(s, null, 'crm_digest', 'رسائل المتابعة الجاهزة لليوم', v_body,
    '/admin/crm', 'crm_digest:' || (now() at time zone 'Asia/Gaza')::date::text)
  from private.staff_with('crm') s;
exception when others then
  raise warning 'crm_daily_digest: %', sqlerrm;
end $$;
revoke execute on function private.crm_daily_digest() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- 06:00 UTC = 8 صباحاً بتوقيت غزة شتاءً
    execute $cmd$select cron.schedule('daqa-crm-digest', '0 6 * * *', 'select private.crm_daily_digest()')$cmd$;
  end if;
exception when others then
  raise warning 'crm digest schedule not created: %', sqlerrm;
end $$;
