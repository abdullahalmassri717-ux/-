-- ============================================================================
-- دقة — إشعار الجوال يصل فوراً (2026-12-04)
--
-- قبل: إشعار الجوال كان ينتظر جدول كل 10 دقائق، ولا يُرسل شيء ليلاً (8 مساءً – 8 صباحاً)،
-- فإشعار مثل «انتهت قراءة الكتاب» أو «ردّ الدعم الفني» كان يظهر في الجرس فقط.
-- الآن: كل إشعار جديد يوقظ وظيفة الخادم push فوراً (خلال ثوانٍ) في أي ساعة.
-- التذكيرات المجدولة (أوراق متأخرة، رابط يُغلق…) ما زالت تُنشأ نهاراً فقط.
-- جدول كل 10 دقائق يبقى احتياطاً لأي إشعار فات.
-- ============================================================================

-- 1) حجز الإشعارات غير المرسلة: في أي ساعة (لا قيد ليلي).
create or replace function public.claim_pending_pushes(p_limit int default 200)
returns table (notification_id uuid, kind text, title text, body text, link text,
               subscription_id uuid, endpoint text, p256dh text, auth text)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select n.id from public.notifications n
    where n.pushed_at is null and n.created_at > now() - interval '24 hours'
    order by n.created_at
    limit greatest(1, least(p_limit, 500))
    for update skip locked
  ), marked as (
    update public.notifications n set pushed_at = now()
    from picked where n.id = picked.id
    returning n.id, n.user_id, n.kind, n.title, n.body, n.link, n.read_at
  )
  select m.id, m.kind, m.title, m.body, m.link, ps.id, ps.endpoint, ps.p256dh, ps.auth
  from marked m join public.push_subscriptions ps on ps.user_id = m.user_id
  where m.read_at is null;
end $$;
revoke execute on function public.claim_pending_pushes(int) from public, anon, authenticated;
grant execute on function public.claim_pending_pushes(int) to service_role;

-- 2) إيقاظ وظيفة الخادم push (طلب واحد، لا ينتظر الرد).
create or replace function private.wake_push()
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_url text;
  v_token text;
begin
  select value into v_url from private.app_secrets where name = 'functions_url';
  select value into v_token from private.app_secrets where name = 'weekly_reports_token';
  if v_url is null or v_token is null or to_regnamespace('net') is null then
    return;
  end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3)'
    using v_url || '/push',
          jsonb_build_object('Content-Type', 'application/json', 'x-daqa-cron', v_token),
          '{}'::jsonb;
end $$;
revoke execute on function private.wake_push() from public, anon, authenticated;

-- 3) عند إضافة إشعارات جديدة: إن كان لأصحابها جهاز مفعّل، أيقظ push فوراً.
--    مرة واحدة لكل عملية إضافة (لا لكل صف). الطلب يُنفَّذ بعد حفظ العملية.
--    أي خطأ هنا لا يمنع حفظ الإشعار (الجدول الاحتياطي يرسله لاحقاً).
create or replace function private.push_on_new_notifications()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    if exists (
      select 1 from new_rows n join public.push_subscriptions ps on ps.user_id = n.user_id
      where n.pushed_at is null and n.read_at is null
    ) then
      perform private.wake_push();
    end if;
  exception when others then
    raise warning 'push wake failed: %', sqlerrm;
  end;
  return null;
end $$;
revoke execute on function private.push_on_new_notifications() from public, anon, authenticated;

drop trigger if exists notifications_push_now on public.notifications;
create trigger notifications_push_now
  after insert on public.notifications
  referencing new table as new_rows
  for each statement execute function private.push_on_new_notifications();

-- 4) الجدول الاحتياطي كل 10 دقائق: التذكيرات تُنشأ نهاراً فقط، والإرسال في أي ساعة.
create or replace function private.run_notifications()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if private.is_notify_daytime() and extract(minute from now()) < 10 then
    perform public.generate_notifications();
  end if;
  if not exists (
    select 1 from public.notifications n
    where n.pushed_at is null and n.created_at > now() - interval '24 hours'
  ) then
    return;
  end if;
  if not exists (
    select 1 from public.notifications n join public.push_subscriptions ps on ps.user_id = n.user_id
    where n.pushed_at is null and n.created_at > now() - interval '24 hours'
  ) then
    -- لا أجهزة لأصحابها: علّمها حتى لا نعيد الفحص كل مرة.
    update public.notifications set pushed_at = now()
    where pushed_at is null and created_at > now() - interval '24 hours';
    return;
  end if;
  perform private.wake_push();
end $$;
revoke execute on function private.run_notifications() from public, anon, authenticated;
