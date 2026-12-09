// A receipt voucher (سند قبض) for one confirmed payment of a teacher or school
// to the platform: numbered, amount in figures and words, what is left on the
// invoice and on the whole account. Opened by the platform admin (finance) and
// by the organization's owner from «الاشتراك والفواتير».
import React, { useRef } from 'react';
import { MessageCircle } from 'lucide-react';
import { METHOD_TEXT, whatsappLink, type PaymentVoucher } from '../../data/billing';
import { amountInWords } from '../../lib/arabicAmount';
import { SheetPdfButton } from './SheetPdfButton';

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const day = (d: string | null) => {
  if (!d) return '—';
  try {
    return new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
  } catch {
    return d;
  }
};
export const voucherNumber = (n: number | null) => (n === null ? '—' : String(n).padStart(6, '0'));

export interface Currency {
  code: string;
  symbol: string;
  name?: string;
}

/** Text of the voucher for WhatsApp. */
export function voucherMessage(v: PaymentVoucher, cur: Currency): string {
  const left = v.balanceAfter ?? 0;
  const account = v.accountBalanceAfter;
  return [
    `سند قبض رقم ${voucherNumber(v.voucherNo)} — منصة دقة`,
    v.voidedAt ? `⚠️ هذا السند ملغى${v.voidReason ? `: ${v.voidReason}` : ''}` : '',
    `وصلنا من: ${v.orgName}`,
    `مبلغ: ${fmt(v.amount)} ${cur.symbol}`,
    `(${amountInWords(v.amount, cur.code, cur.name)})`,
    `وذلك عن: الفاتورة ${v.invoiceNumber}`,
    `طريقة الدفع: ${METHOD_TEXT[v.method] ?? v.method}${v.reference ? ` · ${v.reference}` : ''}`,
    `التاريخ: ${day(v.paidOn)}`,
    left > 0 ? `المتبقي على الفاتورة: ${fmt(left)} ${cur.symbol}` : 'الفاتورة مدفوعة بالكامل.',
    account !== null && account > 0 && account !== left ? `المتبقي على كل الحساب: ${fmt(account)} ${cur.symbol}` : '',
    'شكراً لكم.',
  ]
    .filter(Boolean)
    .join('\n');
}

export const PaymentVoucherSheet: React.FC<{
  voucher: PaymentVoucher;
  currency: Currency;
  /** Owner's phone: shows the WhatsApp button (admin side). */
  phone?: string;
  onClose: () => void;
}> = ({ voucher: v, currency: cur, phone, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const left = v.balanceAfter ?? Math.max(0, v.invoiceAmount - v.amount);
  const wa = phone ? whatsappLink(phone, voucherMessage(v, cur)) : null;
  const row = (label: string, value: React.ReactNode, strong = false) => (
    <div className="flex justify-between items-start gap-3">
      <span className="text-slate-500 shrink-0">{label}</span>
      <span className={`text-left ${strong ? 'font-bold text-slate-900' : 'font-medium text-slate-800'}`}>{value}</span>
    </div>
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div ref={ref} className="print-area relative bg-white rounded-3xl max-w-lg w-full shadow-2xl overflow-hidden border border-slate-200 my-auto text-right">
        <div className="bg-[#1E3A5F] text-white p-5 flex items-center justify-between border-b-4 border-emerald-500">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/dequa-logo.png" alt="" className="w-9 h-9 rounded-lg bg-white p-1 shrink-0" />
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm sm:text-base">سند قبض</h3>
              <p className="text-[11px] text-blue-200">منصة دقة · dequa.study</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="print:hidden w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center text-sm font-bold shrink-0"
            aria-label="إغلاق"
          >
            ✕
          </button>
        </div>

        {v.voidedAt && (
          <div className="bg-rose-50 border-b border-rose-200 text-rose-800 text-xs font-bold p-3 text-center">
            هذا السند ملغى{v.voidReason ? `: ${v.voidReason}` : ''}
          </div>
        )}

        <div className={`p-5 sm:p-6 space-y-3 text-xs ${v.voidedAt ? 'opacity-60' : ''}`}>
          <div className="flex items-center justify-between bg-slate-50 p-3 rounded-xl border border-slate-200">
            <div>
              <span className="text-[10px] text-slate-500 block">رقم السند</span>
              <span className="font-mono font-bold text-[#1E3A5F] text-base">{voucherNumber(v.voucherNo)}</span>
            </div>
            <div className="text-left">
              <span className="text-[10px] text-slate-500 block">التاريخ</span>
              <span className="font-semibold text-slate-800">{day(v.paidOn)}</span>
            </div>
          </div>

          {row('وصلنا من:', <span className="text-sm">{v.orgName}</span>, true)}

          <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-emerald-800">مبلغ وقدره:</span>
              <strong className="text-lg font-mono font-black text-emerald-700">
                {fmt(v.amount)} {cur.symbol}
              </strong>
            </div>
            <p className="text-[11px] text-emerald-900 font-medium leading-relaxed">{amountInWords(v.amount, cur.code, cur.name)}</p>
          </div>

          {row('وذلك عن:', <>الفاتورة <span className="font-mono">{v.invoiceNumber}</span></>)}
          {row('طريقة الدفع:', <>{METHOD_TEXT[v.method] ?? v.method}{v.reference ? <span className="block font-mono text-[10px] text-slate-500" dir="ltr">{v.reference}</span> : null}</>)}

          <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
            <div className="flex justify-between p-2.5">
              <span className="text-slate-500">قيمة الفاتورة</span>
              <span className="font-mono">{fmt(v.invoiceAmount)} {cur.symbol}</span>
            </div>
            <div className="flex justify-between p-2.5">
              <span className="text-slate-500">المتبقي على الفاتورة بعد هذه الدفعة</span>
              <span className={`font-mono font-bold ${left > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                {left > 0 ? `${fmt(left)} ${cur.symbol}` : 'لا شيء ✓'}
              </span>
            </div>
            {v.accountBalanceAfter !== null && v.accountBalanceAfter !== left && (
              <div className="flex justify-between p-2.5">
                <span className="text-slate-500">{v.accountBalanceAfter < 0 ? 'رصيد لكم في الحساب' : 'المتبقي على كل الحساب'}</span>
                <span className="font-mono font-bold text-slate-800">
                  {fmt(Math.abs(v.accountBalanceAfter))} {cur.symbol}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-end justify-between pt-3">
            <div className="text-[10px] text-slate-400">صدر إلكترونياً من منصة دقة، ولا يحتاج توقيعاً.</div>
            <div className="text-center">
              <img src="/dequa-logo.png" alt="" className="w-10 h-10 mx-auto opacity-80" />
              <span className="text-[10px] text-slate-500">الإدارة المالية</span>
            </div>
          </div>
        </div>

        <div className="print:hidden p-4 bg-slate-50 border-t border-slate-200 flex items-center gap-2">
          {wa && (
            <a
              href={wa}
              target="_blank"
              rel="noreferrer"
              className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl font-bold text-xs flex items-center justify-center gap-2"
            >
              <MessageCircle className="w-4 h-4" /> إرسال على واتساب
            </a>
          )}
          <SheetPdfButton target={ref} fileName={`daqa-receipt-${voucherNumber(v.voucherNo)}.pdf`} version={`${v.id}:${v.voidedAt ?? ''}`} className={wa ? '' : 'flex-1'} />
        </div>
      </div>
    </div>
  );
};
