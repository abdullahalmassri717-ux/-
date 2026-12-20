-- الملخص الصباحي لمتابعة العملاء كان يذكّر بنفس الشخص كل يوم (مثلاً «ترحيب: 1»)
-- طالما لم تُسجَّل له رسالة. الآن: كل شخص يُذكر في الملخص مرة واحدة فقط لكل سبب.
-- الشخص يبقى ظاهراً في شاشة «المتابعة» حتى تُرسل له الرسالة أو تضغط «تخطّي».

create table if not exists private.crm_digest_sent (
  user_id  uuid not null references public.profiles(id) on delete cascade,
  due_key  text not null,           -- welcome | birthday:<تاريخ> | inactive:<آخر ظهور> | trial:<الحالة>:<النهاية>
  sent_at  timestamptz not null default now(),
  primary key (user_id, due_key)
);
revoke all on private.crm_digest_sent from public, anon, authenticated;

-- كل سبب متابعة مستحق اليوم، مع مفتاح يتغير فقط عندما يصبح السبب مستحقاً من جديد.
create or replace function private.crm_due_keys()
returns table (user_id uuid, kind text, due_key text)
language sql stable security definer set search_path = '' as $$
  select x.user_id, k.kind, k.due_key
    from private.crm_people() x
    cross join lateral (values
      ('welcome',  case when x.needs_welcome then 'welcome' end),
      ('birthday', case when x.birthday_due then 'birthday:' || ((now() at time zone 'Asia/Gaza')::date + x.birthday_in)::text end),
      ('inactive', case when x.inactive_due then 'inactive:' || (coalesce(x.last_seen, x.joined_at) at time zone 'Asia/Gaza')::date::text end),
      ('trial',    case when x.trial_due then 'trial:' || x.trial_state || ':' || ((now() at time zone 'Asia/Gaza')::date + x.trial_days)::text end)
    ) k(kind, due_key)
   where k.due_key is not null
$$;
revoke execute on function private.crm_due_keys() from public, anon, authenticated;

create or replace function private.crm_daily_digest()
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Gaza')::date;
  v_new jsonb;
  w int; b int; i int; t int;
  v_body text;
begin
  -- الجديد فقط: من لم يُذكر في ملخص سابق لنفس السبب
  select coalesce(jsonb_agg(jsonb_build_object('user_id', d.user_id, 'kind', d.kind, 'due_key', d.due_key)), '[]'::jsonb)
    into v_new
    from private.crm_due_keys() d
   where not exists (select 1 from private.crm_digest_sent s where s.user_id = d.user_id and s.due_key = d.due_key);

  select count(*) filter (where e ->> 'kind' = 'welcome'),
         count(*) filter (where e ->> 'kind' = 'birthday'),
         count(*) filter (where e ->> 'kind' = 'inactive'),
         count(*) filter (where e ->> 'kind' = 'trial')
    into w, b, i, t
    from jsonb_array_elements(v_new) e;
  if w + b + i + t = 0 then
    return;
  end if;

  v_body := concat_ws(' · ',
    case when w > 0 then 'ترحيب: ' || w end,
    case when b > 0 then 'أعياد ميلاد: ' || b end,
    case when t > 0 then 'الفترة التجريبية: ' || t end,
    case when i > 0 then 'غائبون: ' || i end);
  perform private.add_notification(s, null, 'crm_digest', 'رسائل المتابعة الجاهزة لليوم', v_body,
    '/admin/crm', 'crm_digest:' || v_today::text)
  from private.staff_with('crm') s;

  insert into private.crm_digest_sent (user_id, due_key)
  select (e ->> 'user_id')::uuid, e ->> 'due_key' from jsonb_array_elements(v_new) e
  on conflict do nothing;
exception when others then
  raise warning 'crm_daily_digest: %', sqlerrm;
end $$;
revoke execute on function private.crm_daily_digest() from public, anon, authenticated;

-- من ذُكر في الملخصات السابقة وما زال ينتظر لا يُذكر مرة أخرى.
insert into private.crm_digest_sent (user_id, due_key)
select user_id, due_key from private.crm_due_keys()
on conflict do nothing;
