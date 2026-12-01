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
} from 'lucide-react';
import type { ScreenId } from '../../types';
import { getSelected, setSelected } from '../../data/selection';
import { useData, useLoad, errorMessage } from '../../data/DataContext';
import { SOURCE_MAX_CHARS, type SourceInput, type SourceKind, type TeacherSource } from '../../data/ai';
import type { PaperPage } from '../../data/types';
import { notify } from '../../lib/notify';
import { prepareImageForGrading } from '../../lib/imageResize';
import { filesToPageImages, pdfErrorText } from '../../lib/pdfPages';
import { fileToText, sourceFileKind, SOURCE_FILE_ACCEPT, SourceReadError } from '../../lib/sourceText';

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
const AI_MAX_PAGES = 20;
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

  const onSaved = (saved: TeacherSource, wasNew: boolean) => {
    sourcesQ.setData((prev) => (wasNew ? [saved, ...(prev ?? [])] : (prev ?? []).map((s) => (s.id === saved.id ? saved : s))));
    setEditing(null);
    setTab('mine');
    notify(wasNew ? 'حُفظ المصدر. سيعتمد عليه الذكاء الاصطناعي عند توليد أسئلة هذه المادة.' : 'حُفظت التعديلات.', 'success');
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
          onSaved={(saved) => onSaved(saved, !editing.id)}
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

const SourceEditor: React.FC<{
  id?: string;
  initial: SourceInput;
  subjects: SubjectOption[];
  onClose: () => void;
  onSaved: (s: TeacherSource) => void;
}> = ({ id, initial, subjects, onClose, onSaved }) => {
  const store = useData();
  const [form, setForm] = useState<SourceInput>(initial);
  const [mode, setMode] = useState<'file' | 'text'>(id ? 'text' : 'file');
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The last picked files, kept so a PDF whose text came out garbled can be read again by AI.
  const lastFiles = useRef<File[]>([]);
  const [canAiRead, setCanAiRead] = useState(false);
  const [showLessons, setShowLessons] = useState(initial.lessonIds.length > 0);
  const subject = subjects.find((s) => s.id === form.subjectId);
  const set = (patch: Partial<SourceInput>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const titleFrom = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 200);

  /** Photos or scanned pages: the AI copies their text (a few pages per request). */
  const readWithAi = async (files: File[]) => {
    setBusy('نجهّز الصفحات...');
    try {
      const r = await filesToPageImages(files, AI_MAX_PAGES);
      if (r.truncated) notify(`سنقرأ أول ${AI_MAX_PAGES} صفحة فقط. قسّم الملف الكبير لعدة مصادر.`, 'warning');
      if (!r.images.length) return notify('لم نجد صفحات أو صوراً لقراءتها.', 'warning');
      const pages: PaperPage[] = await Promise.all(r.images.map((f) => prepareImageForGrading(f)));
      const parts: string[] = [];
      let unreadable = 0;
      for (let i = 0; i < pages.length; i += AI_BATCH) {
        setBusy(`الذكاء الاصطناعي يقرأ الصفحات ${i + 1}–${Math.min(i + AI_BATCH, pages.length)} من ${pages.length}...`);
        const res = await store.aiReadSource(pages.slice(i, i + AI_BATCH));
        if (res.readable && res.text) parts.push(res.text);
        else unreadable++;
      }
      if (!parts.length) return notify('لم نتمكن من قراءة الصور. صوّر الورقة بوضوح ومن الأعلى.', 'warning');
      if (unreadable) notify('بعض الصفحات لم تُقرأ بوضوح. راجع النص وأكمله إن لزم.', 'warning');
      set({ content: parts.join('\n\n').slice(0, SOURCE_MAX_CHARS), origin: 'ai_read' });
      setMode('text');
      setCanAiRead(false);
    } catch (e) {
      notify(e instanceof SourceReadError ? e.message : pdfErrorText(e, errorMessage(e, 'تعذّرت قراءة الصفحات.')));
    } finally {
      setBusy(null);
    }
  };

  const pickFiles = async (list: FileList | null) => {
    const files = list ? [...list] : [];
    if (!files.length) return;
    lastFiles.current = files;
    const kinds = files.map(sourceFileKind);
    const fileName = files.length === 1 ? files[0].name : `${files.length} ملفات`;
    if (!form.title.trim()) set({ title: titleFrom(files[0].name) });
    set({ fileName });
    // Photos only: straight to the AI.
    if (kinds.every((k) => k === 'image')) return readWithAi(files);
    if (files.length > 1) return notify('اختر ملفاً واحداً، أو عدة صور معاً.', 'warning');
    setBusy('نقرأ الملف...');
    try {
      const r = await fileToText(files[0]);
      if (r.needsAi) {
        setBusy(null);
        if (sourceFileKind(files[0]) === 'pdf') return readWithAi(files);
        return notify('لم نجد نصاً في هذا الملف. احفظه PDF وارفعه من جديد.', 'warning');
      }
      if (r.text.length > SOURCE_MAX_CHARS) notify(`الملف طويل، حفظنا أول ${SOURCE_MAX_CHARS.toLocaleString('ar')} حرف. قسّمه لعدة مصادر حسب الدروس.`, 'warning');
      if (r.totalPages && r.totalPages > 60) notify('قرأنا أول 60 صفحة فقط. قسّم الملف لعدة مصادر.', 'warning');
      set({ content: r.text.slice(0, SOURCE_MAX_CHARS), origin: 'file' });
      setCanAiRead(sourceFileKind(files[0]) === 'pdf');
      setMode('text');
    } catch (e) {
      notify(e instanceof SourceReadError ? e.message : 'تعذّرت قراءة الملف.');
    } finally {
      setBusy(null);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return notify('اكتب عنواناً للمصدر');
    if (!form.content.trim()) return notify('أضف محتوى المصدر: ارفع ملفاً أو الصق نصاً');
    setSaving(true);
    try {
      onSaved(await store.saveSource(form, id));
    } catch (err) {
      notify(errorMessage(err, 'تعذّر حفظ المصدر.'));
    } finally {
      setSaving(false);
    }
  };

  const toggleLesson = (lid: string) => set({ lessonIds: form.lessonIds.includes(lid) ? form.lessonIds.filter((x) => x !== lid) : [...form.lessonIds, lid] });

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 overflow-y-auto p-3 sm:p-4" onClick={() => !busy && onClose()}>
      <div className="bg-white rounded-2xl max-w-2xl w-full mx-auto my-4 p-4 sm:p-6 text-right space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="font-bold text-base text-[#1E3A5F] flex items-center gap-2">
            <FileText className="w-5 h-5" />
            <span>{id ? 'عرض وتعديل المصدر' : 'إضافة مصدر للذكاء الاصطناعي'}</span>
          </h3>
          <button type="button" onClick={onClose} disabled={!!busy} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer" title="إغلاق">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={save} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
          </div>

          <div>
            <span className="block text-slate-700 font-bold mb-1">نوع المصدر</span>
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

          <div className="grid grid-cols-2 gap-2">
            {[
              { id: 'file' as const, label: 'رفع ملف أو صور', icon: Upload },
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
              <input type="file" accept={SOURCE_FILE_ACCEPT} multiple className="hidden" onChange={(e) => { void pickFiles(e.target.files); e.target.value = ''; }} />
              <Upload className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="font-bold text-slate-700">اضغط لاختيار ملف PDF أو Word أو PowerPoint، أو صور أوراقك</div>
              <div className="text-[11px] text-slate-500 leading-relaxed">
                الملفات التي فيها نص تُقرأ فوراً. الصور والملفات الممسوحة ضوئياً يقرؤها الذكاء الاصطناعي ويصف رسوماتها (حتى {AI_MAX_PAGES} صفحة).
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

          <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
            <input type="checkbox" checked={form.useInGeneration} onChange={(e) => set({ useInGeneration: e.target.checked })} className="accent-[#1E3A5F]" />
            <span>يعتمد عليه الذكاء الاصطناعي عند توليد الأسئلة</span>
          </label>

          <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
            <button
              type="submit"
              disabled={saving || !!busy}
              className="flex-1 bg-[#1E3A5F] hover:bg-[#152a45] text-white py-2.5 rounded-xl font-bold transition-colors shadow-sm disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{id ? 'حفظ التعديلات' : 'حفظ المصدر'}</span>
            </button>
            <button type="button" onClick={onClose} disabled={!!busy} className="bg-slate-100 hover:bg-slate-200 text-slate-700 py-2.5 px-4 rounded-xl font-medium transition-colors cursor-pointer">
              إلغاء
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
