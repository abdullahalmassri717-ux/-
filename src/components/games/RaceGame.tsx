// «سباق السيارات»: every right answer pushes your car forward. At home you race
// a computer car that keeps driving, so answering right AND fast wins. In class
// every team has its own car and the teams answer in turn.
// A question answered wrong comes back later in the race (learning by repeating).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExplainLine, GameProps, OPTION_LETTERS, OptionButton, OptionState, contentDir, pickOptions, questionOrder } from './gameKit';

const RIVAL_MS = 6500;
const CAR_COLORS = ['#FBBF24', '#38BDF8', '#F472B6', '#A3E635', '#FB923C', '#C084FC', '#F87171', '#2DD4BF'];

export const RaceGame: React.FC<GameProps> = ({ content, teams, turn, onAnswer, onFinish, sound }) => {
  const dir = contentDir(content);
  const total = content.questions.length;
  const lanes = teams ?? ['أنت', 'المنافس'];
  const goal = teams ? Math.max(3, Math.min(8, Math.floor(total / teams.length))) : Math.min(10, total);
  const [queue, setQueue] = useState(() => questionOrder(content, total));
  const [pos, setPos] = useState<number[]>(() => lanes.map(() => 0));
  const [picked, setPicked] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  const [winner, setWinner] = useState<number | null>(null);
  const [boost, setBoost] = useState<number | null>(null);
  const qi = queue[0];
  const q = qi === undefined ? null : content.questions[qi];
  const options = useMemo(() => (q ? pickOptions(q, 3, round * 7919 + qi) : []), [q, round, qi]);
  const answered = picked !== null;
  const me = teams ? turn : 0;
  const finished = useRef(false);

  const end = (who: number | null) => {
    if (finished.current) return;
    finished.current = true;
    setWinner(who);
    if (who === 0 || teams) sound.win();
    setTimeout(onFinish, 2200);
  };

  // The computer car (home only) drives on its own, and waits while an answer is being explained.
  useEffect(() => {
    if (teams || winner !== null || answered) return;
    const t = setInterval(() => {
      setPos((p) => {
        const next = [...p];
        next[1] = Math.min(goal, next[1] + 1);
        if (next[1] >= goal) setTimeout(() => end(1), 0);
        return next;
      });
    }, RIVAL_MS);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teams, winner, answered, goal]);

  const choose = (index: number) => {
    if (answered || !q || winner !== null) return;
    setPicked(index);
    const ok = index === q.correct;
    onAnswer({ kind: 'q', i: qi, choice: index }, ok);
    if (ok) {
      sound.right();
      setBoost(me);
      setTimeout(() => setBoost(null), 700);
      const next = [...pos];
      next[me] = Math.min(goal, next[me] + 1);
      setPos(next);
      if (next[me] >= goal) end(me);
      // A right answer moves straight on.
      setTimeout(() => advance(true), 650);
    } else {
      sound.wrong();
    }
  };

  const advance = (ok: boolean) => {
    if (finished.current) return;
    setQueue((qs) => {
      const [first, ...rest] = qs;
      // A wrong answer comes back near the end of the queue.
      const nextQ = ok ? rest : [...rest, first];
      if (!nextQ.length) setTimeout(() => end(teams ? pos.indexOf(Math.max(...pos)) : pos[0] >= pos[1] ? 0 : 1), 0);
      return nextQ;
    });
    setPicked(null);
    setRound((r) => r + 1);
  };

  const stateOf = (index: number): OptionState => {
    if (!answered || !q) return 'idle';
    if (index === q.correct) return 'right';
    if (index === picked) return 'wrong';
    return 'dim';
  };

  return (
    <div className="flex flex-col gap-3 text-white">
      {/* The track: cars drive from the start (right) to the flag (left). */}
      <div className="rounded-2xl bg-[#2b2f36] p-2 border-4 border-[#4b5563] overflow-hidden">
        {lanes.map((name, li) => {
          const pct = (pos[li] / goal) * 100;
          return (
            <div key={li} className={`relative h-12 border-b-2 border-dashed border-white/25 last:border-b-0 ${teams && li === turn && winner === null ? 'bg-white/10' : ''}`}>
              <div className="absolute inset-y-0 left-0 w-5 game-checker" aria-hidden />
              <span className="absolute top-1 right-1 text-[10px] font-bold text-white/70 max-w-[40%] truncate">{name}</span>
              <div
                className="absolute top-1/2 -translate-y-1/2 transition-all duration-700 ease-out flex items-center"
                style={{ right: `calc(${pct * 0.86}% + 4px)` }}
              >
                <span className="text-3xl leading-none drop-shadow" style={{ filter: `drop-shadow(0 0 6px ${CAR_COLORS[li % CAR_COLORS.length]})` }}>
                  🏎️
                </span>
                {boost === li && <span className="text-xl animate-pulse">💨</span>}
              </div>
            </div>
          );
        })}
      </div>

      {winner !== null ? (
        <div className="rounded-3xl bg-white text-[#1E3A5F] p-5 text-center shadow-xl">
          <div className="text-4xl mb-1">{teams || winner === 0 ? '🏆' : '😅'}</div>
          <div className="text-lg font-black">
            {teams ? `فاز ${lanes[winner]}!` : winner === 0 ? 'فزت بالسباق!' : 'سبقك المنافس هالمرة'}
          </div>
        </div>
      ) : q ? (
        <>
          <div className="rounded-3xl bg-gradient-to-b from-[#1B598A] to-[#152A45] p-4 shadow-xl">
            <p dir={dir} className="text-white text-lg font-bold leading-relaxed text-center">
              {q.text}
            </p>
          </div>
          <div className="grid gap-2">
            {options.map((o, k) => (
              <OptionButton key={o.index} letter={OPTION_LETTERS[k]} text={o.text} state={stateOf(o.index)} disabled={answered} onClick={() => choose(o.index)} dir={dir} />
            ))}
          </div>
          {answered && picked !== q.correct && (
            <div>
              <ExplainLine q={q} dir={dir} />
              <button type="button" onClick={() => advance(false)} className="mt-3 w-full py-3 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] font-black cursor-pointer">
                كمّل السباق 🏎️
              </button>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
};
