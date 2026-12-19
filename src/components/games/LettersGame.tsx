// «لعبة الحروف»: the lesson's terms, one at a time. The student reads the clue
// and joins the letters on the wheel with one finger (or taps them one by one)
// to build the word. A hint shows the next letter; a word can be skipped.
import React, { useMemo, useRef, useState } from 'react';
import { GameProps, contentDir } from './gameKit';
import { shuffled } from '../../../supabase/functions/_shared/gameContent.ts';

const MAX_WORDS = 8;
const WHEEL = 230; // px
const R = 82;

export const LettersGame: React.FC<GameProps> = ({ content, onAnswer, onFinish, sound }) => {
  const dir = contentDir(content);
  const order = useMemo(() => shuffled(content.words.map((_, i) => i)).slice(0, MAX_WORDS), [content]);
  const [n, setN] = useState(0);
  const wi = order[n];
  const word = content.words[wi];
  const letters = useMemo(() => {
    const chars = [...word.word];
    let mixed = shuffled(chars);
    // Never show the word already spelled in order.
    for (let k = 0; k < 4 && mixed.join('') === word.word && chars.length > 1; k++) mixed = shuffled(chars);
    return mixed;
  }, [word]);
  const [sel, setSelState] = useState<number[]>([]);
  // Kept in a ref too, so the finger's events always see the latest letters.
  const selRef = useRef<number[]>([]);
  const setSel = (next: number[] | ((s: number[]) => number[])) => {
    const v = typeof next === 'function' ? next(selRef.current) : next;
    selRef.current = v;
    setSelState(v);
  };
  const [hints, setHints] = useState(0);
  const [state, setState] = useState<'play' | 'right' | 'skipped'>('play');
  const [shake, setShake] = useState(false);
  const [found, setFound] = useState(0);
  const dragging = useRef(false);
  const moved = useRef(false);
  const wheelRef = useRef<HTMLDivElement>(null);

  const target = [...word.word];
  const built = sel.map((i) => letters[i]).join('');

  const check = (picked: number[]) => {
    const text = picked.map((i) => letters[i]).join('');
    if (text === word.word) {
      setState('right');
      setFound((f) => f + 1);
      sound.right();
      onAnswer({ kind: 'w', i: wi, ok: true }, true);
    } else if (picked.length > 1) {
      setShake(true);
      sound.wrong();
      setTimeout(() => setShake(false), 400);
      setSel([]);
    }
  };

  const pos = (i: number) => {
    const a = (2 * Math.PI * i) / letters.length - Math.PI / 2;
    return { x: WHEEL / 2 + R * Math.cos(a), y: WHEEL / 2 + R * Math.sin(a) };
  };

  const letterAt = (x: number, y: number): number | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const v = el?.closest('[data-li]')?.getAttribute('data-li');
    return v == null ? null : Number(v);
  };

  const onDown = (e: React.PointerEvent) => {
    if (state !== 'play') return;
    const i = letterAt(e.clientX, e.clientY);
    if (i == null) return;
    dragging.current = true;
    moved.current = false;
    // Tapping letters one by one keeps adding; a fresh drag starts a new word.
    if (!selRef.current.includes(i)) {
      setSel([...selRef.current, i]);
      sound.pop();
    }
  };
  const onMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const i = letterAt(e.clientX, e.clientY);
    if (i == null) return;
    const s = selRef.current;
    if (s[s.length - 1] === i) return;
    // Sliding back to the previous letter undoes the last one.
    if (s.length > 1 && s[s.length - 2] === i) {
      setSel(s.slice(0, -1));
      return;
    }
    if (s.includes(i)) return;
    moved.current = true;
    sound.pop();
    setSel([...s, i]);
  };
  const onUp = () => {
    if (!dragging.current) return;
    dragging.current = false;
    // A drag sends the word at once; taps wait for «تأكيد» (or the last letter).
    const s = selRef.current;
    if (moved.current || s.length === letters.length) check(s);
  };

  const hint = () => {
    if (state !== 'play' || hints >= target.length - 1) return;
    setHints((h) => h + 1);
  };
  const skip = () => {
    if (state !== 'play') return;
    setState('skipped');
    sound.wrong();
    onAnswer({ kind: 'w', i: wi, ok: false }, false);
  };
  const next = () => {
    if (n + 1 >= order.length) {
      onFinish();
      return;
    }
    setSel([]);
    setHints(0);
    setState('play');
    setN((x) => x + 1);
  };

  const points = sel.map(pos);

  return (
    <div className="flex flex-col items-center gap-3 text-white">
      <div className="w-full flex items-center justify-between text-xs font-bold">
        <span className="bg-white/10 rounded-full px-3 py-1">
          الكلمة {n + 1} من {order.length}
        </span>
        <span className="text-[#FBBF24]">⭐ {found}</span>
      </div>

      <div className="w-full rounded-2xl bg-white text-[#1F2937] px-4 py-3 text-center shadow-lg">
        <div className="text-[11px] font-bold text-amber-600 mb-1">التلميح</div>
        <div dir={dir} className="text-base font-bold leading-relaxed">
          {word.clue}
        </div>
      </div>

      {/* The answer boxes. */}
      <div dir={dir} className={`flex gap-1.5 justify-center ${shake ? 'animate-[gameShake_0.4s]' : ''}`}>
        {target.map((ch, i) => {
          // The whole word shows at the end; while playing, typed letters fill the
          // boxes and a hint shows its letter faintly until the student types it.
          const typed = state === 'play' ? [...built][i] : undefined;
          const shown = state !== 'play' || (!typed && i < hints);
          return (
            <div
              key={i}
              className={`w-10 h-11 rounded-lg flex items-center justify-center text-xl font-black border-2 transition-all ${
                state === 'right'
                  ? 'bg-emerald-500 border-emerald-300'
                  : state === 'skipped'
                    ? 'bg-red-500/80 border-red-300'
                    : typed
                      ? 'bg-white/30 border-white/50'
                      : shown
                        ? 'bg-amber-400/60 text-[#1E3A5F] border-amber-200'
                        : 'bg-white/10 border-white/30'
              }`}
            >
              {typed ?? (shown ? ch : '')}
            </div>
          );
        })}
      </div>

      <div className="h-8 text-2xl font-black tracking-wide" dir={dir}>
        {state === 'play' ? built : state === 'right' ? '👏 أحسنت!' : ''}
      </div>

      {/* The wheel. touch-action: none keeps the page from scrolling while the finger slides. */}
      <div
        ref={wheelRef}
        className="relative rounded-full bg-white/10 border-4 border-white/20 select-none"
        style={{ width: WHEEL, height: WHEEL, touchAction: 'none' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={onUp}
      >
        <svg className="absolute inset-0 pointer-events-none" width={WHEEL} height={WHEEL}>
          {points.slice(1).map((p, i) => (
            <line key={i} x1={points[i].x} y1={points[i].y} x2={p.x} y2={p.y} stroke="#FBBF24" strokeWidth={8} strokeLinecap="round" />
          ))}
        </svg>
        {letters.map((ch, i) => {
          const p = pos(i);
          const on = sel.includes(i);
          return (
            <div
              key={i}
              data-li={i}
              className={`absolute w-14 h-14 -ml-7 -mt-7 rounded-full flex items-center justify-center text-2xl font-black transition-all ${
                on ? 'bg-[#FBBF24] text-[#1E3A5F] scale-110' : 'bg-white text-[#1E3A5F]'
              }`}
              style={{ left: p.x, top: p.y }}
            >
              {ch}
            </div>
          );
        })}
      </div>

      {state === 'play' ? (
        <div className="w-full grid grid-cols-4 gap-2">
          <button type="button" onClick={() => setSel((s) => s.slice(0, -1))} className="py-2 rounded-xl bg-white/10 border border-white/30 text-xs font-bold cursor-pointer">
            ⌫ امسح
          </button>
          <button type="button" onClick={() => check(sel)} disabled={!sel.length} className="py-2 rounded-xl bg-emerald-500 text-xs font-bold disabled:opacity-40 cursor-pointer">
            ✓ تأكيد
          </button>
          <button type="button" onClick={hint} className="py-2 rounded-xl bg-white/10 border border-white/30 text-xs font-bold cursor-pointer">
            💡 حرف
          </button>
          <button type="button" onClick={skip} className="py-2 rounded-xl bg-white/10 border border-white/30 text-xs font-bold cursor-pointer">
            ⏭ تخطّى
          </button>
        </div>
      ) : (
        <button type="button" onClick={next} className="w-full py-3 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] font-black cursor-pointer active:scale-95 transition-transform">
          {n + 1 >= order.length ? 'النتيجة' : 'الكلمة التالية'}
        </button>
      )}
    </div>
  );
};
