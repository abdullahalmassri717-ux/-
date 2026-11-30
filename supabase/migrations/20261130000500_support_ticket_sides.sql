-- ============================================================================
-- دقة — فصل جهتي تذكرة الدعم الفني:
-- قبل هذا، أي رسالة يكتبها موظف دعم كانت تُعلَّم «من فريق الدعم» حتى لو كتبها
-- من صفحة الدعم في جهته كمعلم/مدير عادي (مثلاً مدير المنصة يجرّب حساب مدرسة).
-- الآن: الرسالة تكون «من الدعم» فقط إذا أرسلتها لوحة الإدارة صراحة (from_admin)
-- وكان المرسل فعلاً موظف دعم. غير ذلك هي رسالة صاحب التذكرة.
-- ============================================================================

create or replace function private.support_message_stamp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.from_admin := coalesce(new.from_admin, false) and private.admin_can('support');
  new.sender_id := auth.uid();
  update public.support_tickets
     set updated_at = now(),
         status = case when new.from_admin then status else 'open' end
   where id = new.ticket_id;
  return new;
end $$;

-- تصحيح الرسائل القديمة: ما كتبه صاحب التذكرة نفسه هو رسالته هو، لا رد الدعم.
update public.support_messages m
   set from_admin = false
  from public.support_tickets t
 where t.id = m.ticket_id
   and m.from_admin
   and m.sender_id = t.created_by;
