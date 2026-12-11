import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ScreenId } from '../../types';
import {
  Camera,
  Upload,
  CheckCircle2,
  Trash2,
  AlertTriangle,
  WifiOff,
  Clock,
  Check,
  ArrowUp,
  ArrowDown,
  PenLine,
} from 'lucide-react';
import { LinkExamQuestions } from './LinkExamQuestions';
import { filesToPageImages, pdfErrorText, PAGE_FILE_ACCEPT } from '../../lib/pdfPages';
import { prepareImageForGrading } from '../../lib/imageResize';
import { findMyCode, getLinkInfo, isTooDark, LinkError, openExam, submitPaper, type LinkExam, type LinkInfo } from '../../lib/studentLink';
import { listQueued, queuePaper, removeQueued } from '../../lib/offlineQueue';
import { notify } from '../../lib/notify';
import { formatWhen } from '../../../supabase/functions/_shared/submissionWindow.ts';

interface StudentSubmissionPageProps {
  onNavigate: (screen: ScreenId) => void;
}

interface PageImage {
  id: string;
  name: string;
  dataUrl: string;
  base64: string;
  isDark?: boolean;
}

export const StudentSubmissionPage: React.FC<StudentSubmissionPageProps> = () => {
  const location = useLocation();
  const linkCode = decodeURIComponent(location.pathname.replace(/^\/s\//, '').replace(/\/+$/, ''));
  // The student types a private 4-digit code. The page never lists students' names.
  const [studentCodeInput, setStudentCodeInput] = useState<string>('');
  const [pages, setPages] = useState<PageImage[]>([]);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isOffline, setIsOffline] = useState(typeof navigator !== 'undefined' && !navigator.onLine);
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [firstName, setFirstName] = useState('');
  const [savedOffline, setSavedOffline] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  // The exam itself, shown once the student's code is checked.
  const [exam, setExam] = useState<LinkExam | null>(null);
  const [opening, setOpening] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  // No internet when opening: the student can still send photos of a paper.
  const [photosOnly, setPhotosOnly] = useState(false);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [confirmMissing, setConfirmMissing] = useState(false);
  const [sentSummary, setSentSummary] = useState({ answers: 0, pages: 0 });
  const [now, setNow] = useState(() => Date.now());
  // «نسيت رمزي؟»: the student's full name shows their own code.
  const [findOpen, setFindOpen] = useState(false);
  const [findName, setFindName] = useState('');
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [foundCode, setFoundCode] = useState<{ studentCode: string; firstName: string } | null>(null);
  const lookUpCode = async () => {
    if (findName.trim().split(/\s+/).length < 2) return setFindError('اكتب اسمك الأول واسم العائلة.');
    setFinding(true);
    setFindError(null);
    try {
      const r = await findMyCode(linkCode, findName);
      setFoundCode(r);
      setStudentCodeInput(r.studentCode);
      setFindOpen(false);
    } catch (e) {
      setFindError(e instanceof LinkError ? e.message : 'حدث خطأ. حاول مرة أخرى.');
    } finally {
      setFinding(false);
    }
  };
  const filesRef = useRef<HTMLInputElement>(null);

  const codeComplete = studentCodeInput.length === 4;
  const maxPages = info?.maxPages ?? 6;
  const ready = !!exam || photosOnly;
  const what = info?.kind === 'homework' ? 'الواجب' : 'الامتحان';
  const draftKey = `daqa.linkDraft.${linkCode}.${codeComplete ? studentCodeInput : 'nocode'}`;
  // The exam shows as soon as the link opens; after the code, the student's own copy of it.
  const shownQuestions = exam?.questions ?? info?.questions ?? [];
  const answerList = useMemo(
    () =>
      shownQuestions
        .map((q) => ({ number: q.number, answer: (answers[q.number] ?? '').trim() }))
        .filter((a) => a.answer),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [exam, info, answers],
  );
  const total = shownQuestions.length;
  const missing = total - answerList.length;

  // Open the exam as soon as the 4 digits are typed.
  useEffect(() => {
    if (!codeComplete || exam || !info?.open) return;
    let cancelled = false;
    setOpening(true);
    setCodeError(null);
    openExam(linkCode, studentCodeInput)
      .then((r) => {
        if (cancelled) return;
        setExam(r);
        setPhotosOnly(false);
        // A draft on this phone wins over what was sent before.
        let restored: Record<number, string> = {};
        try {
          restored = JSON.parse(localStorage.getItem(`daqa.linkDraft.${linkCode}.${studentCodeInput}`) ?? '{}') ?? {};
        } catch {
          restored = {};
        }
        setAnswers((typedBefore) => {
          if (Object.keys(restored).length) return restored;
          // Answers typed before the code count too.
          if (Object.values(typedBefore).some((v) => v.trim())) return typedBefore;
          const prev: Record<number, string> = {};
          for (const a of r.previousAnswers ?? []) prev[a.number] = a.answer;
          return prev;
        });
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof LinkError && e.offline) {
          setPhotosOnly(true);
        } else if (e instanceof LinkError && e.closed) {
          setInfo((prev) => (prev ? { ...prev, open: false, state: 'ended', closedMessage: e.message } : prev));
        } else {
          setCodeError(e instanceof Error ? e.message : 'حدث خطأ. حاول مرة أخرى.');
        }
      })
      .finally(() => !cancelled && setOpening(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeComplete, studentCodeInput, linkCode, info?.open]);

  // Answers typed before the code (kept on the phone) come back after a refresh.
  useEffect(() => {
    if (!info?.questions?.length) return;
    try {
      const saved = JSON.parse(localStorage.getItem(`daqa.linkDraft.${linkCode}.nocode`) ?? '{}') ?? {};
      if (Object.keys(saved).length) setAnswers((prev) => (Object.keys(prev).length ? prev : saved));
    } catch {
      /* ignore */
    }
  }, [info, linkCode]);

  // Answers are kept on the phone while typing, so a refresh or a closed tab loses nothing.
  const setAnswer = (n: number, v: string) => {
    setConfirmMissing(false);
    setAnswers((prev) => {
      const next = { ...prev, [n]: v };
      try {
        localStorage.setItem(draftKey, JSON.stringify(next));
      } catch {
        /* storage full or blocked: the answers stay on the page */
      }
      return next;
    });
  };

  const changeCode = () => {
    setExam(null);
    setPhotosOnly(false);
    setAnswers({});
    setCodeError(null);
    setStudentCodeInput('');
  };

  // A reminder when the time is almost over.
  useEffect(() => {
    if (!info?.closesAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, [info?.closesAt]);
  const minutesLeft = info?.closesAt ? Math.floor((Date.parse(info.closesAt) - now) / 60_000) : null;

  useEffect(() => {
    getLinkInfo(linkCode)
      .then(setInfo)
      .catch((e) => setInfoError(e instanceof LinkError && !e.offline ? e.message : 'تعذّر فتح الرابط. تأكد من الإنترنت ثم أعد المحاولة.'));
  }, [linkCode]);

  // Papers saved while offline are sent once the connection is back.
  useEffect(() => {
    const flush = async () => {
      for (const item of await listQueued('student', linkCode)) {
        try {
          const r = await submitPaper(item.target, item.studentCode ?? '', item.pages, item.createdAt, item.answers ?? []);
          await removeQueued(item.id);
          setFirstName(r.firstName);
          setSavedOffline(false);
          notify('وصلت ورقتك المحفوظة بنجاح ✓');
        } catch (e) {
          if (e instanceof LinkError && e.offline) return;
          await removeQueued(item.id);
          setError(e instanceof Error ? e.message : 'تعذّر إرسال الورقة المحفوظة.');
        }
      }
    };
    const on = () => {
      setIsOffline(false);
      void flush();
    };
    const off = () => setIsOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    if (navigator.onLine) void flush();
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [linkCode]);

  const handleAddFiles = async (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    const room = Math.max(0, maxPages - pages.length);
    let files: File[];
    try {
      const r = await filesToPageImages(picked, room);
      files = r.images;
      if (r.truncated) notify(`الحد الأقصى ${maxPages} صفحات.`, 'warning');
      if (r.skipped) notify('اختر صوراً أو ملف PDF فقط.', 'warning');
    } catch (e) {
      notify(pdfErrorText(e, 'تعذّرت قراءة الملف. جرّب صورة أو ملفاً آخر.'), 'warning');
      return;
    }
    const added: PageImage[] = [];
    for (const file of files) {
      try {
        const p = await prepareImageForGrading(file);
        added.push({ id: `p${Date.now()}${added.length}`, name: `الصفحة ${pages.length + added.length + 1}`, dataUrl: p.dataUrl, base64: p.base64, isDark: await isTooDark(p.dataUrl) });
      } catch {
        notify('تعذّرت قراءة إحدى الصور. جرّب صورة أخرى.', 'warning');
      }
    }
    setPages((prev) => [...prev, ...added]);
  };

  const handleDeletePage = (id: string) => {
    setPages(prev => prev.filter(p => p.id !== id));
  };

  const handleMovePage = (index: number, direction: 'up' | 'down') => {
    const newPages = [...pages];
    const targetIdx = direction === 'up' ? index - 1 : index + 1;
    if (targetIdx >= 0 && targetIdx < newPages.length) {
      const temp = newPages[index];
      newPages[index] = newPages[targetIdx];
      newPages[targetIdx] = temp;
      setPages(newPages);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeComplete || !ready || (!pages.length && !answerList.length)) return;
    // Unanswered questions and no photo: ask once before sending.
    if (!pages.length && missing > 0 && !confirmMissing) {
      setConfirmMissing(true);
      return;
    }
    setError(null);
    setIsSubmitting(true);
    const payload = pages.map((p) => ({ base64: p.base64, mediaType: 'image/jpeg' as const }));
    const sent = { answers: answerList.length, pages: pages.length };
    const clearDraft = () => {
      try {
        localStorage.removeItem(draftKey);
        localStorage.removeItem(`daqa.linkDraft.${linkCode}.nocode`);
      } catch {
        /* ignore */
      }
    };
    try {
      const r = await submitPaper(linkCode, studentCodeInput, payload, undefined, answerList);
      setFirstName(r.firstName);
      setSentSummary(sent);
      setIsSubmitted(true);
      setConfirmMissing(false);
      clearDraft();
    } catch (err) {
      if (err instanceof LinkError && err.offline) {
        const ok = await queuePaper({
          id: `s_${Date.now()}`,
          kind: 'student',
          target: linkCode,
          studentCode: studentCodeInput,
          pages: pages.map((p) => ({ base64: p.base64, dataUrl: p.dataUrl, mediaType: 'image/jpeg' })),
          answers: answerList,
          createdAt: new Date().toISOString(),
        });
        if (ok) {
          setSavedOffline(true);
          setSentSummary(sent);
          setIsSubmitted(true);
          clearDraft();
        } else {
          setError('لا يوجد إنترنت. حاول مرة أخرى عند عودة الاتصال.');
        }
      } else if (err instanceof LinkError && err.closed) {
        // The time ran out while the student was preparing the paper.
        setInfo((prev) => (prev ? { ...prev, open: false, state: 'ended', closedMessage: err.message } : prev));
      } else {
        setError(err instanceof Error ? err.message : 'حدث خطأ. حاول مرة أخرى.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (infoError) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-3">
        <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
        <p className="text-sm font-bold text-slate-800">{infoError}</p>
      </div>
    );
  }
  if (!info) {
    return <div className="max-w-md mx-auto px-4 py-16 text-center text-sm text-slate-500">جاري فتح الرابط...</div>;
  }
  if (!info.open && !isSubmitted) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-3">
        <Clock className="w-10 h-10 text-slate-400 mx-auto" />
        <h1 className="font-extrabold text-base text-[#1E3A5F]">{info.title}</h1>
        {info.state === 'ended' && <p className="font-extrabold text-sm text-red-700">انتهى وقت التسليم</p>}
        {info.state === 'not_started' && <p className="font-extrabold text-sm text-amber-700">لم يبدأ وقت التسليم بعد</p>}
        <p className="text-sm text-slate-600">
          {info.state === 'not_started' && info.opensAt
            ? `يفتح رابط ${info.kind === 'homework' ? 'الواجب' : 'الامتحان'} ${formatWhen(info.opensAt)}.`
            : info.closedMessage ?? `أغلق المدرّس التسليم لهذا ${info.kind === 'homework' ? 'الواجب' : 'الامتحان'}.`}
        </p>
      </div>
    );
  }

  if (isSubmitted) {
    return (
      <div className="max-w-md mx-auto px-4 py-12 text-center space-y-6">
        <div className="bg-white border border-emerald-200 rounded-3xl p-8 shadow-sm space-y-4">
          <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-10 h-10" />
          </div>
          <h2 className="text-2xl font-black text-[#1E3A5F]">
            {savedOffline ? (sentSummary.pages ? 'حُفظت ورقتك على جهازك' : 'حُفظت إجاباتك على جهازك') : sentSummary.pages ? 'وصلت ورقتك بنجاح ✓' : 'وصلت إجاباتك بنجاح ✓'}
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            {savedOffline ? (
              <>لا يوجد إنترنت الآن. ستُرسل تلقائياً عند عودة الاتصال، أبقِ هذه الصفحة مفتوحة أو افتحها لاحقاً من نفس الجهاز.</>
            ) : (
              <>
                شكراً {firstName}، استلمنا{' '}
                {sentSummary.answers > 0 && <strong>إجاباتك عن {sentSummary.answers} {sentSummary.answers === 1 ? 'سؤال' : 'أسئلة'}</strong>}
                {sentSummary.answers > 0 && sentSummary.pages > 0 && ' و'}
                {sentSummary.pages > 0 && <strong>{sentSummary.pages === 1 ? 'صفحة واحدة' : `${sentSummary.pages} صفحات`}</strong>}
                {' '}في <strong>{info.title}</strong>.
              </>
            )}
          </p>

          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs text-right space-y-1">
            <div className="font-bold flex items-center gap-1.5">
              <span>ماذا بعد التسليم؟</span>
            </div>
            <p className="text-[11px] text-emerald-800 leading-normal">
              يصحّح النظام إجاباتك، ثم يراجع المدرّس التصحيح ويعتمده، وبعدها تصل النتيجة لأهلك.
            </p>
          </div>

          <div className="pt-2">
            <button
              onClick={() => {
                setIsSubmitted(false);
                setPages([]);
                setExam((prev) => (prev ? { ...prev, sent: 'sent' } : prev));
              }}
              className="text-xs text-[#1E3A5F] hover:underline font-bold cursor-pointer"
            >
              تعديل وإعادة التسليم (يستبدل تسليمك السابق)
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-md mx-auto px-4 py-6 space-y-5 text-right">
      {/* Top Card: exam info */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="text-[10px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded">
              {info.kind === 'homework' ? 'الواجب' : 'الامتحان'}
            </span>
            <h1 className="font-extrabold text-base text-[#1E3A5F] mt-1 break-words">{info.title}</h1>
            <p className="text-xs text-slate-500 font-medium">{info.organizationName}</p>
            {info.closesAt && (
              <p className="text-[11px] font-bold text-red-700 mt-1 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>آخر موعد للتسليم: {formatWhen(info.closesAt)}</span>
              </p>
            )}
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#E8F0F8] text-[#1E3A5F] flex items-center justify-center font-bold shrink-0">
            د✓
          </div>
        </div>
      </div>

      {isOffline && (
        <div className="flex items-center gap-2 bg-amber-50 p-2.5 rounded-xl text-xs text-amber-900 border border-amber-200">
          <WifiOff className="w-4 h-4 text-amber-600 shrink-0" />
          <span className="text-[11px]">لا يوجد إنترنت: إجاباتك محفوظة على جهازك، وعند الإرسال تُرسل تلقائياً عند عودة الاتصال.</span>
        </div>
      )}

      {minutesLeft !== null && minutesLeft >= 0 && minutesLeft < 10 && (
        <div className="flex items-center gap-2 bg-red-50 p-2.5 rounded-xl text-xs text-red-800 border border-red-200 font-bold">
          <Clock className="w-4 h-4 shrink-0" />
          <span>{minutesLeft < 1 ? 'أقل من دقيقة على انتهاء الوقت! أرسل الآن.' : `باقي ${minutesLeft} ${minutesLeft <= 10 && minutesLeft >= 3 ? 'دقائق' : 'دقيقة'} على انتهاء الوقت. لا تنسَ الإرسال.`}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Step 1: Student enters their private 4-digit code */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
          <label htmlFor="student-code" className="block text-xs font-bold text-slate-800">
            {total > 0 && !ready ? 'اكتب رمزك الخاص (4 أرقام) حتى تُرسل إجاباتك:' : 'اكتب رمزك الخاص (4 أرقام):'}
          </label>
          <p className="text-[11px] text-slate-500 -mt-1">
            الرمز مكتوب على بطاقة رمزك أو على ورقة الإجابة، أو أرسله المدرّس لأهلك على واتساب.
          </p>
          {ready && (
            <div className="flex items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
              <span className="text-xs font-bold text-emerald-900 min-w-0 break-words">
                {exam ? `أهلاً ${exam.firstName} ✓` : 'رمزك مكتوب ✓'} <span dir="ltr" className="font-mono tabular-nums">{studentCodeInput}</span>
              </span>
              <button type="button" onClick={changeCode} className="text-[11px] font-bold text-[#1E3A5F] underline cursor-pointer shrink-0">
                تغيير الرمز
              </button>
            </div>
          )}
          <input
            id="student-code"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            hidden={ready}
            value={studentCodeInput}
            onChange={(e) => setStudentCodeInput(e.target.value.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[^0-9]/g, '').slice(0, 4))}
            className="w-full p-3 text-center bg-[#F7F8FA] border border-slate-300 rounded-xl font-bold text-xl tracking-[0.5em] tabular-nums focus:bg-white focus:border-[#1E3A5F] focus:outline-none"
            placeholder="••••"
            dir="ltr"
          />
          {opening && <p className="text-xs text-slate-500 text-center">لحظة، نفتح {what}…</p>}
          {codeError && (
            <p className="text-xs text-red-700 font-semibold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{codeError}</span>
            </p>
          )}

          {foundCode && (
            <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-3 text-center space-y-1">
              <div className="text-xs font-bold text-emerald-900">أهلاً {foundCode.firstName}، هذا رمزك:</div>
              <div dir="ltr" className="font-mono font-black text-3xl text-[#1E3A5F] tracking-[0.3em] tabular-nums">{foundCode.studentCode}</div>
              <div className="text-[11px] text-emerald-900 leading-relaxed">
                احفظه الآن: صوّر الشاشة أو اكتبه على دفترك. لن يظهر لك هنا مرة أخرى، وستحتاجه في كل واجب وامتحان. لا تعطه لأحد.
              </div>
            </div>
          )}

          {!foundCode && !findOpen && !ready && (
            <button type="button" onClick={() => setFindOpen(true)} className="text-xs font-bold text-[#1E3A5F] underline cursor-pointer">
              لا تعرف رمزك أو نسيته؟
            </button>
          )}

          {findOpen && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="text-xs font-bold text-slate-800">اعرف رمزك</div>
              <p className="text-[11px] text-slate-500">
                اكتب اسمك الثلاثي كما هو عند المدرّس. يظهر رمزك هنا مرة واحدة فقط.
              </p>
              <input
                type="text"
                autoComplete="name"
                value={findName}
                onChange={(e) => setFindName(e.target.value)}
                placeholder="اسمك الثلاثي، مثل: أحمد محمود المصري"
                className="w-full p-2.5 bg-white border border-slate-300 rounded-lg text-base focus:border-[#1E3A5F] focus:outline-none"
              />
              {findError && <p className="text-[11px] text-red-700 font-semibold">{findError}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void lookUpCode()}
                  disabled={finding}
                  className="flex-1 bg-[#1E3A5F] hover:bg-[#152a45] text-white py-2.5 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-60"
                >
                  {finding ? 'لحظة…' : 'اعرض رمزي'}
                </button>
                <button
                  type="button"
                  onClick={() => { setFindOpen(false); setFindError(null); }}
                  className="px-3 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-700 cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </div>
          )}
        </div>

        {exam?.sent === 'approved' && (
          <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-sm text-emerald-900 font-bold text-center">
            صحّح المدرّس تسليمك في هذا {what} واعتمده. تواصل معه إذا أردت تعديلاً.
          </div>
        )}

        {/* Step 2: the exam itself, answered right here */}
        {exam?.sent !== 'approved' && total > 0 && (
          <>
            {exam?.sent === 'sent' && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 leading-relaxed">
                سلّمت هذا {what} من قبل. إذا أرسلت من جديد يُستبدل تسليمك السابق.
              </div>
            )}
            <div className="flex items-start gap-2 p-3 bg-[#E8F0F8] rounded-xl text-xs text-[#1E3A5F] leading-relaxed">
              <PenLine className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                أجب هنا مباشرة. إذا كان سؤال يحتاج حلاً بخطوات أو رسماً، حلّه على ورقة وصوّرها بالأسفل. إجاباتك تُحفظ على جهازك أولاً بأول.
              </span>
            </div>
            <LinkExamQuestions questions={shownQuestions} language={exam?.language ?? info.language ?? 'ar'} answers={answers} onAnswer={setAnswer} />
            <p className="text-xs font-bold text-slate-600 text-center">
              أجبت عن {answerList.length} من {total}
            </p>
          </>
        )}

        {/* Step 3: Camera / Upload Pages (the whole paper, or the questions solved on paper) */}
        {(ready || total > 0) && exam?.sent !== 'approved' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-4">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-bold text-slate-800">
              {total > 0 ? 'حلّيت على ورقة؟ صوّرها (اختياري)' : 'صفحات الورقة المحلولة'} ({pages.length} من {maxPages}):
            </label>
            <span className="text-[10px] text-slate-500 shrink-0">صور واضحة</span>
          </div>
          {photosOnly && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
              لا يوجد إنترنت لفتح أسئلة {what}. صوّر ورقتك المحلولة وأرسلها، وتُرسل تلقائياً عند عودة الاتصال.
            </p>
          )}

          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void handleAddFiles(e.target.files); e.target.value = ''; }} />
          <input ref={filesRef} type="file" accept={PAGE_FILE_ACCEPT} multiple className="hidden" onChange={(e) => { void handleAddFiles(e.target.files); e.target.value = ''; }} />
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={pages.length >= maxPages}
              onClick={() => cameraRef.current?.click()}
              className="bg-[#1E3A5F] hover:bg-[#152a45] disabled:opacity-50 text-white p-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition-all shadow-xs active:scale-98"
            >
              <Camera className="w-5 h-5 text-emerald-400" />
              <span>صوّر صفحة</span>
            </button>
            <button
              type="button"
              disabled={pages.length >= maxPages}
              onClick={() => filesRef.current?.click()}
              className="bg-white border-2 border-dashed border-slate-300 disabled:opacity-50 text-slate-800 p-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
            >
              <Upload className="w-5 h-5 text-blue-600" />
              <span>صور أو ملف PDF</span>
            </button>
          </div>

          {/* Uploaded Pages List with reorder and delete */}
          <div className="space-y-3">
            {pages.map((p, idx) => (
              <div
                key={p.id}
                className="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-2 relative"
              >
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#1E3A5F] text-white flex items-center justify-center font-mono text-[10px] tabular-nums font-bold">
                      {idx + 1}
                    </span>
                    <span className="font-semibold text-slate-800">{p.name}</span>
                  </div>

                  {/* Actions: Reorder & Delete */}
                  <div className="flex items-center gap-1">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => handleMovePage(idx, 'up')}
                        className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                        title="تحريك لأعلى"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {idx < pages.length - 1 && (
                      <button
                        type="button"
                        onClick={() => handleMovePage(idx, 'down')}
                        className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                        title="تحريك لأسفل"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeletePage(p.id)}
                      className="p-1 text-red-500 hover:text-red-700 cursor-pointer"
                      title="حذف هذه الصفحة"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <img src={p.dataUrl} alt={`الصفحة ${idx + 1}`} className="w-full max-h-48 object-contain bg-white border border-slate-200 rounded-lg" />

                {/* Tilt / Dark Photo Warning (PDF requirement) */}
                {p.isDark && (
                  <div className="p-2 bg-amber-50 border border-amber-300 rounded-lg text-amber-800 text-[11px] flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>تنبيه: الصورة مظلمة — يفضّل إعادة التصوير في إضاءة أوضح لضمان دقة القراءة.</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        )}

        {confirmMissing && (
          <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-900 font-bold flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
            <span>
              لم تُجب عن {missing} من {total} {missing === 1 ? 'سؤال' : 'أسئلة'}. ارجع وأكملها، أو اضغط «إرسال على أي حال».
            </span>
          </div>
        )}

        {error && (
          <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={isSubmitting || !ready || exam?.sent === 'approved' || (!pages.length && !answerList.length)}
          className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white py-3.5 rounded-xl font-bold text-sm transition-all shadow-md cursor-pointer flex items-center justify-center gap-2"
        >
          {isSubmitting ? (
            <span>جارِ الرفع والتحقق...</span>
          ) : (
            <>
              <span>
                {!codeComplete
                  ? 'اكتب رمزك أولاً'
                  : !ready
                    ? opening ? 'لحظة…' : 'تأكد من رمزك'
                    : !pages.length && !answerList.length
                      ? exam && total > 0 ? 'أجب عن الأسئلة أو أضف صورة ورقتك' : 'أضف صورة ورقتك'
                      : confirmMissing ? 'إرسال على أي حال' : 'إرسال للمدرّس'}
              </span>
              <Check className="w-4 h-4" />
            </>
          )}
        </button>

        <p className="text-[11px] text-slate-400 text-center">
          بالضغط على إرسال، تُرسل إجاباتك لنظام التصحيح وتُسجل تحت اسمك ورمزك.
        </p>
      </form>
    </div>
  );
};
