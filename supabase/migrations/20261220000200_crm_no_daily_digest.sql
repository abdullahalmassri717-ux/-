-- طلب صاحب المنصة: لا تذكير يومي بمتابعة العملاء إطلاقاً.
-- نوقف الملخص الصباحي «رسائل المتابعة الجاهزة لليوم». شاشة «المتابعة» تبقى كما هي،
-- وإشعار التسجيل الجديد (مرة واحدة عند كل تسجيل) يبقى.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'daqa-crm-digest';
  end if;
exception when others then
  raise warning 'crm digest unschedule: %', sqlerrm;
end $$;

-- احتياط: لو استُدعيت الدالة من أي مكان، لا ترسل شيئاً.
create or replace function private.crm_daily_digest()
returns void language plpgsql security definer set search_path = '' as $$
begin
  return;
end $$;
revoke execute on function private.crm_daily_digest() from public, anon, authenticated;

-- إزالة إشعارات الملخص القديمة غير المقروءة من الجرس.
update public.notifications set read_at = now() where kind = 'crm_digest' and read_at is null;
