-- ============================================================================
-- فحوص الصلاحيات (RLS) والقواعد الثابتة — تُشغَّل بعد الترحيلات وseed.sql.
-- كل فحص يجري داخل معاملة ثم يُلغى، فلا تتغير البيانات.
-- التشغيل: انظر supabase/README.md  (يتوقف عند أول فحص فاشل)
-- آمن على قاعدة Supabase المحلية أيضاً (ينشئ مخطط tests مساعداً فقط).
-- ============================================================================
\set ON_ERROR_STOP on
\set QUIET on

create schema if not exists tests;
grant usage on schema tests to anon, authenticated;

create or replace function tests.uid(p_phone text) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.profiles where phone = p_phone
$$;

create or replace function tests.org(p_kind text) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.organizations where kind::text = p_kind order by created_at limit 1
$$;

create or replace function tests.page_path() returns text
language sql stable security definer set search_path = '' as $$
  select storage_path from public.submission_pages order by page_number limit 1
$$;

create or replace function tests.login(p_phone text) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', tests.uid(p_phone), 'role', 'authenticated')::text, true);
end $$;

create or replace function tests.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'FAIL: % (expected %, got %)', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok: %', p_label;
end $$;

create or replace function tests.throws(p_sql text, p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    raise notice 'ok: % (%)', p_label, sqlerrm;
    return;
  end;
  raise exception 'FAIL: % (no error raised)', p_label;
end $$;

grant execute on all functions in schema tests to anon, authenticated;
\set QUIET off

-- ---------------------------------------------------------------- الزائر
begin;
set local role anon;
select tests.eq((select count(*) from public.curricula) > 0, true, 'anon: يرى قائمة المناهج');
select tests.eq((select count(*) from public.subscription_plans) > 0, true, 'anon: يرى الباقات العامة');
select tests.eq((select count(*) from public.platform_settings where key = 'pricing'), 1::bigint, 'anon: يرى الأسعار');
select tests.eq((select count(*) from public.platform_settings where key = 'grading'), 0::bigint, 'anon: لا يرى الإعدادات الداخلية');
select tests.throws('select count(*) from public.students', 'anon: لا يصل لجدول الطلاب');
select tests.throws('select public.dashboard_summary(gen_random_uuid())', 'anon: لا يصل لأرقام لوحة التحكم');
select tests.throws('select count(*) from public.organizations', 'anon: لا يصل لجدول الجهات');
rollback;

-- ---------------------------------------------------------------- مدرّس خصوصي ومعلم في مدرسة
begin;
select tests.login('+970590000001');   -- أ. محمد المصري
set local role authenticated;
select tests.eq((select count(*) from public.organizations), 2::bigint, 'محمد: يرى جهتيه فقط');
select tests.eq((select count(*) from public.groups), 5::bigint, 'محمد: مجموعاته الأربع + شعبة واحدة مسندة في المدرسة');
select tests.eq((select count(*) from public.students), 9::bigint, 'محمد: طلابه الثمانية + طالب شعبته في المدرسة');
select tests.eq((select count(*) from public.students where organization_id = (select id from public.organizations where kind = 'school')),
  1::bigint, 'محمد: لا يرى طلاب الشعب غير المسندة إليه');
select tests.eq((select count(*) from public.invoices), 2::bigint, 'محمد: يرى فواتير جهته فقط، لا فواتير المدرسة');
select tests.eq((select count(*) from public.subscriptions), 1::bigint, 'محمد: لا يرى اشتراك المدرسة');
select tests.eq(public.org_account_statement(tests.org('individual_teacher')) ? 'entries', true, 'محمد: يرى كشف حساب جهته');
select tests.throws($$select public.org_account_statement(tests.org('school'))$$, 'محمد: لا يرى كشف حساب المدرسة');
select tests.eq((select count(*) from public.tuition_charges), 8::bigint, 'محمد: يرى رسوم طلابه');
select tests.eq((select count(*) from public.platform_admins), 0::bigint, 'محمد: ليس مدير منصة');
select tests.eq(public.is_platform_admin(), false, 'محمد: is_platform_admin = false');
select tests.eq((select count(*) from public.subjects where status = 'draft'), 0::bigint, 'محمد: لا يرى المواد المسودة');

-- أعمدة الذكاء الاصطناعي ممنوعة على المتصفح
select tests.throws($$update public.question_grades set ai_score = 0$$, 'محمد: لا يستطيع تعديل درجة الذكاء الاصطناعي');
select tests.throws($$update public.profiles set phone = '+970591111111' where id = auth.uid()$$, 'محمد: لا يغيّر رقم هاتفه من المتصفح');
select tests.throws($$insert into public.platform_admins (user_id) values (auth.uid())$$, 'محمد: لا يرقّي نفسه لمدير منصة');

-- تعديل الدرجة يُسجَّل
update public.question_grades set final_score = 15, teacher_note = 'تعديل للاختبار'
where submission_id in (select s.id from public.submissions s join public.students st on st.id = s.student_id where st.student_code = '1043');
select tests.eq((select count(*) from public.grade_edits ge join public.question_grades g on g.id = ge.question_grade_id
  where ge.new_score = 15 and ge.old_score = 14 and ge.edited_by = auth.uid()), 1::bigint, 'محمد: التعديل حُفظ (قبل/بعد/من)');
select tests.eq((select reviewed_by from public.question_grades where final_score = 15 limit 1), auth.uid(), 'محمد: السؤال صار «مراجَعاً»');
select tests.throws($$delete from public.grade_edits$$, 'محمد: لا يحذف سجل التعديلات');
select tests.throws($$update public.question_grades set final_score = 99$$, 'محمد: لا يتجاوز الدرجة القصوى');

-- لا إرسال قبل الاعتماد
select tests.throws($$insert into public.reports (organization_id, student_id, submission_id, status)
  select s.organization_id, s.student_id, s.id, 'queued' from public.submissions s
  join public.students st on st.id = s.student_id where st.student_code = '1043'$$,
  'محمد: لا يرسل تقرير ورقة غير معتمدة');
insert into public.reports (organization_id, student_id, submission_id, status)
  select s.organization_id, s.student_id, s.id, 'queued' from public.submissions s
  join public.students st on st.id = s.student_id where st.student_code = '1042';
select tests.eq((select count(*) from public.reports where status = 'queued'), 1::bigint, 'محمد: يرسل تقرير ورقة معتمدة');
select tests.throws($$update public.reports set status = 'sent'$$, 'محمد: «أُرسل» يكتبها الخادم فقط');

-- معلم في المدرسة لا يدير أعضاءها
select tests.throws($$insert into public.memberships (organization_id, user_id, role)
  select id, auth.uid(), 'owner' from public.organizations where kind = 'school'
  on conflict (organization_id, user_id) do update set role = 'owner'$$, 'محمد: لا يرقّي نفسه لمالك المدرسة');

-- في المدرسة: الإدارة وحدها تنشئ المجموعات وتحدّد صفها ومادتها
select tests.throws($$insert into public.groups (organization_id, name)
  select id, 'مجموعة تجريبية' from public.organizations where kind = 'school'$$,
  'محمد: المعلم في المدرسة لا ينشئ مجموعة بنفسه');
select tests.eq((select count(*) from public.groups where grade_id is not null
  and organization_id = (select id from public.organizations where kind = 'school')) > 0, true, 'محمد: عنده صف مسند في المدرسة');
select tests.throws($$update public.groups set grade_id = null
  where grade_id is not null and organization_id = (select id from public.organizations where kind = 'school')$$,
  'محمد: المعلم لا يغيّر صف أو مادة مجموعة أسندتها له المدرسة');
update public.groups set schedule = 'الأحد' where organization_id = (select id from public.organizations where kind = 'school');
select tests.eq((select count(*) from public.groups where schedule = 'الأحد') > 0, true, 'محمد: يعدّل مواعيد مجموعته');

-- التخزين
select tests.eq(private.can_access_submission_file(tests.page_path()), true, 'محمد: يصل لصورة ورقة طالبه');
rollback;

-- ---------------------------------------------------------------- مديرة مدرسة
begin;
select tests.login('+970590000002');   -- أ. سميرة عكيلة
set local role authenticated;
select tests.eq((select count(*) from public.organizations), 1::bigint, 'سميرة: ترى مدرستها فقط');
select tests.eq((public.dashboard_summary(tests.org('school'))->>'groupsCount')::int, 9, 'سميرة: لوحة التحكم تعدّ كل شعب المدرسة');
select tests.eq((public.dashboard_summary(tests.org('individual_teacher'))->>'studentsCount')::int, 0, 'سميرة: لوحة جهة أخرى فارغة');
select tests.eq((select count(*) from public.students), 4::bigint, 'سميرة: ترى كل طلاب المدرسة ولا ترى طلاب محمد الخصوصيين');
select tests.eq((select count(*) from public.question_grades), 0::bigint, 'سميرة: لا ترى درجات جهة أخرى');
select tests.eq((select count(*) from public.invoices), 1::bigint, 'سميرة: ترى فاتورة المدرسة');
select tests.eq((select count(*) from public.memberships), 6::bigint, 'سميرة: ترى أعضاء مدرستها');
select tests.eq(private.can_access_submission_file(tests.page_path()), false, 'سميرة: لا تصل لصورة ورقة طالب في جهة أخرى');
select tests.eq((select count(*) from public.profiles where phone = '+970590000003'), 0::bigint, 'سميرة: لا ترى بيانات مستخدم من جهة أخرى');
select tests.throws($$insert into public.students (organization_id, full_name)
  values (tests.org('individual_teacher'), 'دخيل')$$, 'سميرة: لا تضيف طالباً لجهة أخرى');
select tests.throws($$update public.memberships set role = 'teacher' where user_id = auth.uid()$$, 'سميرة: لا تزيل آخر مالك');
-- المالكة تضيف طالباً ويُولَّد رمزه تلقائياً
insert into public.students (organization_id, full_name)
  select id, 'طالب جديد' from public.organizations;
select tests.eq((select student_code ~ '^[0-9]{4}$' from public.students where full_name = 'طالب جديد'), true, 'سميرة: رمز طالب من 4 أرقام تولّد تلقائياً');
rollback;

-- ---------------------------------------------------------------- معلمو المدرسة
begin;
select tests.login('+970590000011');   -- أ. أحمد حلس
set local role authenticated;
select tests.throws('select public.admin_grading_cost_by_org(30)', 'المعلم: لا يرى تكلفة الجهات (للمدير فقط)');
select tests.eq((select count(*) from public.groups), 2::bigint, 'أحمد حلس: يرى شعبتيه فقط');
select tests.eq((select count(*) from public.students), 2::bigint, 'أحمد حلس: يرى طلاب شعبتيه فقط');
select tests.eq((select count(*) from public.invoices), 0::bigint, 'أحمد حلس: لا يرى الفواتير');
select tests.eq((select count(*) from public.subscriptions), 0::bigint, 'أحمد حلس: لا يرى الاشتراك');
select tests.throws($$select public.org_account_statement(tests.org('school'))$$, 'أحمد حلس: لا يرى كشف حساب المدرسة');
select tests.eq((select count(*) from public.tuition_charges), 0::bigint, 'أحمد حلس: لا يرى الرسوم');
select tests.eq((public.dashboard_summary(tests.org('school'))->>'groupsCount')::int, 2, 'أحمد حلس: لوحة التحكم تعدّ شعبتيه فقط');
select tests.eq(public.dashboard_summary(tests.org('school'))->'tuition', 'null'::jsonb, 'أحمد حلس: لوحة التحكم بلا رسوم');
-- المعلم يضيف طالباً لشعبته: معرّف من المتصفح، ثم التسجيل في الشعبة (بدون returning)
insert into public.students (id, organization_id, full_name)
  values ('33333333-3333-4333-8333-333333333333', tests.org('school'), 'طالب أضافه المعلم');
insert into public.group_students (group_id, student_id, organization_id)
  select id, '33333333-3333-4333-8333-333333333333', organization_id from public.groups limit 1;
select tests.eq((select count(*) from public.students), 3::bigint, 'أحمد حلس: يرى الطالب الذي أضافه لشعبته');
rollback;

begin;
select tests.login('+970590000014');   -- أ. خلود دلول (عضوية معطّلة)
set local role authenticated;
select tests.eq((select count(*) from public.organizations), 0::bigint, 'معلمة معطّلة: لا ترى المدرسة');
select tests.eq((select count(*) from public.students), 0::bigint, 'معلمة معطّلة: لا ترى أي طالب');
rollback;

-- ---------------------------------------------------------------- مدير المنصة
begin;
-- تشغيل تصحيح واحد مكتمل حتى تظهر الجهة في جدول التكلفة.
insert into public.grading_runs (organization_id, submission_id, status, model, cost_usd, escalated)
select organization_id, id, 'succeeded', 'claude-haiku-5-5', 0.01, true from public.submissions limit 1;
select tests.login('+970590000099');
set local role authenticated;
select tests.eq(public.is_platform_admin(), true, 'المدير: is_platform_admin = true');
select tests.eq((select count(*) from public.organizations), 3::bigint, 'المدير: يرى كل الجهات');
select tests.eq((select count(*) from public.invoices), 3::bigint, 'المدير: يرى كل الفواتير');
select tests.eq((select count(*) from public.students), 0::bigint, 'المدير: لا يرى بيانات الطلاب (قاصرون)');
select tests.eq((select count(*) from public.subjects where status = 'draft'), 1::bigint, 'المدير: يرى المواد المسودة');
select tests.eq((select count(*) from public.admin_organizations()), 3::bigint, 'المدير: ملخص الجهات');
select tests.eq((public.admin_grading_quality(30) ? 'runs'), true, 'المدير: ملخص جودة التصحيح');
select tests.eq(jsonb_array_length(public.admin_grading_cost_by_org(30) -> 'orgs'), 1, 'المدير: تكلفة التصحيح لكل جهة');
select tests.eq((public.admin_grading_cost_by_org(30) -> 'orgs' -> 0 ->> 'escalated')::int, 1, 'المدير: عدد الأوراق التي احتاجت النموذج الأقوى');
select tests.eq(public.admin_issue_invoice(tests.org('individual_teacher')) is not null, true, 'المدير: أصدر فاتورة');
select tests.eq((select count(*) from public.invoices), 4::bigint, 'المدير: الفاتورة الجديدة محفوظة');
rollback;

begin;
select tests.login('+970590000011');
set local role authenticated;
select tests.throws($$select public.admin_organizations()$$, 'المعلم: لا يصل لملخص الجهات');
select tests.throws($$select public.admin_issue_invoice(tests.org('school'))$$, 'المعلم: لا يصدر فواتير');
select tests.throws($$update public.organizations set is_demo = true$$, 'المعلم: لا يعلّم جهته كتجريبية');
insert into public.support_tickets (subject) values ('مشكلة في رفع الأوراق');
insert into public.support_messages (ticket_id, body, from_admin) select id, 'الصور لا ترفع', true from public.support_tickets;
select tests.eq((select from_admin from public.support_messages limit 1), false, 'الدعم: المعلم لا يستطيع انتحال رد الدعم');
select tests.login('+970590000012');
select tests.eq((select count(*) from public.support_tickets), 0::bigint, 'الدعم: معلم آخر لا يرى التذكرة');
select tests.login('+970590000099');
select tests.eq((select count(*) from public.support_tickets), 1::bigint, 'الدعم: المدير يرى التذكرة');
insert into public.support_messages (ticket_id, body, from_admin) select id, 'جرّب مرة أخرى', true from public.support_tickets;
select tests.eq((select count(*) from public.support_messages where from_admin), 1::bigint, 'الدعم: رد المدير مُعلَّم');
-- المدير يفتح تذكرة لنفسه من صفحة الدعم في جهته (بدون from_admin): رسالته رسالة صاحب تذكرة، لا رد دعم.
insert into public.support_tickets (subject) values ('تذكرة من حساب المدير نفسه');
insert into public.support_messages (ticket_id, body) select id, 'وصف المشكلة' from public.support_tickets where subject = 'تذكرة من حساب المدير نفسه';
select tests.eq((select from_admin from public.support_messages where body = 'وصف المشكلة'), false, 'الدعم: رسالة المدير من صفحة جهته ليست رد دعم');
rollback;

-- ---------------------------------------------------------------- بنك الأسئلة وسجل أدوات الذكاء الاصطناعي
begin;
select tests.login('+970590000001');
set local role authenticated;
insert into public.bank_questions (organization_id, text) values (tests.org('individual_teacher'), 'جد مشتقة س²');
select tests.eq((select count(*) from public.bank_questions), 1::bigint, 'البنك: المدرّس يرى سؤاله');
select tests.throws($$insert into public.bank_questions (organization_id, text) values (tests.org('learning_center'), 'x')$$, 'البنك: لا يضيف لجهة ليس عضواً فيها');
select tests.throws($$insert into public.ai_tool_runs (organization_id, task, model) values (tests.org('individual_teacher'), 'x', 'y')$$, 'سجل الأدوات: لا يكتبه المتصفح');
select tests.throws($$insert into public.ai_jobs (organization_id, user_id, task) values (tests.org('individual_teacher'), auth.uid(), 'x')$$, 'طلبات التوليد: لا يكتبها المتصفح');
select tests.login('+970590000011');
select tests.eq((select count(*) from public.bank_questions), 0::bigint, 'البنك: معلم جهة أخرى لا يرى أسئلة غيره');
rollback;

-- ---------------------------------------------------------------- تسجيل مستخدم جديد
begin;
insert into auth.users (id, phone) values ('11111111-1111-4111-8111-111111111111', '970590000020');
select tests.eq((select phone from public.profiles where id = '11111111-1111-4111-8111-111111111111'),
  '+970590000020', 'تسجيل: أُنشئ الملف الشخصي برقم دولي');
select tests.eq((select count(*) from public.memberships where user_id = '11111111-1111-4111-8111-111111111111'),
  1::bigint, 'تسجيل: الدعوة المعلقة صارت عضوية في المدرسة');
insert into auth.users (id, phone) values ('22222222-2222-4222-8222-222222222222', '970590000030');
select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222"}', true);
set local role authenticated;
select tests.eq((select count(*) from public.organizations), 0::bigint, 'مستخدم جديد: لا يرى أي جهة قبل إنشاء جهته');
select tests.eq((select public.create_organization('أكاديمية تجريبية', 'individual_teacher', 'أ. تجربة')) is not null, true, 'مستخدم جديد: أنشأ جهته');
select tests.eq((select role::text from public.memberships where user_id = auth.uid()), 'owner', 'مستخدم جديد: صار مالكاً');
select tests.eq((select status::text from public.organizations where id = (select organization_id from public.memberships where user_id = auth.uid())), 'active', 'مستخدم جديد: جهته نشطة فوراً بلا موافقة');
select tests.eq((select count(*) from public.subscriptions), 1::bigint, 'مستخدم جديد: يرى اشتراكه التجريبي مباشرة');
reset role;
select tests.eq((select status::text from public.subscriptions where organization_id = (select organization_id from public.memberships where user_id = '22222222-2222-4222-8222-222222222222')), 'trial', 'مستخدم جديد: اشتراك تجريبي تلقائي');
set local role authenticated;
select tests.eq((select full_name from public.profiles where id = auth.uid()), 'أ. تجربة', 'مستخدم جديد: حُفظ اسمه');
select tests.eq((select count(*) from public.students), 0::bigint, 'مستخدم جديد: لا يرى طلاب غيره');
select tests.throws($$insert into public.organizations (name, kind) values ('x', 'school')$$, 'مستخدم جديد: الإنشاء عبر الدالة فقط');
-- مدير المدرسة يدعو صاحب الحساب القائم؛ يقبلها عند دخوله التالي.
reset role;
insert into public.invitations (organization_id, phone, full_name) values (tests.org('school'), '+970590000030', 'أ. مدعو');
set local role authenticated;
select tests.eq((select count(*) from public.memberships where user_id = auth.uid()), 1::bigint, 'دعوة: ليست عضوية قبل القبول');
select tests.eq(public.accept_my_invitations(), 1, 'دعوة: قُبلت عند الدخول');
select tests.eq((select count(*) from public.memberships where user_id = auth.uid()), 2::bigint, 'دعوة: صار عضواً في المدرسة أيضاً');
select tests.eq(public.accept_my_invitations(), 0, 'دعوة: لا تُقبل مرتين');
rollback;

-- ---------------------------------------------------------------- إدارة الجهات والفواتير (مدير المنصة)
begin;
select tests.login('+970590000099');
set local role authenticated;
-- تعطيل جهة المدرّس: أعضاؤها لا يصلون لبياناتها.
select public.admin_set_org_status(tests.org('individual_teacher'), 'disabled', 'تأخر الدفع');
select tests.login('+970590000001');
select tests.eq((select count(*) from public.students where organization_id = tests.org('individual_teacher')), 0::bigint, 'جهة معطّلة: المالك لا يرى طلابها');
select tests.eq((select count(*) from public.organizations where status = 'disabled'), 1::bigint, 'جهة معطّلة: المالك يرى حالتها فقط');
select tests.throws($$update public.organizations set status = 'active'$$, 'جهة معطّلة: المالك لا يفعّلها بنفسه');
select tests.login('+970590000099');
select public.admin_set_org_status(tests.org('individual_teacher'), 'active', null);
select tests.login('+970590000001');
select tests.eq((select count(*) > 0 from public.students where organization_id = tests.org('individual_teacher')), true, 'إعادة التفعيل: عادت البيانات');
select tests.throws($$select public.admin_set_org_status(tests.org('school'), 'disabled', null)$$, 'المالك: لا يغيّر حالة الجهات');
select tests.throws($$select public.admin_delete_org(tests.org('school'), 'x')$$, 'المالك: لا يحذف الجهات');
select tests.login('+970590000099');
-- تعديل وتغيير الباقة
select public.admin_update_org(tests.org('learning_center'), 'مركز معدّل', 'learning_center', 'خانيونس');
select tests.eq((select region from public.organizations where id = tests.org('learning_center')), 'خانيونس', 'المدير: عدّل الجهة');
select public.admin_change_plan(tests.org('learning_center'), (select id from public.subscription_plans where slug = 'teacher_monthly'));
select tests.eq((select p.slug from public.subscriptions s join public.subscription_plans p on p.id = s.plan_id
                  where s.organization_id = tests.org('learning_center') and s.status in ('trial','active','past_due')), 'teacher_monthly', 'المدير: غيّر الباقة');
-- معاينة وإصدار فاتورة حسب الاستخدام (لكل طالب، بلا حد أدنى)
select tests.eq((public.admin_invoice_preview(tests.org('individual_teacher')) ->> 'amount')::numeric
                = (public.admin_invoice_preview(tests.org('individual_teacher')) ->> 'units')::int * 5, true, 'التسعير: عدد الطلاب × السعر بلا حد أدنى');
-- تسعير لكل ورقة مع شرائح
update public.subscription_plans set pricing_model = 'per_paper', tiers = '[{"up_to": 1, "price": 2}, {"up_to": null, "price": 1}]'
 where slug = 'teacher_monthly';
select tests.eq((public.admin_invoice_preview(tests.org('individual_teacher')) ->> 'pricing_model'), 'per_paper', 'التسعير: لكل ورقة');
update public.subscription_plans set pricing_model = 'per_student', tiers = '[]' where slug = 'teacher_monthly';
-- فاتورة يدوية ثم دفعة جزئية ثم كاملة
select public.admin_create_invoice(tests.org('individual_teacher'), 100, 'فاتورة يدوية', null);
select public.admin_record_payment((select id from public.invoices where notes = 'فاتورة يدوية'), 40, 'cash', null, null);
select tests.eq((select status::text from public.invoices where notes = 'فاتورة يدوية'), 'issued', 'دفعة جزئية: الفاتورة ما زالت مستحقة');
select public.admin_record_payment((select id from public.invoices where notes = 'فاتورة يدوية'), 60, 'e_wallet', 'W-1', null);
select tests.eq((select status::text from public.invoices where notes = 'فاتورة يدوية'), 'paid', 'دفعة كاملة: الفاتورة مدفوعة');
select tests.eq((select paid_at is not null from public.invoices where notes = 'فاتورة يدوية'), true, 'دفعة كاملة: وقت الدفع محفوظ');
-- سندات القبض: رقم متسلسل والمتبقي بعد كل دفعة.
select tests.eq((select string_agg(balance_after::text, ',' order by voucher_no) from public.payment_receipts
                  where invoice_id = (select id from public.invoices where notes = 'فاتورة يدوية')), '60.00,0.00', 'سند القبض: المتبقي بعد كل دفعة');
select tests.eq((select max(voucher_no) - min(voucher_no) from public.payment_receipts
                  where invoice_id = (select id from public.invoices where notes = 'فاتورة يدوية')), 1::bigint, 'سند القبض: أرقام متتالية');
select tests.throws($$select public.admin_record_payment((select id from public.invoices where notes = 'فاتورة يدوية'), 1, 'cash')$$, 'دفعة أكبر من المتبقي: مرفوضة');
delete from public.payment_receipts where amount = 40 and recorded_by_admin;
select tests.eq((select count(*) from public.payment_receipts where amount = 40 and recorded_by_admin), 1::bigint, 'سند القبض: لا يُحذف');
select tests.throws($$update public.payment_receipts set status = 'pending' where amount = 40 and recorded_by_admin$$, 'سند القبض: لا تتغير حالته');
select tests.throws($$select public.admin_void_payment((select id from public.payment_receipts where amount = 40 and recorded_by_admin), ' ')$$, 'إلغاء السند: يحتاج سبباً');
select public.admin_void_payment((select id from public.payment_receipts where amount = 40 and recorded_by_admin), 'سُجّلت خطأً');
select tests.eq((select status::text from public.invoices where notes = 'فاتورة يدوية'), 'issued', 'إلغاء السند: الفاتورة عادت مستحقة');
select tests.eq((public.org_account_statement(tests.org('individual_teacher')) ->> 'balance')::numeric
                = (select sum(amount) from public.invoices where organization_id = tests.org('individual_teacher') and status <> 'void')
                  - (select coalesce(sum(amount), 0) from public.payment_receipts where organization_id = tests.org('individual_teacher') and status = 'confirmed'),
                true, 'كشف الحساب: الرصيد = الفواتير − الدفعات');
reset role;
select tests.eq((select count(*) from public.notifications where kind = 'payment_received'
                  and user_id = (select user_id from public.memberships where organization_id = tests.org('individual_teacher') and role = 'owner' limit 1)) >= 2,
                true, 'سند القبض: إشعار لمالك الجهة');
set local role authenticated;
select public.admin_record_payment((select id from public.invoices where notes = 'فاتورة يدوية'), 40, 'cash', null, null, current_date - 3);
select tests.eq((select paid_on from public.payment_receipts where amount = 40 and status = 'confirmed'
                  and invoice_id = (select id from public.invoices where notes = 'فاتورة يدوية')), current_date - 3, 'تسجيل دفعة بتاريخ سابق');
update public.invoices set status = 'overdue' where notes = 'فاتورة يدوية';
select tests.eq((select paid_at is null from public.invoices where notes = 'فاتورة يدوية'), true, 'تغيير الحالة يدوياً: يزيل وقت الدفع');
-- إضافة جهة من المدير بمالك ليس له حساب: دعوة مالك
select public.admin_create_org('مدرسة الأمل', 'school', 'غزة', '+970590000777', 'أ. أمل', null);
select tests.eq((select status::text from public.organizations where name = 'مدرسة الأمل'), 'active', 'المدير: الجهة التي يضيفها نشطة مباشرة');
select tests.eq((select owner_invited from public.admin_organizations() where name = 'مدرسة الأمل'), true, 'المدير: المالك مدعو حتى يسجّل');
select tests.eq(public.admin_issue_invoices_bulk('individual_teacher') >= 0, true, 'المدير: إصدار جماعي');
select tests.eq((select bool_and(not is_demo) from public.admin_organizations()), true, 'المدير: الجهات العادية ليست تجريبية');
-- مالك حساب مدرّس خصوصي وهو معلم أيضاً في مدرسة: يظهر اسم المدرسة بجانبه
reset role;
insert into public.memberships (organization_id, user_id, role, status)
select tests.org('school'), m.user_id, 'teacher', 'active'
  from public.memberships m where m.organization_id = tests.org('individual_teacher') and m.role = 'owner'
on conflict (organization_id, user_id) do nothing;
update public.organizations set is_demo = true where id = tests.org('learning_center');
set local role authenticated;
select tests.eq((select owner_also_teaches_at is not null from public.admin_organizations() where id = tests.org('individual_teacher')), true, 'المدير: يرى أن المدرّس الخصوصي معلم أيضاً في مدرسة');
select tests.eq((select owner_also_teaches_at is null from public.admin_organizations() where id = tests.org('school')), true, 'المدير: المدرسة لا تُعلَّم بذلك');
select tests.eq((select is_demo from public.admin_organizations() where id = tests.org('learning_center')), true, 'المدير: الجهة التجريبية معلّمة');
-- حذف نهائي يشترط الاسم
select tests.throws($$select public.admin_delete_org(tests.org('learning_center'), 'اسم خطأ')$$, 'الحذف: يرفض اسماً غير مطابق');
select public.admin_delete_org(tests.org('learning_center'), 'مركز معدّل');
select tests.eq((select count(*) from public.organizations where name = 'مركز معدّل'), 0::bigint, 'الحذف: حُذفت الجهة');
rollback;

-- ---------------------------------------------------------------- طاقم إدارة المنصة (أدوار وصلاحيات)
begin;
select tests.login('+970590000099');
set local role authenticated;
select tests.eq((public.my_admin_access() ->> 'is_super')::boolean, true, 'الطاقم: المدير الحالي مدير عام');
select tests.eq(public.admin_add_staff('+970590000011', 'أحمد', 'accountant', array['finance']), 'added', 'الطاقم: إضافة صاحب حساب فوراً');
select tests.eq(public.admin_add_staff('+970590000012', null, 'content_editor', array['curricula','landing']), 'added', 'الطاقم: إضافة محرر محتوى');
select tests.eq(public.admin_add_staff('+970590009999', 'موظف دعم', 'support_agent', array['support']), 'invited', 'الطاقم: رقم بلا حساب يصبح دعوة');
select tests.throws($$select public.admin_add_staff('+970590000011', null, 'custom', array['orgs'])$$, 'الطاقم: لا يُضاف مرتين');
select tests.throws($$select public.admin_add_staff('+970590000013', null, 'custom', array['everything'])$$, 'الطاقم: صلاحية غير معروفة');
select tests.throws($$select public.admin_add_staff('+970590000013', null, 'custom', array[]::text[])$$, 'الطاقم: صلاحية واحدة على الأقل');
select tests.throws($$select public.admin_add_staff('+970590000013', null, 'teacher_assistant', array['orgs'])$$, 'الطاقم: دور غير معروف');
select tests.throws($$select public.admin_update_staff(auth.uid(), 'custom', array['orgs'], true)$$, 'الطاقم: لا يعدّل صلاحياته بنفسه');
select tests.throws($$select public.admin_remove_staff(auth.uid())$$, 'الطاقم: لا يخرج نفسه');
select tests.eq((select count(*) from public.admin_list_staff()), 4::bigint, 'الطاقم: القائمة فيها الأعضاء والدعوة');

-- المحاسب: المالية فقط.
select tests.login('+970590000011');
select tests.eq(public.is_platform_admin(), true, 'المحاسب: يفتح لوحة الإدارة');
select tests.eq(public.my_admin_access() ->> 'role', 'accountant', 'المحاسب: دوره صحيح');
select tests.eq((select count(*) from public.invoices), 3::bigint, 'المحاسب: يرى كل الفواتير');
select tests.eq((select count(*) from public.admin_organizations()), 3::bigint, 'المحاسب: يرى ملخص الجهات للفواتير');
select tests.throws($$select public.admin_grading_quality(30)$$, 'المحاسب: لا يرى جودة التصحيح');
select tests.throws($$select public.admin_set_org_status(tests.org('school'), 'disabled', null)$$, 'المحاسب: لا يوقف جهة');
select tests.eq((select count(*) from public.subjects where status = 'draft'), 0::bigint, 'المحاسب: لا يرى المواد المسودة');
select tests.eq((select count(*) from public.students where organization_id <> tests.org('school')), 0::bigint, 'المحاسب: لا يرى طلاب الجهات الأخرى');
select tests.throws($$select public.admin_list_staff()$$, 'المحاسب: لا يرى قائمة الطاقم');
select tests.throws($$select public.admin_add_staff('+970590000013', null, 'super_admin', null)$$, 'المحاسب: لا يضيف أعضاء');
select tests.throws($$insert into public.platform_admins (user_id, role) values (auth.uid(), 'super_admin')$$, 'المحاسب: لا يرقّي نفسه');
select tests.throws($$update public.platform_admins set role = 'super_admin' where user_id = auth.uid()$$, 'المحاسب: لا يعدّل دوره');
select tests.throws($$insert into public.platform_settings (key, value) values ('currency', '{}')$$, 'المحاسب: لا يغيّر الإعدادات');

-- محرر المحتوى: المناهج والصفحة التعريفية فقط.
select tests.login('+970590000012');
select tests.eq((select count(*) from public.subjects where status = 'draft'), 1::bigint, 'المحرر: يرى المواد المسودة');
select tests.eq((select count(*) from public.invoices), 0::bigint, 'المحرر: لا يرى الفواتير');
insert into public.platform_settings (key, value, is_public) values ('landing', '{"title":"تجربة"}', true)
  on conflict (key) do update set value = excluded.value;
select tests.eq((select value ->> 'title' from public.platform_settings where key = 'landing'), 'تجربة', 'المحرر: يعدّل الصفحة التعريفية');
select tests.throws($$insert into public.platform_settings (key, value) values ('exchange', '{}')$$, 'المحرر: لا يغيّر إعدادات أخرى');
select tests.throws($$select public.admin_organizations()$$, 'المحرر: لا يرى ملخص الجهات');

-- المدير العام يوقف المحاسب ثم يحذف المحرر.
select tests.login('+970590000099');
select public.admin_update_staff(tests.uid('+970590000011'), 'accountant', array['finance'], false);
select public.admin_remove_staff(tests.uid('+970590000012'));
select tests.login('+970590000011');
select tests.eq(public.my_admin_access() is null, true, 'الموقوف: لا صلاحيات');
select tests.eq(public.is_platform_admin(), false, 'الموقوف: لا يفتح لوحة الإدارة');
select tests.eq((select count(*) from public.invoices where organization_id <> tests.org('school')), 0::bigint, 'الموقوف: لا يرى الفواتير');
select tests.login('+970590000012');
select tests.eq(public.my_admin_access() is null, true, 'المحذوف: لا صلاحيات');

-- مدير عام جديد يستطيع تنزيل القديم (والقديم لا يعدّل نفسه، فيبقى دائماً مدير عام واحد).
select tests.login('+970590000099');
select public.admin_update_staff(tests.uid('+970590000011'), 'super_admin', null, true);
select tests.login('+970590000011');
select public.admin_update_staff(tests.uid('+970590000099'), 'custom', array['orgs'], true);
select tests.login('+970590000099');
select tests.throws($$select public.admin_list_staff()$$, 'المنزَّل: لم يعد يدير الطاقم');

-- الدعوة تتحول لعضوية عند أول دخول.
reset role;
insert into auth.users (id, instance_id, aud, role, phone)
  values ('00000000-0000-4000-8000-000000009999', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '970590009999');
select tests.login('+970590009999');
set local role authenticated;
select tests.eq(public.my_admin_access() ->> 'role', 'support_agent', 'الدعوة: صارت عضوية عند الدخول');
select tests.eq((select full_name from public.profiles where id = auth.uid()), 'موظف دعم', 'الدعوة: الاسم انتقل للملف الشخصي');
select tests.throws($$select public.admin_organizations()$$, 'موظف الدعم: لا يرى ملخص الجهات');
rollback;

-- ---------------------------------------------------------------- إيقاف الاشتراك الشهري (أشهر الإجازة)
begin;
select tests.login('+970590000001');
set local role authenticated;
select tests.eq((public.my_usage_quote(tests.org('individual_teacher')) ->> 'amount')::numeric > 0, true, 'إيقاف: قبل الإيقاف يوجد مبلغ');
select public.pause_subscription(tests.org('individual_teacher'), null, null);
-- الإيقاف يبدأ اليوم، فنرجّع بدايته لأول الشهر حتى لا تعتمد النتيجة على تاريخ تشغيل الفحص.
reset role;
update public.subscription_pauses set starts_on = date_trunc('month', current_date)::date
 where organization_id = tests.org('individual_teacher');
set local role authenticated;
select tests.eq((public.my_subscription_pause(tests.org('individual_teacher')) ->> 'active')::boolean, true, 'إيقاف: الاشتراك موقوف الآن');
select tests.eq((public.my_usage_quote(tests.org('individual_teacher')) ->> 'amount')::numeric, 0::numeric, 'إيقاف: أيام الإيقاف لا تُحسب');
select tests.throws($$insert into public.submissions (organization_id, assessment_id, student_id, source, status)
  select tests.org('individual_teacher'), 'd551edb9-e5a0-493c-8826-0650045af756', s.id, 'teacher_scan', 'uploaded'
    from public.students s where s.organization_id = tests.org('individual_teacher')
     and not exists (select 1 from public.submissions x where x.student_id = s.id and x.assessment_id = 'd551edb9-e5a0-493c-8826-0650045af756')
   limit 1$$, 'إيقاف: لا أوراق جديدة خلال الإيقاف');
select tests.throws($$select public.pause_subscription(tests.org('individual_teacher'), null, null)$$, 'إيقاف: لا إيقافين معاً');
select public.resume_subscription(tests.org('individual_teacher'));
select tests.eq(public.my_subscription_pause(tests.org('individual_teacher')) is null, true, 'إرجاع: الاشتراك عاد');
select tests.eq((public.my_usage_quote(tests.org('individual_teacher')) ->> 'amount')::numeric > 0, true, 'إرجاع: الحساب عاد طبيعياً');
select tests.throws($$select public.pause_subscription(tests.org('individual_teacher'), current_date - 1, null)$$, 'إيقاف: لا يبدأ في الماضي');
select tests.throws($$select public.pause_subscription(tests.org('school'), null, null)$$, 'إيقاف: ليس لغير المالك');
select tests.login('+970590000099');
select tests.throws($$select public.pause_subscription(tests.org('school'), null, null)$$, 'إيقاف: الاشتراك السنوي لا يُوقف');
rollback;

-- ---------------------------------------------------------------- المدرسة: الصفوف أولاً ثم توزيع الأساتذة
begin;
select tests.login('+970590000002');
set local role authenticated;
insert into public.groups (id, organization_id, name, grade_id)
  values ('aaaaaaaa-0000-4000-8000-000000000001', tests.org('school'), 'صف تجربة', '8b61e5b7-86be-4916-8396-cefb73b6e3e7');
select tests.eq((select count(*) from public.group_teachers where group_id = 'aaaaaaaa-0000-4000-8000-000000000001'), 0::bigint,
  'المدرسة: المدير لا يُسند تلقائياً أستاذاً للصف الذي ينشئه');
insert into public.students (id, organization_id, full_name) values
  ('aaaaaaaa-0000-4000-8000-0000000000a1', tests.org('school'), 'طالب أول'),
  ('aaaaaaaa-0000-4000-8000-0000000000a2', tests.org('school'), 'طالب ثاني');
insert into public.group_students (group_id, student_id, organization_id) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-0000000000a1', tests.org('school'));
insert into public.groups (id, organization_id, name, grade_id, subject_id, class_group_id)
  values ('aaaaaaaa-0000-4000-8000-000000000002', tests.org('school'), 'صف تجربة – رياضيات', '8b61e5b7-86be-4916-8396-cefb73b6e3e7',
          'e9a287a7-55c1-4934-8ac0-fa50df10c3bb', 'aaaaaaaa-0000-4000-8000-000000000001');
insert into public.group_teachers (group_id, organization_id, user_id)
  values ('aaaaaaaa-0000-4000-8000-000000000002', tests.org('school'), '0f00b8f6-b32c-4cc6-82d6-8f7fbc3d201d');
-- طالب جديد ينضم للصف بعد الإسناد: يدخل مجموعة المادة تلقائياً
insert into public.group_students (group_id, student_id, organization_id) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-0000000000a2', tests.org('school'));
select tests.eq((select count(*) from public.group_students where group_id = 'aaaaaaaa-0000-4000-8000-000000000002'
  and student_id = 'aaaaaaaa-0000-4000-8000-0000000000a2' and left_at is null), 1::bigint,
  'المدرسة: الطالب الجديد في الصف ينضم لمجموعة المادة تلقائياً');
update public.group_students set left_at = now()
  where group_id = 'aaaaaaaa-0000-4000-8000-000000000001' and student_id = 'aaaaaaaa-0000-4000-8000-0000000000a2';
select tests.eq((select count(*) from public.group_students where group_id = 'aaaaaaaa-0000-4000-8000-000000000002'
  and student_id = 'aaaaaaaa-0000-4000-8000-0000000000a2' and left_at is null), 0::bigint,
  'المدرسة: من يخرج من الصف يخرج من مجموعة المادة');
select tests.throws($$update public.groups set class_group_id = 'aaaaaaaa-0000-4000-8000-000000000002'
  where id = 'aaaaaaaa-0000-4000-8000-000000000001'$$, 'المدرسة: الصف الأصلي لا يكون مجموعة مادة');
-- المعلم المُسند يرى طلاب مادته
select tests.login('+970590000011');
select tests.eq((select count(*) from public.students where id = 'aaaaaaaa-0000-4000-8000-0000000000a1'), 1::bigint,
  'المدرسة: الأستاذ المُسند يرى طالب مادته');
-- المدرّس الفردي يبقى مُسنداً لمجموعته تلقائياً
select tests.login('+970590000001');
insert into public.groups (id, organization_id, name)
  values ('aaaaaaaa-0000-4000-8000-000000000003', tests.org('individual_teacher'), 'مجموعة جديدة');
select tests.eq((select count(*) from public.group_teachers where group_id = 'aaaaaaaa-0000-4000-8000-000000000003'), 1::bigint,
  'المدرّس الفردي: يُسند لمجموعته تلقائياً كما كان');
-- المدير يدرّس أيضاً: «صفحتي كأستاذ» تُظهر له المسند إليه فقط
select tests.login('+970590000002');
select set_config('request.headers', '{"x-daqa-view":"teacher"}', true);
select tests.eq((select count(*) from public.groups where organization_id = tests.org('school')), 0::bigint,
  'المدير كأستاذ: لا يرى صفوفاً غير مسندة إليه');
select tests.eq((select count(*) from public.students where organization_id = tests.org('school')), 0::bigint,
  'المدير كأستاذ: لا يرى طلاباً من صفوف غيره');
insert into public.groups (id, organization_id, name)
  values ('aaaaaaaa-0000-4000-8000-000000000004', tests.org('school'), 'مجموعة المدير');
select tests.eq((select count(*) from public.groups where organization_id = tests.org('school')), 1::bigint,
  'المدير كأستاذ: المجموعة التي ينشئها تُسند إليه ويراها');
select set_config('request.headers', '', true);
insert into public.group_teachers (group_id, organization_id, user_id)
  values ('aaaaaaaa-0000-4000-8000-000000000001', tests.org('school'), tests.uid('+970590000002'));
select set_config('request.headers', '{"x-daqa-view":"teacher"}', true);
select tests.eq((select count(*) from public.students where id = 'aaaaaaaa-0000-4000-8000-0000000000a1'), 1::bigint,
  'المدير كأستاذ: يرى طلاب الصف المسند إليه');
select set_config('request.headers', '', true);
select tests.eq((select count(*) from public.groups where organization_id = tests.org('school')) > 1, true,
  'المدير في لوحة الإدارة: يرى كل الصفوف');
rollback;

-- ---------------------------------------------------------------- التقرير الأسبوعي
begin;
select tests.login('+970590000001');   -- أ. محمد المصري (مدرّس خصوصي)
set local role authenticated;
select tests.eq((select count(*) from public.weekly_report_preview(tests.org('individual_teacher'))) > 0, true,
  'الأسبوعي: المدرّس يرى معاينة تقرير طلابه');
select tests.eq((select bool_and(body like '📘 التقرير الأسبوعي لمادة %') from public.weekly_report_preview(tests.org('individual_teacher'))), true,
  'الأسبوعي: تقرير المدرّس الخصوصي عنوانه اسم المادة');
select tests.throws('select public.queue_weekly_reports()', 'الأسبوعي: المتصفح لا يجهّز تقارير كل الجهات');
select tests.throws('select public.check_weekly_reports_token(''x'')', 'الأسبوعي: المتصفح لا يفحص الرمز الداخلي');
select tests.throws('select * from private.app_secrets', 'الأسبوعي: المتصفح لا يقرأ الرمز الداخلي');
reset role;
select tests.eq(public.queue_weekly_reports(now() + interval '1 minute') > 0, true, 'الأسبوعي: الخادم يجهّز التقارير');
select tests.eq(public.queue_weekly_reports(now() + interval '1 minute'), 0, 'الأسبوعي: لا يتكرر تقرير نفس الأسبوع');
select tests.eq((select count(*) from public.reports where kind = 'progress' and status = 'queued'
                 and submission_id is null and period_end is not null) > 0, true, 'الأسبوعي: التقارير في قائمة الانتظار');
select set_config('request.jwt.claims', '', true);
delete from public.reports where kind = 'progress';
update public.organizations set weekly_reports_enabled = false;
select tests.eq(public.queue_weekly_reports(now() + interval '1 minute'), 0, 'الأسبوعي: الجهة التي أوقفته لا تُجهَّز لها تقارير');
rollback;

-- منذ 2026-11-26: الجهات التجريبية (ومنها جهات عرض مدير المنصة) لا تُحذف تلقائياً مع أول طالب حقيقي
begin;
insert into auth.users (id, phone) values ('de399999-0000-4000-8000-000000000001', '970599990001');
insert into public.organizations (id, name, kind, created_by, status, is_demo)
values ('de300000-0000-4000-8000-000000000001', 'تجربة', 'individual_teacher', 'de399999-0000-4000-8000-000000000001', 'active', true);
insert into public.groups (id, organization_id, name) values ('de301000-0000-4000-8000-000000000001', 'de300000-0000-4000-8000-000000000001', 'مجموعة تجريبية');
insert into public.students (id, organization_id, full_name) values ('de302000-0000-4000-8000-000000000001', 'de300000-0000-4000-8000-000000000001', 'طالب تجريبي');
insert into public.group_students (group_id, student_id, organization_id)
values ('de301000-0000-4000-8000-000000000001', 'de302000-0000-4000-8000-000000000001', 'de300000-0000-4000-8000-000000000001');
select tests.eq((select count(*) from public.organizations where is_demo), 1::bigint, 'التجريبي: طالب في جهة تجريبية لا يحذف شيئاً');
insert into public.students (id, organization_id, full_name) values ('de399999-0000-4000-8000-000000000002', tests.org('individual_teacher'), 'طالب حقيقي جديد');
insert into public.group_students (group_id, student_id, organization_id)
select g.id, 'de399999-0000-4000-8000-000000000002', g.organization_id from public.groups g
 where g.organization_id = tests.org('individual_teacher') and g.archived_at is null order by g.created_at limit 1;
select tests.eq((select count(*) from public.organizations where is_demo), 1::bigint, 'التجريبي: أول طالب حقيقي لا يحذف الجهات التجريبية');
select tests.eq((select count(*) from auth.users where phone = '970599990001'), 1::bigint, 'التجريبي: ولا يحذف المستخدم التجريبي');
select tests.eq((select count(*) from public.organizations where id = tests.org('individual_teacher')), 1::bigint, 'التجريبي: الجهة الحقيقية باقية');
rollback;

-- داخل الحساب التجريبي: أول طالب حقيقي يحذف الطلاب التجريبيين فقط، ويبقي الجهة وما أضافه المستخدم
begin;
insert into public.organizations (id, name, kind, status, is_demo)
values ('de300000-0000-4000-8000-000000000009', 'تجربة', 'individual_teacher', 'active', true);
insert into public.groups (id, organization_id, name) values
  ('de301000-0000-4000-8000-000000000009', 'de300000-0000-4000-8000-000000000009', 'مجموعة تجريبية'),
  ('de399999-0000-4000-8000-000000000019', 'de300000-0000-4000-8000-000000000009', 'مجموعة المستخدم');
insert into public.students (id, organization_id, full_name) values ('de302000-0000-4000-8000-000000000009', 'de300000-0000-4000-8000-000000000009', 'طالب (تجريبي)');
insert into public.group_students (group_id, student_id, organization_id)
values ('de301000-0000-4000-8000-000000000009', 'de302000-0000-4000-8000-000000000009', 'de300000-0000-4000-8000-000000000009');
select tests.eq((select count(*) from public.students where organization_id = 'de300000-0000-4000-8000-000000000009'), 1::bigint, 'التجريبي: الطالب التجريبي باقٍ قبل البيانات الحقيقية');
insert into public.students (id, organization_id, full_name) values ('de399999-0000-4000-8000-000000000029', 'de300000-0000-4000-8000-000000000009', 'طالب أضافه المستخدم');
insert into public.group_students (group_id, student_id, organization_id)
values ('de399999-0000-4000-8000-000000000019', 'de399999-0000-4000-8000-000000000029', 'de300000-0000-4000-8000-000000000009');
select tests.eq((select count(*) from public.students where id = 'de302000-0000-4000-8000-000000000009'), 0::bigint, 'التجريبي: الطالب التجريبي حُذف');
select tests.eq((select count(*) from public.groups where id = 'de301000-0000-4000-8000-000000000009'), 0::bigint, 'التجريبي: المجموعة التجريبية الفارغة حُذفت');
select tests.eq((select count(*) from public.students where id = 'de399999-0000-4000-8000-000000000029'), 1::bigint, 'التجريبي: طالب المستخدم باقٍ');
select tests.eq((select count(*) from public.organizations where id = 'de300000-0000-4000-8000-000000000009'), 1::bigint, 'التجريبي: الجهة التجريبية باقية');
rollback;

-- إعادة التصحيح التلقائية: لا يستدعيها إلا الخادم، وتلتقط العالق فقط، 3 مرات كحد أقصى
begin;
set local role authenticated;
select tests.throws('select public.claim_stuck_submissions(10)', 'العالقة: المستخدم لا يستطيع حجز الأوراق');
reset role;
update public.submissions set status = 'approved';
update public.submissions s set status = 'uploaded', updated_at = now() - interval '1 hour'
 where s.id = (select id from public.submissions order by id limit 1);
alter table public.submissions disable trigger submissions_touch;
update public.submissions set updated_at = now() - interval '1 hour' where status = 'uploaded';
alter table public.submissions enable trigger submissions_touch;
select tests.eq((select count(*) from public.claim_stuck_submissions(10)), 1::bigint, 'العالقة: تُلتقط الورقة العالقة');
select tests.eq((select status::text from public.submissions where auto_grade_attempts = 1), 'grading', 'العالقة: وتُعلَّم قيد التصحيح');
select tests.eq((select count(*) from public.claim_stuck_submissions(10)), 0::bigint, 'العالقة: لا تُلتقط مرتين فوراً');
alter table public.submissions disable trigger submissions_touch;
update public.submissions set status = 'failed', updated_at = now() - interval '1 hour', auto_grade_attempts = 3 where auto_grade_attempts = 1;
select tests.eq((select count(*) from public.claim_stuck_submissions(10)), 0::bigint, 'العالقة: تتوقف بعد 3 محاولات');
rollback;

-- سجل الأخطاء: أي زائر يسجّل خطأ (بلا رموز الطلاب)، والمدير العام وحده يقرأ
begin;
set local role anon;
select public.log_app_error('خطأ تجريبي', 'stack', '/s/AB12CD?x=1', 'abc1234');
select tests.throws('select count(*) from public.app_errors', 'الأخطاء: الزائر لا يقرأ السجل');
reset role;
select tests.login('+970590000001');
set local role authenticated;
select tests.eq((select count(*) from public.app_errors), 0::bigint, 'الأخطاء: المدرّس لا يرى السجل');
select tests.eq((select count(*) from public.admin_app_errors(7)), 0::bigint, 'الأخطاء: ولا ملخصه');
reset role;
select set_config('request.jwt.claims', json_build_object('sub', 'f118abc0-6877-4745-8d29-bb9429abeaee', 'role', 'authenticated')::text, true);
set local role authenticated;
select tests.eq((select page from public.admin_app_errors(7) where message = 'خطأ تجريبي'), '/s/…', 'الأخطاء: المدير يراه، ورمز الطالب محذوف من الرابط');
rollback;

-- عدم الدفع: فاتورة متأخرة توقف الرفع والتصحيح، الدفع يفتح فوراً، والمدير يقفل/يمهل
begin;
select tests.eq(private.billing_lock(tests.org('individual_teacher')), null::text, 'الدفع: لا قفل بلا فواتير متأخرة');
insert into public.invoices (organization_id, number, period_start, period_end, price_per_student, amount, status, due_on)
values (tests.org('individual_teacher'), 'INV-T-LOCK', current_date - 40, current_date - 10, 10, 100, 'issued', current_date - 1);
select tests.eq(private.billing_lock(tests.org('individual_teacher')), 'unpaid', 'الدفع: فاتورة متأخرة تقفل');
select tests.throws($q$insert into public.submissions (organization_id, assessment_id, student_id)
  select organization_id, assessment_id, student_id from public.submissions where organization_id = tests.org('individual_teacher') limit 1$q$,
  'الدفع: لا أوراق جديدة أثناء القفل');
select tests.eq((select (public.my_billing_state(tests.org('individual_teacher')))->>'locked'), null::text, 'الدفع: غير العضو لا يرى الحالة');
select tests.login('+970590000001');
set local role authenticated;
select tests.eq((public.my_billing_state(tests.org('individual_teacher')))->>'locked', 'unpaid', 'الدفع: صاحب الجهة يرى القفل');
select tests.eq((public.my_billing_state(tests.org('individual_teacher')))->'invoice'->>'number', 'INV-T-LOCK', 'الدفع: ويرى الفاتورة المستحقة');
select tests.throws($q$select public.admin_set_billing_hold(tests.org('individual_teacher'), 'auto')$q$, 'الدفع: المدرّس لا يفتح القفل بنفسه');
select tests.throws($q$update public.organizations set billing_hold = 'grace' where id = tests.org('individual_teacher')$q$, 'الدفع: ولا يعدّل عمود المهلة');
reset role;
update public.invoices set status = 'paid', paid_at = now() where number = 'INV-T-LOCK';
select tests.eq(private.billing_lock(tests.org('individual_teacher')), null::text, 'الدفع: الدفع يفتح فوراً');
select tests.login('+970590000099');
set local role authenticated;
select public.admin_set_billing_hold(tests.org('individual_teacher'), 'lock');
select tests.eq(public.org_billing_lock(tests.org('individual_teacher')), 'manual', 'الدفع: المدير يقفل يدوياً');
select public.admin_set_billing_hold(tests.org('individual_teacher'), 'grace', current_date + 10);
select tests.eq(public.org_billing_lock(tests.org('individual_teacher')), null::text, 'الدفع: والمهلة تفتح');
select public.admin_set_billing_hold(tests.org('individual_teacher'), 'auto');
reset role;
-- الفاتورة التلقائية بعد نهاية التجربة
update public.subscriptions set status = 'trial', trial_ends_on = current_date - 1
 where organization_id = tests.org('individual_teacher') and status in ('trial', 'active', 'past_due');
select tests.eq((select next_invoice_on from public.subscriptions where organization_id = tests.org('individual_teacher') and status = 'trial'), current_date, 'الدفع: موعد الفاتورة بعد التجربة');
select tests.eq(private.run_billing_cycle() >= 1, true, 'الدفع: الدورة اليومية تصدر الفاتورة');
select tests.eq((select status::text from public.subscriptions where organization_id = tests.org('individual_teacher') and status in ('trial', 'active', 'past_due')), 'active', 'الدفع: التجربة صارت اشتراكاً');
select tests.eq((select due_on from public.invoices where organization_id = tests.org('individual_teacher') and notes = 'فاتورة تلقائية'), current_date + 7, 'الدفع: مهلة 7 أيام');
select tests.eq(private.billing_lock(tests.org('individual_teacher')), null::text, 'الدفع: لا قفل خلال المهلة');
select tests.eq(private.run_billing_cycle(), 0, 'الدفع: لا فاتورة ثانية في نفس اليوم');
rollback;

-- الإشعارات: الملخصات تصل للمعلم الصحيح فقط، بلا تكرار، وكل شخص يرى إشعاراته فقط
begin;
create or replace function private.is_notify_daytime() returns boolean language sql stable as $$ select true $$;
alter table public.submissions disable trigger submissions_touch;
update public.submissions set status = 'needs_review', graded_at = now() - interval '2 days', updated_at = now() - interval '2 days'
 where organization_id = tests.org('individual_teacher');
select tests.eq(public.generate_notifications() >= 1, true, 'الإشعارات: الملخص ينشئ تذكيراً');
select tests.eq((select count(*) from public.notifications where kind = 'review_overdue' and user_id = tests.uid('+970590000001')
  and organization_id = tests.org('individual_teacher')), 1::bigint, 'الإشعارات: تذكير الأوراق المتأخرة للمدرّس');
select tests.eq((select link from public.notifications where kind = 'review_overdue' and user_id = tests.uid('+970590000001')
  and organization_id = tests.org('individual_teacher')), '/app/review?org=' || tests.org('individual_teacher')::text, 'الإشعارات: الرابط يفتح الجهة الصحيحة');
select public.generate_notifications();
select tests.eq((select count(*) from public.notifications where kind = 'review_overdue' and user_id = tests.uid('+970590000001')
  and organization_id = tests.org('individual_teacher')), 1::bigint, 'الإشعارات: لا تكرار في نفس اليوم');
select tests.eq((select count(*) from public.notifications where user_id = tests.uid('+970590000002')
  and organization_id = tests.org('individual_teacher')), 0::bigint, 'الإشعارات: لا شيء لمن ليس في الجهة');
select tests.eq((select count(*) from public.claim_pending_pushes(50)), 0::bigint, 'الإشعارات: بلا أجهزة لا يُرسل شيء');
select tests.eq((select count(*) from public.notifications where pushed_at is null), 0::bigint, 'الإشعارات: وتُعلَّم كمحسومة');
-- تذكرة دعم: رسالة المستخدم لطاقم الدعم، ورد الدعم لصاحب التذكرة
select tests.login('+970590000002');
set local role authenticated;
select tests.eq((select count(*) from public.notifications where user_id <> auth.uid()), 0::bigint, 'الإشعارات: لا يرى إشعارات غيره');
insert into public.support_tickets (organization_id, subject) values (tests.org('school'), 'تذكرة تجربة الإشعارات');
insert into public.support_messages (ticket_id, body) select id, 'مرحبا' from public.support_tickets where subject = 'تذكرة تجربة الإشعارات';
select tests.throws($q$insert into public.notifications (user_id, kind, title, dedupe_key) values (auth.uid(), 'x', 'x', 'x')$q$, 'الإشعارات: المستخدم لا ينشئ إشعاراً');
select public.save_push_subscription('https://push.example.com/abc', repeat('A', 87), repeat('B', 22), 'test');
select tests.eq((select count(*) from public.push_subscriptions), 1::bigint, 'الإشعارات: حفظ جهاز الجوال');
reset role;
select tests.eq((select count(*) from public.notifications where kind = 'support_message' and user_id = 'f118abc0-6877-4745-8d29-bb9429abeaee'), 1::bigint, 'الإشعارات: رسالة الدعم تصل للمدير');
select set_config('request.jwt.claims', json_build_object('sub', 'f118abc0-6877-4745-8d29-bb9429abeaee', 'role', 'authenticated')::text, true);
set local role authenticated;
insert into public.support_messages (ticket_id, body, from_admin) select id, 'أهلاً، تم', true from public.support_tickets where subject = 'تذكرة تجربة الإشعارات';
select tests.eq((select count(*) from public.notifications where kind = 'support_message'), 1::bigint, 'الإشعارات: المدير يرى إشعاره');
select public.mark_all_notifications_read();
select tests.eq((select count(*) from public.notifications where read_at is null), 0::bigint, 'الإشعارات: تعليم الكل كمقروء');
reset role;
select tests.eq((select link from public.notifications where kind = 'support_reply' and user_id = tests.uid('+970590000002')),
  '/school/support?org=' || tests.org('school')::text, 'الإشعارات: رد الدعم لصاحب التذكرة في منطقة المدرسة');
select tests.eq((select count(*) from public.claim_pending_pushes(50) where endpoint = 'https://push.example.com/abc'), 1::bigint, 'الإشعارات: الإرسال للجوال يجد الجهاز');
select tests.eq((select count(*) from public.claim_pending_pushes(50)), 0::bigint, 'الإشعارات: ولا يرسل مرتين');
-- إشعار الجوال فوراً، حتى ليلاً: إضافة إشعار لصاحب جهاز توقظ وظيفة push مرة واحدة
create or replace function private.is_notify_daytime() returns boolean language sql stable as $$ select false $$;
create schema if not exists net;
create table net.test_calls (url text, headers jsonb);
create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as
  $$ insert into net.test_calls values (url, headers); select 1::bigint $$;
insert into private.app_secrets (name, value) values ('functions_url', 'https://fn.example.com'), ('weekly_reports_token', 'tok')
  on conflict (name) do update set value = excluded.value;
insert into public.notifications (user_id, kind, title, dedupe_key)
values (tests.uid('+970590000002'), 'source_ready', 'انتهت القراءة', 'push-now-1'), (tests.uid('+970590000002'), 'source_ready', 'انتهت القراءة', 'push-now-2');
select tests.eq((select count(*) from net.test_calls where url = 'https://fn.example.com/push'), 1::bigint, 'الإشعارات: إشعار جديد يوقظ الإرسال فوراً (مرة واحدة)');
select tests.eq((select count(*) from public.claim_pending_pushes(50)), 2::bigint, 'الإشعارات: ويُرسل ليلاً أيضاً');
insert into public.notifications (user_id, kind, title, dedupe_key) values (tests.uid('+970590000001'), 'source_ready', 'x', 'push-now-3');
select tests.eq((select count(*) from net.test_calls), 1::bigint, 'الإشعارات: لا إيقاظ لمن لا جهاز له');
rollback;

-- تدريب الذكاء على مصادري: المصدر خاص بالمدرّس الذي أضافه فقط، داخل جهته
begin;
create or replace function tests.any_subject() returns uuid
language sql stable security definer set search_path = '' as $$ select id from public.subjects order by id limit 1 $$;
select tests.login('+970590000011');
set local role authenticated;
insert into public.teacher_sources (organization_id, subject_id, title, kind, content)
values (tests.org('school'), tests.any_subject(), 'ملخص الوحدة', 'summary', 'نص المصدر');
select tests.eq((select count(*) from public.teacher_sources), 1::bigint, 'المصادر: المدرّس يضيف مصدره ويراه');
select tests.eq((select user_id from public.teacher_sources), tests.uid('+970590000011'), 'المصادر: يُسجّل باسم من أضافه');
select tests.throws($q$insert into public.teacher_sources (organization_id, user_id, subject_id, title, content)
  values (tests.org('school'), tests.uid('+970590000012'), tests.any_subject(), 'x', 'x')$q$, 'المصادر: لا يضيف باسم زميله');
select tests.throws($q$insert into public.teacher_sources (organization_id, subject_id, title, content)
  values (tests.org('individual_teacher'), tests.any_subject(), 'x', 'x')$q$, 'المصادر: لا يضيف في جهة ليس عضواً فيها');
update public.teacher_sources set user_id = tests.uid('+970590000012'), organization_id = tests.org('individual_teacher');
select tests.eq((select count(*) from public.teacher_sources where user_id = tests.uid('+970590000011') and organization_id = tests.org('school')), 1::bigint, 'المصادر: لا يُنقل لمدرّس أو جهة أخرى');
reset role;
select tests.login('+970590000012');
set local role authenticated;
select tests.eq((select count(*) from public.teacher_sources), 0::bigint, 'المصادر: الزميل لا يرى مصادر غيره');
update public.teacher_sources set title = 'تغيير';
delete from public.teacher_sources;
reset role;
select tests.eq((select title from public.teacher_sources), 'ملخص الوحدة', 'المصادر: الزميل لا يعدّل ولا يحذف');
select tests.login('+970590000002');
set local role authenticated;
select tests.eq((select count(*) from public.teacher_sources), 0::bigint, 'المصادر: مدير المدرسة لا يرى مصادر المعلم');
reset role;
select tests.login('+970590000014');
set local role authenticated;
select tests.throws($q$insert into public.teacher_sources (organization_id, subject_id, title, content)
  values (tests.org('school'), tests.any_subject(), 'x', 'x')$q$, 'المصادر: المعلم الموقوف لا يضيف');
reset role;
set local role anon;
select tests.throws($q$select count(*) from public.teacher_sources$q$, 'المصادر: الزائر لا يقرأ شيئاً');
reset role;
update public.platform_settings set value = '{"max_per_teacher": 1}' where key = 'teacher_sources';
select tests.login('+970590000011');
set local role authenticated;
select tests.throws($q$insert into public.teacher_sources (organization_id, subject_id, title, content)
  values (tests.org('school'), tests.any_subject(), 'ثانٍ', 'x')$q$, 'المصادر: الحد الأقصى لكل مدرّس');
reset role;
rollback;

-- كتب تُقرأ على الخادم (source_read_jobs): المدرّس ينشئ طلبه بحالة «يُرفع» فقط،
-- ولا يكتب النص أو الحالة، ولا يرى طلبات زملائه، والحدود تمنع الإسراف.
begin;
create or replace function tests.any_subject() returns uuid
language sql stable security definer set search_path = '' as $$ select id from public.subjects order by id limit 1 $$;
select tests.login('+970590000011');
set local role authenticated;
insert into public.source_read_jobs (organization_id, subject_id, title, chunks, total_pages)
values (tests.org('school'), tests.any_subject(), 'كتاب ماستر', '[{"files":[],"from":1,"pages":6}]', 6);
select tests.eq((select count(*) from public.source_read_jobs), 1::bigint, 'قراءة الكتب: المدرّس ينشئ طلبه ويراه');
select tests.throws($q$insert into public.source_read_jobs (organization_id, subject_id, title, chunks, total_pages, status)
  values (tests.org('school'), tests.any_subject(), 'x', '[{"files":[],"from":1,"pages":1}]', 1, 'done')$q$, 'قراءة الكتب: لا ينشئ طلباً منتهياً');
select tests.throws($q$insert into public.source_read_jobs (organization_id, subject_id, title, chunks, total_pages)
  values (tests.org('individual_teacher'), tests.any_subject(), 'x', '[{"files":[],"from":1,"pages":1}]', 1)$q$, 'قراءة الكتب: لا ينشئ في جهة ليس عضواً فيها');
select tests.throws($q$update public.source_read_jobs set texts = '{"0":"x"}'$q$, 'قراءة الكتب: لا يكتب النص بنفسه');
select tests.throws($q$update public.source_read_jobs set status = 'done'$q$, 'قراءة الكتب: لا يغيّر الحالة بنفسه');
update public.source_read_jobs set chunks = '[{"files":["a"],"from":1,"pages":6}]';
select tests.eq((select chunks->0->'files'->>0 from public.source_read_jobs), 'a', 'قراءة الكتب: يكتب أسماء ملفاته أثناء الرفع');
select tests.throws($q$insert into public.source_read_jobs (organization_id, subject_id, title, chunks, total_pages)
  values (tests.org('school'), tests.any_subject(), 'x', '[{"files":[],"from":1,"pages":1}]', 999)$q$, 'قراءة الكتب: 300 صفحة حداً أقصى');
insert into public.source_read_jobs (organization_id, subject_id, title, chunks, total_pages)
values (tests.org('school'), tests.any_subject(), 'ثانٍ', '[{"files":[],"from":1,"pages":1}]', 1),
       (tests.org('school'), tests.any_subject(), 'ثالث', '[{"files":[],"from":1,"pages":1}]', 1);
select tests.throws($q$insert into public.source_read_jobs (organization_id, subject_id, title, chunks, total_pages)
  values (tests.org('school'), tests.any_subject(), 'رابع', '[{"files":[],"from":1,"pages":1}]', 1)$q$, 'قراءة الكتب: 3 كتب معاً حداً أقصى');
reset role;
select tests.login('+970590000012');
set local role authenticated;
select tests.eq((select count(*) from public.source_read_jobs), 0::bigint, 'قراءة الكتب: الزميل لا يرى طلبات غيره');
delete from public.source_read_jobs;
reset role;
select tests.eq((select count(*) from public.source_read_jobs), 3::bigint, 'قراءة الكتب: الزميل لا يحذف طلبات غيره');
select tests.login('+970590000011');
set local role authenticated;
select tests.throws($q$select public.save_source_read_chunk((select id from public.source_read_jobs limit 1), 0, 'x', 6)$q$, 'قراءة الكتب: حفظ النص للخادم فقط');
delete from public.source_read_jobs;
select tests.eq((select count(*) from public.source_read_jobs), 0::bigint, 'قراءة الكتب: المدرّس يلغي طلبه');
reset role;
rollback;

-- ---------------------------------------------------------------- متابعة العملاء (CRM)
begin;
-- مسجّل جديد: جهته نشطة فوراً بلا موافقة، ومدير المنصة يصله إشعار.
insert into auth.users (id, phone) values ('c0000000-0000-4000-8000-000000000001', '+970590000777');
insert into public.profiles (id, phone) values ('c0000000-0000-4000-8000-000000000001', '+970590000777') on conflict do nothing;
select tests.login('+970590000777');
set local role authenticated;
select public.create_organization('أكاديمية تجربة', 'individual_teacher', 'سامي تجربة');
select tests.eq((select status::text from public.organizations where name = 'أكاديمية تجربة'), 'active', 'CRM: التسجيل الجديد نشط فوراً بلا موافقة');
update public.profiles set birth_date = '1990-05-04' where id = auth.uid();
select tests.eq((select birth_date from public.profiles where id = auth.uid()), '1990-05-04'::date, 'CRM: المدرّس يحفظ تاريخ ميلاده');
select tests.throws($$update public.profiles set last_seen_at = now() - interval '1 year' where id = auth.uid()$$, 'CRM: لا يزوّر آخر ظهور');
select public.touch_last_seen();
select tests.eq((select last_seen_at is not null from public.profiles where id = auth.uid()), true, 'CRM: يُسجَّل آخر ظهور');
select tests.throws($$select public.admin_crm_overview()$$, 'CRM: المدرّس لا يفتح المتابعة');
select tests.eq((select count(*) from public.crm_events), 0::bigint, 'CRM: المدرّس لا يرى سجل التواصل');
select tests.throws($$insert into public.crm_events (user_id, kind, channel) values (auth.uid(), 'note', 'note')$$, 'CRM: المدرّس لا يكتب في السجل');
reset role;
select tests.eq((select count(*) from public.notifications where kind = 'crm_new' and body like 'أكاديمية تجربة%' and user_id = tests.uid('+970590000099')), 1::bigint, 'CRM: إشعار «مسجّل جديد» للمدير');

-- المدير العام: يرى الجديد ويحتاج ترحيباً، ثم يسجّل الإرسال فيختفي من «يحتاج ترحيب».
select tests.login('+970590000099');
set local role authenticated;
select tests.eq((select (p ->> 'needs_welcome')::boolean from jsonb_array_elements(public.admin_crm_overview() -> 'people') p
                  where p ->> 'phone' = '+970590000777'), true, 'CRM: المسجّل الجديد يحتاج ترحيباً');
select tests.eq((select p ->> 'welcome_kind' from jsonb_array_elements(public.admin_crm_overview() -> 'people') p
                  where p ->> 'phone' = '+970590000777'), 'welcome_tutor', 'CRM: رسالة ترحيب المدرّس الخصوصي');
insert into public.crm_events (user_id, kind, channel, body) values (tests.uid('+970590000777'), 'welcome', 'whatsapp', 'أهلاً');
select tests.eq((select (p ->> 'needs_welcome')::boolean from jsonb_array_elements(public.admin_crm_overview() -> 'people') p
                  where p ->> 'phone' = '+970590000777'), false, 'CRM: بعد الترحيب يخرج من القائمة');
select tests.eq(public.admin_crm_phone(tests.uid('+970590000777')), '+970590000777', 'CRM: رقم الشخص للـSMS');
select tests.eq((select count(*) from jsonb_array_elements(public.admin_crm_overview() -> 'people') p
                  where p ->> 'phone' = '+970590000099'), 0::bigint, 'CRM: طاقم المنصة ليس في القائمة');
select public.admin_crm_save_settings(jsonb_build_object('inactive_days', 10, 'trial_soon_days', 2, 'templates', '{}'::jsonb));
select tests.throws($$select public.admin_crm_save_settings('{"inactive_days": 1, "trial_soon_days": 2, "templates": {}}')$$, 'CRM: أيام الغياب غير منطقية');
-- المحاسب بلا قسم المتابعة لا يفتحها.
select public.admin_add_staff('+970590000011', null, 'accountant', array['finance']);
select public.admin_add_staff('+970590000012', null, 'custom', array['crm']);
select tests.login('+970590000011');
select tests.throws($$select public.admin_crm_overview()$$, 'CRM: المحاسب لا يفتح المتابعة');
select tests.eq((select count(*) from public.crm_events), 0::bigint, 'CRM: المحاسب لا يرى السجل');
select tests.login('+970590000012');
select tests.eq(jsonb_typeof(public.admin_crm_overview() -> 'people'), 'array', 'CRM: موظف المتابعة يفتح القسم');
select tests.eq((select count(*) from public.crm_events), 1::bigint, 'CRM: موظف المتابعة يرى السجل');
reset role;
-- غائب طويلاً، وتجربة تنتهي قريباً، وعيد ميلاد اليوم.
update public.profiles set last_seen_at = now() - interval '40 days', created_at = now() - interval '50 days',
       birth_date = ((now() at time zone 'Asia/Gaza')::date - interval '30 years')::date
 where phone = '+970590000777';
update public.subscriptions set trial_ends_on = (now() at time zone 'Asia/Gaza')::date + 1
 where organization_id = (select id from public.organizations where name = 'أكاديمية تجربة');
select tests.eq((select inactive_due from private.crm_people() where phone = '+970590000777'), true, 'CRM: الغائب طويلاً يظهر للتذكير');
select tests.eq((select trial_state || ':' || trial_days || ':' || trial_due from private.crm_people() where phone = '+970590000777'), 'trial:1:true', 'CRM: التجربة تنتهي غداً');
select tests.eq((select birthday_in || ':' || birthday_due from private.crm_people() where phone = '+970590000777'), '0:true', 'CRM: عيد الميلاد اليوم');
-- طلب صاحب المنصة: لا ملخص صباحي يومي للمتابعة.
select private.crm_daily_digest();
select tests.eq((select count(*) from public.notifications where kind = 'crm_digest' and user_id = tests.uid('+970590000012')), 0::bigint, 'CRM: لا ملخص صباحي يومي');
rollback;

\echo 'كل الفحوص نجحت ✓'
