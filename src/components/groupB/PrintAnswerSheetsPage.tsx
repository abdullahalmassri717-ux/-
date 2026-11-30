import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { ScreenId } from '../../types';
import { Printer, QrCode, ArrowRight, Minus, Plus, RotateCcw, Loader2, FileDown, Share2 } from 'lucide-react';
import { notify } from '../../lib/notify';
import { useActiveOrg, useData, useLoad } from '../../data/DataContext';
import { useSelected } from '../../data/selection';
import type { AssessmentDetail, StudentRow } from '../../data/types';
import {
  fitToPages,
  fitsIn,
  linesFor,
  MAX_LINES,
  MAX_PAGES,
  normalizePrintLayout,
  packPages,
  type PageMetrics,
  type PrintLayout,
} from '../../lib/printLayout';
import { isAppleMobile, pagesToPdf, sharePdf } from '../../lib/pagesToPdf';
import { groupSections, marksWord, paperPositions, splitChoices, type MainQuestion } from '../../../supabase/functions/_shared/examSections.ts';
import { HEADER_DURATION_MAX, HEADER_TOP_MAX } from '../../lib/printLayout';
import { copyExamToGroups } from '../../lib/copyExam';

interface PrintAnswerSheetsPageProps {
  onNavigate: (screen: ScreenId) => void;
}

const TYPE_NAMES: Record<string, string> = {
  multiple_choice: 'اختيار من متعدد',
  short_answer: 'إجابة قصيرة',
  problem_solving: 'حل مسألة',
  essay: 'مقالي',
};

// Sizes in mm. The browser prints with a 12 mm margin (index.css @page), so
// the printable area of an A4 page is 186 × 273 mm.
const PAGE_W = 186;
const PAGE_H = 273;
const LINE_MM = 8;
const GAP_MM = 3;
const SAFETY_MM = 3;

const INSTRUCTIONS = 'أجب في المساحة المخصصة تحت كل سؤال، بقلم أزرق أو أسود وبخط واضح. لا تكتب فوق رمز QR.';

type Q = AssessmentDetail['questions'][number];

/** What the paper shows above the questions: who set it and for whom. */
export interface PaperInfo {
  top: string;
  grade: string;
  duration: string;
  mainCount: number;
}

/** One printed item: its main question's heading when it is the first item, and the closing line after the last one. */
interface ItemPlace {
  head: MainQuestion<Q> | null;
  branch: number | null;
  /** Show the item's own mark (its main question's items are not all equal). */
  ownMark: boolean;
  english: boolean;
  last: boolean;
}

function placesOf(questions: Q[]): ItemPlace[] {
  const out: ItemPlace[] = new Array(questions.length);
  const groups = groupSections(questions);
  groups.forEach((m, gi) => {
    const unequal = m.items.some((it) => it.q.maxScore !== m.items[0].q.maxScore);
    m.items.forEach((it, k) => {
      out[it.at] = {
        head: k === 0 ? m : null,
        branch: m.items.length > 1 ? it.branch : null,
        ownMark: unequal,
        english: m.english,
        last: gi === groups.length - 1 && k === m.items.length - 1,
      };
    });
  });
  return out;
}

const pagesWord = (n: number) => (n === 1 ? 'صفحة واحدة' : n === 2 ? 'صفحتان' : n <= 10 ? `${n} صفحات` : `${n} صفحة`);

/** QR + the big 4-digit code: grading uses them to know whose paper it is. */
const IdBox: React.FC<{ qr: string; code: string; small?: boolean }> = ({ qr, code, small }) => (
  <div className="border-2 border-slate-900 p-1 rounded-lg bg-white text-center shrink-0">
    {qr ? <img src={qr} alt="رمز QR" className={small ? 'w-11 h-11' : 'w-20 h-20'} /> : <div className={small ? 'w-11 h-11' : 'w-20 h-20'} />}
    <span className={`${small ? 'text-xs' : 'text-base'} font-black font-mono text-slate-900 block tabular-nums tracking-widest`} dir="ltr">
      {code}
    </span>
    {!small && <span className="text-[9px] text-slate-500 block">رمز الطالب</span>}
  </div>
);

const Cell: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="px-1.5 py-1 min-w-0 border-l border-slate-500 last:border-l-0">
    <span className="text-slate-600">{label}: </span>
    <strong className="text-slate-900 break-words">{children}</strong>
  </div>
);

const FirstHeader: React.FC<{ exam: AssessmentDetail; info: PaperInfo; pages: number; name: string; code: string; qr: string }> = ({ exam, info, pages, name, code, qr }) => (
  <div className="pb-3 space-y-2">
    <div className="flex items-start justify-between gap-3">
      <div className="flex-1 min-w-0 text-[11px] font-bold text-slate-900 leading-snug whitespace-pre-line break-words">{info.top}</div>
      <div className="flex-1 min-w-0 text-center space-y-0.5 pt-1">
        <span className="font-black text-base text-slate-900 block break-words leading-snug">{exam.title}</span>
        {exam.subject && !exam.title.includes(exam.subject) && <span className="text-xs font-bold text-slate-700 block">مادة {exam.subject}</span>}
      </div>
      <div className="flex-1 min-w-0 flex justify-end">
        <IdBox qr={qr} code={code} />
      </div>
    </div>
    <div className="grid grid-cols-4 border border-slate-600 rounded text-[11px] text-center">
      <Cell label="الصف">{info.grade || '..........'}</Cell>
      <Cell label="الزمن">{info.duration || '..........'}</Cell>
      <Cell label="التاريخ">{exam.date || '..../..../........'}</Cell>
      <Cell label="مجموع العلامات">{exam.totalScore}</Cell>
    </div>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-slate-800">
      <span className="min-w-0 break-words">
        اسم الطالب: <strong className="text-sm text-[#1E3A5F]">{name}</strong>
      </span>
      <span>
        الشعبة: <strong>{exam.group}</strong>
      </span>
      <span>
        العلامة: <strong>______ / {exam.totalScore}</strong>
      </span>
    </div>
    <div className="p-1.5 border border-slate-300 rounded text-[11px] text-slate-700 leading-relaxed">
      <strong className="text-slate-900">ملاحظة: </strong>
      أجب عن جميع الأسئلة، وعددها ({info.mainCount})، علماً بأن عدد صفحات الامتحان ({pages}). {INSTRUCTIONS}
    </div>
  </div>
);

/** Small header on pages 2+, so a loose page still shows whose it is. */
const NextHeader: React.FC<{ exam: AssessmentDetail; name: string; code: string; qr: string }> = ({ exam, name, code, qr }) => (
  <div className="pb-3">
    <div className="flex items-center justify-between gap-3 border-b border-slate-400 pb-2 text-[11px] text-slate-700">
      <span className="min-w-0 break-words">
        <strong>{exam.title}</strong> · الطالب: <strong>{name}</strong>
      </span>
      <IdBox qr={qr} code={code} small />
    </div>
  </div>
);

const Footer: React.FC<{ exam: AssessmentDetail; code: string; page: number; pages: number }> = ({ exam, code, page, pages }) => (
  <div className="border-t border-slate-200 pt-1.5 flex items-center justify-between text-[10px] text-slate-500 font-mono">
    <span>دقة</span>
    <span className="font-sans font-bold">صفحة {page} من {pages}</span>
    <span dir="ltr">{exam.submissionCode} · {code}</span>
  </div>
);

const AnswerSpace: React.FC<{ lines: number; style: PrintLayout['style'] }> = ({ lines, style }) => {
  // An empty div even with no lines, so the measured block keeps the same spacing.
  if (lines <= 0) return <div />;
  if (style === 'box') return <div className="w-full border border-dashed border-slate-400 rounded" style={{ height: `${lines * LINE_MM}mm` }} />;
  return (
    <div className="w-full">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="border-b border-slate-400" style={{ height: `${LINE_MM}mm` }} />
      ))}
    </div>
  );
};

const QuestionBlock: React.FC<{
  q: Q;
  place: ItemPlace;
  lines: number;
  style: PrintLayout['style'];
  first: boolean;
}> = ({ q, place, lines, style, first }) => {
  const { stem, choices } = q.type === 'multiple_choice' ? splitChoices(q.text) : { stem: q.text, choices: [] as string[] };
  const longest = choices.reduce((n, c) => Math.max(n, c.length), 0);
  const cols = longest <= 22 ? 'grid-cols-4' : longest <= 48 ? 'grid-cols-2' : 'grid-cols-1';
  const head = place.head;
  const marks = (n: number) => marksWord(n, place.english);
  return (
    <div dir={place.english ? 'ltr' : undefined} className={place.english ? 'text-left' : ''} style={{ marginTop: first ? 0 : `${GAP_MM}mm` }}>
      {head && (
        <div className="space-y-1.5 mb-1.5" style={{ paddingTop: first ? 0 : '2mm' }}>
          <div className="flex items-start justify-between gap-2 text-[13px] text-slate-900">
            <span className="min-w-0 break-words leading-snug">
              <strong className="font-black underline underline-offset-4">{head.label}:</strong>
              {head.heading && <span className="font-bold"> {head.heading}</span>}
            </span>
            <span className="text-xs font-bold shrink-0 whitespace-nowrap">({marks(head.total)})</span>
          </div>
          {head.passage && (
            <div dir="auto" className="border border-slate-500 rounded p-2 text-xs text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
              {head.passage}
            </div>
          )}
        </div>
      )}
      <div className={`flex items-start gap-1.5 text-xs text-slate-900 ${place.branch !== null ? 'ps-2' : ''}`}>
        {place.branch !== null && <span className="font-bold shrink-0 tabular-nums leading-relaxed">{place.branch}.</span>}
        <div className="flex-1 min-w-0 space-y-1">
          {stem && <p dir="auto" className="leading-relaxed whitespace-pre-wrap break-words">{stem}</p>}
          {choices.length > 0 && (
            <div dir="auto" className={`grid ${cols} gap-x-4 gap-y-0.5 leading-relaxed`}>
              {choices.map((c, i) => (
                <span key={i} className="break-words">{c}</span>
              ))}
            </div>
          )}
          <AnswerSpace lines={lines} style={style} />
        </div>
        {place.ownMark && <span className="text-[10px] font-bold text-slate-600 shrink-0 whitespace-nowrap">({marks(q.maxScore)})</span>}
      </div>
      {place.last && (
        <p className="text-center text-xs font-bold text-slate-800 pt-4" dir="rtl">انتهت الأسئلة، مع تمنياتنا لكم بالتوفيق والنجاح</p>
      )}
    </div>
  );
};

/** One printed page of one student's paper (the 186 × 273 mm printable area). */
const SheetPage: React.FC<{
  exam: AssessmentDetail;
  info: PaperInfo;
  places: ItemPlace[];
  student: StudentRow;
  qr: string;
  layout: PrintLayout;
  lines: number[];
  questions: number[];
  page: number;
  pages: number;
  className?: string;
}> = ({ exam, info, places, student, qr, layout, lines, questions, page, pages, className = '' }) => (
  <div className={`bg-white text-right font-sans flex flex-col ${className}`} style={{ width: `${PAGE_W}mm`, height: `${PAGE_H}mm` }}>
    {page === 1 ? (
      <FirstHeader exam={exam} info={info} pages={pages} name={student.name} code={student.studentCode} qr={qr} />
    ) : (
      <NextHeader exam={exam} name={student.name} code={student.studentCode} qr={qr} />
    )}
    <div>
      {questions.map((i, k) => (
        <QuestionBlock key={exam.questions[i].id} q={exam.questions[i]} place={places[i]} lines={lines[i]} style={layout.style} first={k === 0} />
      ))}
    </div>
    <div className="flex-1" />
    <Footer exam={exam} code={student.studentCode} page={page} pages={pages} />
  </div>
);

/** Renders the parts off screen at print size and reports their heights in px. */
const Measurer: React.FC<{ exam: AssessmentDetail; info: PaperInfo; places: ItemPlace[]; longestName: string; onMeasure: (m: PageMetrics) => void }> = ({ exam, info, places, longestName, onMeasure }) => {
  const root = useRef<HTMLDivElement>(null);
  const [fontsTick, setFontsTick] = useState(0);
  useEffect(() => {
    let alive = true;
    document.fonts?.ready.then(() => alive && setFontsTick((t) => t + 1));
    return () => {
      alive = false;
    };
  }, []);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const h = (sel: string) => el.querySelector(sel)?.getBoundingClientRect().height ?? 0;
    const mm = h('[data-m="probe"]') / 100;
    if (!mm) return;
    const questions = [...el.querySelectorAll('[data-m="q"]')].map((n) => n.getBoundingClientRect().height);
    onMeasure({
      page: (PAGE_H - SAFETY_MM) * mm - h('[data-m="foot"]'),
      firstHeader: h('[data-m="first"]'),
      nextHeader: h('[data-m="next"]'),
      gap: GAP_MM * mm,
      line: LINE_MM * mm,
      questions,
    });
  }, [exam, info, places, longestName, fontsTick, onMeasure]);
  return (
    <div aria-hidden className="print:hidden" style={{ position: 'fixed', top: 0, right: 0, width: 0, height: 0, overflow: 'hidden', visibility: 'hidden' }}>
      <div ref={root} className="bg-white text-right font-sans" style={{ width: `${PAGE_W}mm` }}>
        <div data-m="probe" style={{ height: '100mm' }} />
        <div data-m="first"><FirstHeader exam={exam} info={info} pages={9} name={longestName} code="0000" qr="" /></div>
        <div data-m="next"><NextHeader exam={exam} name={longestName} code="0000" qr="" /></div>
        <div data-m="foot"><Footer exam={exam} code="0000" page={1} pages={1} /></div>
        {exam.questions.map((q, i) => (
          <div data-m="q" key={q.id}>
            <QuestionBlock q={q} place={places[i]} lines={0} style="lines" first />
          </div>
        ))}
      </div>
    </div>
  );
};

/** A full A4 page shown shrunk to fit the screen width. */
const ScaledPage: React.FC<{ width: number; children: React.ReactNode }> = ({ width, children }) => {
  const a4 = (210 / 25.4) * 96; // px
  const scale = width ? Math.min(1, width / a4) : 0;
  return (
    <div className="relative mx-auto bg-white border border-slate-300 shadow-md overflow-hidden" style={{ width: a4 * scale, height: a4 * (297 / 210) * scale }}>
      <div className="absolute top-0 right-0" style={{ width: '210mm', height: '297mm', padding: '12mm', transform: `scale(${scale})`, transformOrigin: 'top right' }}>
        {children}
      </div>
    </div>
  );
};

export const PrintAnswerSheetsPage: React.FC<PrintAnswerSheetsPageProps> = ({ onNavigate }) => {
  const store = useData();
  const [savedExamId, setSavedExamId] = useSelected('exam');
  const examsQ = useLoad((st) => st.listAssessments());
  const exams = useMemo(() => examsQ.data ?? [], [examsQ.data]);
  const examId = exams.some((e) => e.id === savedExamId) ? savedExamId! : exams[0]?.id ?? '';
  const examQ = useLoad((st) => (examId ? st.getAssessment(examId) : Promise.resolve(null)), [examId]);
  const layoutQ = useLoad((st) => (examId ? st.getPrintLayout(examId) : Promise.resolve(normalizePrintLayout(null))), [examId]);
  const studentsQ = useLoad((st) => st.listStudents());
  const exam = examQ.data && examQ.data.id === examId ? examQ.data : null;
  const students = useMemo(
    // A homework for some students only (e.g. remedial) prints just their sheets.
    () => (studentsQ.data ?? []).filter((s) => !!exam && s.groupIds.includes(exam.groupId) && (!exam.studentIds?.length || exam.studentIds.includes(s.id))),
    [studentsQ.data, exam],
  );
  const org = useActiveOrg();
  const groupsQ = useLoad((st) => st.listGroups());
  const [selectedId, setSelectedId] = useState('');

  // The same exam in other sections (added from here or ticked when it was made):
  // their papers can be printed together, each with its own section, link code and QR.
  const siblings = useMemo(
    () => (exam ? exams.filter((e) => e.id !== exam.id && e.title === exam.title && e.type === exam.type && e.subjectId === exam.subjectId) : []),
    [exams, exam],
  );
  const [allSections, setAllSections] = useState(true);
  const units = useMemo(() => {
    if (!exam) return [];
    const first = { exam, students };
    if (!allSections) return [first];
    return [
      first,
      ...siblings.map((row) => ({
        exam: { ...exam, ...row, questions: exam.questions } as AssessmentDetail,
        students: (studentsQ.data ?? []).filter((st) => st.groupIds.includes(row.groupId) && (!row.studentIds?.length || row.studentIds.includes(st.id))),
      })),
    ];
  }, [exam, students, siblings, allSections, studentsQ.data]);
  const printList = useMemo(() => units.flatMap((u) => u.students.map((st) => ({ exam: u.exam, student: st }))), [units]);
  const qrKey = (code: string, studentCode: string) => `${code}:${studentCode}`;

  // Same exam for more sections (same subject), if the teacher forgot them when creating it.
  const otherGroups = useMemo(
    () => (groupsQ.data ?? []).filter((g) => !!exam && g.id !== exam.groupId && !!g.subjectId && g.subjectId === exam.subjectId),
    [groupsQ.data, exam],
  );
  const hasCopy = (groupId: string) => !!exam && exams.some((e) => e.groupId === groupId && e.title === exam.title && e.type === exam.type);
  const [addGroups, setAddGroups] = useState<string[]>([]);
  const [copying, setCopying] = useState(false);
  useEffect(() => setAddGroups([]), [examId]);
  const addToGroups = async () => {
    if (!exam || !layout || !addGroups.length || copying) return;
    setCopying(true);
    try {
      const ids = await copyExamToGroups(store, exam, layout, addGroups);
      notify(`تمت إضافة الامتحان لـ ${ids.length === 1 ? 'شعبة واحدة' : `${ids.length} شعب`}، ولكل شعبة رابطها ونتائجها. اختر الشعبة من القائمة أعلاه لطباعة أوراقها.`, 'success');
      setAddGroups([]);
      examsQ.reload();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'تعذّرت إضافة الامتحان للشعب.', 'warning');
    } finally {
      setCopying(false);
    }
  };
  const selectedStudent = students.find((s) => s.id === selectedId) ?? students[0];
  const [qrs, setQrs] = useState<Record<string, string>>({});

  // Layout being edited; saved a moment after each change.
  const [layout, setLayout] = useState<PrintLayout | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const dirty = useRef(false);
  useEffect(() => {
    dirty.current = false;
    setLayout(layoutQ.data ?? null);
    setSaveState('idle');
  }, [layoutQ.data]);
  useEffect(() => {
    if (!layout || !examId || !dirty.current) return;
    setSaveState('saving');
    const t = setTimeout(() => {
      store
        .savePrintLayout(examId, layout)
        .then(() => setSaveState('saved'))
        .catch((e: unknown) => {
          setSaveState('idle');
          notify(e instanceof Error ? e.message : 'تعذّر حفظ تنسيق الورقة.', 'warning');
        });
    }, 700);
    return () => clearTimeout(t);
  }, [layout, examId, store]);
  const change = (next: PrintLayout) => {
    dirty.current = true;
    setLayout(next);
  };

  // QR holds only the exam link code and the student's 4-digit code (no names).
  useEffect(() => {
    let alive = true;
    Promise.all(
      printList.map(async ({ exam: ex, student: s }) => {
        const key = qrKey(ex.submissionCode, s.studentCode);
        return [key, await QRCode.toDataURL(`daqa:${ex.submissionCode}:${s.studentCode}`, { margin: 0, width: 160 })] as const;
      }),
    ).then((pairs) => alive && setQrs(Object.fromEntries(pairs)));
    return () => {
      alive = false;
    };
  }, [printList]);

  // Page metrics are measured with the longest name, so every student's paper splits the same way.
  const longestName = useMemo(
    () => [...students, ...printList.map((x) => x.student)].reduce((a, s) => (s.name.length > a.length ? s.name : a), 'اسم الطالب'),
    [students, printList],
  );
  const [metrics, setMetrics] = useState<PageMetrics | null>(null);
  const onMeasure = React.useCallback((m: PageMetrics) => {
    setMetrics((old) => (old && JSON.stringify(old) === JSON.stringify(m) ? old : m));
  }, []);

  // How the paper is organised: main questions with numbered items.
  const places = useMemo(() => (exam ? placesOf(exam.questions) : []), [exam]);
  const positions = useMemo(() => (exam ? paperPositions(exam.questions) : []), [exam]);
  const gradeOf = (groupId?: string) => (groupsQ.data ?? []).find((g) => g.id === groupId)?.gradeName ?? '';
  const info = useMemo<PaperInfo>(
    () => ({
      top: layout?.header.top.trim() || org.name,
      duration: layout?.header.duration.trim() ?? '',
      grade: gradeOf(exam?.groupId),
      mainCount: exam ? groupSections(exam.questions).length : 0,
    }),
    [layout?.header.top, layout?.header.duration, org.name, groupsQ.data, exam],
  );

  const lines = useMemo(() => (exam && layout ? exam.questions.map((q) => linesFor(layout, q)) : []), [exam, layout]);
  const pages = useMemo(
    () => (exam && metrics && metrics.questions.length === exam.questions.length ? packPages(metrics, lines) : exam ? [exam.questions.map((_, i) => i)] : []),
    [exam, metrics, lines],
  );
  const minPages = useMemo(() => {
    if (!exam || !metrics || metrics.questions.length !== exam.questions.length) return 1;
    const least = lines.map((n) => (n > 0 ? 1 : 0));
    for (let n = 1; n <= MAX_PAGES; n++) if (fitsIn(metrics, least, n)) return n;
    return MAX_PAGES + 1;
  }, [exam, metrics, lines]);

  const setLines = (index: number, value: number) => {
    if (!exam || !layout) return;
    const q = exam.questions[index];
    const n = Math.max(0, Math.min(MAX_LINES, value));
    change({ ...layout, pages: null, lines: { ...layout.lines, [String(q.questionNumber)]: n } });
  };

  const fit = (target: number) => {
    if (!exam || !layout || !metrics) return;
    const out = fitToPages(metrics, lines, target);
    if (!out) return notify(`الأسئلة لا تتسع في ${pagesWord(target)}. أقل عدد ممكن: ${pagesWord(minPages)}.`, 'warning');
    const next: Record<string, number> = {};
    exam.questions.forEach((q, i) => (next[String(q.questionNumber)] = out[i]));
    change({ ...layout, pages: target, lines: next });
  };

  const reset = () => layout && change({ ...layout, pages: null, lines: {} });

  // Preview width follows the screen.
  const previewRef = useRef<HTMLDivElement>(null);
  const [previewWidth, setPreviewWidth] = useState(0);
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPreviewWidth(el.clientWidth));
    ro.observe(el);
    setPreviewWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // iPhone/iPad: the browser's print often does nothing (above all when Daqa is
  // added to the home screen), so we make a real PDF file and open the share sheet.
  const appleMobile = useMemo(isAppleMobile, []);
  const portalRef = useRef<HTMLDivElement>(null);
  const [pdfProgress, setPdfProgress] = useState<{ done: number; total: number } | null>(null);
  const [pdfReady, setPdfReady] = useState<{ blob: Blob; name: string; pages: number } | null>(null);
  useEffect(() => setPdfReady(null), [examId, layout, printList]);

  const makePdf = async () => {
    if (!printList.length) return notify('لا يوجد طلاب في مجموعة هذا الامتحان', 'warning');
    const root = portalRef.current;
    if (!exam || !root || pdfProgress) return;
    if (printList.some((x) => !qrs[qrKey(x.exam.submissionCode, x.student.studentCode)])) return notify('لحظة، رموز QR ما زالت تُجهَّز. حاول بعد ثانية.', 'info');
    setPdfReady(null);
    root.classList.add('pdf-render');
    try {
      const els = Array.from(root.querySelectorAll<HTMLElement>('.print-page'));
      setPdfProgress({ done: 0, total: els.length });
      const blob = await pagesToPdf(els, { marginMm: 12, onProgress: (done, total) => setPdfProgress({ done, total }) });
      // Latin file name: some browsers drop an Arabic one and save it as «download».
      const name = `daqa-answer-sheets-${exam.submissionCode || 'exam'}.pdf`;
      if (appleMobile) {
        setPdfReady({ blob, name, pages: els.length });
      } else {
        await sharePdf(blob, name, false);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : 'تعذّر تجهيز ملف PDF.', 'warning');
    } finally {
      root.classList.remove('pdf-render');
      setPdfProgress(null);
    }
  };

  const sendPdf = async () => {
    if (!pdfReady) return;
    const r = await sharePdf(pdfReady.blob, pdfReady.name, true);
    if (r === 'downloaded') notify('تم تنزيل الملف. افتحه من «التنزيلات» ثم اختر طباعة.', 'success');
  };

  const printAll = () => {
    if (!printList.length) return notify('لا يوجد طلاب في مجموعة هذا الامتحان', 'warning');
    if (appleMobile) return void makePdf();
    window.print();
  };

  const tooTall = exam && metrics && metrics.questions.length === exam.questions.length
    ? pages.some((idx, p) => {
        const room = metrics.page - (p === 0 ? metrics.firstHeader : metrics.nextHeader);
        return idx.length === 1 && metrics.questions[idx[0]] + lines[idx[0]] * metrics.line > room;
      })
    : false;

  return (
    <div className="space-y-6 text-right max-w-4xl mx-auto pb-12">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <button
            onClick={() => onNavigate('B5')}
            className="text-xs text-slate-500 hover:text-[#1E3A5F] flex items-center gap-1 cursor-pointer font-medium mb-1"
          >
            <ArrowRight className="w-4 h-4" />
            <span>العودة لإعدادات الامتحان</span>
          </button>
          <h1 className="text-xl font-extrabold text-[#1E3A5F]">طباعة أوراق الإجابة مع رموز QR الذكية</h1>
          <p className="text-xs text-slate-500">
            حدّد مساحة الإجابة لكل سؤال وعدد صفحات الورقة، ثم اطبع ورقة A4 لكل طالب.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={printAll}
            disabled={!!pdfProgress}
            className="bg-[#1E3A5F] hover:bg-[#152a45] text-white px-4 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-2 shadow-2xs disabled:opacity-60"
          >
            {pdfProgress ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
            <span>
              {pdfProgress
                ? `يُجهَّز الملف… ${pdfProgress.done} / ${pdfProgress.total}`
                : `طباعة / حفظ PDF لكل الطلاب (${printList.length} ورقة${units.length > 1 ? ` · ${units.length} شعب` : ''})`}
            </span>
          </button>
          {!appleMobile && (
            <button
              onClick={() => void makePdf()}
              disabled={!!pdfProgress}
              className="bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 px-4 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer flex items-center gap-2 disabled:opacity-60"
            >
              <FileDown className="w-4 h-4" />
              <span>تنزيل ملف PDF</span>
            </button>
          )}
          <button
            onClick={() => onNavigate('B7')}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer"
          >
            الانتقال لرفع وتصوير الأوراق ←
          </button>
        </div>
      </div>

      {pdfReady && (
        <div className="p-4 bg-emerald-50 border border-emerald-300 rounded-xl text-xs text-emerald-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span className="font-bold">
            ملف PDF جاهز ({pagesWord(pdfReady.pages)}). اضغط الزر، ثم اختر «طباعة» أو «حفظ في الملفات» أو أرسله على واتساب.
          </span>
          <button
            onClick={() => void sendPdf()}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl font-bold cursor-pointer flex items-center justify-center gap-2 shrink-0"
          >
            <Share2 className="w-4 h-4" />
            <span>طباعة / مشاركة الملف</span>
          </button>
        </div>
      )}

      <div className="p-4 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-950 flex items-center gap-3">
        <QrCode className="w-6 h-6 text-[#1E3A5F] shrink-0" />
        <span>
          رمز الطالب (4 أرقام) ورمز QR مطبوعان على كل صفحة، فيتعرّف التصحيح على صاحب الورقة حتى لو انفصلت الصفحات.{!appleMobile && ' لحفظ ملف PDF اضغط «تنزيل ملف PDF».'}
        </span>
      </div>

      {/* Exam & student selectors */}
      <div className="flex flex-col sm:flex-row gap-2 text-xs">
        <select
          value={examId}
          onChange={(e) => setSavedExamId(e.target.value)}
          className="min-w-0 flex-1 p-2 bg-white border border-slate-300 rounded-lg font-bold"
        >
          {exams.length === 0 && <option value="">لا توجد امتحانات بعد</option>}
          {exams.map((ex) => (
            <option key={ex.id} value={ex.id}>{ex.title} ({ex.group})</option>
          ))}
        </select>
        <select
          value={selectedStudent?.id ?? ''}
          onChange={(e) => setSelectedId(e.target.value)}
          className="min-w-0 flex-1 p-2 bg-white border border-slate-300 rounded-lg"
        >
          {students.map((st) => (
            <option key={st.id} value={st.id}>معاينة: {st.name} ({st.studentCode})</option>
          ))}
        </select>
      </div>

      {exam && siblings.length > 0 && (
        <label className="flex items-start gap-2 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-950 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={allSections} onChange={(e) => setAllSections(e.target.checked)} />
          <span>
            <strong className="block">اطبع أوراق كل الشعب معاً ({siblings.length + 1} شعب)</strong>
            {[exam.group, ...siblings.map((x) => x.group)].join('، ')}. كل ورقة عليها اسم شعبتها ورمزها، وتُرتَّب شعبة بعد شعبة.
          </span>
        </label>
      )}

      {exam && otherGroups.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2 text-xs">
          <span className="block font-bold text-slate-800">نفس الامتحان لشعب أخرى في نفس المادة:</span>
          <div className="flex flex-wrap gap-2">
            {otherGroups.map((g) => {
              const done = hasCopy(g.id);
              const on = addGroups.includes(g.id);
              return (
                <label
                  key={g.id}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-bold ${
                    done ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : on ? 'bg-[#1E3A5F] text-white border-[#1E3A5F] cursor-pointer' : 'bg-white text-slate-700 border-slate-300 cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    disabled={done}
                    checked={on}
                    onChange={() => setAddGroups((prev) => (on ? prev.filter((x) => x !== g.id) : [...prev, g.id]))}
                  />
                  <span>{done ? '✓ ' : on ? '✓ ' : ''}{g.name}{done ? ' (مضاف)' : ''}</span>
                </label>
              );
            })}
          </div>
          {addGroups.length > 0 && (
            <button
              onClick={() => void addToGroups()}
              disabled={copying}
              className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl font-bold cursor-pointer flex items-center gap-2 disabled:opacity-60"
            >
              {copying && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>أضف الامتحان لـ {addGroups.length === 1 ? 'شعبة واحدة' : `${addGroups.length} شعب`}</span>
            </button>
          )}
          <p className="text-[11px] text-slate-500">كل شعبة تأخذ نسخة من الامتحان بنفس الأسئلة وشكل الورقة، مع رابطها ونتائجها.</p>
        </div>
      )}

      {exam && !exam.questions.length && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">هذا الامتحان بلا أسئلة بعد، لذلك الورقة بلا مساحات إجابة.</p>
      )}
      {!students.length && exam && <p className="text-xs text-slate-500 text-center">لا يوجد طلاب في مجموعة هذا الامتحان بعد.</p>}

      {/* Layout controls */}
      {exam && layout && exam.questions.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-extrabold text-sm text-[#1E3A5F]">تنسيق الورقة</h2>
            <span className="text-slate-500 flex items-center gap-1">
              {saveState === 'saving' && <><Loader2 className="w-3.5 h-3.5 animate-spin" /> يُحفظ…</>}
              {saveState === 'saved' && 'تم الحفظ مع الامتحان'}
            </span>
          </div>

          <div className="space-y-2">
            <p className="font-bold text-slate-800">
              عدد الصفحات لكل طالب: <span className="text-[#1E3A5F]">الآن {pagesWord(pages.length)}</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {Array.from({ length: Math.min(MAX_PAGES, 6) }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  onClick={() => fit(n)}
                  disabled={!metrics || n < minPages}
                  className={`min-w-10 px-3 py-2 rounded-lg border font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    layout.pages === n ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]' : 'bg-white border-slate-300 text-slate-700 hover:border-[#1E3A5F]'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
            <p className="text-slate-500">
              اختر عدد الصفحات، فتتوزّع مساحات الإجابة تلقائياً لتملأها، مع الحفاظ على أن الأسئلة الطويلة تأخذ مساحة أكبر. بعدها تقدر تعدّل أي سؤال بنفسك.
            </p>
          </div>

          <div className="grid sm:grid-cols-[1fr_12rem] gap-3">
            <label className="space-y-1 block min-w-0">
              <span className="font-bold text-slate-800 block">ترويسة الورقة (أعلى اليمين)</span>
              <textarea
                value={layout.header.top}
                maxLength={HEADER_TOP_MAX}
                rows={3}
                placeholder={org.name}
                onChange={(e) => change({ ...layout, header: { ...layout.header, top: e.target.value } })}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg text-xs leading-relaxed"
              />
              <span className="text-slate-500 block">مثلاً اسم المدرسة أو المركز، والمديرية، والعام الدراسي. كل سطر في سطر.</span>
            </label>
            <label className="space-y-1 block min-w-0">
              <span className="font-bold text-slate-800 block">زمن الامتحان</span>
              <input
                value={layout.header.duration}
                maxLength={HEADER_DURATION_MAX}
                placeholder="مثلاً: ساعة واحدة"
                onChange={(e) => change({ ...layout, header: { ...layout.header, duration: e.target.value } })}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-800">شكل مساحة الإجابة:</span>
            {(['lines', 'box'] as const).map((s) => (
              <button
                key={s}
                onClick={() => change({ ...layout, style: s })}
                className={`px-3 py-1.5 rounded-lg border font-bold cursor-pointer ${
                  layout.style === s ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]' : 'bg-white border-slate-300 text-slate-700'
                }`}
              >
                {s === 'lines' ? 'أسطر' : 'مربع فارغ'}
              </button>
            ))}
          </div>

          <div className="space-y-1.5">
            <p className="font-bold text-slate-800">مساحة الإجابة لكل سؤال (بالأسطر، السطر 8 ملم):</p>
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {exam.questions.map((q, i) => (
                <li key={q.id} className="flex items-center justify-between gap-2 p-2">
                  <div className="min-w-0">
                    <span className="font-bold text-slate-800">{positions[i]}</span>
                    <span className="text-slate-500"> · {TYPE_NAMES[q.type] ?? ''}</span>
                    {q.text && <span className="block text-[11px] text-slate-500 truncate">{q.text}</span>}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => setLines(i, lines[i] - 1)}
                      disabled={lines[i] <= 0}
                      aria-label="أقل"
                      className="w-8 h-8 rounded-lg border border-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-40"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <span className="w-16 text-center font-bold tabular-nums">{lines[i] === 0 ? 'بلا فراغ' : `${lines[i]} ${lines[i] <= 2 ? (lines[i] === 1 ? 'سطر' : 'سطران') : lines[i] <= 10 ? 'أسطر' : 'سطراً'}`}</span>
                    <button
                      onClick={() => setLines(i, lines[i] + 1)}
                      disabled={lines[i] >= MAX_LINES}
                      aria-label="أكثر"
                      className="w-8 h-8 rounded-lg border border-slate-300 flex items-center justify-center cursor-pointer disabled:opacity-40"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">
                «بلا فراغ» مناسب لأسئلة الاختيار التي يضع فيها الطالب دائرة على الإجابة داخل نص السؤال.
              </span>
              <button onClick={reset} className="flex items-center gap-1 text-slate-600 hover:text-[#1E3A5F] font-bold cursor-pointer">
                <RotateCcw className="w-3.5 h-3.5" /> المساحات الافتراضية
              </button>
            </div>
            {tooTall && (
              <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
                أحد الأسئلة أطول من صفحة كاملة، فسيتجاوز حدود الصفحة عند الطباعة. قلّل أسطر إجابته.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Preview: every page of the chosen student */}
      <div ref={previewRef} className="space-y-3">
        {exam && layout && selectedStudent &&
          pages.map((idx, p) => (
            <div key={p} className="space-y-1">
              <p className="text-[11px] text-slate-500 text-center">صفحة {p + 1} من {pages.length}</p>
              <ScaledPage width={previewWidth}>
                <SheetPage
                  exam={exam}
                  info={info}
                  places={places}
                  student={selectedStudent}
                  qr={qrs[qrKey(exam.submissionCode, selectedStudent.studentCode)] ?? ''}
                  layout={layout}
                  lines={lines}
                  questions={idx}
                  page={p + 1}
                  pages={pages.length}
                />
              </ScaledPage>
            </div>
          ))}
      </div>

      {exam && <Measurer exam={exam} info={info} places={places} longestName={longestName} onMeasure={onMeasure} />}

      {/* Every student's pages, shown only when printing. Rendered at the end of
          <body> so each page starts on a fresh sheet of paper. */}
      {exam &&
        layout &&
        createPortal(
          <div ref={portalRef} className="print-area print-only print-portal">
            {printList.flatMap(({ exam: ex, student: st }) =>
              pages.map((idx, p) => (
                <SheetPage
                  key={`${ex.id}-${st.id}-${p}`}
                  exam={ex}
                  info={ex.groupId === exam.groupId ? info : { ...info, grade: gradeOf(ex.groupId) || info.grade }}
                  places={places}
                  student={st}
                  qr={qrs[qrKey(ex.submissionCode, st.studentCode)] ?? ''}
                  layout={layout}
                  lines={lines}
                  questions={idx}
                  page={p + 1}
                  pages={pages.length}
                  className="print-page"
                />
              )),
            )}
          </div>,
          document.body,
        )}
    </div>
  );
};
