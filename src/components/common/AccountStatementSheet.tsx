// Account statement (كشف حساب) of a teacher or school with the platform:
// every invoice (owed) and payment (paid, with its voucher number), and what is
// left after each line. Opened by the platform admin and by the org's owner.
import React, { useEffect, useRef, useState } from 'react';
import { Loader2, MessageCircle } from 'lucide-react';
import { WhatsAppOtherCode } from './WhatsAppOtherCode';
import { whatsappLink, type AccountStatement } from '../../data/billing';
import { SheetPdfButton } from './SheetPdfButton';
import { voucherNumber, type Currency } from './PaymentVoucherSheet';

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const day = (d: string | null) => {
  if (!d) return '—';
  try {
    return new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return d;
  }
};

export function statementMessage(s: AccountStatement, cur: Currency): string {
  return [
    `كشف حساب منصة دقة — ${s.orgName}`,
    `مجموع الفواتير: ${fmt(s.invoiced)} ${cur.symbol}`,
    `المدفوع: ${fmt(s.paid)} ${cur.symbol}`,
    s.balance > 0 ? `المتبقي عليكم: ${fmt(s.balance)} ${cur.symbol}` : s.balance < 0 ? `رصيد لكم: ${fmt(-s.balance)} ${cur.symbol}` : 'لا يوجد مبلغ متبقٍ. شكراً لكم.',
  ].join('\n');
}

export const AccountStatementSheet: React.FC<{
  load: () => Promise<AccountStatement>;
  currency: Currency;
  phone?: string;
  onClose: () => void;
}> = ({ load, currency: cur, phone, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<AccountStatement | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    load()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'تعذّر تحميل كشف الحساب.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const wa = phone && data ? whatsappLink(phone, statementMessage(data, cur)) : null;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div ref={ref} className="print-area bg-white rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden border border-slate-200 my-auto text-right">
        <div className="bg-[#1E3A5F] text-white p-5 flex items-center justify-between border-b-4 border-emerald-500">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/dequa-logo.png" alt="" className="w-9 h-9 rounded-lg bg-white p-1 shrink-0" />
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm sm:text-base">كشف حساب</h3>
              <p className="text-[11px] text-blue-200 truncate">{data?.orgName ?? '…'} · حتى {day(today)}</p>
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

        <div className="p-4 sm:p-6 space-y-4 text-xs">
          {error ? (
            <p className="text-rose-700">{error}</p>
          ) : !data ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                  <span className="block text-[10px] text-slate-500">مجموع الفواتير</span>
                  <strong className="font-mono text-sm">{fmt(data.invoiced)}</strong>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
                  <span className="block text-[10px] text-emerald-800">المدفوع</span>
                  <strong className="font-mono text-sm text-emerald-700">{fmt(data.paid)}</strong>
                </div>
                <div className={`rounded-xl p-2.5 border ${data.balance > 0 ? 'bg-rose-50 border-rose-200' : 'bg-blue-50 border-blue-200'}`}>
                  <span className={`block text-[10px] ${data.balance > 0 ? 'text-rose-800' : 'text-blue-800'}`}>{data.balance < 0 ? 'رصيد لكم' : 'الباقي'}</span>
                  <strong className={`font-mono text-sm ${data.balance > 0 ? 'text-rose-700' : 'text-blue-800'}`}>
                    {fmt(Math.abs(data.balance))} {cur.symbol}
                  </strong>
                </div>
              </div>

              {!data.entries.length ? (
                <p className="text-slate-500 text-center py-4">لا توجد فواتير أو دفعات بعد.</p>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-right text-[11px]">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="p-2">التاريخ</th>
                        <th className="p-2">البيان</th>
                        <th className="p-2 text-center">عليه</th>
                        <th className="p-2 text-center">له</th>
                        <th className="p-2 text-center">الباقي</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.entries.map((e, i) => (
                        <tr key={i} className={e.kind === 'payment' ? 'bg-emerald-50/40' : ''}>
                          <td className="p-2 whitespace-nowrap">{day(e.date)}</td>
                          <td className="p-2">
                            {e.kind === 'invoice' ? (
                              <>
                                فاتورة <span className="font-mono">{e.invoiceNumber}</span>
                                {e.note && <span className="block text-[10px] text-slate-500">{e.note}</span>}
                              </>
                            ) : (
                              <>
                                دفعة · سند <span className="font-mono">{voucherNumber(e.voucherNo)}</span>
                                <span className="block text-[10px] text-slate-500">
                                  على <span className="font-mono">{e.invoiceNumber}</span>
                                </span>
                              </>
                            )}
                          </td>
                          <td className="p-2 text-center font-mono">{e.debit ? fmt(e.debit) : ''}</td>
                          <td className="p-2 text-center font-mono text-emerald-700">{e.credit ? fmt(e.credit) : ''}</td>
                          <td className={`p-2 text-center font-mono font-bold ${e.balance > 0 ? 'text-rose-700' : 'text-slate-700'}`}>{fmt(e.balance)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-[10px] text-slate-400">المبالغ بـ{cur.name || cur.symbol}. «الباقي» هو المبلغ المتبقي على الحساب بعد كل حركة.</p>
            </>
          )}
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
          {wa && <WhatsAppOtherCode phone={phone} text={statementMessage(data!, cur)} />}
          {data && <SheetPdfButton target={ref} fileName="daqa-account-statement.pdf" version={String(data.entries.length)} className={wa ? '' : 'flex-1'} />}
        </div>
      </div>
    </div>
  );
};
