// Grades one stored submission end to end, on the server only:
// reads the exam and the photographed pages, asks the AI, and saves the
// suggested grades. The teacher then reviews them in the review screen.
//
// `admin` must be a Supabase client created with the service_role key. It is
// only ever created inside Edge Functions (never in the browser).
import { paperPositions } from './examSections.ts';
import { asLanguage } from './subjectLanguage.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BILLING_LOCK_MESSAGE, billingLock } from './billingLock.ts';
import { papersExhausted, trialQuota } from './trialQuota.ts';
import {
  ClaudeGradingProvider,
  GradingError,
  demoGrade,
  gradePaper,
  gradingConfigFromEnv,
  type ExamToGrade,
  type PaperImage,
  type QuestionResult,
  type TypedAnswer,
} from './grading/index.ts';
import { logFunctionError } from './http.ts';

const CONFIDENCE_VALUE = { high: 0.95, medium: 0.75, low: 0.4 } as const;

/** Compares Arabic names loosely: no diacritics, one form of alef/ya/ta marbuta, single spaces. */
export function normalizeName(name: string): string {
  return name
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function mediaTypeFor(path: string): PaperImage['mediaType'] | null {
  const p = path.toLowerCase();
  if (p.endsWith('.jpg') || p.endsWith('.jpeg')) return 'image/jpeg';
  if (p.endsWith('.png')) return 'image/png';
  if (p.endsWith('.webp')) return 'image/webp';
  return null;
}

/** The stored online answers ([{ number, answer }]) of the exam's questions, non-empty only. */
export function typedAnswersOf(stored: unknown, numbers: Set<number>): TypedAnswer[] {
  if (!Array.isArray(stored)) return [];
  const out: TypedAnswer[] = [];
  for (const a of stored as { number?: unknown; answer?: unknown }[]) {
    const n = Number(a?.number);
    const answer = typeof a?.answer === 'string' ? a.answer.trim() : '';
    if (numbers.has(n) && answer && !out.some((x) => x.questionNumber === n)) out.push({ questionNumber: n, answer });
  }
  return out;
}

export interface GradeSubmissionResult {
  ok: boolean;
  status: string;
  error?: string;
}

export async function gradeSubmission(
  admin: SupabaseClient,
  submissionId: string,
  env: Record<string, string | undefined>,
): Promise<GradeSubmissionResult> {
  const apiKey = env.ANTHROPIC_API_KEY;
  // No AI key yet: grade with made-up practice scores so the flow can be tried
  // (see grading/demoGrade.ts). Set AI_DEMO_GRADING=off to refuse instead.
  const demo = !apiKey;
  if (demo && env.AI_DEMO_GRADING === 'off') {
    return { ok: false, status: 'uploaded', error: 'لم يُضبط مفتاح الذكاء الاصطناعي على الخادم بعد.' };
  }

  const { data: sub, error: subError } = await admin
    .from('submissions')
    .select('id, organization_id, assessment_id, student_id, status, online_answers, assessments(title, kind, subject_id, group_id, auto_send_reports, status, subjects(name, numerals, language))')
    .eq('id', submissionId)
    .maybeSingle();
  if (subError || !sub) return { ok: false, status: 'failed', error: 'لم نجد هذه الورقة.' };
  if (sub.status === 'approved') return { ok: false, status: 'approved', error: 'هذه الورقة معتمدة من قبل.' };

  const orgId = sub.organization_id as string;
  // Unpaid subscription: no AI grading until the payment is confirmed (the paper stays as uploaded).
  if (await billingLock(admin, orgId)) return { ok: false, status: 'uploaded', error: BILLING_LOCK_MESSAGE };
  // Free trial: a set number of graded papers (admin settings). Re-grading a
  // paper that was already graded is free; new papers wait, saved, until the
  // subscription starts.
  if (sub.status === 'uploaded' || sub.status === 'grading' || sub.status === 'failed') {
    const trialMessage = papersExhausted(await trialQuota(admin, orgId));
    if (trialMessage) {
      const { count } = await admin
        .from('grading_runs')
        .select('id', { count: 'exact', head: true })
        .eq('submission_id', submissionId)
        .eq('status', 'succeeded');
      if (!count) return { ok: false, status: 'uploaded', error: trialMessage };
    }
  }
  type S = { name: string; numerals: string | null; language: string | null };
  type A = { title: string; kind: string; subject_id: string | null; group_id: string; auto_send_reports: boolean; status: string; subjects: S | S[] | null };
  const assessment = (Array.isArray(sub.assessments) ? sub.assessments[0] : sub.assessments) as A | null;
  const subject = Array.isArray(assessment?.subjects) ? assessment?.subjects[0] : assessment?.subjects;
  const subjectName = subject?.name;

  const { data: run } = await admin
    .from('grading_runs')
    .insert({ organization_id: orgId, submission_id: submissionId })
    .select('id')
    .single();
  await admin.from('submissions').update({ status: 'grading' }).eq('id', submissionId);

  const finish = async (status: 'succeeded' | 'failed', patch: Record<string, unknown>) => {
    if (run?.id) {
      await admin.from('grading_runs').update({ status, finished_at: new Date().toISOString(), ...patch }).eq('id', run.id);
    }
  };

  try {
    const [{ data: questions, error: qError }, { data: pages, error: pError }] = await Promise.all([
      admin
        .from('questions')
        .select('id, number, section, text, type, max_score, model_answer, lessons(title, content), rubric_criteria(description, points, sort_order)')
        .eq('assessment_id', sub.assessment_id)
        .order('number'),
      admin.from('submission_pages').select('page_number, storage_path').eq('submission_id', submissionId).order('page_number'),
    ]);
    if (qError || pError) throw new GradingError('load failed', 'تعذّر تحميل الامتحان أو صور الورقة.', true);

    // The class list lets the AI tell whose paper it is from a handwritten name,
    // so young pupils don't need a printed sheet with a code.
    // The same exam in other sections (same title, kind and subject): their
    // papers are often printed and uploaded together, so a paper uploaded here
    // may belong to a student of another section and is moved to that copy.
    let siblings: { id: string; group_id: string; status: string }[] = [];
    if (!sub.student_id && assessment) {
      let q = admin
        .from('assessments')
        .select('id, group_id, status')
        .eq('organization_id', orgId)
        .eq('title', assessment.title)
        .eq('kind', assessment.kind)
        .neq('id', sub.assessment_id);
      q = assessment.subject_id ? q.eq('subject_id', assessment.subject_id) : q.is('subject_id', null);
      const { data: sib } = await q;
      siblings = (sib ?? []) as typeof siblings;
    }
    let roster: { id: string; name: string; groupId: string }[] = [];
    if (!sub.student_id && assessment?.group_id) {
      const groupIds = [assessment.group_id, ...siblings.map((x) => x.group_id)];
      const { data: members } = await admin
        .from('group_students')
        .select('group_id, students(id, full_name, status)')
        .in('group_id', groupIds)
        .is('left_at', null);
      type St = { id: string; full_name: string; status: string };
      type M = { group_id: string; students: St | St[] | null };
      roster = ((members ?? []) as unknown as M[])
        .map((m) => ({ groupId: m.group_id, st: Array.isArray(m.students) ? m.students[0] : m.students }))
        .filter((x): x is { groupId: string; st: St } => !!x.st && x.st.status === 'active')
        // This section's students first, so the class list the AI sees starts with them.
        .sort((a, b) => (a.groupId === assessment.group_id ? 0 : 1) - (b.groupId === assessment.group_id ? 0 : 1))
        .map((x) => ({ id: x.st.id, name: x.st.full_name, groupId: x.groupId }));
    }

    type Q = {
      id: string; number: number; section: string | null; text: string; type: ExamToGrade['questions'][number]['type']; max_score: number;
      model_answer: string | null;
      lessons: { title: string; content: string | null } | { title: string; content: string | null }[] | null;
      rubric_criteria: { description: string; points: number; sort_order: number }[];
    };
    const qs = (questions ?? []) as unknown as Q[];
    const lessonOf = (q: Q) => (Array.isArray(q.lessons) ? q.lessons[0] : q.lessons) ?? null;
    // Textbook text of each lesson the exam covers (once per lesson), so the grader knows what was taught.
    const lessonTexts = new Map<string, string>();
    for (const q of qs) {
      const l = lessonOf(q);
      if (l?.title && l.content && !lessonTexts.has(l.title)) lessonTexts.set(l.title, l.content);
    }
    const positions = paperPositions(qs.map((q) => ({ section: q.section, maxScore: Number(q.max_score) })));
    const exam: ExamToGrade = {
      title: assessment?.title ?? '',
      subject: subjectName ?? '',
      // The student's note is in the subject's language (English for English…); reasons for the teacher stay Arabic.
      feedbackLanguage: asLanguage(subject?.language),
      numerals: subject?.numerals === 'latin' || asLanguage(subject?.language) !== 'ar' ? 'latin' : 'arabic',
      classRoster: roster.length ? [...new Set(roster.map((r) => r.name))] : undefined,
      questions: qs.map((q, i) => ({
        questionNumber: q.number,
        section: q.section ?? undefined,
        position: positions[i] || undefined,
        text: q.text,
        type: q.type,
        maxScore: Number(q.max_score),
        modelAnswer: q.model_answer ?? '',
        criteria: [...(q.rubric_criteria ?? [])]
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((c) => ({ description: c.description, points: Number(c.points) })),
        lesson: lessonOf(q)?.title ?? undefined,
      })),
      lessonTexts: [...lessonTexts].map(([lesson, text]) => ({ lesson, text })),
    };

    const images: PaperImage[] = [];
    for (const page of demo ? [] : pages ?? []) {
      const mediaType = mediaTypeFor(page.storage_path as string);
      if (!mediaType) throw new GradingError('unsupported page', 'صيغة إحدى الصفحات غير مدعومة. ارفع الصور بصيغة JPG أو PNG.');
      const { data: blob, error } = await admin.storage.from('submission-pages').download(page.storage_path as string);
      if (error || !blob) throw new GradingError('download failed', 'تعذّر قراءة صورة الورقة من التخزين.', true);
      images.push({ data: toBase64(new Uint8Array(await blob.arrayBuffer())), mediaType });
    }

    // Answers the student typed in the exam page of the link (with or without photos).
    const typedAnswers = typedAnswersOf(sub.online_answers, new Set(qs.map((q) => q.number)));
    if (demo && !exam.questions.length) throw new GradingError('no questions', 'لا توجد أسئلة في هذا الامتحان.');
    if (demo && !(pages ?? []).length && !typedAnswers.length) throw new GradingError('no pages', 'لم تُرفع أي صورة.');
    const result = demo
      ? demoGrade(exam, submissionId)
      : await gradePaper(new ClaudeGradingProvider(apiKey!), gradingConfigFromEnv(env), { exam, pages: images, typedAnswers });
    if (demo) {
      const typed = new Map(typedAnswers.map((t) => [t.questionNumber, t.answer]));
      result.questions = result.questions.map((q) => (typed.has(q.questionNumber) ? { ...q, transcription: typed.get(q.questionNumber)! } : q));
    }

    // Match the student from the code written on the paper, or else from the
    // name written on it (only inside this exam's class), if not known yet.
    let studentId = sub.student_id as string | null;
    let candidate: string | null = null;
    if (!studentId && result.studentCodeOnPaper) {
      const { data: st } = await admin
        .from('students')
        .select('id')
        .eq('organization_id', orgId)
        .eq('student_code', result.studentCodeOnPaper)
        .eq('status', 'active')
        .maybeSingle();
      candidate = (st?.id as string | undefined) ?? null;
    }
    if (!studentId && !candidate && result.studentNameOnPaper && roster.length) {
      const wanted = normalizeName(result.studentNameOnPaper);
      const hits = roster.filter((r) => normalizeName(r.name) === wanted);
      if (hits.length === 1) candidate = hits[0].id;
    }
    // Which copy of the exam the paper belongs to: this section's, or another
    // section's when the student is only in that one.
    let targetAssessment = sub.assessment_id as string;
    let questionIdByNumber = new Map(qs.map((q) => [q.number, q.id]));
    if (!studentId && candidate && assessment && siblings.length) {
      const inThis = roster.some((r) => r.id === candidate && r.groupId === assessment.group_id);
      const other = inThis ? null : siblings.find((x) => roster.some((r) => r.id === candidate && r.groupId === x.group_id));
      if (other) {
        const { data: otherQs } = await admin.from('questions').select('id, number').eq('assessment_id', other.id);
        const map = new Map(((otherQs ?? []) as { id: string; number: number }[]).map((q) => [q.number, q.id]));
        // Only when the copy still has the same questions.
        if (map.size === qs.length && qs.every((q) => map.has(q.number))) {
          targetAssessment = other.id;
          questionIdByNumber = map;
        }
      }
    }
    if (!studentId && candidate) {
      const { data: clash } = await admin
        .from('submissions')
        .select('id')
        .eq('assessment_id', targetAssessment)
        .eq('student_id', candidate)
        .maybeSingle();
      if (!clash) studentId = candidate;
      else targetAssessment = sub.assessment_id as string;
    }
    if (targetAssessment !== sub.assessment_id) {
      if (!studentId) {
        targetAssessment = sub.assessment_id as string;
        questionIdByNumber = new Map(qs.map((q) => [q.number, q.id]));
      } else {
        await admin.from('question_grades').delete().eq('submission_id', submissionId);
        await admin.from('submissions').update({ assessment_id: targetAssessment }).eq('id', submissionId);
      }
    }
    const moved = targetAssessment !== sub.assessment_id;

    // Keep what the teacher already reviewed; replace the rest with the new AI answer.
    const { data: existing } = await admin
      .from('question_grades')
      .select('id, question_id, reviewed_at')
      .eq('submission_id', submissionId);
    const reviewed = new Map((existing ?? []).filter((g) => g.reviewed_at && !moved).map((g) => [g.question_id as string, g.id as string]));
    const unreviewedIds = (existing ?? []).filter((g) => !g.reviewed_at).map((g) => g.id as string);
    if (unreviewedIds.length) await admin.from('question_grades').delete().in('id', unreviewedIds);

    const byNumber = new Map<number, QuestionResult>(result.questions.map((q) => [q.questionNumber, q]));
    const now = new Date().toISOString();
    const inserts: Record<string, unknown>[] = [];
    for (const q of qs) {
      const r = byNumber.get(q.number);
      if (!r) continue;
      const max = Number(q.max_score);
      const ai = {
        ai_score: Math.max(0, Math.min(max, r.score)),
        ai_reason: r.reason,
        ai_transcription: r.transcription,
        ai_confidence: r.unreadable ? 0.2 : CONFIDENCE_VALUE[r.confidence],
        ai_criteria: r.criteria.map((c) => ({ criterion: c.criterion, met: c.met, points: c.pointsAwarded })),
        ai_feedback: { forStudent: r.feedbackForStudent, unreadable: r.unreadable },
        ai_model: r.model ?? result.model,
        graded_at: now,
      };
      const questionId = questionIdByNumber.get(q.number) ?? q.id;
      const reviewedId = reviewed.get(questionId);
      if (reviewedId) {
        await admin.from('question_grades').update(ai).eq('id', reviewedId);
      } else {
        inserts.push({ submission_id: submissionId, organization_id: orgId, question_id: questionId, teacher_note: r.feedbackForStudent || null, ...ai });
      }
    }
    if (inserts.length) {
      const { error } = await admin.from('question_grades').insert(inserts);
      if (error) throw new GradingError(error.message, 'تعذّر حفظ نتيجة التصحيح.', true);
    }

    const unsure = result.questions.some((q) => q.unreadable || q.confidence === 'low');
    // Practice grades are never sent on their own: the teacher always reviews them.
    const status = assessment?.auto_send_reports && !unsure && studentId && !demo ? 'approved' : 'needs_review';
    await admin
      .from('submissions')
      .update({ status, student_id: studentId, graded_at: now })
      .eq('id', submissionId);
    const targetStatus = moved ? siblings.find((x) => x.id === targetAssessment)?.status : assessment?.status;
    if (targetStatus && ['draft', 'awaiting_papers', 'grading'].includes(targetStatus)) {
      await admin.from('assessments').update({ status: 'needs_review' }).eq('id', targetAssessment);
    }
    await finish('succeeded', {
      model: result.model,
      attempts: result.attempts,
      cost_usd: result.totalCostUsd,
      escalated: result.escalatedQuestions.length > 0,
    });
    return { ok: true, status };
  } catch (error) {
    const message = error instanceof GradingError ? error.userMessage : 'حدث خطأ غير متوقع أثناء التصحيح.';
    await admin.from('submissions').update({ status: 'failed' }).eq('id', submissionId);
    await finish('failed', { error: error instanceof Error ? error.message.slice(0, 500) : String(error) });
    if (!(error instanceof GradingError)) await logFunctionError(admin, 'grade-submission', error);
    return { ok: false, status: 'failed', error: message };
  }
}
