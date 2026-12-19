// «لعبة الركض»: the runner runs on a road with three lanes. A question shows at
// the top and three gates come down the road, each with an answer. Swipe (or tap
// a lane, or the arrows) to be in the lane of the right answer when the gates
// arrive. Every right answer makes the run a little faster.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExplainLine, GameProps, Hearts, contentDir, pickOptions, questionOrder } from './gameKit';

const MAX_Q = 15;
const START_MS = 9000;
const MIN_MS = 5000;

export const RunnerGame: React.FC<GameProps> = ({ content, teams, onAnswer, onFinish, sound }) => {
  const dir = contentDir(content);
  const order = useMemo(() => questionOrder(content, MAX_Q), [content]);
  const [n, setN] = useState(0);
  const qi = order[n];
  const q = content.questions[qi];
  const gates = useMemo(() => pickOptions(q, 3, n * 104729 + qi), [q, n, qi]);
  const [lane, setLane] = useState(1);
  const laneRef = useRef(1);
  laneRef.current = lane;
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<null | { ok: boolean; picked: number }>(null);
  const [hearts, setHearts] = useState(3);
  const [coins, setCoins] = useState(0);
  const [speedMs, setSpeedMs] = useState(START_MS);
  const [paused, setPaused] = useState(false);

  // Gates move down the road; when they reach the runner the lane decides the answer.
  useEffect(() => {
    if (result || paused) return;
    let raf = 0;
    let start = 0;
    const from = progress;
    const step = (t: number) => {
      if (!start) start = t;
      const p = Math.min(1, from + (t - start) / speedMs);
      setProgress(p);
      if (p >= 1) {
        const g = gates[laneRef.current];
        const ok = g.index === q.correct;
        setResult({ ok, picked: g.index });
        onAnswer({ kind: 'q', i: qi, choice: g.index }, ok);
        if (ok) {
          sound.right();
          setCoins((c) => c + 10);
          setSpeedMs((s) => Math.max(MIN_MS, s - 400));
        } else {
          sound.wrong();
          if (!teams) setHearts((h) => h - 1);
        }
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, result, paused]);

  // A right answer runs on by itself; a wrong one waits for the student to read why.
  useEffect(() => {
    if (!result?.ok) return;
    const t = setTimeout(() => next(), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const next = () => {
    if (n + 1 >= order.length || (!teams && hearts <= 0)) {
      onFinish();
      return;
    }
    setResult(null);
    setProgress(0);
    setN((x) => x + 1);
  };

  const move = (d: number) => {
    if (result) return;
    setLane((l) => Math.max(0, Math.min(2, l + d)));
  };

  // Swipe on the road.
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    swipe.current = { x: e.clientX, y: e.clientY };
  };
  const onUp = (e: React.PointerEvent, tappedLane?: number) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    if (Math.abs(dx) > 30) move(dx > 0 ? 1 : -1);
    else if (tappedLane !== undefined && !result) setLane(tappedLane);
  };

  // Keyboard arrows (a laptop on the class projector).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') move(-1);
      if (e.key === 'ArrowRight') move(1);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const ROAD_H = 330;
  const gateY = progress * (ROAD_H - 120);

  return (
    <div className="flex flex-col gap-2 text-white">
      <div className="flex items-center justify-between text-xs font-bold">
        <span className="bg-white/10 rounded-full px-3 py-1">
          {n + 1} / {order.length}
        </span>
        {!teams && <Hearts left={Math.max(0, hearts)} />}
        <span className="text-[#FBBF24]">🪙 {coins}</span>
      </div>

      <div className="rounded-2xl bg-white text-[#1E3A5F] px-3 py-2.5 shadow-lg min-h-[60px] flex items-center justify-center">
        <p dir={dir} className="text-base font-bold leading-relaxed text-center">
          {q.text}
        </p>
      </div>

      {/* The road (physical left/middle/right lanes, whatever the page direction). */}
      <div
        dir="ltr"
        className="relative rounded-2xl overflow-hidden select-none game-road"
        style={{ height: ROAD_H, touchAction: 'none', animationDuration: `${Math.max(0.25, speedMs / 12000)}s`, animationPlayState: result || paused ? 'paused' : 'running' }}
        onPointerDown={onDown}
        onPointerUp={(e) => onUp(e)}
      >
        <div className="absolute inset-0 grid grid-cols-3">
          {[0, 1, 2].map((l) => (
            <div
              key={l}
              className={`h-full ${l < 2 ? 'border-r-4 border-dashed border-white/30' : ''}`}
              onPointerDown={onDown}
              onPointerUp={(e) => {
                e.stopPropagation();
                onUp(e, l);
              }}
            />
          ))}
        </div>

        {/* The answer gates. */}
        <div className="absolute inset-x-0 grid grid-cols-3 gap-1.5 px-1.5 pointer-events-none" style={{ top: 8 + gateY }}>
          {gates.map((g, l) => {
            const look = result
              ? g.index === q.correct
                ? 'bg-emerald-500 border-emerald-200'
                : l === lane
                  ? 'bg-red-500 border-red-200'
                  : 'bg-slate-600/80 border-slate-400'
              : 'bg-[#1E3A5F]/90 border-[#FBBF24]';
            return (
              <div key={l} dir={dir} className={`min-h-[56px] rounded-xl border-2 px-1 py-1.5 text-center text-[12px] font-bold leading-tight flex items-center justify-center shadow-lg ${look}`}>
                {g.text}
              </div>
            );
          })}
        </div>

        {/* The runner. */}
        <div
          className="absolute bottom-3 w-1/3 flex justify-center transition-all duration-200 ease-out pointer-events-none"
          style={{ left: `${(lane * 100) / 3}%` }}
        >
          <span className={`text-5xl leading-none ${result ? '' : 'animate-[gameBob_0.35s_ease-in-out_infinite_alternate]'}`}>🏃</span>
        </div>
        {result?.ok && <div className="absolute inset-x-0 top-1/3 text-center text-3xl font-black text-[#FBBF24] animate-bounce">+10 🪙</div>}
      </div>

      {result && !result.ok ? (
        <div>
          <ExplainLine q={q} dir={dir} />
          <button type="button" onClick={next} className="mt-2 w-full py-3 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] font-black cursor-pointer">
            {n + 1 >= order.length || (!teams && hearts <= 0) ? 'النتيجة' : 'كمّل الركض 🏃'}
          </button>
        </div>
      ) : (
        <div dir="ltr" className="grid grid-cols-3 gap-2">
          <button type="button" onClick={() => move(-1)} className="py-3 rounded-xl bg-white/15 text-2xl font-black cursor-pointer active:bg-white/30" aria-label="يسار">
            ⬅
          </button>
          <button type="button" onClick={() => setPaused((p) => !p)} className="py-3 rounded-xl bg-white/10 text-sm font-bold cursor-pointer">
            {paused ? '▶ كمّل' : '⏸ وقّف'}
          </button>
          <button type="button" onClick={() => move(1)} className="py-3 rounded-xl bg-white/15 text-2xl font-black cursor-pointer active:bg-white/30" aria-label="يمين">
            ➡
          </button>
        </div>
      )}
    </div>
  );
};
