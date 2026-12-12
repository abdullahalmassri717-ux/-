-- لا رسائل لأولياء الأمور في الفترة التجريبية (قرار صاحب المشروع 2026-12-12).
-- رسائل التقارير (SMS أو واتساب) تُدفع من رصيد المنصة، فلا تُرسل لجهة لم تدفع
-- أول فاتورة بعد (نفس تعريف «في التجربة» في private.trial_quota).
-- رموز الدخول تبقى تعمل كالعادة.
--
-- 1) التقرير الأسبوعي لا يُجهَّز أصلاً لجهة في التجربة. فعند الاشتراك لا يخرج
--    سيل من تقارير قديمة: أول تقرير يُرسل هو تقرير الخميس التالي فقط.
-- 2) وظائف الخادم (_shared/whatsapp.ts) ترفض إرسال أي تقرير لجهة في التجربة،
--    حتى ما جُهّز قبل هذا التغيير، ويبقى في الانتظار.
-- المدرّس ما زال يستطيع الإرسال يدوياً من واتساب هاتفه (بلا تكلفة على المنصة).
create or replace function public.queue_weekly_reports(p_end timestamptz default now())
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_org record;
  v_count int := 0;
  v_rows int;
  v_d1 date := (p_end at time zone 'Asia/Gaza')::date;
begin
  for v_org in
    select o.id from public.organizations o
    where o.status = 'active' and o.weekly_reports_enabled
      and not coalesce((private.trial_quota(o.id) ->> 'in_trial')::boolean, false)
  loop
    insert into public.reports
      (organization_id, student_id, kind, recipient_phone, body, status, period_start, period_end, subject_id, created_by)
    select v_org.id, r.student_id, 'progress', r.parent_phone, r.body, 'queued', v_d1 - 6, v_d1, r.subject_id, null
    from private.weekly_report_rows(v_org.id, p_end, false) r
    where r.parent_phone is not null
    on conflict do nothing;
    get diagnostics v_rows = row_count;
    v_count := v_count + v_rows;
  end loop;
  return v_count;
end $$;
revoke execute on function public.queue_weekly_reports(timestamptz) from public, anon, authenticated;
grant execute on function public.queue_weekly_reports(timestamptz) to service_role;
