// POST { reportIds } with the teacher's sign-in token.
// Sends queued parent reports on WhatsApp. The secrets it needs are listed in
// ../_shared/whatsapp.ts. Without them the reports stay "queued" and the screen
// says WhatsApp is not connected yet.
import { adminClient, corsHeaders, json, userClient } from '../_shared/http.ts';
import { messagingReady, reportsPaused, sendQueuedReports, TRIAL_REPORTS_MESSAGE, trialOrgs } from '../_shared/whatsapp.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let ids: string[] = [];
  try {
    ids = ((await req.json()).reportIds ?? []).map(String).slice(0, 500);
  } catch {
    return json({ error: 'الطلب غير صالح.' }, 400);
  }
  if (!ids.length) return json({ sent: 0 });

  // Only reports the caller can see (Row Level Security).
  const { data: visible, error } = await userClient(req).from('reports').select('id, organization_id').in('id', ids);
  if (error) return json({ error: 'ليس لديك صلاحية.' }, 403);
  const allowed = (visible ?? []).map((r) => r.id as string);
  if (!allowed.length) return json({ sent: 0 });

  if (!messagingReady()) {
    return json({ sent: 0, error: 'التقارير محفوظة في قائمة الانتظار. الإرسال الآلي (واتساب أو رسائل SMS) لم يُفعَّل بعد على الخادم.' });
  }
  const admin = adminClient();
  if (await reportsPaused(admin)) {
    return json({ sent: 0, error: 'التقارير محفوظة في قائمة الانتظار. إرسال التقارير متوقف مؤقتاً من إدارة المنصة.' });
  }
  // Free trial: no parent messages until the first payment (they stay queued).
  const orgs = [...new Set((visible ?? []).map((r) => String(r.organization_id)))];
  if ((await trialOrgs(admin, orgs)).size) return json({ sent: 0, error: TRIAL_REPORTS_MESSAGE });
  return json({ sent: await sendQueuedReports(admin, allowed) });
});
