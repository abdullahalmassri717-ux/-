-- واجب خاص ببعض طلاب المجموعة (مثل الواجب العلاجي للطلاب الضعاف).
-- student_ids = null يعني كل طلاب المجموعة (كما كان).
-- رابط التسليم يقبل فقط هؤلاء الطلاب، وعدّاد «لم يسلّموا» يحسبهم فقط.
alter table public.assessments add column if not exists student_ids uuid[];
alter table public.assessments drop constraint if exists assessments_student_ids_size;
alter table public.assessments add constraint assessments_student_ids_size
  check (student_ids is null or cardinality(student_ids) between 1 and 1000);

-- تنبيه «الرابط يُغلق قريباً»: يعدّ فقط الطلاب المطلوب منهم الواجب.
create or replace function public.generate_notifications()
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_day text := to_char(private.gaza_now(), 'YYYY-MM-DD');
  v_before int;
  v_after int;
begin
  if not private.is_notify_daytime() then
    return 0;
  end if;
  select count(*) into v_before from public.notifications where created_at > now() - interval '1 minute';

  -- (1) أوراق تنتظر الاعتماد منذ أكثر من 24 ساعة — تذكير واحد يومياً لكل معلم في كل جهة.
  perform private.add_notification(t.user_id, t.organization_id, 'review_overdue',
    'أوراق تنتظر اعتمادك',
    'لديك ' || count(*) || ' ورقة تنتظر اعتمادك منذ أكثر من يوم. الطلاب وأولياء الأمور ينتظرون النتائج.',
    private.notify_link('/app/review', t.organization_id),
    'review_overdue:' || t.organization_id::text || ':' || v_day)
  from public.submissions s
  join private.assessment_teachers() t on t.assessment_id = s.assessment_id
  where s.status = 'needs_review'
    and coalesce(s.graded_at, s.updated_at) < now() - interval '24 hours'
  group by t.user_id, t.organization_id;

  -- (2) أوراق جديدة جاهزة للمراجعة — مرة يومياً لكل امتحان.
  perform private.add_notification(t.user_id, t.organization_id, 'ready_for_review',
    'أوراق جاهزة للمراجعة',
    'انتهى تصحيح ' || count(*) || ' ورقة من «' || a.title || '» وهي جاهزة لمراجعتك واعتمادها.',
    private.notify_link('/app/review', t.organization_id),
    'ready:' || a.id::text || ':' || v_day)
  from public.submissions s
  join public.assessments a on a.id = s.assessment_id
  join private.assessment_teachers() t on t.assessment_id = s.assessment_id
  where s.status = 'needs_review'
    and s.graded_at > now() - interval '12 hours'
  group by t.user_id, t.organization_id, a.id, a.title;

  -- (3) أوراق فشل تصحيحها بعد كل المحاولات التلقائية.
  perform private.add_notification(t.user_id, t.organization_id, 'grading_failed',
    'أوراق لم نتمكن من تصحيحها',
    count(*) || ' ورقة من «' || a.title || '» لم يتمكن التصحيح الآلي من قراءتها. افتحها وصحّحها يدوياً أو أعد رفعها.',
    private.notify_link('/app/review', t.organization_id),
    'failed:' || a.id::text || ':' || v_day)
  from public.submissions s
  join public.assessments a on a.id = s.assessment_id
  join private.assessment_teachers() t on t.assessment_id = s.assessment_id
  where s.status = 'failed' and s.auto_grade_attempts >= 3
    and s.updated_at > now() - interval '2 days'
  group by t.user_id, t.organization_id, a.id, a.title;

  -- (4) رابط التسليم يُغلق خلال 24 ساعة وما زال طلاب لم يسلّموا.
  perform private.add_notification(t.user_id, t.organization_id, 'closing_soon',
    'رابط التسليم يُغلق قريباً',
    'رابط «' || c.title || '» يُغلق ' ||
      case when (c.closes_at at time zone 'Asia/Gaza')::date = private.gaza_now()::date then 'اليوم' else 'غداً' end ||
      ' الساعة ' || to_char(c.closes_at at time zone 'Asia/Gaza', 'HH24:MI') ||
      '، و' || c.missing || ' طالب لم يسلّموا بعد. يمكنك تمديد الوقت من قائمة الامتحانات.',
    private.notify_link('/app/assignments', t.organization_id),
    'closing:' || c.id::text || ':' || extract(epoch from c.closes_at)::bigint::text)
  from (
    select a.id, a.title, a.submission_closes_at as closes_at,
      (select count(*) from public.group_students gs
        where gs.group_id = a.group_id and gs.left_at is null
          and (a.student_ids is null or gs.student_id = any (a.student_ids))
          and not exists (select 1 from public.submissions s where s.assessment_id = a.id and s.student_id = gs.student_id)
      ) as missing
    from public.assessments a
    where a.submission_mode = 'link'
      and a.submission_closes_at > now()
      and a.submission_closes_at <= now() + interval '24 hours'
      and a.status <> 'draft'
  ) c
  join private.assessment_teachers() t on t.assessment_id = c.id
  where c.missing > 0;

  -- (5) لمالك المدرسة/المركز: معلمون لديهم أوراق متأخرة أكثر من 3 أيام.
  perform private.add_notification(m.user_id, x.organization_id, 'teachers_overdue',
    'معلمون متأخرون في اعتماد الأوراق',
    case when x.teachers = 1 then 'معلم واحد لديه ' else 'لدى ' || x.teachers || ' معلمين ' end ||
      x.papers || ' ورقة تنتظر الاعتماد منذ أكثر من 3 أيام.',
    private.notify_link('/school/teachers', x.organization_id),
    'teachers_overdue:' || x.organization_id::text || ':' || v_day)
  from (
    select t.organization_id, count(distinct t.user_id) as teachers, count(distinct s.id) as papers
    from public.submissions s
    join private.assessment_teachers() t on t.assessment_id = s.assessment_id
    join public.organizations o on o.id = t.organization_id and o.kind <> 'individual_teacher'
    where s.status = 'needs_review'
      and coalesce(s.graded_at, s.updated_at) < now() - interval '3 days'
      and not exists (select 1 from public.memberships mo
                      where mo.organization_id = t.organization_id and mo.user_id = t.user_id and mo.role = 'owner')
    group by t.organization_id
  ) x
  join public.memberships m on m.organization_id = x.organization_id and m.role = 'owner' and m.status = 'active';

  -- (6) الاشتراك: التجربة تنتهي خلال 3 أيام.
  perform private.add_notification(m.user_id, sub.organization_id, 'trial_ending',
    'الفترة التجريبية تنتهي قريباً',
    case when sub.trial_ends_on = private.gaza_now()::date then 'تنتهي فترتك التجريبية اليوم.'
         else 'تنتهي فترتك التجريبية خلال ' || (sub.trial_ends_on - private.gaza_now()::date) || ' أيام.' end ||
      ' اشترك حتى يستمر التصحيح بدون توقف.',
    private.notify_link(private.area_path(m.user_id, sub.organization_id, '/app/billing', '/school/billing'), sub.organization_id),
    'trial_end:' || sub.id::text || ':' || sub.trial_ends_on::text)
  from public.subscriptions sub
  join public.memberships m on m.organization_id = sub.organization_id and m.role = 'owner' and m.status = 'active'
  where sub.status = 'trial'
    and sub.trial_ends_on between private.gaza_now()::date and private.gaza_now()::date + 3;

  -- (7) فاتورة جديدة أو متأخرة.
  perform private.add_notification(m.user_id, i.organization_id,
    case when i.status = 'overdue' then 'invoice_overdue' else 'invoice_issued' end,
    case when i.status = 'overdue' then 'فاتورة متأخرة' else 'فاتورة جديدة' end,
    'فاتورة رقم ' || i.number || ' بمبلغ ' || trim(to_char(i.amount, 'FM999999990.##')) || ' ' ||
      coalesce(nullif(i.currency_code, 'ILS'), '₪') ||
      case when i.status = 'overdue' then ' تجاوزت موعد الدفع. ادفع وارفع الإيصال حتى لا تتوقف أدوات التصحيح.'
           when i.due_on is not null then '، آخر موعد للدفع ' || to_char(i.due_on, 'DD/MM') || '.'
           else '.' end,
    private.notify_link(private.area_path(m.user_id, i.organization_id, '/app/billing', '/school/billing'), i.organization_id),
    case when i.status = 'overdue' then 'invoice_overdue:' else 'invoice_issued:' end || i.id::text)
  from public.invoices i
  join public.memberships m on m.organization_id = i.organization_id and m.role = 'owner' and m.status = 'active'
  where (i.status = 'issued' and i.created_at > now() - interval '3 days')
     or (i.status = 'overdue' and i.due_on >= current_date - 7);

  select count(*) into v_after from public.notifications where created_at > now() - interval '1 minute';
  return greatest(v_after - v_before, 0);
end $$;
revoke execute on function public.generate_notifications() from public, anon, authenticated;
grant execute on function public.generate_notifications() to service_role;
