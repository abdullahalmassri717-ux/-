// POST { userId, kind, body, organizationId? } with a platform staff member's sign-in token.
// Sends one SMS from the platform's TweetSMS balance to a teacher or school owner
// (CRM follow-up: welcome, birthday, reminder) and saves it in the contact log.
// The database decides who may do this (the «crm» staff section): the phone number
// and the log entry are both read/written as the caller, never with full access.
import { corsHeaders, json, userClient } from '../_shared/http.ts';
import { sendSms, smsReady } from '../_shared/sms.ts';

const KINDS = ['welcome', 'birthday', 'inactive', 'trial', 'other'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let input: { userId?: string; kind?: string; body?: string; organizationId?: string | null };
  try {
    input = await req.json();
  } catch {
    return json({ error: 'الطلب غير صالح.' }, 400);
  }
  const userId = String(input.userId ?? '');
  const kind = KINDS.includes(String(input.kind)) ? String(input.kind) : 'other';
  const body = String(input.body ?? '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(userId) || !body) return json({ error: 'الطلب غير صالح.' }, 400);
  if (body.length > 700) return json({ error: 'الرسالة طويلة جداً للـSMS (10 رسائل كحد أقصى).' }, 400);

  const db = userClient(req);
  const { data: phone, error } = await db.rpc('admin_crm_phone', { p_user: userId });
  if (error) return json({ error: 'ليس لديك صلاحية متابعة العملاء.' }, 403);
  if (!phone) return json({ error: 'لا يوجد رقم هاتف لهذا الشخص.' }, 400);
  if (!smsReady()) return json({ error: 'خدمة الرسائل النصية غير مفعّلة على الخادم.' }, 400);

  const failed = await sendSms(String(phone), body);
  if (failed) {
    console.error('crm-sms', failed);
    const noCredit = failed.includes('not enough credit');
    return json({ error: noCredit ? 'رصيد الرسائل النصية انتهى. اشحن الرصيد من حساب TweetSMS.' : 'تعذّر إرسال الرسالة النصية الآن.' }, 502);
  }
  const { data: logged } = await db
    .from('crm_events')
    .insert({ user_id: userId, organization_id: input.organizationId || null, kind, channel: 'sms', body })
    .select('id, created_at')
    .single();
  return json({ sent: true, event: logged ?? null });
});
