-- كتاب كامل يُحفظ عدة أجزاء (كل جزء مصدر حتى 60 ألف حرف)، فنرفع حد المصادر
-- لكل مدرّس من 60 إلى 150. لا يغيّر القيمة إن عدّلها مدير المنصة يدوياً.
update public.platform_settings
   set value = jsonb_set(value, '{max_per_teacher}', '150')
 where key = 'teacher_sources'
   and coalesce((value->>'max_per_teacher')::int, 60) = 60;
