-- =============================================================================
-- سندات القبض، والدفع الجزئي، والباقي (كشف حساب الجهة)
-- =============================================================================
-- • كل دفعة مؤكدة (يسجّلها المدير أو يؤكد إيصالها) تأخذ سند قبض برقم متسلسل
--   بلا فجوات، مع تاريخ الدفع، والمتبقي على الفاتورة وعلى الحساب بعد الدفعة.
-- • السند لا يُحذف ولا تتغير حالته: يُلغى فقط مع ذكر السبب (يبقى في السجل).
-- • كشف حساب الجهة: الفواتير (عليه) والدفعات (له) والرصيد المتبقي بعد كل حركة.
--   يراه مالك الجهة ومدير المنصة (قسم المالية). معلمو المدرسة لا يرونه.
-- لا يغيّر نوع receipt_status: السند الملغى يصبح «rejected» مع voided_at،
-- فتسقط الدفعة تلقائياً من كل حساب للمدفوع.

alter table public.payment_receipts
  add column if not exists voucher_no            bigint unique,
  add column if not exists paid_on               date,
  add column if not exists balance_after         numeric(12,2),
  add column if not exists account_balance_after numeric(12,2),
  add column if not exists voided_at             timestamptz,
  add column if not exists voided_by             uuid references public.profiles (id) on delete set null,
  add column if not exists void_reason           text;

-- عدّاد بلا فجوات (sequence قد يقفز رقماً عند فشل عملية).
create table if not exists private.counters (
  key   text primary key,
  value bigint not null default 0
);
insert into private.counters (key, value) values ('payment_voucher', 0) on conflict (key) do nothing;

create or replace function private.next_counter(p_key text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v bigint;
begin
  update private.counters set value = value + 1 where key = p_key returning value into v;
  if v is null then
    insert into private.counters (key, value) values (p_key, 1) returning value into v;
  end if;
  return v;
end $$;
revoke execute on function private.next_counter(text) from public, anon, authenticated;

-- ما فوتر على الجهة ناقص ما دفعته (الفواتير الملغاة لا تُحسب).
create or replace function private.org_balance(p_org uuid)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(amount) from public.invoices where organization_id = p_org and status <> 'void'), 0)
       - coalesce((select sum(r.amount) from public.payment_receipts r
                     join public.invoices i on i.id = r.invoice_id and i.status <> 'void'
                    where r.organization_id = p_org and r.status = 'confirmed'), 0)
$$;
revoke execute on function private.org_balance(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1) أرقام للدفعات المؤكدة الموجودة (بترتيب تأكيدها)
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_inv_paid numeric;
  v_org_paid numeric;
begin
  for r in
    select p.id, p.invoice_id, p.organization_id, p.amount, coalesce(p.reviewed_at, p.created_at) as at, i.amount as inv_amount
      from public.payment_receipts p join public.invoices i on i.id = p.invoice_id
     where p.status = 'confirmed' and p.voucher_no is null
     order by coalesce(p.reviewed_at, p.created_at), p.created_at, p.id
  loop
    select coalesce(sum(amount), 0) into v_inv_paid from public.payment_receipts
     where invoice_id = r.invoice_id and voucher_no is not null;
    select coalesce(sum(p.amount), 0) into v_org_paid from public.payment_receipts p
      join public.invoices i on i.id = p.invoice_id and i.status <> 'void'
     where p.organization_id = r.organization_id and p.voucher_no is not null;
    update public.payment_receipts set
      voucher_no = private.next_counter('payment_voucher'),
      paid_on = (r.at at time zone 'Asia/Gaza')::date,
      balance_after = r.inv_amount - v_inv_paid - r.amount,
      account_balance_after = coalesce((select sum(amount) from public.invoices
                                         where organization_id = r.organization_id and status <> 'void'
                                           and created_at <= r.at), 0) - v_org_paid - r.amount
     where id = r.id;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2) إصدار السند عند التأكيد، ومنع تغيير دفعة لها سند
-- ---------------------------------------------------------------------------
create or replace function private.payment_voucher()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.invoices%rowtype;
  v_paid numeric;
begin
  if tg_op = 'UPDATE' and old.voucher_no is not null then
    if old.voided_at is not null and (new.status is distinct from old.status or new.voided_at is distinct from old.voided_at) then
      raise exception 'هذا السند ملغى ولا يمكن تغييره.';
    end if;
    if new.status is distinct from old.status and new.voided_at is null then
      raise exception 'لهذه الدفعة سند قبض رقم %. ألغِ السند بدلاً من تغيير حالتها.', old.voucher_no;
    end if;
    return new;
  end if;

  if new.status = 'confirmed' and new.voucher_no is null then
    select * into v_inv from public.invoices where id = new.invoice_id;
    select coalesce(sum(amount), 0) into v_paid from public.payment_receipts
     where invoice_id = new.invoice_id and status = 'confirmed' and id <> new.id;
    new.voucher_no := private.next_counter('payment_voucher');
    new.paid_on := coalesce(new.paid_on, private.gaza_now()::date);
    new.balance_after := v_inv.amount - v_paid - new.amount;
    new.account_balance_after := private.org_balance(new.organization_id)
      - case when tg_op = 'UPDATE' and old.status = 'confirmed' then 0 else new.amount end;
  end if;
  return new;
end $$;
drop trigger if exists payment_receipts_voucher on public.payment_receipts;
-- الاسم بعد payment_receipts_sync حتى يعمل بعده (المشغّلات تعمل بالترتيب الأبجدي).
create trigger payment_receipts_voucher before insert or update on public.payment_receipts
  for each row execute function private.payment_voucher();

-- إشعار مالك الجهة: وصلت دفعتك، أو أُلغي السند.
create or replace function private.notify_on_voucher()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_number text;
begin
  select number into v_number from public.invoices where id = new.invoice_id;
  if new.voucher_no is not null and (tg_op = 'INSERT' or old.voucher_no is null) then
    perform private.add_notification(m.user_id, new.organization_id, 'payment_received', 'وصلت دفعتك ✓',
      'سجّلنا دفعة بمبلغ ' || trim(to_char(new.amount, 'FM999999990.##')) || ' على الفاتورة ' || v_number ||
        ' (سند قبض رقم ' || new.voucher_no || ').' ||
        case when new.balance_after > 0 then ' المتبقي عليها ' || trim(to_char(new.balance_after, 'FM999999990.##')) || '.' else ' الفاتورة مدفوعة بالكامل، شكراً لك.' end,
      private.notify_link(private.area_path(m.user_id, new.organization_id, '/app/billing', '/school/billing'), new.organization_id),
      'voucher:' || new.id::text)
    from public.memberships m
    where m.organization_id = new.organization_id and m.role = 'owner' and m.status = 'active';
  elsif tg_op = 'UPDATE' and new.voided_at is not null and old.voided_at is null then
    perform private.add_notification(m.user_id, new.organization_id, 'payment_voided', 'أُلغي سند قبض',
      'أُلغي سند القبض رقم ' || new.voucher_no || ' على الفاتورة ' || v_number ||
        coalesce('. السبب: ' || new.void_reason, '') || '.',
      private.notify_link(private.area_path(m.user_id, new.organization_id, '/app/billing', '/school/billing'), new.organization_id),
      'voucher_void:' || new.id::text)
    from public.memberships m
    where m.organization_id = new.organization_id and m.role = 'owner' and m.status = 'active';
  end if;
  return null;
exception when others then
  raise warning 'notify_on_voucher: %', sqlerrm;
  return null;
end $$;
drop trigger if exists payment_receipts_voucher_notify on public.payment_receipts;
create trigger payment_receipts_voucher_notify after insert or update on public.payment_receipts
  for each row execute function private.notify_on_voucher();

-- دفعة لها سند لا تُحذف (تُلغى). الحذف المتتالي عند حذف جهة لا يمر بهذه السياسة.
drop policy if exists receipts_admin_delete on public.payment_receipts;
create policy receipts_admin_delete on public.payment_receipts for delete to authenticated
  using (private.admin_can('finance') and voucher_no is null);

-- إعادة حساب حالة الفاتورة: إذا أُلغيت دفعة من فاتورة «مدفوعة» تعود مستحقة
-- (أو متأخرة إن فات موعدها). قبل هذا كانت تبقى «مدفوعة».
create or replace function private.refresh_invoice_status(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.invoices%rowtype;
  v_paid numeric;
  v_pending boolean;
begin
  select * into v_inv from public.invoices where id = p_invoice;
  if v_inv.id is null or v_inv.status = 'void' then
    return;
  end if;
  select coalesce(sum(amount) filter (where status = 'confirmed'), 0),
         bool_or(status = 'pending')
    into v_paid, v_pending
    from public.payment_receipts where invoice_id = p_invoice;
  if v_paid >= v_inv.amount then
    if v_inv.status <> 'paid' then
      update public.invoices set status = 'paid' where id = p_invoice;
    end if;
  elsif coalesce(v_pending, false) then
    if v_inv.status in ('issued', 'overdue', 'paid') then
      update public.invoices set status = 'pending_confirmation' where id = p_invoice;
    end if;
  elsif v_inv.status in ('pending_confirmation', 'paid') then
    update public.invoices
       set status = case when v_inv.due_on < private.gaza_now()::date then 'overdue' else 'issued' end::public.invoice_status
     where id = p_invoice;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3) تسجيل دفعة (مع تاريخها) وإلغاء سند
-- ---------------------------------------------------------------------------
drop function if exists public.admin_record_payment(uuid, numeric, text, text, text);
create or replace function public.admin_record_payment(
  p_invoice uuid, p_amount numeric, p_method text, p_reference text default null, p_note text default null,
  p_paid_on date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.invoices%rowtype;
  v_left numeric;
  v_id uuid;
begin
  if not private.admin_can('finance') then
    raise exception 'هذا الإجراء لقسم المالية فقط' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'اكتب مبلغاً أكبر من صفر';
  end if;
  if p_paid_on is not null and p_paid_on > private.gaza_now()::date then
    raise exception 'تاريخ الدفع لا يكون في المستقبل';
  end if;
  select * into v_inv from public.invoices where id = p_invoice and status <> 'void' for update;
  if v_inv.id is null then
    raise exception 'الفاتورة غير موجودة أو ملغاة';
  end if;
  v_left := v_inv.amount - coalesce((select sum(amount) from public.payment_receipts
                                      where invoice_id = p_invoice and status = 'confirmed'), 0);
  if round(p_amount, 2) > round(v_left, 2) then
    raise exception 'المبلغ أكبر من المتبقي على الفاتورة (%)', trim(to_char(greatest(v_left, 0), 'FM999999990.##'));
  end if;
  insert into public.payment_receipts (invoice_id, organization_id, method, amount, reference, status, review_note,
                                       uploaded_by, recorded_by_admin, paid_on)
  values (p_invoice, v_inv.organization_id, p_method::public.payment_method, round(p_amount, 2), nullif(trim(p_reference), ''),
          'confirmed', nullif(trim(p_note), ''), auth.uid(), true, coalesce(p_paid_on, private.gaza_now()::date))
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.admin_record_payment(uuid, numeric, text, text, text, date) from public, anon;
grant execute on function public.admin_record_payment(uuid, numeric, text, text, text, date) to authenticated;

create or replace function public.admin_void_payment(p_receipt uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.payment_receipts%rowtype;
begin
  if not private.admin_can('finance') then
    raise exception 'هذا الإجراء لقسم المالية فقط' using errcode = '42501';
  end if;
  if nullif(trim(p_reason), '') is null then
    raise exception 'اكتب سبب إلغاء السند';
  end if;
  select * into r from public.payment_receipts where id = p_receipt for update;
  if r.id is null then
    raise exception 'الدفعة غير موجودة';
  end if;
  if r.voided_at is not null then
    raise exception 'السند ملغى من قبل';
  end if;
  if r.status <> 'confirmed' or r.voucher_no is null then
    raise exception 'لا يوجد سند قبض لهذه الدفعة';
  end if;
  update public.payment_receipts
     set status = 'rejected', voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason),
         review_note = 'أُلغي السند: ' || trim(p_reason)
   where id = p_receipt;
end $$;
revoke execute on function public.admin_void_payment(uuid, text) from public, anon;
grant execute on function public.admin_void_payment(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4) كشف حساب الجهة: الفواتير والدفعات والرصيد بعد كل حركة
-- ---------------------------------------------------------------------------
create or replace function public.org_account_statement(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if not (private.is_org_owner(p_org) or private.admin_can('finance')) then
    raise exception 'كشف الحساب لمالك الجهة فقط' using errcode = '42501';
  end if;
  with moves as (
    select (i.created_at at time zone 'Asia/Gaza')::date as on_date, 0 as ord, i.created_at as at,
           'invoice' as kind, i.number as ref, i.id as invoice_id, i.number as invoice_number,
           null::bigint as voucher_no, i.amount as debit, 0::numeric as credit, i.notes as note,
           i.period_start, i.period_end, null::text as method
      from public.invoices i
     where i.organization_id = p_org and i.status <> 'void'
    union all
    select r.paid_on, 1, coalesce(r.reviewed_at, r.created_at),
           'payment', r.voucher_no::text, r.invoice_id, i.number,
           r.voucher_no, 0, r.amount, r.reference, null, null, r.method::text
      from public.payment_receipts r
      join public.invoices i on i.id = r.invoice_id and i.status <> 'void'
     where r.organization_id = p_org and r.status = 'confirmed'
  ), run as (
    select m.*, sum(debit - credit) over (order by on_date, ord, at, ref rows unbounded preceding) as balance
      from moves m
  )
  select jsonb_build_object(
    'org_name', (select name from public.organizations where id = p_org),
    'invoiced', coalesce(sum(debit), 0),
    'paid', coalesce(sum(credit), 0),
    'balance', coalesce(sum(debit - credit), 0),
    'entries', coalesce(jsonb_agg(jsonb_build_object(
        'date', on_date, 'kind', kind, 'ref', ref, 'invoice_id', invoice_id, 'invoice_number', invoice_number,
        'voucher_no', voucher_no, 'debit', debit, 'credit', credit, 'balance', balance, 'note', note,
        'period_start', period_start, 'period_end', period_end, 'method', method)
      order by on_date, ord, at, ref), '[]'::jsonb))
    into v
    from run;
  return v;
end $$;
revoke execute on function public.org_account_statement(uuid) from public, anon;
grant execute on function public.org_account_statement(uuid) to authenticated;
