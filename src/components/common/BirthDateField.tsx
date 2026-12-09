import React from 'react';
import { Cake } from 'lucide-react';

// Optional birth date (sign-up and «بياناتي»), so the Dequa team can send a
// birthday greeting. Font size 16px on phones so iPhone doesn't zoom in.
export const BirthDateField: React.FC<{ value: string; onChange: (v: string) => void; className?: string }> = ({ value, onChange, className = '' }) => (
  <div className={className}>
    <label className="block font-bold text-slate-700 mb-1">
      تاريخ الميلاد <span className="font-normal text-slate-500">(اختياري)</span>
    </label>
    <div className="flex items-center gap-2">
      <input
        type="date"
        dir="ltr"
        min="1930-01-01"
        max="2010-12-31"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="flex-1 min-w-0 p-2.5 bg-[#F7F8FA] border border-slate-300 rounded-xl text-slate-900 text-base sm:text-xs text-right"
      />
      {value && (
        <button type="button" onClick={() => onChange('')} className="text-[11px] text-slate-500 hover:text-rose-600 shrink-0">
          مسح
        </button>
      )}
    </div>
    <p className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
      <Cake className="w-3 h-3" /> لنهنّئك في يوم ميلادك. لا يظهر لأحد غير فريق دقة.
    </p>
  </div>
);
