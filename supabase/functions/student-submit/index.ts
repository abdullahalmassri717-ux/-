// Student submission link /s/<code>. No account needed.
//
// GET  ?code=<link code>            -> exam title, organization name and, while the
//                                      link is open, the exam's questions (no answers).
//                                      Never returns the list of students (minors).
// POST { code, studentCode, pages } -> checks the student's private 4-digit code,
//                                      stores the photos privately, starts grading.
// POST { code, action:'open', studentCode } -> checks the code, then returns the
//                                      exam's questions (no answers, no rubric) so the
//                                      student can solve it in the page.
// POST { code, studentCode, pages?, answers? } -> answers typed in the page
//                                      ([{ number, answer }]) and/or photos; at least one.
// POST { code, action:'find', name } -> «نسيت رمزي؟»: the student's own code,
//                                      when exactly one student has that full name,
//                                      the first time only (students.code_known_at).
//
// Guessing codes is limited: 5 wrong codes from one device in 15 minutes blocks it.
// If many wrong codes reach one exam link from many devices (someone switching
// networks to keep guessing), any device with a wrong code is paused too.
// A student's paper can be replaced at most once every 2 minutes, so a known
// code cannot be used to re-upload (and re-grade with AI) again and again.
import { adminClient, corsHeaders, env, json, runInBackground } from '../_shared/http.ts';
import { gradeSubmission } from '../_shared/gradeSubmission.ts';
import { billingLock } from '../_shared/billingLock.ts';
import { findStudent, type RosterStudent } from '../_shared/studentLookup.ts';
import { closedMessage, linkState, OFFLINE_GRACE_MINUTES, type SubmissionWindow } from '../_shared/submissionWindow.ts';

const MAX_PAGES = 6;
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const WRONG_CODE_LIMIT = 5;
const WINDOW_MINUTES = 15;
const LINK_WRONG_CODE_LIMIT = 30;
const REPLACE_COOLDOWN_MS = 2 * 60_000;
const MAX_ANSWER_CHARS = 4000;
// Times in server messages are shown in Gaza time.
const TIME_ZONE = 'Asia/Gaza';
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

async function clientHash(req: Request, assessmentId: string): Promise<string> {
  // cf-connecting-ip is set by the network edge and cannot be faked by the
  // browser; x-forwarded-for is only a fallback.
  const ip =
    (req.headers.get('cf-connecting-ip') ?? '').trim() ||
    (req.headers.get('x-real-ip') ?? '').trim() ||
    (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() ||
    'unknown';
  const salt = Deno.env.get('LINK_ATTEMPT_SALT') ?? Deno.env.get('SUPABASE_URL') ?? '';
  const bytes = new TextEncoder().encode(`${salt}:${assessmentId}:${ip}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromBase64(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const admin = adminClient();

  const findAssessment = async (code: string) => {
    if (!/^[a-z0-9]{6,20}$/i.test(code)) return null;
    // assessments.organization_id has no direct foreign key to organizations
    // (it is tied through groups), so the organization is read in a second
    // query. Embedding organizations(...) here made every link fail.
    const { data, error } = await admin
      .from('assessments')
      .select('id, organization_id, group_id, subject_id, title, kind, student_ids, submission_open, submission_mode, submission_opens_at, submission_closes_at')
      .eq('submission_code', code.toLowerCase())
      .maybeSingle();
    if (error) console.error('student-submit: assessment lookup failed', error.message);
    if (!data) return null;
    const { data: org, error: orgError } = await admin
      .from('organizations')
      .select('name, status')
      .eq('id', data.organization_id)
      .maybeSingle();
    if (orgError) console.error('student-submit: organization lookup failed', orgError.message);
    // A disabled (or not yet approved) organization's links stop working.
    if (!org || org.status !== 'active') return null;
    return { ...data, organizations: org };
  };

  const windowOf = (a: { submission_open: boolean; submission_opens_at: string | null; submission_closes_at: string | null }): SubmissionWindow => ({
    open: a.submission_open,
    opensAt: a.submission_opens_at,
    closesAt: a.submission_closes_at,
  });

  if (req.method === 'GET') {
    const code = new URL(req.url).searchParams.get('code') ?? '';
    const a = await findAssessment(code);
    if (!a) return json({ error: 'الرابط غير صحيح أو انتهت صلاحيته.' }, 404);
    const org = Array.isArray(a.organizations) ? a.organizations[0] : a.organizations;
    const w = windowOf(a);
    const state = linkState(w);
    // While the link is open, the exam itself shows right away (questions only:
    // never the model answers or the rubric). The code is needed to send.
    let preview: { questions: unknown[]; language: string } | null = null;
    if (state === 'open') {
      const [{ data: qs }, { data: subj }] = await Promise.all([
        admin.from('questions').select('number, section, text, type, max_score').eq('assessment_id', a.id).order('number'),
        a.subject_id ? admin.from('subjects').select('language').eq('id', a.subject_id).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      preview = {
        questions: ((qs ?? []) as { number: number; section: string | null; text: string; type: string; max_score: number }[]).map((q) => ({
          number: q.number, section: q.section, text: q.text, type: q.type, maxScore: Number(q.max_score),
        })),
        language: (subj as { language?: string } | null)?.language ? String((subj as { language: string }).language) : 'ar',
      };
    }
    return json({
      questions: preview?.questions ?? [],
      language: preview?.language ?? 'ar',
      title: a.title,
      kind: a.kind,
      organizationName: org?.name ?? '',
      open: state === 'open',
      state,
      opensAt: w.opensAt,
      closesAt: w.closesAt,
      closedMessage: state === 'open' ? null : closedMessage(state, w, a.kind, TIME_ZONE),
      maxPages: MAX_PAGES,
    });
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let body: {
    code?: string; action?: string; name?: string; studentCode?: string;
    pages?: { data: string; mediaType: string }[];
    answers?: { number?: unknown; answer?: unknown }[];
    savedAt?: string;
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'الطلب غير صالح أو الصور كبيرة جداً.' }, 400);
  }

  const a = await findAssessment(String(body.code ?? ''));
  if (!a) return json({ error: 'الرابط غير صحيح أو انتهت صلاحيته.' }, 404);

  const hash = await clientHash(req, a.id);
  const since = new Date(Date.now() - WINDOW_MINUTES * 60_000).toISOString();
  const attempts = (succeeded: boolean, thisDevice: boolean) => {
    let q = admin
      .from('submission_link_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('assessment_id', a.id)
      .eq('succeeded', succeeded)
      .gte('created_at', since);
    if (thisDevice) q = q.eq('client_hash', hash);
    return q.then(({ count }) => count ?? 0);
  };
  const [deviceWrong, linkWrong] = await Promise.all([attempts(false, true), attempts(false, false)]);
  const tooManyWrong =
    deviceWrong >= WRONG_CODE_LIMIT || (linkWrong >= LINK_WRONG_CODE_LIMIT && deviceWrong > 0);
  if (tooManyWrong) {
    return json({ error: `محاولات كثيرة. انتظر ${WINDOW_MINUTES} دقيقة ثم حاول مرة أخرى.` }, 429);
  }

  // «نسيت رمزي؟»: the student's full name -> their own code, the FIRST time
  // only (students.code_known_at; the teacher can allow it again). A failed try
  // counts like a wrong code, so the same limit stops guessing; two students
  // with the same name must ask the teacher.
  if (body.action === 'find') {
    const name = String(body.name ?? '').slice(0, 80);
    if (name.trim().split(/\s+/).length < 2) return json({ error: 'اكتب اسمك الأول واسم العائلة.' }, 400);
    // The students of this link's group, and of the same exam in other sections.
    let q = admin
      .from('assessments')
      .select('group_id')
      .eq('organization_id', a.organization_id)
      .eq('title', a.title)
      .eq('kind', a.kind)
      .eq('submission_mode', 'link');
    q = a.subject_id ? q.eq('subject_id', a.subject_id) : q.is('subject_id', null);
    const { data: copies } = await q;
    const groupIds = [...new Set([a.group_id, ...(copies ?? []).map((c) => c.group_id)])].filter(Boolean);
    const { data: roster } = await admin
      .from('students')
      .select('id, full_name, student_code, code_known_at, group_students!inner(group_id, left_at)')
      .eq('organization_id', a.organization_id)
      .eq('status', 'active')
      .in('group_students.group_id', groupIds)
      .is('group_students.left_at', null);
    const found = findStudent((roster ?? []) as (RosterStudent & { code_known_at: string | null })[], name);
    await admin.from('submission_link_attempts').insert({ assessment_id: a.id, client_hash: hash, succeeded: !!found });
    // Only the first time: after that the student uses their code.
    if (found?.code_known_at) {
      return json({ error: 'رمزك ظهر لك من قبل. اكتبه من حفظك أو من رسالة التقرير، أو اطلبه من المدرّس.', known: true }, 403);
    }
    if (found) {
      // Only if still unknown, so two taps at once can't both show it.
      const { data: marked } = await admin
        .from('students')
        .update({ code_known_at: new Date().toISOString() })
        .eq('id', found.id)
        .is('code_known_at', null)
        .select('id');
      if (!marked?.length) return json({ error: 'رمزك ظهر لك من قبل. اكتبه من حفظك أو من رسالة التقرير، أو اطلبه من المدرّس.', known: true }, 403);
    }
    if (!found) {
      return json({ error: 'لم نجد اسمك. اكتبه كما هو عند المدرّس (اسمك واسم أبيك واسم العائلة)، أو اطلب رمزك من المدرّس.' }, 404);
    }
    return json({ ok: true, studentCode: found.student_code, firstName: String(found.full_name).split(/\s+/)[0] });
  }
  // The time window is checked here on the server, so a closed link cannot be
  // bypassed. One exception: a paper saved on the phone while offline before the
  // closing time may still arrive up to OFFLINE_GRACE_MINUTES late.
  const w = windowOf(a);
  const state = linkState(w);
  if (state !== 'open') {
    const savedAt = body.savedAt ? Date.parse(body.savedAt) : NaN;
    const closesAt = w.closesAt ? Date.parse(w.closesAt) : NaN;
    const lateOfflinePaper =
      state === 'ended' &&
      !Number.isNaN(savedAt) && savedAt < closesAt &&
      (!w.opensAt || savedAt >= Date.parse(w.opensAt)) &&
      Date.now() < closesAt + OFFLINE_GRACE_MINUTES * 60_000;
    if (!lateOfflinePaper) return json({ error: closedMessage(state, w, a.kind, TIME_ZONE), closed: true }, 403);
  }

  // The teacher paused the subscription (e.g. a vacation month), or it is unpaid: no new papers.
  // (The student is not told why; that is between the teacher and the platform.)
  const today = new Date().toISOString().slice(0, 10);
  const { count: paused } = await admin
    .from('subscription_pauses')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', a.organization_id)
    .lte('starts_on', today)
    .or(`ends_on.is.null,ends_on.gte.${today}`);
  if ((paused ?? 0) > 0 || (await billingLock(admin, a.organization_id))) {
    return json({ error: 'التسليم متوقف مؤقتاً عند المدرّس. تواصل معه.' }, 403);
  }

  const studentCode = String(body.studentCode ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  if (!/^[0-9]{4}$/.test(studentCode)) return json({ error: 'رمز الطالب 4 أرقام.' }, 400);
  const opening = body.action === 'open';
  const pages = opening ? [] : Array.isArray(body.pages) ? body.pages : [];
  const rawAnswers = opening ? [] : Array.isArray(body.answers) ? body.answers.slice(0, 300) : [];
  if (!opening && !pages.length && !rawAnswers.some((x) => typeof x?.answer === 'string' && x.answer.trim())) {
    return json({ error: 'اكتب إجاباتك أو أضف صورة ورقتك أولاً.' }, 400);
  }
  if (pages.length > MAX_PAGES) return json({ error: `الحد الأقصى ${MAX_PAGES} صفحات.` }, 400);

  // The student must be active and in the exam's group.
  const studentIn = async (groupId: string) =>
    (
      await admin
        .from('students')
        .select('id, full_name, group_students!inner(group_id, left_at)')
        .eq('organization_id', a.organization_id)
        .eq('student_code', studentCode)
        .eq('status', 'active')
        .eq('group_students.group_id', groupId)
        .is('group_students.left_at', null)
        .maybeSingle()
    ).data;
  // A homework for some students only (e.g. remedial): the others are not on its list.
  const forStudent = (x: { student_ids?: string[] | null }, id: string) => !x.student_ids?.length || x.student_ids.includes(id);
  let student = await studentIn(a.group_id);
  let notListed = false;
  if (student && !forStudent(a, student.id)) {
    notListed = true;
    student = null;
  }
  // One link shared with several sections of the same exam: a student of another
  // section goes to their own section's copy (if its link is open).
  let target: { id: string } = a;
  if (!student && !notListed) {
    let q = admin
      .from('assessments')
      .select('id, group_id, student_ids, submission_open, submission_opens_at, submission_closes_at')
      .eq('organization_id', a.organization_id)
      .eq('title', a.title)
      .eq('kind', a.kind)
      .eq('submission_mode', 'link')
      .neq('id', a.id);
    q = a.subject_id ? q.eq('subject_id', a.subject_id) : q.is('subject_id', null);
    const { data: copies } = await q;
    for (const c of copies ?? []) {
      if (linkState(windowOf(c)) !== 'open') continue;
      const found = await studentIn(c.group_id);
      if (found && forStudent(c, found.id)) {
        student = found;
        target = c;
        break;
      }
    }
  }

  // Not on this homework's list counts like a wrong code (so the limit still stops guessing).
  await admin.from('submission_link_attempts').insert({ assessment_id: a.id, client_hash: hash, succeeded: !!student });
  if (notListed) return json({ error: `هذا ${a.kind === 'homework' ? 'الواجب' : 'الامتحان'} ليس مطلوباً منك. تأكد من الرابط مع المدرّس.` }, 403);
  if (!student) return json({ error: 'رمز الطالب غير صحيح. تأكد منه مع المدرّس.' }, 404);
  const firstName = String(student.full_name).split(/\s+/)[0];

  // The exam as the student sees it: the questions only, never the model answers or the rubric.
  const { data: questionRows } = await admin
    .from('questions')
    .select('number, section, text, type, max_score')
    .eq('assessment_id', target.id)
    .order('number');
  const examQuestions = (questionRows ?? []) as { number: number; section: string | null; text: string; type: string; max_score: number }[];

  // One paper per student per exam: a new one replaces an earlier one (unless approved).
  const { data: existing } = await admin
    .from('submissions')
    .select('id, status, submitted_at, online_answers, submission_pages(storage_path)')
    .eq('assessment_id', target.id)
    .eq('student_id', student.id)
    .maybeSingle();

  if (opening) {
    // From now on the student knows their code: no more finding it by name.
    await admin.from('students').update({ code_known_at: new Date().toISOString() }).eq('id', student.id).is('code_known_at', null);
    let language = 'ar';
    let numerals = 'arabic';
    if (a.subject_id) {
      const { data: subj } = await admin.from('subjects').select('language, numerals').eq('id', a.subject_id).maybeSingle();
      if (subj?.language) language = String(subj.language);
      if (subj?.numerals === 'latin' || language !== 'ar') numerals = 'latin';
    }
    return json({
      ok: true,
      firstName,
      language,
      numerals,
      questions: examQuestions.map((q) => ({ number: q.number, section: q.section, text: q.text, type: q.type, maxScore: Number(q.max_score) })),
      // What the student sent before (to change it), unless the teacher already approved it.
      sent: existing ? (existing.status === 'approved' ? 'approved' : 'sent') : null,
      previousAnswers: existing && existing.status !== 'approved' && Array.isArray(existing.online_answers) ? existing.online_answers : null,
      previousPages: existing ? (existing.submission_pages ?? []).length : 0,
    });
  }

  // Typed answers: only this exam's questions, one each, in a sane size.
  const numbers = new Set(examQuestions.map((q) => q.number));
  const answers: { number: number; answer: string }[] = [];
  for (const x of rawAnswers) {
    const n = Number(x?.number);
    const answer = typeof x?.answer === 'string' ? x.answer.trim().slice(0, MAX_ANSWER_CHARS) : '';
    if (numbers.has(n) && answer && !answers.some((y) => y.number === n)) answers.push({ number: n, answer });
  }
  if (!pages.length && !answers.length) return json({ error: 'اكتب إجاباتك أو أضف صورة ورقتك أولاً.' }, 400);

  const decoded: { bytes: Uint8Array; ext: string; mediaType: string }[] = [];
  for (const p of pages) {
    const ext = EXT[p.mediaType];
    if (!ext || typeof p.data !== 'string') return json({ error: 'ارفع الصور بصيغة JPG أو PNG.' }, 400);
    const bytes = fromBase64(p.data);
    if (bytes.length > MAX_PAGE_BYTES) return json({ error: 'إحدى الصور كبيرة جداً.' }, 400);
    decoded.push({ bytes, ext, mediaType: p.mediaType });
  }

  if (existing?.status === 'approved') {
    return json({ error: 'ورقتك صُحّحت واعتمدها المدرّس. تواصل معه إذا أردت تعديلاً.' }, 409);
  }

  if (existing?.submitted_at && Date.now() - Date.parse(existing.submitted_at) < REPLACE_COOLDOWN_MS) {
    return json({ error: 'وصلت ورقتك قبل قليل. انتظر دقيقتين إذا أردت إرسالها من جديد.' }, 429);
  }

  let submissionId = existing?.id as string | undefined;
  if (existing) {
    const oldPaths = (existing.submission_pages ?? []).map((p: { storage_path: string }) => p.storage_path);
    if (oldPaths.length) await admin.storage.from('submission-pages').remove(oldPaths);
    await admin.from('submission_pages').delete().eq('submission_id', existing.id);
    await admin
      .from('submissions')
      .update({ status: 'uploaded', submitted_at: new Date().toISOString(), online_answers: answers.length ? answers : null })
      .eq('id', existing.id);
  } else {
    const { data: created, error } = await admin
      .from('submissions')
      .insert({
        organization_id: a.organization_id,
        assessment_id: target.id,
        student_id: student.id,
        source: 'student_link',
        online_answers: answers.length ? answers : null,
      })
      .select('id')
      .single();
    if (error || !created) return json({ error: 'تعذّر حفظ التسليم. حاول مرة أخرى.' }, 500);
    submissionId = created.id as string;
  }

  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < decoded.length; i++) {
    const path = `${a.organization_id}/${target.id}/${submissionId}/${i + 1}-${crypto.randomUUID().slice(0, 8)}.${decoded[i].ext}`;
    const { error } = await admin.storage
      .from('submission-pages')
      .upload(path, decoded[i].bytes, { contentType: decoded[i].mediaType, upsert: true });
    if (error) return json({ error: 'تعذّر رفع الصور. حاول مرة أخرى.' }, 500);
    rows.push({ submission_id: submissionId, organization_id: a.organization_id, page_number: i + 1, storage_path: path });
  }
  if (rows.length) {
    const { error: pagesError } = await admin.from('submission_pages').insert(rows);
    if (pagesError) return json({ error: 'تعذّر حفظ الصور. حاول مرة أخرى.' }, 500);
  }

  // From now on the student knows their code: no more finding it by name.
  await admin.from('students').update({ code_known_at: new Date().toISOString() }).eq('id', student.id).is('code_known_at', null);

  // Grade right away; the teacher still reviews before any grade reaches the family.
  runInBackground(gradeSubmission(admin, submissionId!, env()));

  return json({ ok: true, firstName, pages: rows.length, answers: answers.length });
});
