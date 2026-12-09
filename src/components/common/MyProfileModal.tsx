import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { notify } from '../../lib/notify';
import { BirthDateField } from './BirthDateField';

// «بياناتي»: the signed-in person edits their own name and (optional) birth date.
export const MyProfileModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const auth = useAuth();
  const [name, setName] = useState(auth.profile?.fullName ?? '');
  const [birthDate, setBirthDate] = useState(auth.profile?.birthDate ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!name.trim()) return setError('اكتب اسمك.');
    setBusy(true);
    setError(null);
    const err = await auth.updateProfile({ fullName: name, birthDate: birthDate || null });
    setBusy(false);
    if (err) return setError(err);
    notify('حُفظت بياناتك.', 'success');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-3" onClick={onClose}>
      <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-3 text-right text-xs shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-bold text-base text-[#1E3A5F]">بياناتي</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700" aria-label="إغلاق">
            <X className="w-5 h-5" />
          </button>
        </div>
        {error && <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-xl text-amber-900">{error}</div>}
        <div>
          <label className="block font-bold text-slate-700 mb-1">الاسم الكامل</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full p-2.5 bg-[#F7F8FA] border border-slate-300 rounded-xl font-bold text-slate-900 text-base sm:text-xs"
          />
        </div>
        <div className="text-slate-600">
          رقمك: <span dir="ltr" className="font-bold tabular-nums">{auth.profile?.phone ?? '—'}</span>
        </div>
        <BirthDateField value={birthDate} onChange={setBirthDate} />
        <div className="flex gap-2 pt-1">
          <button onClick={save} disabled={busy} className="bg-[#1E3A5F] text-white rounded-xl px-4 py-2 font-bold disabled:opacity-50">
            {busy ? 'جارٍ الحفظ…' : 'حفظ'}
          </button>
          <button onClick={onClose} className="text-slate-600 px-4 py-2">
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
};
