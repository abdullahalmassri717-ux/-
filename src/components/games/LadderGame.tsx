// «سلّم الأسئلة»: questions get harder step by step up a ladder of points.
// Two helps (remove two answers, swap the question), a timer, three hearts.
// A wrong answer shows the right one with a short reason, then the climb goes on.
import React, { useMemo, useState } from 'react';
import { ExplainLine, GameProps, Hearts, OPTION_LETTERS, OptionButton, OptionState, TimerBar, contentDir, questionOrder, useCountdown } from './gameKit';

const STEPS = [100, 200, 300, 500, 1000, 2000, 4000, 8000, 16000, 32000, 64000, 125000, 250000, 500000, 1000000];
const SAFE = new Set([4, 9]);
const SECONDS = 30;

export const LadderGame: React.FC<GameProps> = ({ content, teams, onAnswer, onFinish, sound }) => {
  const dir = contentDir(content);
  const steps = Math.min(15, content.questions.length);
  // The questions in play, plus spares for «بدّل السؤال».
  const order = useMemo(() => questionOrder(content, content.questions.length), [content]);
  const [queue, setQueue] = useState(() => order.slice(0, steps));
  const spares = useMemo(() => order.slice(steps), [order, steps]);
  const [spareUsed, setSpareUsed] = useState(false);
  const [fiftyUsed, setFiftyUsed] = useState(false);
  const [hidden, setHidden] = useState<number[]>([]);
  const [step, setStep] = useState(0);
  const [hearts, setHearts] = useState(teams ? 99 : 3);
  const [picked, setPicked] = useState<number | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const qi = queue[step];
  const q = content.questions[qi];
  const answered = picked !== null || timedOut;
  const points = STEPS[STEPS.length - steps + step] ?? STEPS[step];

  const left = useCountdown(
    SECONDS,
    `${step}-${qi}`,
    !answered,
    () => {
      setTimedOut(true);
      sound.wrong();
      onAnswer({ kind: 'q', i: qi, choice: -1 }, false);
      if (!teams) setHearts((h) => h - 1);
    },
    (l) => l <= 5 && sound.tick(),
  );

  const choose = (i: number) => {
    if (answered) return;
    setPicked(i);
    const ok = i === q.correct;
    if (ok) sound.right();
    else {
      sound.wrong();
      if (!teams) setHearts((h) => h - 1);
    }
    onAnswer({ kind: 'q', i: qi, choice: i }, ok);
  };

  const next = () => {
    if (step + 1 >= steps || hearts <= 0) {
      onFinish();
      return;
    }
    setStep((s) => s + 1);
    setPicked(null);
    setTimedOut(false);
    setHidden([]);
  };

  const fifty = () => {
    if (fiftyUsed || answered) return;
    setFiftyUsed(true);
    const wrong = q.options.map((_, i) => i).filter((i) => i !== q.correct);
    setHidden(wrong.sort(() => Math.random() - 0.5).slice(0, Math.max(0, q.options.length - 2)));
  };
  const swap = () => {
    if (spareUsed || answered || !spares.length) return;
    setSpareUsed(true);
    setQueue((qs) => qs.map((x, i) => (i === step ? spares[0] : x)));
    setHidden([]);
  };

  const stateOf = (i: number): OptionState => {
    if (hidden.includes(i)) return 'hidden';
    if (!answered) return 'idle';
    if (i === q.correct) return 'right';
    if (i === picked) return 'wrong';
    return 'dim';
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between text-white">
        <div className="text-xs font-bold bg-white/10 rounded-full px-3 py-1">
          السؤال {step + 1} من {steps}
        </div>
        {!teams && <Hearts left={Math.max(0, hearts)} />}
        <div className="text-xs font-black text-[#FBBF24]">{points.toLocaleString('en')} نقطة</div>
      </div>

      {/* The ladder: a thin strip of steps, the current one glows. */}
      <div className="flex gap-1" dir="rtl" aria-hidden>
        {Array.from({ length: steps }, (_, i) => (
          <div
            key={i}
            className={`flex-1 h-2.5 rounded-full transition-all ${
              i < step ? 'bg-emerald-400' : i === step ? 'bg-[#FBBF24] animate-pulse' : SAFE.has(i) ? 'bg-white/40' : 'bg-white/15'
            }`}
          />
        ))}
      </div>

      <TimerBar left={answered ? 0 : left} of={SECONDS} />

      <div className="rounded-3xl bg-gradient-to-b from-[#1B598A] to-[#152A45] border-2 border-[#FBBF24]/60 p-4 shadow-xl min-h-[96px] flex items-center justify-center">
        <p dir={dir} className="text-white text-lg font-bold leading-relaxed text-center">
          {q.text}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-2">
        {q.options.map((o, i) => (
          <OptionButton key={i} letter={OPTION_LETTERS[i]} text={o} state={stateOf(i)} disabled={answered} onClick={() => choose(i)} dir={dir} />
        ))}
      </div>

      {answered ? (
        <div>
          {picked !== q.correct && <ExplainLine q={q} dir={dir} />}
          <button
            type="button"
            onClick={next}
            className="mt-3 w-full py-3 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] font-black text-base cursor-pointer active:scale-95 transition-transform"
          >
            {step + 1 >= steps || hearts <= 0 ? 'النتيجة' : picked === q.correct ? 'اطلع درجة ⬆' : 'السؤال التالي'}
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={fiftyUsed}
            onClick={fifty}
            className="flex-1 py-2 rounded-xl bg-white/10 border border-white/30 text-white text-xs font-bold disabled:opacity-30 cursor-pointer"
          >
            ✂️ احذف جوابين
          </button>
          <button
            type="button"
            disabled={spareUsed || !spares.length}
            onClick={swap}
            className="flex-1 py-2 rounded-xl bg-white/10 border border-white/30 text-white text-xs font-bold disabled:opacity-30 cursor-pointer"
          >
            🔄 بدّل السؤال
          </button>
        </div>
      )}
    </div>
  );
};
