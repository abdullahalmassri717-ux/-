// The exam inside the student link (/s/<code>): the same main questions and
// items as the printed paper, each with a place to answer right in the page.
// Multiple choice = tap a choice, true/false = ✓ / ✗ (with an optional
// correction), everything else = a text box. Questions the student solves on
// paper (problems, drawings) can be photographed below instead.
import React from 'react';
import { AutoGrowTextarea } from '../common/AutoGrowTextarea';
import type { LinkQuestion } from '../../lib/studentLink';
import { groupSections, kindOfHeading, marksWord, splitChoices } from '../../../supabase/functions/_shared/examSections.ts';

/** A true/false answer is stored as «✓» or «✗ correction». */
export function splitTrueFalse(answer: string): { mark: '✓' | '✗' | ''; fix: string } {
  const a = answer.trim();
  if (a.startsWith('✓')) return { mark: '✓', fix: '' };
  if (a.startsWith('✗')) return { mark: '✗', fix: a.slice(1).replace(/^\s*[—-]?\s*/, '') };
  return { mark: '', fix: '' };
}

const joinTrueFalse = (mark: '✓' | '✗', fix: string) => (mark === '✗' && fix.trim() ? `✗ — ${fix.trim()}` : mark);

const INPUT = 'w-full p-3 bg-white border border-slate-300 rounded-xl text-base leading-relaxed focus:border-[#1E3A5F] focus:outline-none';

const Item: React.FC<{
  q: LinkQuestion;
  kind: ReturnType<typeof kindOfHeading>;
  english: boolean;
  value: string;
  onChange: (v: string) => void;
}> = ({ q, kind, english, value, onChange }) => {
  const { stem, choices } = q.type === 'multiple_choice' ? splitChoices(q.text) : { stem: q.text, choices: [] as string[] };
  if (choices.length) {
    return (
      <div className="space-y-2">
        {stem && <p dir="auto" className="text-[15px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">{stem}</p>}
        <div className="grid gap-2" role="radiogroup">
          {choices.map((c) => {
            const on = value === c;
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onChange(on ? '' : c)}
                dir="auto"
                className={`w-full p-3 rounded-xl border-2 text-[15px] text-start break-words cursor-pointer transition-colors ${
                  on ? 'border-[#1E3A5F] bg-[#E8F0F8] font-bold text-[#1E3A5F]' : 'border-slate-200 bg-white text-slate-800'
                }`}
              >
                {c}
              </button>
            );
          })}
        </div>
      </div>
    );
  }
  if (kind === 'true_false') {
    const { mark, fix } = splitTrueFalse(value);
    return (
      <div className="space-y-2">
        <p dir="auto" className="text-[15px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">{stem}</p>
        <div className="grid grid-cols-2 gap-2">
          {(['✓', '✗'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onChange(mark === m ? '' : joinTrueFalse(m, fix))}
              className={`p-3 rounded-xl border-2 text-base font-black cursor-pointer ${
                mark === m
                  ? m === '✓'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                    : 'border-red-600 bg-red-50 text-red-700'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
            >
              {m} {english ? (m === '✓' ? 'True' : 'False') : m === '✓' ? 'صح' : 'خطأ'}
            </button>
          ))}
        </div>
        {mark === '✗' && (
          <input
            type="text"
            dir="auto"
            value={fix}
            onChange={(e) => onChange(joinTrueFalse('✗', e.target.value))}
            placeholder={english ? 'Correct the sentence (optional)' : 'صحّح العبارة (اختياري)'}
            className={INPUT}
          />
        )}
      </div>
    );
  }
  const long = q.type === 'problem_solving' || q.type === 'essay' || kind === 'writing' || kind === 'problems';
  return (
    <div className="space-y-2">
      {stem && <p dir="auto" className="text-[15px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">{stem}</p>}
      <AutoGrowTextarea
        dir="auto"
        value={value}
        maxRows={long ? 14 : 6}
        onChange={(e) => onChange(e.target.value)}
        placeholder={english ? 'Write your answer here' : long ? 'اكتب الحل هنا، أو حلّه على ورقة وصوّرها بالأسفل' : 'اكتب إجابتك هنا'}
        className={`${INPUT} ${long ? 'min-h-28' : ''} resize-none`}
      />
    </div>
  );
};

export const LinkExamQuestions: React.FC<{
  questions: LinkQuestion[];
  language: string;
  answers: Record<number, string>;
  onAnswer: (n: number, v: string) => void;
}> = ({ questions, language, answers, onAnswer }) => {
  const mains = groupSections(questions);
  return (
    <div className="space-y-4">
      {mains.map((m) => {
        const english = m.english || (!m.section && language !== 'ar');
        const kind = kindOfHeading(m.heading);
        const unequal = m.items.some((it) => it.q.maxScore !== m.items[0].q.maxScore);
        return (
          <section
            key={m.index}
            dir={english ? 'ltr' : 'rtl'}
            className={`bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3 ${english ? 'text-left' : 'text-right'}`}
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="min-w-0 text-[15px] leading-snug text-slate-900 break-words">
                <strong className="font-black text-[#1E3A5F]">{m.label}:</strong>
                {m.heading && <span className="font-bold"> {m.heading}</span>}
              </h3>
              <span className="text-xs font-bold text-slate-500 shrink-0 whitespace-nowrap">({marksWord(m.total, english)})</span>
            </div>
            {m.passage && (
              <div dir="auto" className="bg-slate-50 border border-slate-300 rounded-xl p-3 text-[15px] text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
                {m.passage}
              </div>
            )}
            <div className="space-y-4">
              {m.items.map((it) => (
                <div key={it.q.number} className="flex items-start gap-2">
                  {m.items.length > 1 && <span className="font-black text-[#1E3A5F] shrink-0 tabular-nums pt-0.5">{it.branch}.</span>}
                  <div className="flex-1 min-w-0 space-y-1">
                    <Item q={it.q} kind={kind} english={english} value={answers[it.q.number] ?? ''} onChange={(v) => onAnswer(it.q.number, v)} />
                    {unequal && <span className="block text-[11px] text-slate-500">({marksWord(it.q.maxScore, english)})</span>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
};
