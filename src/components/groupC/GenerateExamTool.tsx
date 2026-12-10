import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScreenId } from '../../types';
import {
  Sparkles,
  ArrowRight,
  BookOpen,
  Trash2,
  FileCheck2,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  Database,
  Save,
  FilePlus2,
} from 'lucide-react';
import { useData, useLoad, errorMessage } from '../../data/DataContext';
import type { BankQuestion, DraftQuestion, GenerateResult } from '../../data/ai';
import { setExamDraft } from '../../data/examDraft';
import type { ExamScope } from '../../data/examScope';
import type { TaughtLessons } from '../../data/types';
import { notify } from '../../lib/notify';
import { VoiceInputButton } from '../common/VoiceInputButton';
import { AutoGrowTextarea } from '../common/AutoGrowTextarea';
import { applyNumerals } from '../../../supabase/functions/_shared/numerals.ts';
import { fitToTotal, sumScores } from '../../../supabase/functions/_shared/aiTools/scores.ts';
import { gatherSections, groupSections, marksWord } from '../../../supabase/functions/_shared/examSections.ts';

interface GenerateExamToolProps {
  onNavigate: (screen: ScreenId) => void;
  preselectedLessonIds?: string[];
  /** From «امتحان لهذا الدرس»: lock the screen to this group, subject and lesson(s). */
  scope?: ExamScope | null;
}

type Item = DraftQuestion & { key: string; origin: 'ai' | 'bank'; sourceLabel: string; saved?: boolean };

const SOURCE_LABEL: Record<BankQuestion['source'], string> = {
  teacher: 'من أسئلتك',
  ai_generated: 'مولّد سابقاً',
  old_exam: 'امتحان قديم',
  ministerial: 'وزاري',
  past_exam: 'امتحان سابق',
};

export const GenerateExamTool: React.FC<GenerateExamToolProps> = ({ onNavigate, preselectedLessonIds: preselectedProp, scope }) => {
  const preselectedLessonIds = scope?.lessonIds ?? preselectedProp;
  const store = useData();
  // Exam or homework: the same generator, worded and planned for each.
  const [kind, setKind] = useState<'exam' | 'homework'>(scope?.kind ?? 'exam');
  const hw = kind === 'homework';
  const word = hw ? 'الواجب' : 'الامتحان';
  const groupsQ = useLoad((st) => st.listGroups());
  const curriculaQ = useLoad((st) => st.listCurricula());
  const groups = groupsQ.data ?? [];
  const [groupId, setGroupId] = useState(scope?.groupId ?? '');
  useEffect(() => {
    if (!groupId && groups.length) setGroupId(groups[0].id);
  }, [groups, groupId]);
  const group = groups.find((g) => g.id === groupId);
  // More sections of the same subject that get the same exam (e.g. 7A, 7B, 7C).
  const [alsoGroupIds, setAlsoGroupIds] = useState<string[]>([]);
  const sameSubjectGroups = groups.filter((g) => g.id !== groupId && !!g.subjectId && g.subjectId === group?.subjectId);
  const keepAlso = useRef<{ group: string; ids: string[] } | null>(null);
  useEffect(() => {
    // A resumed generation brings its own sections back; otherwise a new first section starts fresh.
    const kept = keepAlso.current;
    setAlsoGroupIds(kept && kept.group === groupId ? kept.ids : []);
    if (kept && kept.group !== groupId && groupId) keepAlso.current = null;
  }, [groupId]);
  const subjectId = scope?.subjectId || group?.subjectId || '';

  const subject = useMemo(() => {
    for (const c of curriculaQ.data ?? [])
      for (const g of c.grades)
        for (const s of g.subjects)
          if (s.id === subjectId) return { curriculum: c.name, grade: g.name, subject: s.name, units: s.units, numerals: s.numerals ?? 'arabic' };
    return null;
  }, [curriculaQ.data, subjectId]);
  const allLessons = useMemo(
    () =>
      (subject?.units ?? []).flatMap((u) =>
        u.lessons.map((l) => ({ id: l.id, title: l.title, unitId: u.id, unitTitle: u.title, outcome: l.learningOutcomes?.[0] ?? l.outcomes?.[0] ?? '' })),
      ),
    [subject],
  );
  const lessonTitle = (id: string | null) => allLessons.find((l) => l.id === id)?.title ?? 'غير محدد';

  const taughtQ = useLoad((st) => (groupId ? st.getTaughtLessons(groupId) : Promise.resolve<TaughtLessons>({})), [groupId]);
  const taught: TaughtLessons = taughtQ.data ?? {};
  const [showAllLessons, setShowAllLessons] = useState(false);
  const [selectedLessons, setSelectedLessons] = useState<string[]>(preselectedLessonIds ?? []);

  // Set when the screen picks up a generation started before the teacher left it.
  const resumed = useRef(false);
  // Default: the most recently taught lessons of this group.
  useEffect(() => {
    if (resumed.current || preselectedLessonIds?.length || !taughtQ.data) return;
    const recent = Object.entries(taughtQ.data)
      .sort((a, b) => b[1].localeCompare(a[1]))
      .map(([id]) => id)
      .filter((id) => allLessons.some((l) => l.id === id))
      .slice(0, 3);
    setSelectedLessons(recent);
  }, [taughtQ.data, allLessons, preselectedLessonIds]);

  // The teacher's own sources («تدريب الذكاء على مصادري») that fit the chosen lessons.
  const sourcesQ = useLoad((st) => (subjectId ? st.listSources(subjectId) : Promise.resolve([])), [subjectId]);
  const [skipSources, setSkipSources] = useState<string[]>([]);
  const fittingSources = (sourcesQ.data ?? []).filter(
    (s) => s.useInGeneration && (!s.lessonIds.length || s.lessonIds.some((id) => selectedLessons.includes(id))),
  );
  const usedSourceIds = fittingSources.filter((s) => !skipSources.includes(s.id)).map((s) => s.id);
  // A whole book is saved in parts («… (جزء 2 من 5)»): shown and ticked as one line.
  const sourceRows = useMemo(() => {
    const rows: { key: string; title: string; ids: string[]; parts: number }[] = [];
    for (const src of fittingSources) {
      const m = src.title.match(/^(.*) \(جزء \d+ من (\d+)\)$/);
      const key = m ? `${m[1]}|${m[2]}` : src.id;
      const row = rows.find((r) => r.key === key);
      if (row) row.ids.push(src.id);
      else rows.push({ key, title: m ? m[1] : src.title, ids: [src.id], parts: m ? Number(m[2]) : 1 });
    }
    return rows;
  }, [fittingSources]);

  const [sourceMode, setSourceMode] = useState<'bank_first' | 'new_ai' | 'mixed'>('mixed');
  const [qCount, setQCount] = useState(5);
  // The exam's total mark, chosen before generating: question marks and grading criteria are built on it.
  const [examTotal, setExamTotal] = useState('');
  const totalMark = Math.round(Number(examTotal) * 2) / 2;
  const totalOk = totalMark > 0 && totalMark <= 1000;
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium');
  const [note, setNote] = useState('');
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [rejected, setRejected] = useState<{ text: string; reason: string }[]>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const showGenerated = (r: GenerateResult, fromBank: Item[], keep: Item[], total: number) => {
    const generated = r.questions.map((q, i) => ({ ...q, key: `g_${Date.now()}_${i}`, origin: 'ai' as const, sourceLabel: 'توليد جديد' }));
    setRejected(r.rejected);
    // Like a paper: items of the same main question together (new items join a matching one).
    setItems(fitToTotal(gatherSections([...keep, ...generated, ...fromBank]), total));
    if (!fromBank.length && !generated.length) notify('لم تُنتج أسئلة. جرّب دروساً أخرى أو عدداً أقل.', 'warning');
  };

  // A generation keeps running on the server if the teacher leaves this page.
  // Coming back picks it up and shows its questions.
  useEffect(() => {
    const pending = store.aiPendingGenerate();
    const ctx = pending?.context as { screen?: string; kind?: 'exam' | 'homework'; groupId?: string; alsoGroupIds?: string[]; examTotal?: string; lessons?: string[]; difficulty?: 'easy' | 'medium' | 'hard'; bank?: Item[]; keep?: Item[] } | undefined;
    if (!pending || ctx?.screen !== 'generate_exam') return;
    if (scope && ctx.groupId && scope.groupId !== ctx.groupId) return;
    resumed.current = true;
    if (ctx.kind) setKind(ctx.kind);
    if (ctx.alsoGroupIds?.length) {
      keepAlso.current = { group: ctx.groupId ?? '', ids: ctx.alsoGroupIds };
      setAlsoGroupIds(ctx.alsoGroupIds);
    }
    if (ctx.groupId) setGroupId(ctx.groupId);
    if (ctx.examTotal) setExamTotal(ctx.examTotal);
    if (ctx.lessons?.length) setSelectedLessons(ctx.lessons);
    if (ctx.difficulty) setDifficulty(ctx.difficulty);
    setIsGenerating(true);
    store
      .aiWaitGenerate(pending.jobId)
      .then((r) => {
        if (!mounted.current) return;
        store.aiClearPendingGenerate();
        showGenerated(r, ctx.bank ?? [], ctx.keep ?? [], Math.round(Number(ctx.examTotal) * 2) / 2);
      })
      .catch((e) => {
        store.aiClearPendingGenerate();
        if (mounted.current) notify(errorMessage(e));
      })
      .finally(() => mounted.current && setIsGenerating(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasUntaughtSelected = selectedLessons.some((id) => !taught[id]);
  const visibleLessons = scope
    ? allLessons.filter((l) => scope.lessonIds.includes(l.id))
    : showAllLessons
      ? allLessons
      : allLessons.filter((l) => taught[l.id] || selectedLessons.includes(l.id));

  const toggleLesson = (id: string) =>
    setSelectedLessons((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  // Midterm / final: pick whole units at once.
  const visibleUnits = useMemo(() => {
    const units: { id: string; title: string; lessons: typeof visibleLessons }[] = [];
    for (const l of visibleLessons) {
      const last = units[units.length - 1];
      if (last?.id === l.unitId) last.lessons.push(l);
      else units.push({ id: l.unitId, title: l.unitTitle, lessons: [l] });
    }
    return units;
  }, [visibleLessons]);
  const setUnitSelected = (ids: string[], on: boolean) =>
    setSelectedLessons((prev) => (on ? [...new Set([...prev, ...ids])] : prev.filter((x) => !ids.includes(x))));
  const taughtIds = allLessons.filter((l) => taught[l.id]).map((l) => l.id);

  const handleGenerate = async () => {
    if (!group || !subjectId) return notify('اختر مجموعة مرتبطة بمادة أولاً');
    if (!selectedLessons.length) return notify('اختر درساً واحداً على الأقل');
    if (!totalOk) return notify(`اكتب علامة ${word} أولاً (مثلاً ${hw ? 10 : 20})`);
    if (totalMark * 2 < items.length + qCount) return notify(`علامة ${totalMark} قليلة على ${items.length + qCount} سؤال. زِد العلامة أو قلّل الأسئلة.`);
    setIsGenerating(true);
    setRejected([]);
    try {
      const existing = new Set(items.map((i) => i.text));
      let fromBank: Item[] = [];
      if (sourceMode !== 'new_ai') {
        const bank = await store.listBank(subjectId);
        const wanted = sourceMode === 'bank_first' ? qCount : Math.floor(qCount / 2);
        fromBank = bank
          .filter((q) => q.lessonId && selectedLessons.includes(q.lessonId) && !existing.has(q.text))
          .slice(0, wanted)
          // Questions the AI wrote earlier follow the subject's digits too (they may predate that rule).
          .map((q) => {
            if (q.source !== 'ai_generated' || !subject) return q;
            const n = subject.numerals;
            return {
              ...q,
              text: applyNumerals(q.text, n),
              modelAnswer: applyNumerals(q.modelAnswer, n),
              criteria: q.criteria.map((c) => ({ ...c, description: applyNumerals(c.description, n) })),
            };
          })
          .map((q) => ({ ...q, key: `b_${q.id}`, origin: 'bank' as const, sourceLabel: `${SOURCE_LABEL[q.source]}${q.sourceNote ? ` (${q.sourceNote})` : ''}`, saved: true }));
      }
      const remaining = qCount - fromBank.length;
      if (remaining <= 0) {
        showGenerated({ questions: [], rejected: [] }, fromBank, items, totalMark);
        return;
      }
      const r = await store.aiGenerateQuestions(
        {
          subjectId,
          groupId: group.id,
          lessonIds: selectedLessons,
          count: remaining,
          difficulty,
          purpose: kind,
          note,
          avoid: [...existing, ...fromBank.map((q) => q.text)],
          // Their share of the exam mark; the whole list is fitted to the exact total below.
          totalScore: Math.max(remaining / 2, Math.round(((totalMark * remaining) / (items.length + qCount)) * 2) / 2),
          sourceIds: usedSourceIds,
        },
        { screen: 'generate_exam', kind, groupId: group.id, alsoGroupIds, examTotal, lessons: selectedLessons, difficulty, bank: fromBank, keep: items },
      );
      if (!mounted.current) {
        // The teacher left: keep the result for when they come back.
        notify(`جهزت أسئلة ${word}. افتح «توليد امتحان أو واجب» لتراها.`, 'success');
        return;
      }
      store.aiClearPendingGenerate();
      showGenerated(r, fromBank, items, totalMark);
    } catch (e) {
      store.aiClearPendingGenerate();
      notify(errorMessage(e));
    } finally {
      if (mounted.current) setIsGenerating(false);
    }
  };

  const saveToBank = async (list: Item[]) => {
    const fresh = list.filter((q) => !q.saved);
    if (!fresh.length) return notify('هذه الأسئلة محفوظة في البنك');
    try {
      await store.addBankQuestions(
        fresh.map((q) => ({ ...q, subjectId: subjectId || null, source: 'ai_generated' as const, difficulty })),
      );
      const keys = new Set(fresh.map((q) => q.key));
      setItems((prev) => prev.map((q) => (keys.has(q.key) ? { ...q, saved: true } : q)));
      notify(`حُفظ ${fresh.length} سؤال في بنك الأسئلة`, 'success');
    } catch (e) {
      notify(errorMessage(e));
    }
  };

  const createExam = () => {
    if (!items.length) return notify('ولّد الأسئلة أولاً');
    setExamDraft({
      // A paper is named like a school exam, never after a lesson.
      title: subject
        ? hw
          ? `واجب ${subject.subject}`
          : scope && visibleLessons.length === 1
            ? `اختبار قصير في ${subject.subject}`
            : `امتحان ${subject.subject}`
        : '',
      groupId: group?.id ?? null,
      alsoGroupIds: alsoGroupIds.filter((id) => sameSubjectGroups.some((g) => g.id === id)),
      kind,
      questions: items.map(({ lessonId, outcome, text, type, maxScore, modelAnswer, criteria, answerLines, section }) => ({ lessonId, outcome, text, type, maxScore, modelAnswer, criteria, answerLines, section })),
    });
    onNavigate('B5');
  };

  const total = sumScores(items);

  return (
    <div className="space-y-6 text-right max-w-5xl mx-auto pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <button
            onClick={() => onNavigate(scope ? 'B14' : 'B1')}
            className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-[#1E3A5F] mb-2 font-bold cursor-pointer"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>{scope ? 'العودة إلى «وين وصلنا»' : 'العودة للرئيسية'}</span>
          </button>
          <h1 className="text-2xl font-black text-[#1E3A5F] flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-indigo-600" />
            <span>{hw ? 'توليد واجب منزلي من المنهاج' : 'توليد امتحان مضبوط بالمنهاج'}</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            أسئلة من الدروس التي شرحتها فقط، مع نموذج إجابة ومعايير تصحيح، وفحص ثانٍ يتأكد أن كل سؤال يقيس ناتج تعلّم منها.
          </p>
        </div>
        <div className="flex items-center gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200 min-w-0">
          <span className="text-xs font-bold text-slate-700 shrink-0">المجموعة:</span>
          {scope ? (
            <span className="text-xs font-bold text-slate-900 truncate">{group?.name ?? '...'}</span>
          ) : (
          <select
            value={groupId}
            onChange={(e) => {
              setGroupId(e.target.value);
              setItems([]);
            }}
            className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-800 min-w-0"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl p-3 text-xs space-y-2">
        <span className="block font-bold text-slate-800">ماذا تريد أن تولّد؟</span>
        <div className="grid grid-cols-2 gap-2">
          {[
            { id: 'exam' as const, label: 'امتحان', hint: 'ورقة امتحان مدرسية' },
            { id: 'homework' as const, label: 'واجب منزلي', hint: 'تمارين يحلها الطالب في البيت ويرسلها' },
          ].map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => setKind(o.id)}
              aria-pressed={kind === o.id}
              className={`p-2.5 rounded-xl border-2 text-right cursor-pointer ${kind === o.id ? 'border-[#1E3A5F] bg-[#E8F0F8]/60' : 'border-slate-200 bg-white'}`}
            >
              <span className="block font-black text-slate-900">{kind === o.id ? '✓ ' : ''}{o.label}</span>
              <span className="block text-[11px] text-slate-500">{o.hint}</span>
            </button>
          ))}
        </div>
      </div>

      {sameSubjectGroups.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2 text-xs">
          <span className="block font-bold text-slate-800">نفس {hw ? 'الواجب' : 'الامتحان'} لشعب أخرى في نفس المادة (اختياري):</span>
          <div className="flex flex-wrap gap-2">
            {sameSubjectGroups.map((g) => {
              const on = alsoGroupIds.includes(g.id);
              return (
                <label
                  key={g.id}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer font-bold ${on ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]' : 'bg-white text-slate-700 border-slate-300'}`}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={on}
                    onChange={() => setAlsoGroupIds((prev) => (on ? prev.filter((x) => x !== g.id) : [...prev, g.id]))}
                  />
                  <span>{on ? '✓ ' : ''}{g.name}</span>
                </label>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-500">
            {alsoGroupIds.length
              ? `${word} سيُحفظ لـ ${alsoGroupIds.length + 1} شعب، ولكل شعبة رابطها ونتائجها. الدروس المقترحة حسب «وين وصلنا» للشعبة الأولى (${group?.name ?? ''})، وتقدر تختار غيرها.`
              : `اختر الشعب التي ستقدّم نفس ${word}، فيُحفظ لكل شعبة مع رابطها ونتائجها.`}
          </p>
        </div>
      )}

      {scope && (
        <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 text-xs text-blue-900 leading-relaxed">
          <strong className="block font-bold mb-1">{hw ? 'واجب' : 'امتحان'} لهذا الدرس فقط</strong>
          الأسئلة ستكون من {visibleLessons.length === 1 ? `درس «${visibleLessons[0].title}»` : 'الدروس المختارة'} فقط
          {subject ? `، مادة ${subject.subject}` : ''}
          {group ? `، للمجموعة: ${group.name}` : ''}.
        </div>
      )}

      {!groupsQ.loading && !groups.length && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center text-sm text-slate-600 space-y-3">
          <p>أنشئ مجموعة وحدد مادتها أولاً، ثم علّم الدروس المشروحة في «وين وصلنا».</p>
          <button onClick={() => onNavigate('B2')} className="bg-[#1E3A5F] text-white px-4 py-2 rounded-xl text-xs font-bold cursor-pointer">
            المجموعات والطلاب
          </button>
        </div>
      )}

      {hasUntaughtSelected && (
        <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-center gap-3 text-amber-900 text-xs">
          <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0" />
          <div className="leading-relaxed">
            <strong className="block font-bold text-amber-950">تنبيه:</strong>
            أحد الدروس المختارة لم يُعلَّم «مشروحاً» لهذه المجموعة في «وين وصلنا». يمكنك الاستمرار، لكن الأفضل الاقتصار على ما درسه الطلاب.
          </div>
        </div>
      )}

      {group && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 shadow-sm space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-4 border-b border-slate-100">
            <div>
              <span className="text-xs font-bold text-slate-500 block mb-1">المنهاج والصف والمادة:</span>
              <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200 text-xs font-bold text-slate-800 flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#1E3A5F] shrink-0" />
                <span>{subject ? `${subject.curriculum} • ${subject.grade} • ${subject.subject}` : 'المجموعة غير مرتبطة بمادة'}</span>
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-slate-500 block mb-1">مصدر الأسئلة:</span>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'bank_first', label: 'البنك أولاً' },
                  { id: 'mixed', label: 'مزيج' },
                  { id: 'new_ai', label: 'توليد جديد' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSourceMode(opt.id as typeof sourceMode)}
                    className={`px-2 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      sourceMode === opt.id ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]' : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-bold text-slate-700 block">علامة {word}</span>
              <input
                type="number"
                inputMode="decimal"
                min={1}
                max={1000}
                step={0.5}
                value={examTotal}
                onChange={(e) => {
                  setExamTotal(e.target.value);
                  const t = Math.round(Number(e.target.value) * 2) / 2;
                  // Questions already on the screen follow the new total right away.
                  if (t > 0 && t <= 1000 && t * 2 >= items.length) setItems((prev) => fitToTotal(prev, t));
                }}
                placeholder={hw ? 'مثلاً 10' : 'مثلاً 20'}
                className={`w-full p-2 border rounded-lg ${examTotal && !totalOk ? 'border-red-400' : 'border-slate-300'}`}
              />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700 block">عدد الأسئلة</span>
              <input
                type="number"
                min={1}
                max={25}
                value={qCount}
                onChange={(e) => setQCount(Math.min(25, Math.max(1, Number(e.target.value) || 1)))}
                className="w-full p-2 border border-slate-300 rounded-lg"
              />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700 block">المستوى</span>
              <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as typeof difficulty)} className="w-full p-2 border border-slate-300 rounded-lg bg-white">
                <option value="easy">سهل</option>
                <option value="medium">متوسط</option>
                <option value="hard">صعب</option>
              </select>
            </label>
            <label className="space-y-1 col-span-2 sm:col-span-4">
              <span className="font-bold text-slate-700 block">ملاحظات (اختياري)</span>
              <span className="text-[11px] text-slate-500 block leading-relaxed">
                إذا كتبت جزئيات معيّنة من الدرس أو الوحدة، تأتي كل الأسئلة منها فقط.
              </span>
              <div className="flex items-start gap-1.5">
                <AutoGrowTextarea
                  ref={noteRef}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="مثلاً: فقط من «الكسور العشرية» وتمارين صفحة 24، سؤال اختيار من متعدد + مسألتان"
                  className="flex-1 min-w-0 p-2 border border-slate-300 rounded-lg leading-relaxed"
                />
                <VoiceInputButton value={note} onChange={setNote} fallbackFocus={noteRef} />
              </div>
            </label>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-700">الدروس:</span>
                <span className="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full font-bold">{selectedLessons.length} مختارة</span>
              </div>
              {!scope && (
                <div className="flex flex-wrap items-center gap-3">
                  {taughtIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedLessons(taughtIds)}
                      className="text-xs text-emerald-700 hover:underline font-bold cursor-pointer"
                    >
                      كل الدروس المشروحة ({taughtIds.length})
                    </button>
                  )}
                  {selectedLessons.length > 0 && (
                    <button type="button" onClick={() => setSelectedLessons([])} className="text-xs text-slate-500 hover:underline font-bold cursor-pointer">
                      إلغاء الاختيار
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowAllLessons(!showAllLessons)}
                    className="text-xs text-[#1E3A5F] hover:underline font-bold cursor-pointer"
                  >
                    {showAllLessons ? 'الدروس المشروحة فقط' : 'أظهر كل دروس المادة'}
                  </button>
                </div>
              )}
            </div>
            {selectedLessons.length > 40 && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 mb-2">
                اخترت {selectedLessons.length} درساً. الحد الأقصى 40 درساً في {hw ? 'الواجب' : 'الامتحان'} الواحد، فقلّل الاختيار قليلاً.
              </p>
            )}
            {!visibleLessons.length && scope ? (
              <div className="p-4 border border-dashed border-slate-300 rounded-xl text-xs text-slate-500 text-center">
                {curriculaQ.loading ? 'جاري تحميل الدرس...' : 'لم نجد هذا الدرس في مادة المجموعة. ارجع إلى «وين وصلنا» واختره من جديد.'}
              </div>
            ) : !visibleLessons.length ? (
              <div className="p-4 border border-dashed border-slate-300 rounded-xl text-xs text-slate-500 text-center space-y-2">
                <p>لم تعلّم أي درس «مشروحاً» لهذه المجموعة بعد.</p>
                <button type="button" onClick={() => setShowAllLessons(true)} className="text-[#1E3A5F] font-bold underline cursor-pointer">
                  اختر من كل دروس المادة
                </button>
              </div>
            ) : (
              <div className="max-h-96 overflow-y-auto p-1 border border-slate-200 rounded-xl space-y-3">
                {visibleUnits.map((unit) => {
                  const ids = unit.lessons.map((l) => l.id);
                  const picked = ids.filter((id) => selectedLessons.includes(id)).length;
                  const all = picked === ids.length;
                  return (
                    <div key={unit.id} className="space-y-2">
                      {(visibleUnits.length > 1 || ids.length > 1) && (
                        <label className="flex items-center justify-between gap-2 px-2 pt-1 text-xs cursor-pointer">
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={all}
                              ref={(el) => {
                                if (el) el.indeterminate = picked > 0 && !all;
                              }}
                              onChange={() => setUnitSelected(ids, !all)}
                              className="rounded text-[#1E3A5F] shrink-0"
                            />
                            <span className="font-extrabold text-[#1E3A5F] truncate">{unit.title || 'بدون وحدة'}</span>
                          </span>
                          <span className="text-[10px] text-slate-500 shrink-0">
                            {picked}/{ids.length} · {all ? 'الوحدة كاملة' : 'اختر الوحدة كاملة'}
                          </span>
                        </label>
                      )}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {unit.lessons.map((lesson) => {
                          const isTaught = !!taught[lesson.id];
                          const isSelected = selectedLessons.includes(lesson.id);
                          return (
                            <label
                              key={lesson.id}
                              className={`p-3 rounded-xl border text-xs cursor-pointer transition-all flex items-center justify-between gap-2 ${
                                isSelected ? 'border-[#1E3A5F] bg-blue-50/50' : 'border-slate-200 bg-white hover:bg-slate-50'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <input type="checkbox" checked={isSelected} onChange={() => toggleLesson(lesson.id)} className="rounded text-[#1E3A5F] shrink-0" />
                                <div className="min-w-0">
                                  <span className="font-bold text-slate-900 block">{lesson.title}</span>
                                  {lesson.outcome && <span className="text-[10px] text-slate-400 block truncate">{lesson.outcome}</span>}
                                </div>
                              </div>
                              <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold shrink-0 ${isTaught ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                                {isTaught ? 'مشروح ✓' : 'لم يُشرح'}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-indigo-50/60 border border-indigo-100 rounded-xl p-3 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-indigo-900 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>مصادرك التي يعتمد عليها الذكاء</span>
              </span>
              <button type="button" onClick={() => onNavigate('C_FILES')} className="text-indigo-700 font-bold hover:underline cursor-pointer">
                {fittingSources.length ? 'إدارة مصادري' : 'أضف مصادرك'}
              </button>
            </div>
            {fittingSources.length ? (
              <div className="space-y-1.5">
                {sourceRows.map((row) => {
                  const on = row.ids.some((x) => !skipSources.includes(x));
                  return (
                    <label key={row.key} className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => setSkipSources((prev) => (on ? [...prev, ...row.ids] : prev.filter((x) => !row.ids.includes(x))))}
                        className="mt-0.5 accent-[#1E3A5F] shrink-0"
                      />
                      <span className="text-slate-800 break-words min-w-0">
                        {row.title}
                        {row.parts > 1 && <span className="text-slate-500"> (كتاب كامل، {row.parts} أجزاء)</span>}
                      </span>
                    </label>
                  );
                })}
                <p className="text-[11px] text-slate-500 leading-relaxed">من الكتب الطويلة يأخذ الذكاء الصفحات التي تتكلم عن الدروس المختارة.</p>
              </div>
            ) : (
              <p className="text-slate-600 leading-relaxed">
                {sourcesQ.loading ? 'جاري التحميل...' : 'لا توجد مصادر لك لهذه الدروس. أضف ملخصاتك وامتحاناتك السابقة ليتعلم الذكاء أسلوبك.'}
              </p>
            )}
          </div>

          {!totalOk && (
            <p className="text-[11px] text-slate-500 text-center -mb-2">
              اكتب علامة {word} أولاً، وعليها يوزّع الذكاء الاصطناعي درجات الأسئلة ومعايير التصحيح.
            </p>
          )}
          <button
            type="button"
            disabled={isGenerating || !selectedLessons.length || selectedLessons.length > 40 || !totalOk}
            onClick={handleGenerate}
            className="w-full bg-[#1E3A5F] hover:bg-[#152a45] text-white py-3 rounded-xl font-bold text-xs transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>جارٍ كتابة الأسئلة ثم فحصها مقابل الدروس... (قد يستغرق دقيقة)</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4 text-amber-300" />
                <span>{items.length ? 'ولّد أسئلة إضافية' : 'ولّد الأسئلة ونموذج الإجابة ومعايير التصحيح'}</span>
              </>
            )}
          </button>
        </div>
      )}

      {rejected.length > 0 && (
        <details className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900">
          <summary className="font-bold cursor-pointer">استبعد الفحص {rejected.length} سؤال لأنه خارج الدروس المختارة</summary>
          <ul className="mt-2 space-y-2">
            {rejected.map((r, i) => (
              <li key={i} className="bg-white/70 rounded-lg p-2">
                <span className="block text-slate-800">{r.text}</span>
                <span className="block text-amber-700 mt-0.5">السبب: {r.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {items.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
              <FileCheck2 className="w-5 h-5 text-emerald-600" />
              <span>
                الأسئلة ({items.length}) • المجموع {total} من {totalMark || total} درجة
              </span>
            </h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => saveToBank(items)}
                className="bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Database className="w-4 h-4" />
                <span>احفظ الكل في البنك</span>
              </button>
              <button
                type="button"
                onClick={createExam}
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
                <span>{hw ? 'أنشئ الواجب من هذه الأسئلة' : 'أنشئ الامتحان من هذه الأسئلة'}</span>
              </button>
            </div>
          </div>

          {groupSections(items).map((m) => (
            <div key={m.items[0].q.key} className="space-y-3">
              <div className="bg-[#1E3A5F]/5 border border-[#1E3A5F]/20 rounded-2xl p-3.5 space-y-2" dir={m.english ? 'ltr' : undefined}>
                <div className="flex items-start justify-between gap-2 text-sm text-[#1E3A5F]">
                  <span className="min-w-0 break-words">
                    <strong className="font-black">{m.label}:</strong>
                    {m.heading && <span className="font-bold"> {m.heading}</span>}
                  </span>
                  <span className="text-xs font-bold shrink-0">({marksWord(m.total, m.english)})</span>
                </div>
                {m.passage && <p dir="auto" className="text-xs text-slate-800 bg-white rounded-xl border border-slate-200 p-3 leading-relaxed whitespace-pre-wrap">{m.passage}</p>}
              </div>
          {m.items.map(({ q, branch }) => (
            <div key={q.key} className="bg-white rounded-2xl border border-slate-200/90 p-4 sm:p-5 shadow-2xs space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bg-[#1E3A5F] text-white text-xs font-black px-2.5 py-0.5 rounded-lg">
                    {m.items.length > 1 ? `البند ${branch}` : m.label} ({marksWord(q.maxScore)})
                  </span>
                  {q.origin === 'ai' ? (
                    <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs px-2.5 py-0.5 rounded-full font-bold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>فُحص: داخل الدروس ✓</span>
                    </span>
                  ) : (
                    <span className="bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs px-2.5 py-0.5 rounded-full font-bold">{q.sourceLabel}</span>
                  )}
                </div>
                <div className="flex gap-2 self-start sm:self-auto">
                  {q.origin === 'ai' && (
                    <button
                      type="button"
                      disabled={q.saved}
                      onClick={() => saveToBank([q])}
                      className="bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{q.saved ? 'في البنك' : 'احفظ في البنك'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    // The rest of the questions share the exam mark again.
                    onClick={() => setItems((prev) => fitToTotal(prev.filter((x) => x.key !== q.key), totalMark))}
                    title="احذف هذا السؤال من القائمة"
                    className="bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>حذف</span>
                  </button>
                </div>
              </div>

              <p dir="auto" className="text-sm font-bold text-slate-900 leading-relaxed bg-slate-50/50 p-3.5 rounded-xl border border-slate-100 whitespace-pre-wrap">{q.text}</p>

              <p className="text-[11px] text-slate-500 leading-relaxed">
                للمدرّس فقط (لا يُطبع): من درس «{lessonTitle(q.lessonId)}»{q.outcome ? ` · الناتج: ${q.outcome}` : ''}
              </p>

              {q.modelAnswer && (
                <details className="text-xs">
                  <summary className="font-bold text-slate-700 cursor-pointer">نموذج الإجابة</summary>
                  <p dir="auto" className="mt-2 text-slate-600 leading-relaxed whitespace-pre-wrap">{q.modelAnswer}</p>
                </details>
              )}

              <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200/80 space-y-1.5 text-xs">
                <span className="font-bold text-slate-700 block">معايير التصحيح:</span>
                <ul className="list-disc list-inside space-y-1 text-slate-600 pr-1">
                  {q.criteria.map((cr, cIdx) => (
                    <li key={cIdx}>
                      {cr.description} ({cr.points} {cr.points === 1 ? 'درجة' : 'درجات'})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
            </div>
          ))}
          <p className="text-[11px] text-slate-500 text-center">
            إذا حذفت سؤالاً أو غيّرت علامة {word}، تتوزع العلامة على الأسئلة الباقية تلقائياً. يمكنك تعديل أي سؤال أو درجة في الخطوة التالية قبل الحفظ.
          </p>
        </div>
      )}
    </div>
  );
};
