// Educational game link /g/<code> (الألعاب التعليمية). No account needed.
//
// GET  ?code=<game code>                          -> the game (title, type, content).
//                                                     Never returns the list of students.
// POST { code, action:'start', studentCode }      -> checks the student's private 4-digit
//                                                     code, returns their first name.
// POST { code, action:'finish', studentCode,
//        answers:[{kind,i,choice|ok}], seconds }  -> checks the answers against the saved
//                                                     game and stores the result for the teacher.
//
// Guessing codes is limited the same way as the exam link: 5 wrong codes from
// one device in 15 minutes blocks it, and many wrong codes on one game from many
// devices pause any device with a wrong code.
import { adminClient, corsHeaders, json } from '../_shared/http.ts';
import { billingLock } from '../_shared/billingLock.ts';
import { checkAnswers, isGameType, normalizeGameContent } from '../_shared/gameContent.ts';

const WRONG_CODE_LIMIT = 5;
const WINDOW_MINUTES = 15;
const LINK_WRONG_CODE_LIMIT = 30;
// A student can replay as much as they like, but only this many results a day are kept.
const DAILY_PLAYS_PER_STUDENT = 40;

async function clientHash(req: Request, gameId: string): Promise<string> {
  const ip =
    (req.headers.get('cf-connecting-ip') ?? '').trim() ||
    (req.headers.get('x-real-ip') ?? '').trim() ||
    (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() ||
    'unknown';
  const salt = Deno.env.get('LINK_ATTEMPT_SALT') ?? Deno.env.get('SUPABASE_URL') ?? '';
  const bytes = new TextEncoder().encode(`${salt}:game:${gameId}:${ip}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const admin = adminClient();

  const findGame = async (code: string) => {
    if (!/^[a-z0-9]{6,20}$/i.test(code)) return null;
    const { data, error } = await admin
      .from('learning_games')
      .select('id, organization_id, group_id, title, game_type, content, link_open')
      .eq('play_code', code.toLowerCase())
      .maybeSingle();
    if (error) console.error('student-game: lookup failed', error.message);
    if (!data) return null;
    // Organization read separately (never embed organizations, see student-submit).
    const { data: org } = await admin.from('organizations').select('name, status').eq('id', data.organization_id).maybeSingle();
    if (!org || org.status !== 'active') return null;
    return { ...data, orgName: org.name as string };
  };

  if (req.method === 'GET') {
    const g = await findGame(new URL(req.url).searchParams.get('code') ?? '');
    if (!g) return json({ error: 'الرابط غير صحيح أو انتهت صلاحيته.' }, 404);
    return json({
      title: g.title,
      gameType: g.game_type,
      organizationName: g.orgName,
      open: g.link_open,
      content: g.link_open ? normalizeGameContent(g.content) : null,
    });
  }
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let body: { code?: string; action?: string; studentCode?: string; answers?: unknown; seconds?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'الطلب غير صالح.' }, 400);
  }
  const g = await findGame(String(body.code ?? ''));
  if (!g) return json({ error: 'الرابط غير صحيح أو انتهت صلاحيته.' }, 404);
  if (!g.link_open) return json({ error: 'المدرّس أغلق رابط هذه اللعبة.', closed: true }, 403);
  if (!isGameType(g.game_type)) return json({ error: 'اللعبة غير متاحة.' }, 404);
  if (await billingLock(admin, g.organization_id)) return json({ error: 'اللعبة متوقفة مؤقتاً عند المدرّس. تواصل معه.' }, 403);

  const hash = await clientHash(req, g.id);
  const since = new Date(Date.now() - WINDOW_MINUTES * 60_000).toISOString();
  const wrong = (thisDevice: boolean) => {
    let q = admin
      .from('learning_game_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('game_id', g.id)
      .eq('succeeded', false)
      .gte('created_at', since);
    if (thisDevice) q = q.eq('client_hash', hash);
    return q.then(({ count }) => count ?? 0);
  };
  const [deviceWrong, linkWrong] = await Promise.all([wrong(true), wrong(false)]);
  if (deviceWrong >= WRONG_CODE_LIMIT || (linkWrong >= LINK_WRONG_CODE_LIMIT && deviceWrong > 0)) {
    return json({ error: `محاولات كثيرة. انتظر ${WINDOW_MINUTES} دقيقة ثم حاول مرة أخرى.` }, 429);
  }

  const studentCode = String(body.studentCode ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  if (!/^[0-9]{4}$/.test(studentCode)) return json({ error: 'رمز الطالب 4 أرقام.' }, 400);
  // The student must be active and in the game's group.
  const { data: student } = await admin
    .from('students')
    .select('id, full_name, group_students!inner(group_id, left_at)')
    .eq('organization_id', g.organization_id)
    .eq('student_code', studentCode)
    .eq('status', 'active')
    .eq('group_students.group_id', g.group_id)
    .is('group_students.left_at', null)
    .maybeSingle();

  if (body.action === 'start' || !student) {
    await admin.from('learning_game_attempts').insert({ game_id: g.id, client_hash: hash, succeeded: !!student });
    if (Math.random() < 0.02) {
      await admin.from('learning_game_attempts').delete().lt('created_at', new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
    }
  }
  if (!student) return json({ error: 'رمز الطالب غير صحيح. تأكد منه مع المدرّس.' }, 404);
  const firstName = String(student.full_name).split(/\s+/)[0];

  if (body.action === 'start') {
    const { data: best } = await admin
      .from('learning_game_plays')
      .select('score, total')
      .eq('game_id', g.id)
      .eq('student_id', student.id)
      .order('score', { ascending: false })
      .limit(1)
      .maybeSingle();
    return json({ ok: true, firstName, best: best ? { score: best.score, total: best.total } : null });
  }

  if (body.action !== 'finish') return json({ error: 'الطلب غير صالح.' }, 400);
  const content = normalizeGameContent(g.content);
  const { results, score, total } = checkAnswers(content, body.answers);
  if (!total) return json({ ok: true, saved: false, score: 0, total: 0 });
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count: today } = await admin
    .from('learning_game_plays')
    .select('id', { count: 'exact', head: true })
    .eq('game_id', g.id)
    .eq('student_id', student.id)
    .gte('created_at', dayAgo);
  if ((today ?? 0) >= DAILY_PLAYS_PER_STUDENT) return json({ ok: true, saved: false, score, total, firstName });
  const seconds = Number(body.seconds);
  const { error } = await admin.from('learning_game_plays').insert({
    game_id: g.id,
    organization_id: g.organization_id,
    student_id: student.id,
    mode: 'home',
    score,
    total,
    results,
    duration_seconds: Number.isFinite(seconds) ? Math.min(Math.max(Math.round(seconds), 0), 86400) : null,
  });
  if (error) {
    console.error('student-game: save failed', error.message);
    return json({ error: 'تعذّر حفظ النتيجة. حاول مرة أخرى.' }, 500);
  }
  return json({ ok: true, saved: true, score, total, firstName });
});
