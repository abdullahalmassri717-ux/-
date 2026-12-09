// «طباعة / PDF» for a one-page sheet (invoice, receipt voucher, statement).
// Computer: the browser's print. iPhone/iPad: print often does nothing (above
// all in the home-screen app), so the sheet is drawn into a real PDF file in the
// background as soon as it opens, and the tap opens the share sheet (Print,
// Save to Files, WhatsApp…). The share sheet needs a fresh tap, which is why
// the file is ready before the tap.
import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Printer, Share2 } from 'lucide-react';
import { isAppleMobile, pagesToPdf, sharePdf } from '../../lib/pagesToPdf';
import { notify } from '../../lib/notify';

export const SheetPdfButton: React.FC<{
  target: React.RefObject<HTMLElement | null>;
  /** Latin file name (some browsers drop an Arabic one). */
  fileName: string;
  /** Re-draw the file when this changes (e.g. after data loads). */
  version?: string;
  className?: string;
}> = ({ target, fileName, version = '', className = '' }) => {
  const apple = useMemo(isAppleMobile, []);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!apple) return;
    let alive = true;
    setBlob(null);
    setFailed(false);
    // Let the sheet finish laying out (fonts, logo) first.
    const t = setTimeout(async () => {
      const el = target.current;
      if (!el) return;
      // Draw a copy laid out off screen at a paper-like width (no rounded corners,
      // shadow or buttons), so the file fills an A4 page width.
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;top:0;left:-30000px;pointer-events:none;';
      const copy = el.cloneNode(true) as HTMLElement;
      copy.classList.add('pdf-sheet');
      holder.appendChild(copy);
      document.body.appendChild(holder);
      try {
        const b = await pagesToPdf([copy], { marginMm: 12, scale: 2 });
        if (alive) setBlob(b);
      } catch {
        if (alive) setFailed(true);
      } finally {
        holder.remove();
      }
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [apple, target, version]);

  const base = `bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 px-4 py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-60 ${className}`;
  if (!apple || failed) {
    return (
      <button onClick={() => window.print()} className={base}>
        <Printer className="w-4 h-4" /> طباعة / PDF
      </button>
    );
  }
  return (
    <button
      disabled={!blob}
      onClick={async () => {
        if (!blob) return;
        const r = await sharePdf(blob, fileName, true);
        if (r === 'downloaded') notify('تم تنزيل ملف PDF. افتحه من «التنزيلات» ثم اختر طباعة أو مشاركة.', 'success');
      }}
      className={base}
    >
      {blob ? <Share2 className="w-4 h-4" /> : <Loader2 className="w-4 h-4 animate-spin" />}
      {blob ? 'حفظ / طباعة PDF' : 'تجهيز PDF…'}
    </button>
  );
};
