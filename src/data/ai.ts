// AI tools and the organization's question bank.
// Real mode calls the `ai-tools` Edge Function (the AI key stays on the
// server). Demo mode returns sample answers built from the demo curriculum so
// the screens can be tried without any account.
import type { SupabaseClient } from '@supabase/supabase-js';
import { CURRICULA_DATA } from '../mockData';
import type { PaperPage } from './types';
import { fitToTotal } from '../../supabase/functions/_shared/aiTools/scores.ts';

export type QType = 'multiple_choice' | 'short_answer' | 'problem_solving' | 'essay';

export interface DraftQuestion {
  lessonId: string | null;
  outcome: string;
  text: string;
  type: QType;
  maxScore: number;
  modelAnswer: string;
  criteria: { description: string; points: number }[];
  /** The AI's guess of the handwritten answer lines for the printed sheet. */
  answerLines?: number;
  /** The main question it belongs to on the paper (its instruction, see examSections.ts). '' = stands alone. */
  section?: string;
}

export type BankSource = 'teacher' | 'ai_generated' | 'old_exam' | 'ministerial' | 'past_exam';

export interface BankQuestion extends DraftQuestion {
  id: string;
  subjectId: string | null;
  source: BankSource;
  /** e.g. «وزاري 2023», or the exam title for past exam questions. */
  sourceNote: string;
  difficulty: 'easy' | 'medium' | 'hard';
  createdAt: string;
  /** Past exam questions live in the exam itself and can't be deleted here. */
  readOnly: boolean;
}

export type NewBankQuestion = DraftQuestion & {
  subjectId: string | null;
  source: Exclude<BankSource, 'past_exam'>;
  sourceNote?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
};

export interface GenerateInput {
  subjectId: string;
  groupId: string | null;
  lessonIds: string[];
  count: number;
  difficulty: 'easy' | 'medium' | 'hard';
  purpose: 'exam' | 'homework' | 'remedial';
  note?: string;
  avoid?: string[];
  /** The marks the generated questions must add up to. */
  totalScore?: number;
  /** The teacher's own sources to use («تدريب الذكاء على مصادري»). */
  sourceIds?: string[];
}

export type SourceKind = 'summary' | 'worksheet' | 'notes' | 'exam' | 'other';

/** A teacher's own material for the AI, kept as text (the original file is not stored). */
export interface TeacherSource {
  id: string;
  subjectId: string;
  /** Empty = the whole subject. */
  lessonIds: string[];
  title: string;
  kind: SourceKind;
  origin: 'typed' | 'file' | 'ai_read';
  fileName: string | null;
  content: string;
  useInGeneration: boolean;
  createdAt: string;
}

export type SourceInput = Omit<TeacherSource, 'id' | 'createdAt'>;

/** A scanned book being read on the server (goes on when the teacher leaves the app). */
export interface SourceRead {
  id: string;
  subjectId: string;
  title: string;
  status: 'uploading' | 'queued' | 'reading' | 'done' | 'failed';
  totalPages: number;
  pagesDone: number;
  error: string | null;
  sourceIds: string[];
  /** Nobody is reading it now (the screen may wake the server). */
  idle: boolean;
  updatedAt: string;
}

/** Longest text kept for one source (the database refuses more). */
export const SOURCE_MAX_CHARS = 60000;

export interface StudyPlan {
  days: { day: number; lessonId: string | null; task: string; minutes: number }[];
  flashcards: { lessonId: string | null; front: string; back: string }[];
  tip: string;
}

export type GenerateResult = { questions: DraftQuestion[]; rejected: { text: string; reason: string }[] };

/** A generation still running on the server (it goes on if the teacher leaves the page). */
export interface PendingGenerate {
  jobId: string;
  startedAt: number;
  /** What the screen needs to show the result when the teacher comes back. */
  context: Record<string, unknown>;
}

export interface AiStore {
  /** `context` is kept with the running job so the screen can pick it up again after leaving. */
  aiGenerateQuestions(input: GenerateInput, context?: Record<string, unknown>): Promise<GenerateResult>;
  /** The exam generation this teacher started and has not seen yet, if any. */
  aiPendingGenerate(): PendingGenerate | null;
  aiWaitGenerate(jobId: string): Promise<GenerateResult>;
  aiClearPendingGenerate(): void;
  aiExtractExam(subjectId: string, pages: PaperPage[]): Promise<{ questions: DraftQuestion[]; readable: boolean }>;
  aiSuggestRubric(input: { subjectId: string; lessonId: string | null; text: string; maxScore: number }): Promise<{ modelAnswer: string; criteria: { description: string; points: number }[]; answerLines?: number }>;
  aiStudyPlan(subjectId: string, lessons: { id: string; mastery: number | null }[], days: number): Promise<StudyPlan>;
  aiParentReply(input: { message: string; studentFirstName: string; facts: string[] }): Promise<{ reply: string; needsTeacher: boolean }>;
  aiAssistant(
    turns: { role: 'user' | 'assistant'; text: string }[],
    context?: { area: 'teacher' | 'school' | 'admin'; screen?: string },
  ): Promise<string>;
  /** What each column of a student list holds. Rows must already be masked (sampleForAi). */
  aiMapStudentColumns(rows: string[][]): Promise<{ headerRow: number; roles: string[] }>;
  /** Copies a photographed or scanned class list into table rows (up to 3 pages per call). */
  aiReadStudentList(pages: PaperPage[]): Promise<{ rows: string[][]; readable: boolean }>;
  /** Reads the text of photographed or scanned pages (up to 6 per call). */
  aiReadSource(pages: PaperPage[]): Promise<{ text: string; readable: boolean }>;
  /** This teacher's own sources (only theirs, never a colleague's). */
  listSources(subjectId?: string | null): Promise<TeacherSource[]>;
  saveSource(input: SourceInput, id?: string): Promise<TeacherSource>;
  deleteSource(id: string): Promise<void>;
  /**
   * Uploads a scanned book (or many photos) in pieces and starts reading it on
   * the server. `progress` gets the pieces uploaded so far.
   */
  startSourceRead(
    input: Omit<SourceInput, 'content' | 'origin'>,
    files: File[],
    progress: (done: number, total: number) => void,
  ): Promise<SourceRead>;
  /** Books being read (and those finished in the last hour). */
  listSourceReads(): Promise<SourceRead[]>;
  /** Starts again a stopped or failed reading, from where it stopped. */
  resumeSourceRead(id: string): Promise<void>;
  /** Stops it and deletes the uploaded file. */
  cancelSourceRead(id: string): Promise<void>;
  /** Lessons of these subjects whose textbook text is loaded (the AI reads it). */
  lessonsWithText(subjectIds: string[]): Promise<string[]>;
  /** The textbook text of one curriculum lesson. */
  getLessonText(lessonId: string): Promise<string>;
  listBank(subjectId: string | null): Promise<BankQuestion[]>;
  addBankQuestions(items: NewBankQuestion[]): Promise<number>;
  deleteBankQuestion(id: string): Promise<void>;
}

class AiError extends Error {}

const PENDING_KEY = 'daqa.aiGenerate';
// The server stops any job after a few minutes; past this the job is treated as failed.
const JOB_LIMIT_MS = 6 * 60 * 1000;

function readPending(orgId: string): PendingGenerate | null {
  try {
    const raw = localStorage.getItem(`${PENDING_KEY}.${orgId}`);
    const p = raw ? (JSON.parse(raw) as PendingGenerate) : null;
    return p && typeof p.jobId === 'string' && Date.now() - p.startedAt < 24 * 3600 * 1000 ? p : null;
  } catch {
    return null;
  }
}
function writePending(orgId: string, p: PendingGenerate | null) {
  try {
    if (p) localStorage.setItem(`${PENDING_KEY}.${orgId}`, JSON.stringify(p));
    else localStorage.removeItem(`${PENDING_KEY}.${orgId}`);
  } catch {
    // private mode: the job still runs, only resuming after leaving is lost
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createSupabaseAi(db: SupabaseClient, orgId: string): AiStore {
  const call = async <T,>(task: string, input: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.functions.invoke('ai-tools', { body: { task, organizationId: orgId, ...input } });
    if (error) {
      let message = 'تعذّر تشغيل أداة الذكاء الاصطناعي الآن.';
      const ctx = (error as { context?: Response }).context;
      try {
        const body = ctx ? await ctx.json() : null;
        if (body?.error) message = body.error;
      } catch {
        // keep the generic message
      }
      throw new AiError(message);
    }
    return data as T;
  };
  const fail = (e: { message?: string } | null, fallback: string): never => {
    const msg = e?.message ?? '';
    throw new AiError(/[؀-ۿ]/.test(msg) ? msg : fallback);
  };

  const waitJob = async (jobId: string, startedAt: number): Promise<GenerateResult> => {
    let misses = 0;
    for (;;) {
      const { data, error } = await db.from('ai_jobs').select('status, result, error, created_at').eq('id', jobId).maybeSingle();
      if (error) {
        // A short network drop (phone): keep trying for a while.
        if (++misses > 20) throw new AiError('انقطع الاتصال. افتح الصفحة مرة أخرى لترى الأسئلة عندما يعود الإنترنت.');
      } else {
        misses = 0;
        if (!data) throw new AiError('لم نجد طلب التوليد. جرّب مرة أخرى.');
        const row = data as { status: string; result: GenerateResult | null; error: string | null; created_at: string };
        if (row.status === 'done' && row.result) return row.result;
        if (row.status === 'failed') throw new AiError(row.error || 'تعذّر توليد الأسئلة. جرّب مرة أخرى.');
        const began = Date.parse(row.created_at) || startedAt;
        if (Date.now() - began > JOB_LIMIT_MS) throw new AiError('استغرق التوليد وقتاً أطول من اللازم. جرّب عدد أسئلة أقل أو دروساً أقل.');
      }
      await sleep(3000);
    }
  };

  return {
    async aiGenerateQuestions(input, context = {}) {
      const r = await call<GenerateResult | { jobId: string }>('generate_questions', { ...input, background: true });
      if (!('jobId' in r)) return r; // older server: answered directly
      const pending = { jobId: r.jobId, startedAt: Date.now(), context };
      if (Object.keys(context).length) writePending(orgId, pending);
      return waitJob(r.jobId, pending.startedAt);
    },
    aiPendingGenerate: () => readPending(orgId),
    aiWaitGenerate: (jobId) => waitJob(jobId, readPending(orgId)?.startedAt ?? Date.now()),
    aiClearPendingGenerate: () => writePending(orgId, null),
    aiExtractExam: (subjectId, pages) =>
      call('extract_exam', { subjectId, pages: pages.map((p) => ({ data: p.base64, mediaType: p.mediaType })) }),
    aiSuggestRubric: (input) => call('suggest_rubric', { ...input }),
    aiReadSource: (pages) => call('read_source', { pages: pages.map((p) => ({ data: p.base64, mediaType: p.mediaType })) }),

    async lessonsWithText(subjectIds) {
      const ids = [...new Set(subjectIds)].filter(Boolean);
      if (!ids.length) return [];
      const out: string[] = [];
      // Paged: the API returns at most 1000 rows.
      for (let from = 0; ; from += 1000) {
        const page = await db
          .from('lessons')
          .select('id, units!inner(subject_id)')
          .in('units.subject_id', ids)
          .not('content', 'is', null)
          .neq('content', '')
          .order('id')
          .range(from, from + 999);
        if (page.error) fail(page.error, 'تعذّر تحميل كتب المنهاج.');
        for (const r of (page.data ?? []) as { id: string }[]) out.push(r.id);
        if ((page.data?.length ?? 0) < 1000) break;
      }
      return out;
    },

    async getLessonText(lessonId) {
      const { data, error } = await db.from('lessons').select('content').eq('id', lessonId).maybeSingle();
      if (error) fail(error, 'تعذّر تحميل نص الدرس.');
      return ((data as { content: string | null } | null)?.content ?? '').trim();
    },

    async listSources(subjectId) {
      let q = db
        .from('teacher_sources')
        .select(SOURCE_COLUMNS)
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(200);
      if (subjectId) q = q.eq('subject_id', subjectId);
      const { data, error } = await q;
      if (error) fail(error, 'تعذّر تحميل مصادرك.');
      return ((data ?? []) as SourceRow[]).map(sourceFromRow);
    },

    async saveSource(input, id) {
      const row = {
        subject_id: input.subjectId,
        lesson_ids: input.lessonIds,
        title: input.title.trim().slice(0, 200),
        kind: input.kind,
        origin: input.origin,
        file_name: input.fileName?.slice(0, 200) || null,
        content: input.content.trim().slice(0, SOURCE_MAX_CHARS),
        use_in_generation: input.useInGeneration,
      };
      const res = id
        ? await db.from('teacher_sources').update(row).eq('id', id).select(SOURCE_COLUMNS).single()
        : await db.from('teacher_sources').insert({ ...row, organization_id: orgId }).select(SOURCE_COLUMNS).single();
      if (res.error || !res.data) fail(res.error, 'تعذّر حفظ المصدر.');
      return sourceFromRow(res.data as SourceRow);
    },

    async deleteSource(id) {
      const { error } = await db.from('teacher_sources').delete().eq('id', id);
      if (error) fail(error, 'تعذّر حذف المصدر.');
    },

    async startSourceRead(input, files, progress) {
      const { planBook, pieceFiles } = await import('../lib/sourceUpload');
      const { data: auth } = await db.auth.getUser();
      const userId = auth.user?.id;
      if (!userId) throw new AiError('سجّل الدخول أولاً.');
      const plan = await planBook(files);
      const id = crypto.randomUUID();
      const folder = `${orgId}/${userId}/${id}`;
      const ins = await db.from('source_read_jobs').insert({
        id,
        organization_id: orgId,
        subject_id: input.subjectId,
        lesson_ids: input.lessonIds,
        title: input.title.trim().slice(0, 200),
        kind: input.kind,
        file_name: input.fileName?.slice(0, 200) || null,
        use_in_generation: input.useInGeneration,
        chunks: plan.pieces.map((p) => ({ files: [], from: p.from, pages: p.pages.length })),
        total_pages: plan.totalPages,
      });
      if (ins.error) fail(ins.error, 'تعذّر بدء قراءة الكتاب.');
      try {
        const paths: string[][] = plan.pieces.map(() => []);
        let done = 0;
        progress(0, plan.pieces.length);
        const queue = plan.pieces.map((_, i) => i);
        const worker = async () => {
          for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
            const made = await pieceFiles(plan.pieces[i]);
            for (let k = 0; k < made.length; k++) {
              const path = `${folder}/${i}-${k}.${made[k].ext}`;
              let tries = 0;
              for (;;) {
                const up = await db.storage.from('source-uploads').upload(path, made[k].blob, { contentType: made[k].blob.type, upsert: true });
                if (!up.error) break;
                // A weak connection: try each file a few times before giving up.
                if (++tries >= 3) fail(up.error, 'انقطع الرفع. تأكد من الإنترنت وجرّب مرة أخرى.');
                await sleep(1500 * tries);
              }
              paths[i].push(path);
            }
            progress(++done, plan.pieces.length);
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        const upd = await db
          .from('source_read_jobs')
          .update({ chunks: plan.pieces.map((p, i) => ({ files: paths[i], from: p.from, pages: p.pages.length })) })
          .eq('id', id);
        if (upd.error) fail(upd.error, 'تعذّر بدء قراءة الكتاب.');
      } catch (e) {
        // Nothing half-uploaded is left behind.
        await this.cancelSourceRead(id).catch(() => undefined);
        throw e;
      }
      await this.resumeSourceRead(id);
      const list = await this.listSourceReads();
      return (
        list.find((j) => j.id === id) ?? {
          id, subjectId: input.subjectId, title: input.title, status: 'queued', totalPages: plan.totalPages, pagesDone: 0,
          error: null, sourceIds: [], idle: false, updatedAt: new Date().toISOString(),
        }
      );
    },

    async listSourceReads() {
      const since = new Date(Date.now() - 3600 * 1000).toISOString();
      const { data, error } = await db
        .from('source_read_jobs')
        .select('id, subject_id, title, status, total_pages, pages_done, error, source_ids, lease_until, updated_at')
        .eq('organization_id', orgId)
        .or(`status.neq.done,updated_at.gt.${since}`)
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) fail(error, 'تعذّر تحميل الكتب قيد القراءة.');
      return ((data ?? []) as {
        id: string; subject_id: string; title: string; status: SourceRead['status']; total_pages: number; pages_done: number;
        error: string | null; source_ids: string[] | null; lease_until: string | null; updated_at: string;
      }[]).map((r) => ({
        id: r.id,
        subjectId: r.subject_id,
        title: r.title,
        status: r.status,
        totalPages: r.total_pages,
        pagesDone: r.pages_done,
        error: r.error,
        sourceIds: r.source_ids ?? [],
        idle: (r.status === 'queued' || r.status === 'reading') && (!r.lease_until || Date.parse(r.lease_until) < Date.now()),
        updatedAt: r.updated_at,
      }));
    },

    async resumeSourceRead(id) {
      const { error } = await db.functions.invoke('read-sources', { body: { jobId: id } });
      if (error) {
        let message = 'تعذّر بدء القراءة الآن. جرّب بعد قليل.';
        try {
          const body = await (error as { context?: Response }).context?.json();
          if (body?.error) message = body.error;
        } catch {
          // keep the generic message
        }
        throw new AiError(message);
      }
    },

    async cancelSourceRead(id) {
      const { data } = await db.from('source_read_jobs').select('chunks').eq('id', id).maybeSingle();
      const { data: auth } = await db.auth.getUser();
      const folder = `${orgId}/${auth.user?.id}/${id}`;
      const listed = await db.storage.from('source-uploads').list(folder, { limit: 1000 });
      const names = [
        ...((listed.data ?? []).map((f) => `${folder}/${f.name}`)),
        ...(((data as { chunks?: { files: string[] }[] } | null)?.chunks ?? []).flatMap((c) => c.files)),
      ];
      if (names.length) await db.storage.from('source-uploads').remove([...new Set(names)]);
      const { error } = await db.from('source_read_jobs').delete().eq('id', id);
      if (error) fail(error, 'تعذّر إلغاء القراءة.');
    },
    aiStudyPlan: (subjectId, lessons, days) => call('study_plan', { subjectId, lessons, days }),
    aiParentReply: (input) => call('parent_reply', { ...input }),
    aiMapStudentColumns: (rows) => call('map_student_columns', { rows }),
    aiReadStudentList: (pages) => call('read_student_list', { pages: pages.map((p) => ({ data: p.base64, mediaType: p.mediaType })) }),
    async aiAssistant(turns, context) {
      const r = await call<{ reply: string }>('assistant', { turns, area: context?.area, screen: context?.screen });
      return r.reply;
    },

    async listBank(subjectId) {
      let bank = db
        .from('bank_questions')
        .select('id, subject_id, lesson_id, outcome, text, type, max_score, model_answer, criteria, source, source_note, difficulty, created_at')
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(500);
      if (subjectId) bank = bank.eq('subject_id', subjectId);
      let past = db
        .from('questions')
        .select('id, text, type, max_score, model_answer, lesson_id, created_at, assessments!inner(title, subject_id, organization_id), rubric_criteria(description, points, sort_order)')
        .eq('assessments.organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(500);
      if (subjectId) past = past.eq('assessments.subject_id', subjectId);
      const [b, p] = await Promise.all([bank, past]);
      if (b.error) fail(b.error, 'تعذّر تحميل بنك الأسئلة.');
      if (p.error) fail(p.error, 'تعذّر تحميل أسئلة الامتحانات السابقة.');
      type B = {
        id: string; subject_id: string | null; lesson_id: string | null; outcome: string | null; text: string; type: QType; max_score: number;
        model_answer: string | null; criteria: { description: string; points: number }[] | null; source: BankSource; source_note: string | null;
        difficulty: BankQuestion['difficulty']; created_at: string;
      };
      type P = {
        id: string; text: string; type: QType; max_score: number; model_answer: string | null; lesson_id: string | null; created_at: string;
        assessments: { title: string; subject_id: string | null } | { title: string; subject_id: string | null }[];
        rubric_criteria: { description: string; points: number; sort_order: number }[];
      };
      const own: BankQuestion[] = ((b.data ?? []) as B[]).map((q) => ({
        id: q.id,
        subjectId: q.subject_id,
        lessonId: q.lesson_id,
        outcome: q.outcome ?? '',
        text: q.text,
        type: q.type,
        maxScore: Number(q.max_score),
        modelAnswer: q.model_answer ?? '',
        criteria: (q.criteria ?? []).map((c) => ({ description: c.description, points: Number(c.points) })),
        source: q.source,
        sourceNote: q.source_note ?? '',
        difficulty: q.difficulty,
        createdAt: q.created_at,
        readOnly: false,
      }));
      const fromExams: BankQuestion[] = ((p.data ?? []) as unknown as P[]).map((q) => {
        const a = Array.isArray(q.assessments) ? q.assessments[0] : q.assessments;
        return {
          id: `past:${q.id}`,
          subjectId: a?.subject_id ?? null,
          lessonId: q.lesson_id,
          outcome: '',
          text: q.text,
          type: q.type,
          maxScore: Number(q.max_score),
          modelAnswer: q.model_answer ?? '',
          criteria: [...(q.rubric_criteria ?? [])].sort((x, y) => x.sort_order - y.sort_order).map((c) => ({ description: c.description, points: Number(c.points) })),
          source: 'past_exam' as const,
          sourceNote: a?.title ?? '',
          difficulty: 'medium' as const,
          createdAt: q.created_at,
          readOnly: true,
        };
      });
      return [...own, ...fromExams];
    },

    async addBankQuestions(items) {
      if (!items.length) return 0;
      const rows = items.map((q) => ({
        organization_id: orgId,
        subject_id: q.subjectId,
        lesson_id: q.lessonId,
        outcome: q.outcome || null,
        text: q.text.trim(),
        type: q.type,
        max_score: q.maxScore,
        model_answer: q.modelAnswer || null,
        criteria: q.criteria,
        source: q.source,
        source_note: q.sourceNote || null,
        difficulty: q.difficulty ?? 'medium',
      }));
      const { error } = await db.from('bank_questions').insert(rows);
      if (error) fail(error, 'تعذّر حفظ الأسئلة في البنك.');
      return rows.length;
    },

    async deleteBankQuestion(id) {
      if (id.startsWith('past:')) throw new AiError('هذا السؤال من امتحان سابق. احذفه من الامتحان نفسه.');
      const { error } = await db.from('bank_questions').delete().eq('id', id);
      if (error) fail(error, 'تعذّر حذف السؤال.');
    },
  };
}

const SOURCE_COLUMNS = 'id, subject_id, lesson_ids, title, kind, origin, file_name, content, use_in_generation, created_at';
type SourceRow = {
  id: string; subject_id: string; lesson_ids: string[] | null; title: string; kind: SourceKind; origin: TeacherSource['origin'];
  file_name: string | null; content: string; use_in_generation: boolean; created_at: string;
};
const sourceFromRow = (r: SourceRow): TeacherSource => ({
  id: r.id,
  subjectId: r.subject_id,
  lessonIds: r.lesson_ids ?? [],
  title: r.title,
  kind: r.kind,
  origin: r.origin,
  fileName: r.file_name,
  content: r.content,
  useInGeneration: r.use_in_generation,
  createdAt: r.created_at,
});

// ----------------------------------------------------------------- demo

const wait = <T,>(v: T, ms = 900) => new Promise<T>((r) => setTimeout(() => r(v), ms));

function demoLessons() {
  const out: { id: string; title: string; outcomes: string[]; terms: string[]; subjectId: string }[] = [];
  for (const c of CURRICULA_DATA)
    for (const g of c.grades)
      for (const s of g.subjects)
        for (const u of s.units)
          for (const l of u.lessons)
            out.push({
              id: l.id,
              title: l.title,
              outcomes: l.learningOutcomes ?? l.outcomes ?? [],
              terms: l.keyTerms ?? l.termsAndSymbols ?? [],
              subjectId: s.id,
            });
  return out;
}

function sampleQuestion(lesson: { id: string; title: string; outcomes: string[] }, i: number, remedial: boolean, mc = false): DraftQuestion {
  const outcome = lesson.outcomes[i % Math.max(lesson.outcomes.length, 1)] ?? 'فهم الفكرة الرئيسية للدرس';
  if (mc && !remedial) {
    return {
      lessonId: lesson.id,
      outcome,
      text: `أيّ العبارات الآتية تحقق: ${outcome}؟\nأ) العبارة الأولى\nب) العبارة الثانية\nج) العبارة الثالثة\nد) العبارة الرابعة`,
      type: 'multiple_choice',
      maxScore: 1,
      modelAnswer: 'ب',
      criteria: [{ description: 'اختيار البديل الصحيح (ب)', points: 1 }],
      answerLines: 1,
      section: 'اختر رمز الإجابة الصحيحة فيما يأتي:',
    };
  }
  const text = remedial
    ? `(تمرين ${i + 1}) حلّ مثالاً بسيطاً يحقق: ${outcome}. اكتب خطوات الحل بالترتيب.`
    : `وضّح بخطوات: ${outcome}.`;
  return {
    lessonId: lesson.id,
    outcome,
    text,
    type: 'problem_solving',
    maxScore: 10,
    modelAnswer: '(إجابة نموذجية تجريبية) يكتب الطالب القانون أو الفكرة المناسبة ثم يعوّض ويصل للناتج.',
    criteria: [
      { description: 'كتابة القانون أو الفكرة الصحيحة', points: 3 },
      { description: 'خطوات الحل والتعويض بدقة', points: 4 },
      { description: 'الناتج النهائي الصحيح', points: 3 },
    ],
    answerLines: 7,
    section: 'أجب عن الأسئلة الآتية:',
  };
}

export function createDemoAi(): AiStore {
  const lessons = demoLessons();
  const bank: BankQuestion[] = [];
  const sources: TeacherSource[] = [];
  const reads: SourceRead[] = [];
  let seq = 0;
  return {
    aiReadSource: () =>
      wait({ text: '(نص تجريبي) في النسخة الحقيقية يقرأ الذكاء الاصطناعي نص الصور هنا، وتستطيع تعديله قبل الحفظ.', readable: true }, 1200),
    lessonsWithText: (subjectIds) => wait(lessons.filter((l) => subjectIds.includes(l.subjectId)).filter((_, i) => i % 3 !== 2).map((l) => l.id), 150),
    getLessonText: (lessonId) => {
      const l = lessons.find((x) => x.id === lessonId);
      return wait(l ? `(نص تجريبي) في النسخة الحقيقية يظهر هنا نص درس «${l.title}» كما في كتاب المنهاج، وهو ما يقرؤه الذكاء الاصطناعي.` : '', 150);
    },
    listSources: (subjectId) => wait(sources.filter((x) => !subjectId || x.subjectId === subjectId).map((x) => ({ ...x })), 150),
    async saveSource(input, id) {
      const i = id ? sources.findIndex((x) => x.id === id) : -1;
      const item: TeacherSource = { ...input, id: id ?? `src_${Date.now().toString(36)}_${seq++}`, createdAt: i >= 0 ? sources[i].createdAt : new Date().toISOString() };
      if (i >= 0) sources[i] = item;
      else sources.unshift(item);
      return wait({ ...item }, 200);
    },
    async deleteSource(id) {
      const i = sources.findIndex((x) => x.id === id);
      if (i >= 0) sources.splice(i, 1);
      await wait(null, 100);
    },
    // Demo: the "server" reads 6 pages a second and saves the book as a source.
    async startSourceRead(input, files, progress) {
      const { planBook } = await import('../lib/sourceUpload');
      const plan = await planBook(files);
      for (let i = 1; i <= plan.pieces.length; i++) {
        await wait(null, 40);
        progress(i, plan.pieces.length);
      }
      const job: SourceRead = {
        id: `read_${Date.now().toString(36)}_${seq++}`, subjectId: input.subjectId, title: input.title, status: 'reading',
        totalPages: plan.totalPages, pagesDone: 0, error: null, sourceIds: [], idle: false, updatedAt: new Date().toISOString(),
      };
      reads.unshift(job);
      const tick = setInterval(() => {
        if (!reads.includes(job)) return clearInterval(tick);
        job.pagesDone = Math.min(job.totalPages, job.pagesDone + 6);
        if (job.pagesDone < job.totalPages) return;
        clearInterval(tick);
        const text = Array.from({ length: plan.pieces.length }, (_, i) => `[صفحة ${i * 6 + 1}]\n(نص تجريبي) في النسخة الحقيقية يقرأ الخادم هذه الصفحات.`).join('\n\n');
        const item: TeacherSource = { ...input, origin: 'ai_read', content: text, id: `src_${Date.now().toString(36)}_${seq++}`, createdAt: new Date().toISOString() };
        sources.unshift(item);
        job.status = 'done';
        job.sourceIds = [item.id];
      }, 1000);
      return { ...job };
    },
    listSourceReads: () => wait(reads.map((j) => ({ ...j })), 100),
    resumeSourceRead: () => wait(undefined, 100),
    async cancelSourceRead(id) {
      const i = reads.findIndex((x) => x.id === id);
      if (i >= 0) reads.splice(i, 1);
      await wait(null, 100);
    },
    aiPendingGenerate: () => null,
    aiWaitGenerate: () => Promise.reject(new AiError('لا يوجد توليد قيد التشغيل.')),
    aiClearPendingGenerate: () => undefined,
    async aiGenerateQuestions(input) {
      const chosen = lessons.filter((l) => input.lessonIds.includes(l.id));
      const list = chosen.length ? chosen : lessons.slice(0, 1);
      const sample = Array.from({ length: Math.min(Math.max(input.count, 1), 25) }, (_, i) =>
        sampleQuestion(list[i % list.length], Math.floor(i / list.length), input.purpose === 'remedial', i < Math.round(input.count * 0.4)),
      );
      const questions = input.totalScore ? fitToTotal(sample, input.totalScore) : sample;
      return wait({ questions, rejected: [] }, 1400);
    },
    async aiExtractExam() {
      const l = lessons[0];
      return wait({ questions: [sampleQuestion(l, 0, false), sampleQuestion(lessons[1] ?? l, 1, false)], readable: true }, 1600);
    },
    async aiSuggestRubric({ maxScore }) {
      const a = Math.round(maxScore * 0.4 * 2) / 2;
      const b = Math.round(maxScore * 0.4 * 2) / 2;
      return wait({
        modelAnswer: '(نموذج تجريبي) يكتب الطالب القانون، ثم يعوّض بالخطوات، ثم يصل للناتج النهائي.',
        criteria: [
          { description: 'كتابة القانون أو الفكرة الصحيحة', points: a },
          { description: 'خطوات الحل والتعويض بدقة', points: b },
          { description: 'الناتج النهائي الصحيح', points: maxScore - a - b },
        ],
      });
    },
    async aiStudyPlan(_subjectId, weak, days) {
      const list = weak.map((w) => lessons.find((l) => l.id === w.id)).filter((l): l is (typeof lessons)[number] => !!l);
      const n = Math.min(Math.max(days, 1), 30);
      return wait({
        days: Array.from({ length: n }, (_, i) => {
          const l = list[i % Math.max(list.length, 1)];
          return i === n - 1
            ? { day: i + 1, lessonId: null, task: 'مراجعة شاملة لكل الدروس وحل امتحان سابق', minutes: 60 }
            : { day: i + 1, lessonId: l?.id ?? null, task: `مراجعة «${l?.title ?? 'الدروس'}» وحل 5 تمارين`, minutes: 40 };
        }),
        flashcards: list.slice(0, 6).map((l) => ({ lessonId: l.id, front: l.outcomes[0] ?? `ما فكرة درس ${l.title}؟`, back: `راجع ملخص درس ${l.title}.` })),
        tip: 'ابدأ بالدرس الأضعف وأنت مرتاح، وحلّ الأسئلة على ورقة كما في الامتحان.',
      });
    },
    async aiParentReply({ studentFirstName, facts }) {
      const body = facts.length ? facts.join('، ') : 'مستواه جيد ونتابعه باستمرار';
      return wait({
        reply: `أهلاً وسهلاً، شكراً لتواصلكم. بخصوص ${studentFirstName}: ${body}. نحن على تواصل دائم، ولأي استفسار تفضلوا.`,
        needsTeacher: false,
      });
    },
    // Demo: no AI. An empty answer makes the screen keep its own reading of the columns.
    aiMapStudentColumns: () => wait({ headerRow: -1, roles: [] }, 400),
    // Demo: a photographed list always "reads" as this sample class.
    aiReadStudentList: () =>
      wait(
        {
          readable: true,
          rows: [
            ['كشف أسماء طلاب الصف السابع أ'],
            ['م', 'اسم الطالب', 'جوال ولي الأمر'],
            ['1', 'يوسف أحمد الشامي', '0599100201'],
            ['2', 'مريم خالد عابد', '0599100202'],
            ['3', 'عمر سليم حمدان', ''],
          ],
        },
        900,
      ),
    async aiAssistant(turns) {
      const last = turns[turns.length - 1]?.text ?? '';
      return wait(
        `(رد تجريبي) سؤالك: «${last.slice(0, 80)}». في النسخة الحقيقية يجيب دليل المنصة ويعطيك روابط مثل [رفع وتصوير الأوراق](#B7).`,
      );
    },
    listBank: (subjectId) => wait(bank.filter((q) => !subjectId || q.subjectId === subjectId).map((q) => ({ ...q })), 150),
    async addBankQuestions(items) {
      for (const q of items)
        bank.unshift({
          ...q,
          id: `bq_${Date.now().toString(36)}_${seq++}`,
          sourceNote: q.sourceNote ?? '',
          difficulty: q.difficulty ?? 'medium',
          createdAt: new Date().toISOString(),
          readOnly: false,
        });
      return wait(items.length, 150);
    },
    async deleteBankQuestion(id) {
      const i = bank.findIndex((q) => q.id === id);
      if (i >= 0) bank.splice(i, 1);
      await wait(null, 100);
    },
  };
}
