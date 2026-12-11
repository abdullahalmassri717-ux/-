// The student submission link (/s/<code>) talks to the student-submit Edge
// Function. Students have no account; the server checks their 4-digit code.
import { isSupabaseConfigured } from './supabase';
import { MOCK_EXAMS, MOCK_STUDENTS, MOCK_ENTITIES, MOCK_LINK_EXAM_QUESTIONS } from '../mockData';
import type { LinkState } from '../../supabase/functions/_shared/submissionWindow.ts';
import { findStudent } from '../../supabase/functions/_shared/studentLookup.ts';

export interface LinkInfo {
  title: string;
  kind: 'exam' | 'homework';
  organizationName: string;
  open: boolean;
  /** Why the link is closed, if it is. */
  state: LinkState;
  opensAt: string | null;
  closesAt: string | null;
  /** Ready-to-show Arabic message when the link is closed. */
  closedMessage: string | null;
  maxPages: number;
  /** The exam's questions, shown before the code is typed (empty when the link is closed). */
  questions: LinkQuestion[];
  language: string;
}

/** One question of the exam as the student sees it in the link (no answers, no rubric). */
export interface LinkQuestion {
  number: number;
  section: string | null;
  text: string;
  type: 'multiple_choice' | 'short_answer' | 'problem_solving' | 'essay';
  maxScore: number;
}

/** An answer the student typed in the page. */
export interface LinkAnswer {
  number: number;
  answer: string;
}

/** The exam, once the student's code is checked. */
export interface LinkExam {
  firstName: string;
  /** The subject's language (ar/en/fr): English questions read left to right. */
  language: string;
  numerals: 'arabic' | 'latin';
  questions: LinkQuestion[];
  /** The student already sent a paper ('sent', may replace it) or the teacher approved it. */
  sent: 'sent' | 'approved' | null;
  previousAnswers: LinkAnswer[] | null;
  previousPages: number;
}

export interface LinkPage {
  base64: string;
  mediaType: 'image/jpeg';
}

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const endpoint = () => `${url}/functions/v1/student-submit`;
const headers = () => ({ apikey: anonKey ?? '', Authorization: `Bearer ${anonKey ?? ''}`, 'Content-Type': 'application/json' });

export class LinkError extends Error {
  /** closed: the link's time is over (or not started); the page should show the closed screen. */
  constructor(message: string, readonly offline = false, readonly closed = false) {
    super(message);
  }
}

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch {
    throw new LinkError('لا يوجد اتصال بالإنترنت.', true);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new LinkError(body?.error ?? 'حدث خطأ. حاول مرة أخرى.', false, body?.closed === true);
  return body as T;
}

export async function getLinkInfo(code: string): Promise<LinkInfo> {
  if (!isSupabaseConfigured) {
    // Demo mode: any link shows the first demo homework.
    const exam = MOCK_EXAMS.find((e) => e.submissionMode === 'link') ?? MOCK_EXAMS[0];
    return { title: exam.title, kind: exam.type, organizationName: MOCK_ENTITIES[0].name, open: true, state: 'open', opensAt: null, closesAt: null, closedMessage: null, maxPages: 6, questions: MOCK_LINK_EXAM_QUESTIONS, language: 'ar' };
  }
  return call<LinkInfo>(`${endpoint()}?code=${encodeURIComponent(code)}`, { headers: headers() });
}

/** Checks the student's code and opens the exam (its questions) for them. */
export async function openExam(code: string, studentCode: string): Promise<LinkExam> {
  if (!isSupabaseConfigured) {
    await new Promise((r) => setTimeout(r, 500));
    const st = MOCK_STUDENTS.find((s) => s.studentCode === studentCode);
    if (!st) throw new LinkError('رمز الطالب غير صحيح. تأكد منه مع المدرّس.');
    return { firstName: st.name.split(' ')[0], language: 'ar', numerals: 'arabic', questions: MOCK_LINK_EXAM_QUESTIONS, sent: null, previousAnswers: null, previousPages: 0 };
  }
  return call<LinkExam>(endpoint(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ code, action: 'open', studentCode }),
  });
}

/**
 * Sends the paper: photos, answers typed in the page, or both.
 * savedAt: when the student pressed send while offline (the paper waited on the phone).
 */
export async function submitPaper(
  code: string,
  studentCode: string,
  pages: LinkPage[],
  savedAt?: string,
  answers: LinkAnswer[] = [],
): Promise<{ firstName: string }> {
  if (!isSupabaseConfigured) {
    await new Promise((r) => setTimeout(r, 800));
    const st = MOCK_STUDENTS.find((s) => s.studentCode === studentCode);
    if (!st) throw new LinkError('رمز الطالب غير صحيح. تأكد منه مع المدرّس.');
    return { firstName: st.name.split(' ')[0] };
  }
  return call<{ firstName: string }>(endpoint(), {
    method: 'POST',
    headers: headers(),
    // The server reads each page as { data, mediaType }.
    body: JSON.stringify({ code, studentCode, savedAt, answers, pages: pages.map((p) => ({ data: p.base64, mediaType: p.mediaType })) }),
  });
}

// Demo mode: which students already saw their code by name (first time only).
const DEMO_KNOWN = 'daqa.demo.codeKnown';
const demoKnown = {
  has: (id: string) => (sessionStorage.getItem(DEMO_KNOWN) ?? '').split(',').includes(id),
  add: (id: string) => sessionStorage.setItem(DEMO_KNOWN, `${sessionStorage.getItem(DEMO_KNOWN) ?? ''},${id}`),
};

/** «نسيت رمزي؟»: the student's full name -> their own code, the first time only. */
export async function findMyCode(code: string, name: string): Promise<{ studentCode: string; firstName: string }> {
  if (!isSupabaseConfigured) {
    await new Promise((r) => setTimeout(r, 600));
    if (name.trim().split(/\s+/).length < 2) throw new LinkError('اكتب اسمك الأول واسم العائلة.');
    const roster = MOCK_STUDENTS.map((s) => ({ id: s.id, full_name: s.name, student_code: s.studentCode }));
    const st = findStudent(roster, name);
    if (!st) throw new LinkError('لم نجد اسمك. اكتبه كما هو عند المدرّس (اسمك واسم أبيك واسم العائلة)، أو اطلب رمزك من المدرّس.');
    if (demoKnown.has(st.id)) throw new LinkError('رمزك ظهر لك من قبل. اكتبه من حفظك أو من رسالة التقرير، أو اطلبه من المدرّس.');
    demoKnown.add(st.id);
    return { studentCode: st.student_code, firstName: st.full_name.split(' ')[0] };
  }
  return call<{ studentCode: string; firstName: string }>(endpoint(), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ code, action: 'find', name }),
  });
}

/** Rough check for a photo that is too dark to read well (average brightness 0–255). */
export async function isTooDark(dataUrl: string): Promise<boolean> {
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, 64, 64);
    const { data } = ctx.getImageData(0, 0, 64, 64);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    return sum / (data.length / 4) < 90;
  } catch {
    return false;
  }
}
