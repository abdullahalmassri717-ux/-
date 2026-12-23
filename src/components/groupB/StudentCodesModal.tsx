import React, { useMemo, useRef, useState } from 'react';
import { WhatsAppOtherCode } from '../common/WhatsAppOtherCode';
import { createPortal } from 'react-dom';
import { KeyRound, Loader2, MessageCircle, Printer, Share2, X } from 'lucide-react';
import type { StudentRow } from '../../data/types';
import { useData, errorMessage } from '../../data/DataContext';
import { notify } from '../../lib/notify';
import { toInternationalPhone } from '../../lib/phone';
import { isAppleMobile, pagesToPdf, sharePdf } from '../../lib/pagesToPdf';

/**
 * How a student learns their private 4-digit code, so they can hand in homework
 * from the submission link (/s/<code>):
 *  - printed code cards (cut out and handed in class), or
 *  - a private WhatsApp message to each parent, from the teacher's own phone.
 * The codes are never shared as one list: each student sees only their own.
 */

// The printable area of an A4 page inside the 12 mm print margin (index.css @page).
const PAGE_W = 186;
const PAGE_H = 273;
const COLS = 2;
const ROWS = 6;
const PER_PAGE = COLS * ROWS;

export const codeMessage = (name: string, code: string) =>
  `السلام عليكم، رمز الطالب ${name.split(' ')[0]} الخاص في منصة دقة هو: ${code}\n` +
  'يكتبه عند تسليم الواجب من الرابط الذي يرسله المدرّس. الرجاء عدم مشاركة الرمز مع أحد.';

const CodeCard: React.FC<{ student: StudentRow; orgName: string; groupLabel: string }> = ({ student, orgName, groupLabel }) => (
  <div
    className="flex flex-col justify-between text-right font-sans"
    style={{ width: `${PAGE_W / COLS}mm`, height: `${PAGE_H / ROWS}mm`, padding: '4mm 5mm', border: '0.3mm dashed #94a3b8', boxSizing: 'border-box' }}
  >
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="font-bold text-slate-900 leading-tight" style={{ fontSize: '12pt' }}>{student.name}</div>
        <div className="text-slate-500 leading-tight" style={{ fontSize: '8pt' }}>{[orgName, groupLabel].filter(Boolean).join(' · ')}</div>
      </div>
      <div className="font-bold text-[#1E3A5F] shrink-0" style={{ fontSize: '9pt' }}>دقة</div>
    </div>
    <div className="flex items-center justify-center gap-2">
      <span className="text-slate-600" style={{ fontSize: '9pt' }}>رمزك:</span>
      <span dir="ltr" className="font-mono font-black text-[#1E3A5F] tracking-[0.25em]" style={{ fontSize: '24pt' }}>{student.studentCode}</span>
    </div>
    <div className="text-slate-600 leading-snug" style={{ fontSize: '7.5pt' }}>
      اكتب هذا الرمز عند تسليم الواجب من الرابط الذي يرسله المدرّس. احتفظ به ولا تعطه لأحد.
    </div>
  </div>
);

export const StudentCodesModal: React.FC<{
  students: StudentRow[];
  orgName: string;
  groupLabel: (st: StudentRow) => string;
  title: string;
  onClose: () => void;
}> = ({ students, orgName, groupLabel, title, onClose }) => {
  const appleMobile = useMemo(isAppleMobile, []);
  const portalRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [pdfReady, setPdfReady] = useState<{ blob: Blob; name: string } | null>(null);
  const [sent, setSent] = useState<string[]>([]);
  // «نسيت رمزي؟» on the link works once per student; the teacher can allow it again.
  const store = useData();
  const [reopened, setReopened] = useState<string[]>([]);
  const allowAgain = async (st: StudentRow) => {
    try {
      await store.updateStudent(st.id, { allowCodeByName: true });
      setReopened((r) => [...r, st.id]);
      notify(`يقدر ${st.name.split(' ')[0]} يعرف رمزه باسمه من الرابط مرة ثانية.`, 'success');
    } catch (e) {
      notify(errorMessage(e, 'تعذّر الحفظ. حاول مرة أخرى.'), 'warning');
    }
  };

  const pages = useMemo(() => {
    const out: StudentRow[][] = [];
    for (let i = 0; i < students.length; i += PER_PAGE) out.push(students.slice(i, i + PER_PAGE));
    return out;
  }, [students]);

  const makePdf = async () => {
    const root = portalRef.current;
    if (!root || busy) return;
    setPdfReady(null);
    root.classList.add('pdf-render');
    try {
      const els = Array.from(root.querySelectorAll<HTMLElement>('.print-page'));
      setBusy({ done: 0, total: els.length });
      const blob = await pagesToPdf(els, { marginMm: 12, onProgress: (done, total) => setBusy({ done, total }) });
      setPdfReady({ blob, name: 'daqa-student-codes.pdf' });
    } catch (e) {
      notify(e instanceof Error ? e.message : 'تعذّر تجهيز ملف PDF.', 'warning');
    } finally {
      root.classList.remove('pdf-render');
      setBusy(null);
    }
  };

  const printCards = () => {
    if (!students.length) return notify('لا يوجد طلاب هنا بعد.', 'warning');
    // iPhone/iPad: the browser's print often does nothing, so we make a PDF file instead.
    if (appleMobile) return void makePdf();
    window.print();
  };

  const sharePdfFile = async () => {
    if (!pdfReady) return;
    const r = await sharePdf(pdfReady.blob, pdfReady.name, true);
    if (r === 'downloaded') notify('تم تنزيل الملف. افتحه من «التنزيلات» ثم اختر طباعة.', 'success');
  };

  const waLink = (st: StudentRow) => {
    const intl = st.parentPhone ? toInternationalPhone(st.parentPhone) : null;
    return intl ? `https://wa.me/${intl.slice(1)}?text=${encodeURIComponent(codeMessage(st.name, st.studentCode))}` : null;
  };
  const withPhone = students.filter((st) => waLink(st)).length;

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div
        className="bg-white w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl p-5 space-y-4 text-right"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-[#1E3A5F] flex items-center gap-1.5">
              <KeyRound className="w-4 h-4" /> رموز الطلاب للتسليم
            </h3>
            <p className="text-[11px] text-slate-500">{title} · عدد الطلاب: {students.length}</p>
          </div>
          <button onClick={onClose} aria-label="إغلاق" className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-700 leading-relaxed bg-blue-50 border border-blue-200 rounded-xl p-3">
          لما يفتح الطالب رابط الواجب، بيكتب رمزه الخاص (4 أرقام) بدل اسمه. أعطِ كل طالب رمزه مرة وحدة، وبيضل نفس الرمز لكل الواجبات والمواد.
          كل طالب بيوصله رمزه هو فقط.
          وأول مرة بيقدر الطالب يعرف رمزه من الرابط نفسه بكتابة اسمه الكامل. بعد هيك لازم يستخدم الرمز، وإذا نسيه بتسمحله مرة ثانية من هون.
        </p>

        {/* Way 1: printed cards */}
        <div className="border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="text-xs font-bold text-slate-800">١. اطبع بطاقات الرموز ووزّعها بالحصة</div>
          <p className="text-[11px] text-slate-500">بطاقة صغيرة لكل طالب فيها اسمه ورمزه ({PER_PAGE} بطاقة بالصفحة). قصّها ووزّعها.</p>
          <button
            onClick={printCards}
            disabled={!!busy || !students.length}
            className="w-full bg-[#1E3A5F] hover:bg-[#152a45] text-white py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
            <span>{busy ? `يُجهَّز الملف… ${busy.done} / ${busy.total}` : `طباعة / حفظ PDF (${pages.length} صفحة)`}</span>
          </button>
          {!appleMobile && (
            <button
              onClick={() => void makePdf()}
              disabled={!!busy || !students.length}
              className="w-full bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              تجهيز ملف PDF لإرساله أو حفظه
            </button>
          )}
          {pdfReady && (
            <button
              onClick={() => void sharePdfFile()}
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Share2 className="w-4 h-4" />
              <span>الملف جاهز: طباعة / مشاركة</span>
            </button>
          )}
        </div>

        {/* Way 2: private WhatsApp to each parent */}
        <div className="border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="text-xs font-bold text-slate-800">٢. أو أرسل لكل ولي أمر رمز الطالب على واتساب</div>
          <p className="text-[11px] text-slate-500">
            رسالة خاصة من جوالك لكل ولي أمر لحاله ({withPhone} من {students.length} عندهم رقم). لا ترسل الرموز بقروب الصف.
          </p>
          <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {students.map((st) => {
              const link = waLink(st);
              return (
                <li key={st.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">{st.name}</div>
                    <div className="text-[10px] text-slate-500">
                      رمز: <span className="font-mono tabular-nums">{st.studentCode}</span>
                      {groupLabel(st) ? ` · ${groupLabel(st)}` : ''}
                    </div>
                    {st.codeKnown && !reopened.includes(st.id) && (
                      <div className="text-[10px] text-emerald-700">
                        عرف رمزه ✓{' '}
                        <button type="button" onClick={() => void allowAgain(st)} className="underline font-bold text-[#1E3A5F] cursor-pointer">
                          نسيه؟ اسمح له يعرفه باسمه مرة ثانية
                        </button>
                      </div>
                    )}
                  </div>
                  {link ? (
                    <div className="shrink-0 flex items-center gap-1">
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setSent((s) => (s.includes(st.id) ? s : [...s, st.id]))}
                      className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${
                        sent.includes(st.id) ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-[#25D366] text-white'
                      }`}
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      {sent.includes(st.id) ? 'أُرسل ✓' : 'أرسل'}
                    </a>
                    <WhatsAppOtherCode small phone={st.parentPhone} text={codeMessage(st.name, st.studentCode)} />
                    </div>
                  ) : (
                    <span className="shrink-0 text-[10px] text-slate-400">لا يوجد رقم ولي أمر</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {/* The cards themselves, shown only when printing (or drawn into the PDF). */}
      {createPortal(
        <div ref={portalRef} className="print-area print-only print-portal" dir="rtl">
          {pages.map((list, p) => (
            <div key={p} className="print-page bg-white" style={{ width: `${PAGE_W}mm`, height: `${PAGE_H}mm` }}>
              <div className="flex flex-wrap" style={{ width: `${PAGE_W}mm` }}>
                {list.map((st) => (
                  <CodeCard key={st.id} student={st} orgName={orgName} groupLabel={groupLabel(st)} />
                ))}
              </div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
};
