import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText,
  Upload,
  Trash2,
  Pencil,
  Sparkles,
  BookOpen,
  Loader2,
  Lock,
  Plus,
  X,
  ScanLine,
  Type,
  Library,
  ChevronDown,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Cloud,
} from 'lucide-react';
import type { ScreenId } from '../../types';
import { getSelected, setSelected } from '../../data/selection';
import { useData, useLoad, errorMessage } from '../../data/DataContext';
import { SOURCE_MAX_CHARS, type SourceInput, type SourceKind, type SourceRead, type TeacherSource } from '../../data/ai';
import type { PaperPage } from '../../data/types';
import { notify } from '../../lib/notify';
import { prepareImageForGrading } from '../../lib/imageResize';
import { openPdf, pdfErrorText, type OpenPdf } from '../../lib/pdfPages';
import { fileToText, sourceFileKind, splitParts, SOURCE_FILE_ACCEPT, SourceReadError } from '../../lib/sourceText';
import { partTitle } from '../../../supabase/functions/_shared/sourceParts.ts';

interface TeacherFilesSectionProps {
  onNavigate: (screen: ScreenId) => void;
  /** Opened from the school area: the school's curriculum books only (teachers' own sources stay private). */
  schoolView?: boolean;
}

const KINDS: { id: SourceKind; label: string; color: string }[] = [
  { id: 'summary', label: 'ملخص', color: 'bg-blue-50 text-blue-700 border-blue-200' },
  { id: 'worksheet', label: 'ورقة عمل', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  { id: 'exam', label: 'امتحان سابق', color: 'bg-purple-50 text-purple-700 border-purple-200' },
  { id: 'notes', label: 'ملاحظات', color: 'bg-amber-50 text-amber-700 border-amber-200' },
  { id: 'other', label: 'مرجع آخر', color: 'bg-slate-50 text-slate-700 border-slate-200' },
];
const kindOf = (k: SourceKind) => KINDS.find((x) => x.id === k) ?? KINDS[4];

/** Most pages read by AI for one source (photos or a scanned PDF). */
const AI_MAX_PAGES = 300;
const AI_BATCH = 6;

type LessonOption = { id: string; title: string; outcomes: string[]; terms: string[] };
type SubjectOption = { id: string; label: string; curriculum: string; units: { id: string; title: string; lessons: LessonOption[] }[] };

/** Subjects of the teacher's groups, with their units and lessons. */
function useTeacherSubjects() {
  const groupsQ = useLoad((st) => st.listGroups());
  const curriculaQ = useLoad((st) => st.listCurricula());
  const subjects = useMemo(() => {
    const ids = new Set((groupsQ.data ?? []).map((g) => g.subjectId).filter(Boolean));
    const out: SubjectOption[] = [];
    for (const c of curriculaQ.data ?? [])
      for (const g of c.grades)
        for (const s of g.subjects)
          if (ids.has(s.id))
            out.push({
              id: s.id,
              label: `${s.name} • ${g.name}`,
              curriculum: c.name,
              units: s.units.map((u) => ({
                id: u.id,
                title: u.title,
                lessons: u.lessons.map((l) => ({
                  id: l.id,
                  title: l.title,
                  outcomes: l.learningOutcomes ?? l.outcomes ?? [],
                  terms: [...(l.keyTerms ?? []), ...(l.symbols ?? [])],
                })),
              })),
            });
    return out;
  }, [groupsQ.data, curriculaQ.data]);
  return { subjects, loading: groupsQ.loading || curriculaQ.loading };
}

const emptyForm = (subjectId: string): SourceInput => ({
  subjectId,
  lessonIds: [],
  title: '',
  kind: 'summary',
  origin: 'typed',
  fileName: null,
  content: '',
  useInGeneration: true,
});

type Tab = 'books' | 'mine';
const TAB_KEY = 'daqa.sources.tab';

export const TeacherFilesSection: React.FC<TeacherFilesSectionProps> = ({ onNavigate, schoolView = false }) => {
  const store = useData();
  const { subjects, loading: subjectsLoading } = useTeacherSubjects();
  const sourcesQ = useLoad((st) => (schoolView ? Promise.resolve([] as TeacherSource[]) : st.listSources(null)), [schoolView]);
  const sources = sourcesQ.data ?? [];
  const subjectKey = subjects.map((s) => s.id).join(',');
  const textQ = useLoad((st) => st.lessonsWithText(subjectKey ? subjectKey.split(',') : []), [subjectKey]);
  const withText = useMemo(() => new Set(textQ.data ?? []), [textQ.data]);
  // The «إضافة مصادر» button on the home page opens the add form straight away.
  const [wantAdd] = useState(() => !schoolView && getSelected('addSource') === '1');
  const [tab, setTabState] = useState<Tab>(() => {
    if (schoolView) return 'books';
    if (wantAdd) return 'mine';
    try {
      return sessionStorage.getItem(TAB_KEY) === 'mine' ? 'mine' : 'books';
    } catch {
      return 'books';
    }
  });
  const setTab = (t: Tab) => {
    setTabState(t);
    try {
      sessionStorage.setItem(TAB_KEY, t);
    } catch {
      // Private mode: the tab just isn't remembered.
    }
  };
  const [filterSubject, setFilterSubject] = useState('all');
  const [editing, setEditing] = useState<{ id?: string; form: SourceInput } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [viewLesson, setViewLesson] = useState<{ subject: SubjectOption; lesson: LessonOption } | null>(null);

  const subjectLabel = (id: string) => subjects.find((s) => s.id === id)?.label ?? 'مادة';
  const lessonTitles = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of subjects) for (const u of s.units) for (const l of u.lessons) m.set(l.id, l.title);
    return m;
  }, [subjects]);

  const visible = sources.filter((s) => filterSubject === 'all' || s.subjectId === filterSubject);
  const visibleSubjects = subjects.filter((s) => filterSubject === 'all' || s.id === filterSubject);
  const loading = subjectsLoading || (tab === 'mine' && sourcesQ.loading);

  const openNew = (subjectId?: string) => {
    if (!subjects.length) return notify('أنشئ مجموعة وحدد مادتها أولاً، ثم أضف مصادرك لهذه المادة.');
    setEditing({ form: emptyForm(subjectId ?? (filterSubject !== 'all' ? filterSubject : subjects[0].id)) });
  };

  useEffect(() => {
    if (!wantAdd || subjectsLoading) return;
    setSelected('addSource', null);
    if (subjects.length) setEditing({ form: emptyForm(subjects[0].id) });
    // Only once, when the subjects are known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantAdd, subjectsLoading]);

  // Scanned books being read on the server: shown with their progress, checked every few seconds.
  const [reads, setReads] = useState<SourceRead[]>([]);
  const seenDone = useRef<Set<string> | null>(null);
  const woke = useRef(new Map<string, number>());
  const loadReads = useRef<() => Promise<void>>(async () => undefined);
  loadReads.current = async () => {
    if (schoolView) return;
    let list: SourceRead[];
    try {
      list = await store.listSourceReads();
    } catch {
      return;
    }
    const first = !seenDone.current;
    seenDone.current ??= new Set();
    const finished = list.filter((j) => j.status === 'done' && !seenDone.current!.has(j.id));
    finished.forEach((j) => seenDone.current!.add(j.id));
    if (finished.length && !first) {
      try {
        sourcesQ.setData(await store.listSources(null));
      } catch {
        // the list refreshes on the next visit
      }
      for (const j of finished) notify(`انتهت قراءة «${j.title}» وحُفظ ضمن مصادرك.`, 'success');
    }
    // Nobody reading it right now (the server's run ended): wake it, at most once a minute.
    for (const j of list.filter((x) => x.idle)) {
      if (Date.now() - (woke.current.get(j.id) ?? 0) < 60_000) continue;
      woke.current.set(j.id, Date.now());
      void store.resumeSourceRead(j.id).catch(() => undefined);
    }
    setReads(list.filter((j) => j.status !== 'done'));
  };
  const reading = reads.some((j) => j.status === 'queued' || j.status === 'reading');
  useEffect(() => {
    void loadReads.current();
  }, []);
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(() => void loadReads.current(), 5000);
    return () => clearInterval(t);
  }, [reading]);

  const retryRead = async (j: SourceRead) => {
    try {
      await store.resumeSourceRead(j.id);
      notify('رجعنا نقرأ الكتاب من حيث توقف.', 'success');
      await loadReads.current();
    } catch (e) {
      notify(errorMessage(e, 'تعذّرت إعادة المحاولة.'));
    }
  };
  const cancelRead = async (j: SourceRead) => {
    try {
      await store.cancelSourceRead(j.id);
      setReads((prev) => prev.filter((x) => x.id !== j.id));
    } catch (e) {
      notify(errorMessage(e, 'تعذّر الإلغاء.'));
    }
  };

  const onSaved = (saved: TeacherSource[], wasNew: boolean, done: boolean, started = 0) => {
    const ids = new Set(saved.map((s) => s.id));
    sourcesQ.setData((prev) => (wasNew ? [...saved, ...(prev ?? [])] : (prev ?? []).map((s) => saved.find((x) => x.id === s.id) ?? s)));
    setTab('mine');
    if (started) void loadReads.current();
    if (!done) return;
    setEditing(null);
    if (started) {
      notify(
        `${ids.size ? `حُفظ ${ids.size} مصدر، و` : ''}بدأ الخادم بقراءة ${started === 1 ? 'الكتاب المصوّر' : `${started} كتب مصوّرة`}. تقدر تطلع من المنصة، ونخبرك لما يخلص.`,
        'success',
      );
      return;
    }
    notify(
      !wasNew
        ? 'حُفظت التعديلات.'
        : ids.size > 1
          ? `حُفظت ${ids.size} مصادر. سيعتمد عليها الذكاء الاصطناعي عند توليد أسئلة هذه المادة.`
          : 'حُفظ المصدر. سيعتمد عليه الذكاء الاصطناعي عند توليد أسئلة هذه المادة.',
      'success',
    );
  };

  const toggleUse = async (s: TeacherSource) => {
    try {
      const { id, createdAt: _c, ...rest } = s;
      const saved = await store.saveSource({ ...rest, useInGeneration: !s.useInGeneration }, id);
      sourcesQ.setData((prev) => (prev ?? []).map((x) => (x.id === id ? saved : x)));
    } catch (e) {
      notify(errorMessage(e));
    }
  };

  const remove = async (id: string) => {
    if (confirmDelete !== id) {
      setConfirmDelete(id);
      return;
    }
    try {
      await store.deleteSource(id);
      sourcesQ.setData((prev) => (prev ?? []).filter((x) => x.id !== id));
      notify('حُذف المصدر.', 'success');
    } catch (e) {
      notify(errorMessage(e));
    } finally {
      setConfirmDelete(null);
    }
  };

  const lessonCount = (s: SubjectOption) => s.units.reduce((n, u) => n + u.lessons.length, 0);
  const textCount = (s: SubjectOption) => s.units.reduce((n, u) => n + u.lessons.filter((l) => withText.has(l.id)).length, 0);
  const totalLessons = subjects.reduce((n, s) => n + lessonCount(s), 0);

  return (
    <div className="space-y-5 text-right">
      <div className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 flex items-center gap-2">
            <Library className="w-6 h-6 text-indigo-600 shrink-0" />
            <span>إدارة المصادر</span>
          </h1>
          <p className="text-xs text-slate-600 mt-2 max-w-2xl leading-relaxed">
            {schoolView
              ? 'كتب المنهاج التي يعتمد عليها الذكاء الاصطناعي في توليد الأسئلة والتصحيح لصفوف مدرستك.'
              : 'هنا كل ما يعتمد عليه الذكاء الاصطناعي عند توليد الأسئلة والتصحيح: كتب المنهاج الرسمية، ومصادرك الخاصة من ملخصات وأوراق عمل وامتحانات سابقة.'}
          </p>
          <p className="text-[11px] text-slate-500 mt-2 flex items-start gap-1.5">
            <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              {schoolView
                ? 'المصادر التي يضيفها كل معلم خاصة به وحده، فلا تظهر هنا.'
                : 'مصادرك خاصة بك وحدك، لا يراها زملاؤك ولا إدارة المدرسة. نحفظ النص فقط، لا الملف نفسه.'}
            </span>
          </p>
        </div>
        {!schoolView && (
          <div className="flex flex-col sm:flex-row gap-2 self-stretch md:self-auto">
            <button
              onClick={() => openNew()}
              disabled={subjectsLoading}
              className="disabled:opacity-50 bg-[#1E3A5F] hover:bg-[#152a45] text-white px-4 py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة مصدر</span>
            </button>
            {sources.length > 0 && (
              <button
                onClick={() => onNavigate('C1')}
                className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-4 py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                <span>توليد امتحان بالاعتماد عليها</span>
              </button>
            )}
          </div>
        )}
      </div>

      {!schoolView && (
        <div className="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded-xl">
          {[
            { id: 'books' as Tab, label: 'كتب المنهاج', count: subjects.length, icon: BookOpen },
            { id: 'mine' as Tab, label: 'مصادري', count: sources.length, icon: FileText },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`py-2.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                tab === t.id ? 'bg-white text-[#1E3A5F] shadow-xs' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <t.icon className="w-4 h-4 shrink-0" />
              <span>{t.label}</span>
              <span className={`text-[10px] px-1.5 rounded-full tabular-nums ${tab === t.id ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-200 text-slate-600'}`}>
                {subjectsLoading || (t.id === 'mine' && sourcesQ.loading) ? '…' : t.count}
              </span>
            </button>
          ))}
        </div>
      )}

      {subjects.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
          {[
            { id: 'all', label: tab === 'mine' ? `كل المواد (${sources.length})` : 'كل المواد' },
            ...subjects.map((s) => ({ id: s.id, label: tab === 'mine' ? `${s.label} (${sources.filter((x) => x.subjectId === s.id).length})` : s.label })),
          ].map((opt) => (
            <button
              key={opt.id}
              onClick={() => setFilterSubject(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                filterSubject === opt.id ? 'bg-[#1E3A5F] text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      {tab === 'mine' && reads.length > 0 && (
        <div className="space-y-2">
          {reads.map((j) => {
            const pct = Math.round((j.pagesDone / Math.max(1, j.totalPages)) * 100);
            const active = j.status === 'queued' || j.status === 'reading';
            return (
              <div key={j.id} className={`rounded-2xl border p-3 text-xs space-y-2 ${j.status === 'failed' || j.status === 'uploading' ? 'border-red-200 bg-red-50/60' : 'border-indigo-200 bg-indigo-50/60'}`}>
                <div className="flex items-start gap-2">
                  {active ? <Loader2 className="w-4 h-4 text-indigo-600 animate-spin shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />}
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-slate-800 break-words">{j.title}</div>
                    <div className="text-slate-600 mt-0.5 leading-relaxed">
                      {active
                        ? `يقرؤه الخادم: ${j.pagesDone.toLocaleString('ar')} من ${j.totalPages.toLocaleString('ar')} صفحة. تقدر تطلع من المنصة، ونخبرك لما يخلص.`
                        : j.status === 'uploading'
                          ? 'انقطع رفع الملف قبل أن يكتمل. احذفه وأضف الكتاب من جديد.'
                          : j.error || 'توقفت القراءة.'}
                    </div>
                  </div>
                </div>
                {active && (
                  <div className="h-1.5 rounded-full bg-white overflow-hidden">
                    <div className="h-full bg-indigo-600 transition-all" style={{ width: `${Math.max(3, pct)}%` }} />
                  </div>
                )}
                <div className="flex flex-wrap gap-2 justify-end">
                  {j.status === 'failed' && (
                    <button onClick={() => void retryRead(j)} className="bg-white border border-red-200 text-red-700 px-2.5 py-1 rounded-lg font-bold flex items-center gap-1 cursor-pointer">
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>إعادة المحاولة</span>
                    </button>
                  )}
                  <button onClick={() => void cancelRead(j)} className="bg-white border border-slate-200 text-slate-600 px-2.5 py-1 rounded-lg font-bold cursor-pointer">
                    {active ? 'إلغاء القراءة' : 'حذف'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 text-xs text-slate-500 py-10">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>جاري التحميل...</span>
        </div>
      ) : !subjects.length ? (
        <div className="bg-slate-50 border border-dashed border-slate-300 rounded-2xl p-6 text-center text-xs text-slate-600 leading-relaxed">
          {schoolView
            ? 'لا توجد صفوف بمادة محددة بعد. أنشئ الصفوف وأسند لها المواد، فتظهر كتبها هنا.'
            : 'لا توجد لديك مجموعة بمادة محددة بعد. عندما تكون لك مجموعة ومادتها، تظهر هنا كتب المنهاج وتستطيع إضافة مصادرك لها.'}
        </div>
      ) : tab === 'books' ? (
        <div className="space-y-3">
          <div className="bg-indigo-50/60 border border-indigo-100 rounded-xl p-3 text-[11px] text-indigo-900 leading-relaxed">
            هذه كتب المنهاج الرسمي للمواد التي {schoolView ? 'تُدرَّس في مدرستك' : 'تدرّسها'}، أضافها فريق دقة. عند توليد الأسئلة يقرأ الذكاء الاصطناعي نص الدروس
            التي تختارها فقط، وعند التصحيح يقرأ نص دروس السؤال. الدرس الذي ليس له نص يعتمد فيه على عنوانه وأهدافه.
            {textQ.loading ? '' : ` (${withText.size.toLocaleString('ar')} من ${totalLessons.toLocaleString('ar')} درس نصها متوفر)`}
          </div>
          {textQ.error && <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-800">{textQ.error}</div>}
          {visibleSubjects.map((s) => (
            <BookCard
              key={s.id}
              subject={s}
              withText={withText}
              textLoading={textQ.loading}
              lessons={lessonCount(s)}
              withTextCount={textCount(s)}
              mySources={schoolView ? null : sources.filter((x) => x.subjectId === s.id).length}
              onOpenLesson={(lesson) => setViewLesson({ subject: s, lesson })}
              onAddSource={() => openNew(s.id)}
              onShowMine={() => {
                setFilterSubject(s.id);
                setTab('mine');
              }}
            />
          ))}
          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            وجدت خطأ أو نقصاً في كتاب؟{' '}
            <button onClick={() => onNavigate('SUPPORT')} className="text-[#1E3A5F] font-bold hover:underline cursor-pointer">
              أخبر الدعم الفني
            </button>
          </p>
        </div>
      ) : sourcesQ.error ? (
        <div className="bg-red-50 border border-red-200 rounded-2xl p-4 text-xs text-red-800">{sourcesQ.error}</div>
      ) : !visible.length ? (
        <div className="bg-slate-50 border border-dashed border-slate-300 rounded-2xl p-6 text-center text-xs text-slate-600 leading-relaxed space-y-3">
          <p>لا توجد مصادر بعد. ارفع ملف PDF أو Word أو PowerPoint، أو صوّر أوراقك، أو الصق نصاً.</p>
          <button onClick={() => openNew()} className="bg-[#1E3A5F] text-white px-4 py-2 rounded-xl text-xs font-bold cursor-pointer">
            أضف أول مصدر
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {visible.map((s) => {
            const k = kindOf(s.kind);
            const lessons = s.lessonIds.map((id) => lessonTitles.get(id)).filter(Boolean) as string[];
            return (
              <div key={s.id} className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-5 shadow-2xs flex flex-col justify-between min-w-0">
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${k.color}`}>{k.label}</span>
                    <span className="text-[11px] text-slate-400">
                      {s.origin === 'ai_read' ? 'قرأه الذكاء • ' : ''}
                      {s.content.length.toLocaleString('ar')} حرف
                    </span>
                  </div>
                  <h3 className="font-bold text-slate-900 text-sm mb-2 leading-snug break-words">{s.title}</h3>
                  <div className="space-y-1 text-xs text-slate-500">
                    <div className="flex items-start gap-1.5 text-[#1E3A5F] font-semibold">
                      <BookOpen className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span className="break-words">
                        {subjectLabel(s.subjectId)}
                        {lessons.length ? ` — ${lessons.slice(0, 2).join('، ')}${lessons.length > 2 ? ` و${lessons.length - 2} غيرها` : ''}` : ' — المادة كلها'}
                      </span>
                    </div>
                    {s.fileName && <div className="text-[11px] text-slate-400 truncate">من الملف: {s.fileName}</div>}
                    <p className="text-[11px] text-slate-500 line-clamp-2 leading-relaxed">{s.content.slice(0, 200)}</p>
                  </div>
                </div>
                <div className="pt-3 mt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={s.useInGeneration} onChange={() => toggleUse(s)} className="accent-[#1E3A5F]" />
                    <span>يعتمد عليه الذكاء</span>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        const { id, createdAt: _c, ...form } = s;
                        setEditing({ id, form });
                      }}
                      className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                      title="عرض وتعديل"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => remove(s.id)}
                      onBlur={() => setConfirmDelete((c) => (c === s.id ? null : c))}
                      className={`p-1.5 rounded-lg transition-colors cursor-pointer text-xs font-bold flex items-center gap-1 ${
                        confirmDelete === s.id ? 'bg-red-600 text-white px-2' : 'text-red-500 hover:text-red-700 hover:bg-red-50'
                      }`}
                      title="حذف"
                    >
                      <Trash2 className="w-4 h-4" />
                      {confirmDelete === s.id && <span>تأكيد الحذف</span>}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <SourceEditor
          id={editing.id}
          initial={editing.form}
          subjects={subjects}
          onClose={() => setEditing(null)}
          onSaved={(saved, done, started) => onSaved(saved, !editing.id, done, started)}
        />
      )}
      {viewLesson && (
        <LessonViewer
          subject={viewLesson.subject}
          lesson={viewLesson.lesson}
          hasText={withText.has(viewLesson.lesson.id)}
          onClose={() => setViewLesson(null)}
        />
      )}
    </div>
  );
};

// ------------------------------------------------------------- curriculum books

const BookCard: React.FC<{
  subject: SubjectOption;
  withText: Set<string>;
  textLoading: boolean;
  lessons: number;
  withTextCount: number;
  /** null in the school area (teachers' sources are private). */
  mySources: number | null;
  onOpenLesson: (l: LessonOption) => void;
  onAddSource: () => void;
  onShowMine: () => void;
}> = ({ subject, withText, textLoading, lessons, withTextCount, mySources, onOpenLesson, onAddSource, onShowMine }) => {
  const [open, setOpen] = useState(false);
  const [openUnit, setOpenUnit] = useState<string | null>(null);
  const pct = lessons ? Math.round((withTextCount / lessons) * 100) : 0;
  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
      <button onClick={() => setOpen(!open)} className="w-full p-4 text-right flex items-start gap-3 cursor-pointer hover:bg-slate-50/60 transition-colors">
        <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
          <BookOpen className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="font-bold text-slate-900 text-sm leading-snug break-words">{subject.label}</div>
          <div className="text-[11px] text-slate-500">
            {subject.curriculum} • {subject.units.length.toLocaleString('ar')} وحدة • {lessons.toLocaleString('ar')} درس
          </div>
          <div className="flex items-center gap-2">
            <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${textLoading ? 0 : pct}%` }} />
            </div>
            <span className="text-[11px] text-slate-600 font-semibold whitespace-nowrap">
              {textLoading ? '…' : `نص ${withTextCount.toLocaleString('ar')} درس`}
            </span>
          </div>
        </div>
        <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 mt-1 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="border-t border-slate-100 p-3 space-y-2">
          {!subject.units.length && <p className="text-xs text-slate-500 p-2">لم تُدخل دروس هذه المادة بعد.</p>}
          {subject.units.map((u) => {
            const unitOpen = openUnit === u.id;
            const unitText = u.lessons.filter((l) => withText.has(l.id)).length;
            return (
              <div key={u.id} className="border border-slate-200/80 rounded-xl overflow-hidden">
                <button
                  onClick={() => setOpenUnit(unitOpen ? null : u.id)}
                  className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-right bg-slate-50 hover:bg-slate-100/70 cursor-pointer"
                >
                  <span className="text-xs font-bold text-slate-800 min-w-0 break-words">{u.title}</span>
                  <span className="flex items-center gap-1.5 shrink-0 text-[11px] text-slate-500">
                    <span>
                      {unitText}/{u.lessons.length}
                    </span>
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform ${unitOpen ? 'rotate-180' : ''}`} />
                  </span>
                </button>
                {unitOpen && (
                  <div className="divide-y divide-slate-100">
                    {u.lessons.map((l) => {
                      const has = withText.has(l.id);
                      return (
                        <button
                          key={l.id}
                          onClick={() => onOpenLesson(l)}
                          className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-right hover:bg-indigo-50/40 cursor-pointer"
                        >
                          <span className="text-xs text-slate-800 min-w-0 break-words">{l.title}</span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 ${
                              has ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {has ? 'نص الكتاب' : 'العنوان والأهداف'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {mySources !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
              {mySources > 0 ? (
                <button onClick={onShowMine} className="text-[#1E3A5F] font-bold hover:underline cursor-pointer">
                  لك {mySources.toLocaleString('ar')} مصدر خاص لهذه المادة
                </button>
              ) : (
                <span className="text-slate-500">لا مصادر خاصة لك لهذه المادة بعد.</span>
              )}
              <button onClick={onAddSource} className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-3 py-1.5 rounded-lg font-bold flex items-center gap-1 cursor-pointer">
                <Plus className="w-3.5 h-3.5" />
                <span>أضف مصدراً لهذه المادة</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const LessonViewer: React.FC<{ subject: SubjectOption; lesson: LessonOption; hasText: boolean; onClose: () => void }> = ({
  subject,
  lesson,
  hasText,
  onClose,
}) => {
  const textQ = useLoad((st) => (hasText ? st.getLessonText(lesson.id) : Promise.resolve('')), [lesson.id, hasText]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 overflow-y-auto p-3 sm:p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl max-w-2xl w-full mx-auto my-4 p-4 sm:p-6 text-right space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="min-w-0">
            <h3 className="font-bold text-base text-[#1E3A5F] break-words">{lesson.title}</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {subject.label} • {subject.curriculum}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0" title="إغلاق">
            <X className="w-5 h-5" />
          </button>
        </div>

        {lesson.outcomes.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-slate-800">نواتج التعلّم</div>
            <ul className="list-disc pr-5 space-y-1 text-xs text-slate-700 leading-relaxed">
              {lesson.outcomes.map((o, i) => (
                <li key={i}>{o}</li>
              ))}
            </ul>
          </div>
        )}
        {lesson.terms.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {lesson.terms.map((t, i) => (
              <span key={i} className="text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full">
                {t}
              </span>
            ))}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="text-xs font-bold text-slate-800">نص الدرس الذي يقرؤه الذكاء الاصطناعي</div>
          {!hasText ? (
            <p className="text-xs text-slate-500 bg-slate-50 rounded-xl p-3 leading-relaxed">
              نص هذا الدرس غير متوفر بعد، فيعتمد الذكاء الاصطناعي على عنوانه وأهدافه. تستطيع إضافة ملخصك له من «مصادري».
            </p>
          ) : textQ.loading ? (
            <div className="flex items-center gap-2 text-xs text-slate-500 p-3">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>جاري التحميل...</span>
            </div>
          ) : textQ.error ? (
            <p className="text-xs text-red-700 bg-red-50 rounded-xl p-3">{textQ.error}</p>
          ) : (
            <div className="text-xs text-slate-800 bg-slate-50 rounded-xl p-3 leading-loose whitespace-pre-wrap break-words max-h-[60vh] overflow-y-auto" dir="auto">
              {textQ.data}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ editor

/** Most files picked in one go (each becomes its own source). */
const MAX_BATCH_FILES = 20;
/** Pages of a text PDF read in the browser (free, fast). */
const TEXT_MAX_PAGES = 600;
/** AI requests sent at the same time while reading a scanned book. */
const AI_PARALLEL = 3;
/** One saved source holds at most this much; a longer book is saved in parts. */
const PART_CHARS = SOURCE_MAX_CHARS - 1000;

type ReadSource = (pages: PaperPage[]) => Promise<{ text: string; readable: boolean }>;
type ReadResult = {
  text: string;
  origin: SourceInput['origin'];
  notes: string[];
  canAi: boolean;
  /** Too long to read here: the server reads it (goes on when the teacher leaves the app). */
  server?: { pages: number };
  /** Pages of a PDF read as text (its drawings can be read by AI later). */
  pages?: number;
};
/** Pages the AI already read for a file (batch start → text), so a retry goes on from there. */
type AiCache = Map<number, string>;

/** Keeps the phone screen on while a long book is read (the reading stops if it sleeps). */
async function keepScreenOn(): Promise<() => void> {
  try {
    const lock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen');
    return () => void lock?.release().catch(() => undefined);
  } catch {
    return () => undefined;
  }
}

/** Photos or scanned pages: the AI copies their text, a few pages per request, several requests at once. */
async function aiReadPages(read: ReadSource, files: File[], progress: (msg: string) => void, cache: AiCache = new Map()): Promise<ReadResult> {
  const notes: string[] = [];
  progress('نجهّز الصفحات...');
  // Every page of every file, as a way to draw it when its turn comes.
  const pdfs: OpenPdf[] = [];
  const pages: (() => Promise<File>)[] = [];
  try {
    for (const f of files) {
      if (sourceFileKind(f) === 'pdf') {
        let pdf: OpenPdf;
        try {
          pdf = await openPdf(f);
        } catch (e) {
          throw new SourceReadError(pdfErrorText(e, 'تعذّر فتح الملف.'));
        }
        pdfs.push(pdf);
        for (let n = 1; n <= pdf.numPages; n++) pages.push(() => pdf.page(n));
      } else if (sourceFileKind(f) === 'image') pages.push(async () => f);
    }
    if (!pages.length) throw new SourceReadError('لم نجد صفحات أو صوراً لقراءتها.');
    if (pages.length > AI_MAX_PAGES) {
      notes.push(`الملف ${pages.length} صفحة، قرأنا أول ${AI_MAX_PAGES} صفحة منه. لقراءة الباقي احفظه ملفاً ثانياً يبدأ من الصفحة ${AI_MAX_PAGES + 1}.`);
      pages.length = AI_MAX_PAGES;
    }
    const starts: number[] = [];
    for (let i = 0; i < pages.length; i += AI_BATCH) starts.push(i);
    let done = starts.filter((s) => cache.has(s)).reduce((n, s) => n + Math.min(AI_BATCH, pages.length - s), 0);
    const tell = () => progress(`الذكاء الاصطناعي يقرأ: ${done} من ${pages.length} صفحة...`);
    tell();
    const todo = starts.filter((s) => !cache.has(s));
    let failure: unknown = null;
    const worker = async () => {
      for (;;) {
        const s = todo.shift();
        if (s === undefined || failure) return;
        try {
          const imgs = await Promise.all(pages.slice(s, s + AI_BATCH).map((p) => p()));
          const prepared = await Promise.all(imgs.map((f) => prepareImageForGrading(f)));
          const res = await read(prepared);
          cache.set(s, res.readable && res.text ? res.text : '');
          done += imgs.length;
          tell();
        } catch (e) {
          failure ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: AI_PARALLEL }, worker));
    if (failure) {
      const sofar = cache.size ? ` قرأنا ${done} صفحة، واضغط «إعادة المحاولة» ليكمل من حيث توقف.` : '';
      throw new SourceReadError(`${errorMessage(failure, 'انقطعت القراءة (الإنترنت أو إغلاق الشاشة).')}${sofar}`);
    }
    const multi = pages.length > AI_BATCH;
    const parts = starts
      .filter((s) => cache.get(s))
      .map((s) => (multi ? `[صفحة ${s + 1}–${Math.min(s + AI_BATCH, pages.length)}]\n${cache.get(s)}` : cache.get(s)!));
    if (!parts.length) throw new SourceReadError('لم نتمكن من قراءة الصور. صوّر الورقة بوضوح ومن الأعلى.');
    if (parts.length < starts.length) notes.push('بعض الصفحات لم تُقرأ بوضوح. راجع النص وأكمله إن لزم.');
    return { text: parts.join('\n\n'), origin: 'ai_read', notes, canAi: false };
  } finally {
    pdfs.forEach((p) => p.close());
  }
}

/** One source from these files: a Word/PowerPoint/PDF/text file, or several photos together. The whole file, however long. */
async function readSourceFiles(
  read: ReadSource,
  files: File[],
  progress: (msg: string) => void,
  cache?: AiCache,
  /** A new source: more than one AI request of pages is read on the server instead. */
  useServer = false,
): Promise<ReadResult> {
  const server = (pages: number): ReadResult => ({ text: '', origin: 'ai_read', notes: [], canAi: false, server: { pages } });
  if (files.every((f) => sourceFileKind(f) === 'image')) {
    if (useServer && files.length > AI_BATCH) return server(files.length);
    return aiReadPages(read, files, progress, cache);
  }
  const file = files[0];
  progress('نقرأ الملف...');
  const r = await fileToText(file, TEXT_MAX_PAGES);
  if (r.needsAi) {
    if (sourceFileKind(file) === 'pdf') {
      if (useServer && (r.totalPages ?? 0) > AI_BATCH) return server(r.totalPages ?? 0);
      return aiReadPages(read, [file], progress, cache);
    }
    throw new SourceReadError('لم نجد نصاً في هذا الملف. احفظه PDF وارفعه من جديد.');
  }
  if (!r.text.trim()) throw new SourceReadError('الملف فارغ.');
  const notes: string[] = [];
  if (r.totalPages && r.totalPages > TEXT_MAX_PAGES) notes.push(`الملف ${r.totalPages} صفحة، قرأنا أول ${TEXT_MAX_PAGES} صفحة منه.`);
  return { text: r.text, origin: 'file', notes, canAi: sourceFileKind(file) === 'pdf', pages: r.totalPages };
}

const readErrorText = (e: unknown) => (e instanceof SourceReadError ? e.message : errorMessage(e, 'تعذّرت قراءة الملف.'));
const titleFrom = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 200) || 'مصدر';

/** One file (or the photos picked together) on its way to becoming a source. */
interface BatchItem {
  key: string;
  files: File[];
  fileName: string;
  title: string;
  /** server = a scanned book the server reads after saving (it goes on if the teacher leaves). */
  status: 'waiting' | 'reading' | 'ready' | 'server' | 'failed' | 'saved';
  /** Pages of the file (for a book read on the server). */
  pages: number;
  progress: string;
  text: string;
  origin: SourceInput['origin'];
  notes: string[];
  error: string;
  canAi: boolean;
  open: boolean;
  /** AI pages read so far (a retry goes on from there). */
  cache: AiCache;
  /** Parts already saved (a long book is saved as several sources). */
  savedParts: number;
}

let batchKey = 0;
/** Each file is its own source; photos picked together are the pages of one source. */
function toBatchItems(files: File[]): BatchItem[] {
  const blank = () => ({ status: 'waiting' as const, pages: 0, progress: '', text: '', origin: 'file' as const, notes: [], error: '', canAi: false, open: false, cache: new Map() as AiCache, savedParts: 0 });
  const images = files.filter((f) => sourceFileKind(f) === 'image');
  const items: BatchItem[] = files
    .filter((f) => sourceFileKind(f) !== 'image')
    .map((f) => ({ ...blank(), key: `b${++batchKey}`, files: [f], fileName: f.name, title: titleFrom(f.name) }));
  if (images.length)
    items.push({
      ...blank(),
      key: `b${++batchKey}`,
      files: images,
      fileName: images.length === 1 ? images[0].name : `${images.length} صور`,
      title: images.length === 1 ? titleFrom(images[0].name) : `صور (${images.length})`,
    });
  return items;
}

const SourceEditor: React.FC<{
  id?: string;
  initial: SourceInput;
  subjects: SubjectOption[];
  onClose: () => void;
  /** Called after each save; `done` = the form can close; `started` = books sent to the server to read. */
  onSaved: (saved: TeacherSource[], done: boolean, started?: number) => void;
}> = ({ id, initial, subjects, onClose, onSaved }) => {
  const store = useData();
  const read: ReadSource = (pages) => store.aiReadSource(pages);
  const [form, setForm] = useState<SourceInput>(initial);
  const [mode, setMode] = useState<'file' | 'text'>(id ? 'text' : 'file');
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The last picked files, kept so a PDF whose text came out garbled can be read again by AI.
  const lastFiles = useRef<File[]>([]);
  // Pages of the last PDF read as text (a long one is read by AI on the server).
  const lastPages = useRef(0);
  const [canAiRead, setCanAiRead] = useState(false);
  const [showLessons, setShowLessons] = useState(initial.lessonIds.length > 0);
  // Several files picked: each one becomes its own source (same subject, type and lessons).
  const [batch, setBatch] = useState<BatchItem[] | null>(null);
  const batchRef = useRef<BatchItem[]>([]);
  const running = useRef(false);
  const subject = subjects.find((s) => s.id === form.subjectId);
  const set = (patch: Partial<SourceInput>) => setForm((f) => ({ ...f, ...patch }));

  const batchReading = !!batch?.some((b) => b.status === 'waiting' || b.status === 'reading');
  const locked = !!busy || saving || batchReading;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !locked && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [locked, onClose]);

  const updateBatch = (fn: (items: BatchItem[]) => BatchItem[]) => {
    batchRef.current = fn(batchRef.current);
    setBatch(batchRef.current.some((b) => b.status !== 'saved') ? batchRef.current : null);
  };
  const patchItem = (key: string, patch: Partial<BatchItem>) => updateBatch((items) => items.map((b) => (b.key === key ? { ...b, ...patch } : b)));

  /** Reads the waiting files one after another (the AI ones take a while each). */
  const runBatch = async () => {
    if (running.current) return;
    running.current = true;
    const release = await keepScreenOn();
    try {
      for (;;) {
        const next = batchRef.current.find((b) => b.status === 'waiting');
        if (!next) break;
        patchItem(next.key, { status: 'reading', progress: 'نقرأ الملف...', error: '' });
        try {
          const r = await readSourceFiles(read, next.files, (msg) => patchItem(next.key, { progress: msg }), next.cache, !id);
          if (r.server) patchItem(next.key, { status: 'server', pages: r.server.pages, origin: 'ai_read', progress: '' });
          else patchItem(next.key, { status: 'ready', text: r.text, origin: r.origin, notes: r.notes, canAi: r.canAi, pages: r.pages ?? 0, progress: '' });
        } catch (e) {
          patchItem(next.key, { status: 'failed', error: readErrorText(e), progress: '' });
        }
      }
    } finally {
      running.current = false;
      release();
    }
  };

  const addToBatch = (files: File[]) => {
    const room = MAX_BATCH_FILES - batchRef.current.reduce((n, b) => n + (b.status === 'saved' ? 0 : b.files.length), 0);
    if (files.length > room) notify(`نضيف حتى ${MAX_BATCH_FILES} ملفاً في المرة الواحدة. أضفنا أول ${Math.max(room, 0)}.`, 'warning');
    const items = toBatchItems(files.slice(0, Math.max(room, 0)));
    if (!items.length) return;
    updateBatch((cur) => [...cur, ...items]);
    void runBatch();
  };

  /** AI reading of a PDF that was read as plain text (to describe its drawings). */
  const aiReadItem = async (item: BatchItem) => {
    // A long PDF: the server reads it after saving, so leaving the app does not stop it.
    if (item.pages > AI_BATCH) return patchItem(item.key, { status: 'server', origin: 'ai_read', text: '', canAi: false });
    patchItem(item.key, { status: 'reading', progress: 'نجهّز الصفحات...', error: '' });
    const release = await keepScreenOn();
    try {
      const r = await aiReadPages(read, item.files, (msg) => patchItem(item.key, { progress: msg }), item.cache);
      patchItem(item.key, { status: 'ready', text: r.text, origin: r.origin, notes: r.notes, canAi: false, progress: '' });
    } catch (e) {
      // Keep the text already read; pressing again goes on from where it stopped.
      patchItem(item.key, { status: 'ready', progress: '' });
      notify(readErrorText(e), 'warning');
    } finally {
      release();
    }
  };

  /** A file read alone came out longer than one source: it goes to the list, to be saved in parts. */
  const takeResult = (files: File[], r: ReadResult) => {
    r.notes.forEach((n) => notify(n, 'warning'));
    if (r.server) {
      const [item] = toBatchItems(files);
      updateBatch(() => [{ ...item, title: form.title.trim() || item.title, status: 'server', pages: r.server!.pages, origin: 'ai_read' }]);
      lastFiles.current = [];
      return;
    }
    lastPages.current = r.pages ?? 0;
    if (r.text.length <= PART_CHARS) {
      set({ content: r.text, origin: r.origin });
      setCanAiRead(r.canAi);
      setMode('text');
      return;
    }
    if (id) {
      // An existing source keeps one part; the whole book goes in as a new source.
      notify('الملف أطول من مصدر واحد، فحفظنا أوله هنا. لحفظه كاملاً أضفه كمصدر جديد.', 'warning');
      set({ content: splitParts(r.text, PART_CHARS)[0], origin: r.origin });
      setMode('text');
      return;
    }
    const [item] = toBatchItems(files);
    updateBatch(() => [{ ...item, title: form.title.trim() || item.title, status: 'ready', text: r.text, origin: r.origin, notes: r.notes, canAi: r.canAi, pages: r.pages ?? 0 }]);
    lastFiles.current = [];
  };

  /** The single-source AI reading (photos, scans, or a PDF with drawings). */
  const readWithAi = async (files: File[]) => {
    const release = await keepScreenOn();
    try {
      // A long PDF goes to the server (a new source); a short one is read here.
      if (!id && lastPages.current > AI_BATCH) return takeResult(files, { text: '', origin: 'ai_read', notes: [], canAi: false, server: { pages: lastPages.current } });
      takeResult(files, await aiReadPages(read, files, setBusy));
    } catch (e) {
      notify(readErrorText(e));
    } finally {
      setBusy(null);
      release();
    }
  };

  const pickFiles = async (list: FileList | null) => {
    const files = list ? [...list] : [];
    if (!files.length) return;
    // Editing one source: its text is replaced by the new file(s) read together.
    const several = !id && (batchRef.current.length > 0 || toBatchItems(files).length > 1);
    if (several) {
      // The file already read on its own joins the list as the first source.
      if (!batchRef.current.length && lastFiles.current.length && form.content.trim() && form.origin !== 'typed') {
        const [first] = toBatchItems(lastFiles.current);
        updateBatch(() => [{ ...first, title: form.title.trim() || first.title, status: 'ready', text: form.content, origin: form.origin, canAi: canAiRead, pages: lastPages.current }]);
      }
      lastFiles.current = [];
      setMode('file');
      return addToBatch(files);
    }
    if (id && toBatchItems(files).length > 1) return notify('اختر ملفاً واحداً لهذا المصدر، أو عدة صور معاً.', 'warning');
    lastFiles.current = files;
    const fileName = files.length === 1 ? files[0].name : `${files.length} صور`;
    if (!form.title.trim()) set({ title: titleFrom(files[0].name) });
    set({ fileName });
    const release = await keepScreenOn();
    try {
      takeResult(files, await readSourceFiles(read, files, setBusy, undefined, !id));
    } catch (e) {
      notify(readErrorText(e));
    } finally {
      setBusy(null);
      release();
    }
  };

  const saveBatch = async () => {
    const todo = batchRef.current.filter((b) => b.status === 'ready' || b.status === 'server');
    if (!todo.length) return notify('لا توجد ملفات جاهزة للحفظ.');
    if (todo.some((b) => !b.title.trim())) return notify('اكتب عنواناً لكل ملف.');
    setSaving(true);
    const release = await keepScreenOn();
    const saved: TeacherSource[] = [];
    let failed = 0;
    let started = 0;
    for (const b of todo) {
      if (b.status === 'server') {
        // Upload in pieces, then the server reads it, even if the teacher leaves the app.
        try {
          patchItem(b.key, { progress: 'نجهّز الملف للرفع...', error: '' });
          await store.startSourceRead({ ...form, title: b.title.trim(), fileName: b.fileName }, b.files, (done, total) =>
            patchItem(b.key, { progress: `نرفع الملف: ${Math.round((done / Math.max(total, 1)) * 100)}٪` }),
          );
          started++;
          patchItem(b.key, { status: 'saved', progress: '' });
        } catch (err) {
          failed++;
          patchItem(b.key, { progress: '', error: errorMessage(err, 'تعذّر رفع الملف. تأكد من الإنترنت وجرّب مرة أخرى.') });
        }
        continue;
      }
      // A whole book is saved as several sources: «العنوان (جزء 2 من 5)».
      const parts = splitParts(b.text, PART_CHARS);
      let n = b.savedParts;
      try {
        for (; n < parts.length; n++) {
          const title = partTitle(b.title, n, parts.length);
          saved.push(await store.saveSource({ ...form, title, content: parts[n], origin: b.origin, fileName: b.fileName }, undefined));
        }
        patchItem(b.key, { status: 'saved', savedParts: n });
      } catch (err) {
        failed++;
        patchItem(b.key, { savedParts: n, error: errorMessage(err, 'تعذّر حفظ هذا الملف.') });
      }
    }
    setSaving(false);
    release();
    const left = batchRef.current.filter((b) => b.status !== 'saved');
    if (saved.length || started) onSaved(saved, !left.length, started);
    if (failed) notify(`لم يُحفظ ${failed} من الملفات. اضغط «حفظ» مرة أخرى للمحاولة.`, 'warning');
    else if (left.length) notify(`حُفظ ${saved.length}. بقيت ملفات لم تُقرأ: احذفها أو أعد المحاولة.`, 'warning');
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (batch) return saveBatch();
    if (!form.title.trim()) return notify('اكتب عنواناً للمصدر');
    if (!form.content.trim()) return notify('أضف محتوى المصدر: ارفع ملفاً أو الصق نصاً');
    setSaving(true);
    try {
      onSaved([await store.saveSource(form, id)], true);
    } catch (err) {
      notify(errorMessage(err, 'تعذّر حفظ المصدر.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleLesson = (lid: string) => set({ lessonIds: form.lessonIds.includes(lid) ? form.lessonIds.filter((x) => x !== lid) : [...form.lessonIds, lid] });

  const pending = batch?.filter((b) => b.status !== 'saved') ?? [];
  const partsOf = (b: BatchItem) => Math.max(0, Math.ceil(b.text.length / PART_CHARS) - b.savedParts);
  const readyCount = pending.filter((b) => b.status === 'ready' || b.status === 'server').reduce((n, b) => n + (b.status === 'server' ? 1 : Math.max(1, partsOf(b))), 0);
  const fileInput = (
    <input
      type="file"
      accept={SOURCE_FILE_ACCEPT}
      multiple
      className="hidden"
      onChange={(e) => {
        void pickFiles(e.target.files);
        e.target.value = '';
      }}
    />
  );

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 overflow-y-auto p-3 sm:p-4" onClick={() => !locked && onClose()}>
      <div className="bg-white rounded-2xl max-w-2xl w-full mx-auto my-4 p-4 sm:p-6 text-right space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="font-bold text-base text-[#1E3A5F] flex items-center gap-2">
            <FileText className="w-5 h-5" />
            <span>{id ? 'عرض وتعديل المصدر' : 'إضافة مصدر للذكاء الاصطناعي'}</span>
          </h3>
          <button type="button" onClick={onClose} disabled={locked} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer" title="إغلاق">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={save} className="space-y-4 text-xs">
          <div className={`grid grid-cols-1 gap-3 ${batch ? '' : 'sm:grid-cols-2'}`}>
            <label className="block space-y-1">
              <span className="block text-slate-700 font-bold">المادة</span>
              <select
                value={form.subjectId}
                onChange={(e) => set({ subjectId: e.target.value, lessonIds: [] })}
                className="w-full p-2.5 border border-slate-300 rounded-lg bg-white text-slate-800"
              >
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            {!batch && (
              <label className="block space-y-1">
                <span className="block text-slate-700 font-bold">عنوان المصدر</span>
                <input
                  value={form.title}
                  onChange={(e) => set({ title: e.target.value })}
                  placeholder="مثال: ملخص الوحدة الأولى"
                  maxLength={200}
                  className="w-full p-2.5 border border-slate-300 rounded-lg text-slate-900"
                />
              </label>
            )}
          </div>

          <div>
            <span className="block text-slate-700 font-bold mb-1">{batch ? 'نوع المصادر' : 'نوع المصدر'}</span>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
              {KINDS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => set({ kind: t.id })}
                  className={`p-2 rounded-lg font-bold text-center border transition-all cursor-pointer ${
                    form.kind === t.id ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/80 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800">
                يُستخدم في: {form.lessonIds.length ? `${form.lessonIds.length} درس مختار` : 'المادة كلها'}
              </span>
              <button type="button" onClick={() => setShowLessons(!showLessons)} className="text-[#1E3A5F] font-bold hover:underline cursor-pointer">
                {showLessons ? 'إخفاء الدروس' : 'ربطه بدروس محددة'}
              </button>
            </div>
            {showLessons && (
              <div className="max-h-56 overflow-y-auto space-y-2 border border-slate-200 rounded-lg bg-white p-2">
                {!subject?.units.length && <p className="text-slate-500">لا توجد دروس مدخلة لهذه المادة.</p>}
                {subject?.units.map((u) => (
                  <div key={u.id}>
                    <div className="font-bold text-slate-600 text-[11px] mb-1">{u.title}</div>
                    <div className="space-y-1">
                      {u.lessons.map((l) => (
                        <label key={l.id} className="flex items-start gap-2 cursor-pointer">
                          <input type="checkbox" checked={form.lessonIds.includes(l.id)} onChange={() => toggleLesson(l.id)} className="mt-0.5 accent-[#1E3A5F]" />
                          <span className="text-slate-800">{l.title}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {batch ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-800">
                  {pending.length} ملف • كل ملف يُحفظ مصدراً مستقلاً
                </span>
                {batchReading && (
                  <span className="text-indigo-700 font-bold flex items-center gap-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>جاري القراءة...</span>
                  </span>
                )}
              </div>
              <ul className="space-y-2">
                {pending.map((b) => (
                  <li
                    key={b.key}
                    className={`rounded-xl border p-2.5 space-y-2 ${
                      b.status === 'failed' ? 'border-red-200 bg-red-50/60' : b.status === 'ready' ? 'border-emerald-200 bg-emerald-50/40' : b.status === 'server' ? 'border-indigo-200 bg-indigo-50/50' : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <span className="mt-2 shrink-0">
                        {b.status === 'ready' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : b.status === 'failed' ? (
                          <AlertCircle className="w-4 h-4 text-red-600" />
                        ) : b.status === 'reading' || (b.status === 'server' && b.progress) ? (
                          <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                        ) : b.status === 'server' ? (
                          <Cloud className="w-4 h-4 text-indigo-600" />
                        ) : (
                          <FileText className="w-4 h-4 text-slate-400" />
                        )}
                      </span>
                      <div className="flex-1 min-w-0 space-y-1">
                        <input
                          value={b.title}
                          onChange={(e) => patchItem(b.key, { title: e.target.value })}
                          maxLength={200}
                          aria-label="عنوان المصدر"
                          className="w-full p-2 border border-slate-300 rounded-lg text-slate-900 bg-white text-base sm:text-xs"
                        />
                        <div className="text-[11px] text-slate-500 truncate" dir="auto">
                          {b.fileName}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => updateBatch((items) => items.filter((x) => x.key !== b.key))}
                        disabled={b.status === 'reading' || saving}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer disabled:opacity-40 shrink-0"
                        title="إزالة من القائمة"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    {b.status === 'waiting' && <p className="text-[11px] text-slate-500">في الانتظار...</p>}
                    {b.status === 'reading' && <p className="text-[11px] text-indigo-700 font-bold">{b.progress}</p>}
                    {b.status === 'server' && (
                      <div className="space-y-1">
                        <p className="text-[11px] text-indigo-900 leading-relaxed">
                          كتاب مصوّر{b.pages ? ` (${b.pages.toLocaleString('ar')} صفحة)` : ''}: بعد الحفظ نرفعه ويقرؤه الخادم كاملاً. تقدر تطلع من المنصة وتقفل الجوال، ونخبرك لما يخلص.
                        </p>
                        {b.progress && <p className="text-[11px] text-indigo-700 font-bold">{b.progress} • لا تغلق الصفحة حتى ينتهي الرفع</p>}
                        {b.error && <p className="text-[11px] text-red-700">{b.error}</p>}
                      </div>
                    )}
                    {b.status === 'failed' && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-red-700 leading-relaxed">{b.error}</p>
                        <button
                          type="button"
                          onClick={() => {
                            patchItem(b.key, { status: 'waiting', error: '' });
                            void runBatch();
                          }}
                          className="bg-white border border-red-200 text-red-700 px-2.5 py-1 rounded-lg font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>إعادة المحاولة</span>
                        </button>
                      </div>
                    )}
                    {b.status === 'ready' && (
                      <div className="space-y-1.5">
                        {b.error && <p className="text-[11px] text-red-700">{b.error}</p>}
                        {b.notes.map((n) => (
                          <p key={n} className="text-[11px] text-amber-700 leading-relaxed">
                            {n}
                          </p>
                        ))}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                          <span className="text-slate-500">
                            {b.text.length.toLocaleString('ar')} حرف{b.origin === 'ai_read' ? ' • قرأه الذكاء الاصطناعي' : ''}
                            {b.text.length > PART_CHARS ? ` • كتاب طويل: يُحفظ كاملاً في ${Math.ceil(b.text.length / PART_CHARS)} أجزاء` : ''}
                          </span>
                          <button type="button" onClick={() => patchItem(b.key, { open: !b.open })} className="text-[#1E3A5F] font-bold hover:underline cursor-pointer">
                            {b.open ? 'إخفاء النص' : 'عرض النص وتعديله'}
                          </button>
                          {b.canAi && (
                            <button
                              type="button"
                              onClick={() => void aiReadItem(b)}
                              disabled={saving}
                              className="text-indigo-700 font-bold hover:underline cursor-pointer flex items-center gap-1"
                            >
                              <ScanLine className="w-3.5 h-3.5" />
                              <span>اقرأه مع الرسومات</span>
                            </button>
                          )}
                        </div>
                        {b.open && (
                          <textarea
                            value={b.text}
                            onChange={(e) => patchItem(b.key, { text: e.target.value })}
                            rows={8}
                            className="w-full p-2.5 border border-slate-300 rounded-lg text-slate-900 leading-relaxed bg-white text-base sm:text-xs"
                            dir="auto"
                          />
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <label className="flex items-center justify-center gap-1.5 border-2 border-dashed border-slate-300 rounded-xl p-3 font-bold text-slate-600 bg-slate-50 hover:bg-slate-100/60 cursor-pointer">
                {fileInput}
                <Plus className="w-4 h-4" />
                <span>إضافة ملفات أو صور أخرى</span>
              </label>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                الصور التي تختارها معاً تُحفظ مصدراً واحداً (صفحات ورقة واحدة). الكتاب يُقرأ كاملاً، والطويل يُحفظ في عدة أجزاء تلقائياً. الكتب المصوّرة يقرؤها الخادم بعد الحفظ حتى لو خرجت من المنصة.
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: 'file' as const, label: id ? 'رفع ملف أو صور' : 'رفع ملفات أو صور', icon: Upload },
                  { id: 'text' as const, label: id ? 'النص' : 'كتابة أو لصق نص', icon: Type },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setMode(t.id)}
                    className={`p-2.5 rounded-xl font-bold border flex items-center justify-center gap-1.5 cursor-pointer ${
                      mode === t.id ? 'bg-indigo-50 text-indigo-800 border-indigo-300' : 'bg-white text-slate-600 border-slate-200'
                    }`}
                  >
                    <t.icon className="w-4 h-4" />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>

              {busy ? (
                <div className="border border-indigo-200 bg-indigo-50 rounded-xl p-5 flex items-center justify-center gap-2 text-indigo-800 font-bold">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>{busy}</span>
                </div>
              ) : mode === 'file' ? (
                <label className="block border-2 border-dashed border-slate-300 rounded-xl p-5 text-center space-y-2 bg-slate-50 hover:bg-slate-100/60 transition-colors cursor-pointer">
                  {fileInput}
                  <Upload className="w-8 h-8 text-slate-400 mx-auto" />
                  <div className="font-bold text-slate-700">
                    {id ? 'اضغط لاختيار ملف PDF أو Word أو PowerPoint، أو صور أوراقك' : 'اضغط لاختيار ملف أو عدة ملفات PDF أو Word أو PowerPoint، أو صور أوراقك'}
                  </div>
                  <div className="text-[11px] text-slate-500 leading-relaxed">
                    {id ? '' : 'كل ملف يُحفظ مصدراً مستقلاً، والصور التي تختارها معاً مصدراً واحداً. '}
                    الملفات التي فيها نص تُقرأ فوراً وكاملة. الصور والكتب الممسوحة ضوئياً يقرؤها الذكاء الاصطناعي ويصف رسوماتها (حتى {AI_MAX_PAGES} صفحة لكل ملف). الكتاب الطويل يُحفظ في عدة أجزاء تلقائياً.
                  </div>
                </label>
              ) : (
                <div className="space-y-1.5">
                  <textarea
                    value={form.content}
                    onChange={(e) => set({ content: e.target.value.slice(0, SOURCE_MAX_CHARS) })}
                    rows={12}
                    placeholder="اكتب أو الصق هنا ملخصك أو أسئلتك أو ملاحظاتك..."
                    className="w-full p-3 border border-slate-300 rounded-lg text-slate-900 leading-relaxed"
                    dir="auto"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      {form.content.length.toLocaleString('ar')} / {SOURCE_MAX_CHARS.toLocaleString('ar')} حرف
                      {form.fileName ? ` • من: ${form.fileName}` : ''}
                    </span>
                  </div>
                  {canAiRead && (
                    <div className="bg-indigo-50/70 border border-indigo-100 rounded-xl p-3 space-y-2">
                      <p className="text-[11px] text-indigo-900 leading-relaxed">
                        قرأنا كلمات الملف فقط. إذا كان فيه رسومات أو أشكال أو جداول مهمة، أو ظهر النص غير مرتب، دع الذكاء الاصطناعي يقرأ الصفحات
                        نفسها: يكتب النص ويصف كل رسم بسطر. يتم مرة واحدة الآن، ويحسب طلب ذكاء اصطناعي لكل {AI_BATCH} صفحات.
                      </p>
                      <button
                        type="button"
                        onClick={() => readWithAi(lastFiles.current)}
                        className="bg-white border border-indigo-300 text-indigo-700 px-3 py-1.5 rounded-lg font-bold flex items-center gap-1.5 cursor-pointer hover:bg-indigo-50"
                      >
                        <ScanLine className="w-3.5 h-3.5" />
                        <span>اقرأ الملف مع الرسومات بالذكاء الاصطناعي</span>
                      </button>
                    </div>
                  )}
                  <p className="text-[11px] text-slate-500">هذا هو النص الذي سيقرؤه الذكاء الاصطناعي. راجعه وعدّله إن لزم.</p>
                </div>
              )}
            </>
          )}

          <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
            <input type="checkbox" checked={form.useInGeneration} onChange={(e) => set({ useInGeneration: e.target.checked })} className="accent-[#1E3A5F]" />
            <span>يعتمد عليه الذكاء الاصطناعي عند توليد الأسئلة</span>
          </label>

          <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
            <button
              type="submit"
              disabled={locked || (!!batch && !readyCount)}
              className="flex-1 bg-[#1E3A5F] hover:bg-[#152a45] text-white py-2.5 rounded-xl font-bold transition-colors shadow-sm disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{id ? 'حفظ التعديلات' : batch ? (readyCount === 1 ? 'حفظ مصدر واحد' : `حفظ ${readyCount} مصادر`) : 'حفظ المصدر'}</span>
            </button>
            <button type="button" onClick={onClose} disabled={locked} className="bg-slate-100 hover:bg-slate-200 text-slate-700 py-2.5 px-4 rounded-xl font-medium transition-colors cursor-pointer">
              إلغاء
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
