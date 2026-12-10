import React from 'react';
import { Plus } from 'lucide-react';
import { marksWord } from '../../../supabase/functions/_shared/examSections.ts';

/** What the box needs from groupSections() (examSections.ts). */
export interface MainQuestionView {
  label: string;
  section: string;
  heading: string;
  passage: string;
  total: number;
  english: boolean;
  itemCount: number;
}

/** «البند 2» inside a main question with several items, or «السؤال الثالث» when it stands alone. */
export const itemLabel = (m: { label: string; items: unknown[] }, branch: number) =>
  m.items.length > 1 ? `البند ${branch}` : m.label;

/**
 * One main question as it will look on the printed paper: «السؤال الأول:» with
 * its instruction, the marks, the shared passage once, and its items inside.
 * With onSectionChange the instruction is edited once for all its items.
 */
export const MainQuestionBox: React.FC<{
  main: MainQuestionView;
  /** The instruction exactly as typed (untrimmed), for the edit box. */
  sectionValue?: string;
  onSectionChange?: (text: string) => void;
  onAddItem?: () => void;
  /** Extra buttons next to the marks (e.g. move up/down). */
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ main: m, sectionValue, onSectionChange, onAddItem, actions, children }) => (
  <section className="rounded-2xl border-2 border-[#1E3A5F]/15 bg-[#1E3A5F]/[0.03] p-2 sm:p-3 space-y-3">
    <div className="px-1.5 pt-1 space-y-2" dir={m.english ? 'ltr' : undefined}>
      <div className="flex items-start justify-between gap-2 text-sm text-[#1E3A5F]">
        <span className="min-w-0 break-words">
          <strong className="font-black">{m.label}:</strong>
          {m.heading && !onSectionChange && <span className="font-bold"> {m.heading}</span>}
          {m.itemCount > 1 && <span className="text-[11px] font-bold text-slate-500"> · {m.itemCount === 2 ? 'بندان' : `${m.itemCount} بنود`}</span>}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          <span className="text-xs font-bold">({marksWord(m.total, m.english)})</span>
          {actions}
        </span>
      </div>
      {onSectionChange ? (
        <div className="text-xs" dir="rtl">
          <label className="block text-slate-700 font-bold mb-1">تعليمات السؤال (تُكتب مرة واحدة لكل بنوده)</label>
          <textarea
            rows={(sectionValue ?? m.section).includes('\n') ? 4 : 1}
            dir="auto"
            value={sectionValue ?? m.section}
            aria-label={`تعليمات ${m.label}`}
            maxLength={4000}
            onChange={(e) => onSectionChange(e.target.value)}
            placeholder="مثلاً: اختر رمز الإجابة الصحيحة فيما يأتي:"
            className="w-full p-2 bg-white border border-slate-300 rounded-lg"
          />
          <span className="text-[11px] text-slate-500 leading-relaxed">
            السطر الأول هو التعليمات، وتحته نص القطعة أو المعطيات المشتركة إن وجدت.
          </span>
        </div>
      ) : (
        m.passage && (
          <p dir="auto" className="text-xs text-slate-800 bg-white rounded-xl border border-slate-200 p-3 leading-relaxed whitespace-pre-wrap break-words">
            {m.passage}
          </p>
        )
      )}
    </div>
    <div className={`space-y-3 ${m.itemCount > 1 ? 'sm:pr-3 sm:border-r-2 sm:border-[#1E3A5F]/15' : ''}`}>{children}</div>
    {onAddItem && (
      <button
        type="button"
        onClick={onAddItem}
        className="w-full border border-dashed border-[#1E3A5F]/30 bg-white hover:bg-[#E8F0F8] text-[#1E3A5F] py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Plus className="w-4 h-4" />
        <span>إضافة بند لهذا السؤال</span>
      </button>
    )}
  </section>
);

/** Turns a groupSections() main question into the box's view. */
export const viewOf = (m: { label: string; section: string; heading: string; passage: string; total: number; english: boolean; items: unknown[] }): MainQuestionView => ({
  label: m.label,
  section: m.section,
  heading: m.heading,
  passage: m.passage,
  total: m.total,
  english: m.english,
  itemCount: m.items.length,
});
