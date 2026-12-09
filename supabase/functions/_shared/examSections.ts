// How an exam is organised on paper, like a real school exam: questions are
// grouped into main questions («السؤال الأول، الثاني…»), each with one
// instruction («اختر الإجابة الصحيحة…», «علّل ما يأتي…») and numbered items.
//
// Each graded item is still one row in public.questions. Items that belong to
// the same main question carry the same `section` text (the instruction, and
// for a reading question the passage under it). Consecutive items with the
// same section print as one main question; an item with no section is a main
// question of its own.
//
// Plain TypeScript (no Deno APIs), so the browser and the server share it.

export const SECTION_KINDS = [
  'reading',
  'multiple_choice',
  'true_false',
  'fill_blank',
  'matching',
  'define',
  'reason',
  'compare',
  'short_answer',
  'problems',
  'writing',
] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

/** The usual instruction line for each kind of main question, in the subject's language. */
const HEADINGS: Record<SectionKind, { ar: string; en: string }> = {
  reading: { ar: 'اقرأ النص الآتي، ثم أجب عن الأسئلة التي تليه:', en: 'Read the following text, then answer the questions:' },
  multiple_choice: { ar: 'اختر رمز الإجابة الصحيحة فيما يأتي:', en: 'Choose the correct answer:' },
  true_false: {
    ar: 'ضع إشارة (✓) أمام العبارة الصحيحة، وإشارة (✗) أمام العبارة غير الصحيحة فيما يأتي:',
    en: 'Write (✓) for the correct sentence and (✗) for the wrong one:',
  },
  fill_blank: { ar: 'أكمل الفراغ فيما يأتي بما يناسبه:', en: 'Fill in the blanks:' },
  matching: { ar: 'صِل كل عبارة في العمود الأول بما يناسبها من العمود الثاني:', en: 'Match each item with what suits it:' },
  define: { ar: 'وضّح المقصود بكلٍّ مما يأتي:', en: 'Define the following:' },
  reason: { ar: 'علّل ما يأتي:', en: 'Give reasons for the following:' },
  compare: { ar: 'قارن بين كلٍّ مما يأتي:', en: 'Compare between the following:' },
  short_answer: { ar: 'أجب عن الأسئلة الآتية:', en: 'Answer the following questions:' },
  problems: { ar: 'حُلّ المسائل الآتية، مبيّناً خطوات الحل:', en: 'Solve the following, showing your work:' },
  writing: { ar: 'أجب عن السؤال الآتي:', en: 'Writing:' },
};

/** What each kind means, for the AI that plans and writes the exam. */
export const KIND_GUIDE: Record<SectionKind, string> = {
  reading: 'نص قراءة أو فقرة أو جدول أو شكل موصوف (من الدرس أو على نمطه) تليه أسئلة عليه. ضع النص في passage (نفس النص حرفياً لكل بنود هذا النص)، وفي text السؤال فقط. يناسب اللغات والمواد التي فيها نصوص أو بيانات.',
  multiple_choice: 'اختيار من متعدد: في text رأس السؤال ثم أربعة بدائل، كل بديل في سطر وحده يبدأ بـ «أ) ب) ج) د)» (بالإنجليزية: a) b) c) d)). بديل واحد صحيح فقط.',
  true_false: 'صح أو خطأ: في text عبارة خبرية واحدة فقط (لا تكتب «صح أم خطأ» ولا علامات استفهام). نموذج الإجابة: ✓ أو ✗ مع تصويب العبارة الخاطئة.',
  fill_blank: 'إكمال فراغ: في text جملة فيها فراغ مكتوب هكذا «.........».',
  matching: 'توصيل: في text عمودان قصيران (أ) و(ب) كل عنصر في سطر، والطالب يكتب رمز ما يناسب كل عنصر.',
  define: 'مفهوم أو مصطلح: في text المصطلح فقط كما ورد في الدرس.',
  reason: 'تعليل: في text الظاهرة أو العبارة المطلوب تعليلها فقط (دون كلمة «علّل»).',
  compare: 'مقارنة: في text الأمران المطلوب المقارنة بينهما ووجه المقارنة.',
  short_answer: 'سؤال مباشر بإجابة قصيرة (اذكر، عدّد، ما، لماذا، كيف، استخرج، أعرب…).',
  problems: 'مسألة أو تمرين حسابي/تطبيقي يُحل بخطوات (رياضيات، فيزياء، كيمياء…). نموذج الإجابة يبيّن الخطوات.',
  writing: 'سؤال مقالي أو تعبير كتابي أو تفسير طويل.',
};

export function isSectionKind(v: unknown): v is SectionKind {
  return typeof v === 'string' && (SECTION_KINDS as readonly string[]).includes(v);
}

export function sectionHeading(kind: SectionKind, language: string): string {
  return language === 'ar' ? HEADINGS[kind].ar : HEADINGS[kind].en;
}

/** The stored section text: the instruction, then the passage (if any) on the next lines. */
export function sectionText(kind: SectionKind, language: string, passage?: string): string {
  const p = (passage ?? '').trim();
  return p ? `${sectionHeading(kind, language)}\n${p}` : sectionHeading(kind, language);
}

/** The instruction (first line) and the passage (the rest) of a section. */
export function splitSection(section: string | null | undefined): { heading: string; passage: string } {
  const s = (section ?? '').trim();
  const nl = s.indexOf('\n');
  return nl < 0 ? { heading: s, passage: '' } : { heading: s.slice(0, nl).trim(), passage: s.slice(nl + 1).trim() };
}

/** Which kind of main question a stored instruction line is (null when it is the teacher's own wording). */
export function kindOfHeading(heading: string | null | undefined): SectionKind | null {
  const h = (heading ?? '').trim();
  if (!h) return null;
  for (const k of SECTION_KINDS) if (HEADINGS[k].ar === h || HEADINGS[k].en === h) return k;
  return null;
}

/** The usual paper order: reading first, then objective items, then written answers and problems. */
export function kindOrder(kind: SectionKind | null | undefined): number {
  return kind ? SECTION_KINDS.indexOf(kind) : SECTION_KINDS.length;
}

const ORDINALS_AR = [
  'الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر',
  'الحادي عشر', 'الثاني عشر', 'الثالث عشر', 'الرابع عشر', 'الخامس عشر', 'السادس عشر', 'السابع عشر', 'الثامن عشر', 'التاسع عشر', 'العشرون',
];
const ORDINALS_EN = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

const isLatin = (s: string) => /^[\s(]*[A-Za-z]/.test(s);

/** «السؤال الأول» (or «Question One» when the instruction is in English). */
export function mainLabel(index: number, section?: string | null): string {
  if (section && isLatin(section)) return `Question ${ORDINALS_EN[index] ?? index + 1}`;
  return `السؤال ${ORDINALS_AR[index] ?? index + 1}`;
}

/** «علامة واحدة»، «علامتان»، «5 علامات»، «12 علامة» (or «marks» for English). */
export function marksWord(n: number, english = false): string {
  if (english) return `${n} ${n === 1 ? 'mark' : 'marks'}`;
  if (n === 1) return 'علامة واحدة';
  if (n === 2) return 'علامتان';
  if (Number.isInteger(n) && n >= 3 && n <= 10) return `${n} علامات`;
  return `${n} علامة`;
}

export interface MainQuestion<T> {
  /** 0-based main-question number on the paper. */
  index: number;
  label: string;
  /** The stored section text ('' when the item stands alone). */
  section: string;
  heading: string;
  passage: string;
  total: number;
  english: boolean;
  /** The items, with their position in the whole exam and their number inside this main question (1-based). */
  items: { q: T; at: number; branch: number }[];
}

/** Groups the exam's items into main questions, in order. */
export function groupSections<T extends { section?: string | null; maxScore: number }>(questions: T[]): MainQuestion<T>[] {
  const out: MainQuestion<T>[] = [];
  questions.forEach((q, at) => {
    const section = (q.section ?? '').trim();
    const last = out[out.length - 1];
    if (section && last && last.section === section) {
      last.items.push({ q, at, branch: last.items.length + 1 });
      last.total += q.maxScore;
      return;
    }
    const { heading, passage } = splitSection(section);
    const index = out.length;
    out.push({
      index,
      label: mainLabel(index, section),
      section,
      heading,
      passage,
      total: q.maxScore,
      english: !!section && isLatin(section),
      items: [{ q, at, branch: 1 }],
    });
  });
  return out;
}

/**
 * Puts items with the same section next to each other (keeping the first
 * appearance order of each section), so a draft that was written in parts
 * prints as tidy main questions. Items without a section keep their place
 * relative to each other, after the grouped ones only if `standaloneLast`.
 */
export function gatherSections<T extends { section?: string | null }>(questions: T[]): T[] {
  const order: string[] = [];
  const buckets = new Map<string, T[]>();
  questions.forEach((q, i) => {
    const key = (q.section ?? '').trim() || `\u0000${i}`;
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key)!.push(q);
  });
  return order.flatMap((k) => buckets.get(k)!);
}

/** Where each item is on the paper, for the AI grader: «السؤال الثاني، البند 3». */
export function paperPositions<T extends { section?: string | null; maxScore: number }>(questions: T[]): string[] {
  const out: string[] = new Array(questions.length).fill('');
  for (const m of groupSections(questions)) {
    for (const it of m.items) out[it.at] = m.items.length > 1 ? `${m.label}، البند ${it.branch}` : m.label;
  }
  return out;
}

const CHOICE = /^\s*(?:[أابجدهـ]|[a-eA-E])\s*[)\-–.]\s*\S/;

/** Splits a multiple-choice item into its stem and its lettered choices (each on its own line). */
export function splitChoices(text: string): { stem: string; choices: string[] } {
  const lines = text.split('\n');
  let k = lines.length;
  while (k > 0 && (CHOICE.test(lines[k - 1]) || !lines[k - 1].trim())) k--;
  const choices = lines.slice(k).filter((l) => l.trim()).map((l) => l.trim());
  if (choices.length < 2) return { stem: text, choices: [] };
  return { stem: lines.slice(0, k).join('\n').trim(), choices };
}
