// «لعبة الحلوى»: swap two neighbouring sweets to line up 3 or more of the same
// kind. Before they burst, a short question pops up: a right answer bursts them
// (and any chain that follows), a wrong one keeps them and shows the answer.
// The game lasts a set number of moves (one question per move).
import React, { useMemo, useRef, useState } from 'react';
import { ExplainLine, GameProps, OPTION_LETTERS, OptionButton, OptionState, contentDir, questionOrder } from './gameKit';

const SIZE = 6;
const KINDS = ['🍓', '🍋', '🍇', '🍬', '🍩'];
const MAX_MOVES = 12;

type Board = (number | null)[];

const rand = () => Math.floor(Math.random() * KINDS.length);

export function findMatches(b: Board): Set<number> {
  const out = new Set<number>();
  for (let r = 0; r < SIZE; r++)
    for (let c = 0; c < SIZE; c++) {
      const v = b[r * SIZE + c];
      if (v == null) continue;
      if (c <= SIZE - 3 && b[r * SIZE + c + 1] === v && b[r * SIZE + c + 2] === v) {
        let k = c;
        while (k < SIZE && b[r * SIZE + k] === v) out.add(r * SIZE + k++);
      }
      if (r <= SIZE - 3 && b[(r + 1) * SIZE + c] === v && b[(r + 2) * SIZE + c] === v) {
        let k = r;
        while (k < SIZE && b[k * SIZE + c] === v) out.add(k++ * SIZE + c);
      }
    }
  return out;
}

const swapped = (b: Board, a: number, c: number): Board => {
  const n = [...b];
  [n[a], n[c]] = [n[c], n[a]];
  return n;
};

const neighbours = (a: number, c: number) => {
  const ra = Math.floor(a / SIZE), ca = a % SIZE, rc = Math.floor(c / SIZE), cc = c % SIZE;
  return Math.abs(ra - rc) + Math.abs(ca - cc) === 1;
};

function hasMove(b: Board): boolean {
  for (let i = 0; i < b.length; i++) {
    if (i % SIZE < SIZE - 1 && findMatches(swapped(b, i, i + 1)).size) return true;
    if (i < b.length - SIZE && findMatches(swapped(b, i, i + SIZE)).size) return true;
  }
  return false;
}

function freshBoard(): Board {
  for (;;) {
    const b: Board = [];
    for (let i = 0; i < SIZE * SIZE; i++) {
      let v = rand();
      // No ready-made lines at the start.
      while (
        (i % SIZE >= 2 && b[i - 1] === v && b[i - 2] === v) ||
        (i >= 2 * SIZE && b[i - SIZE] === v && b[i - 2 * SIZE] === v)
      )
        v = rand();
      b.push(v);
    }
    if (hasMove(b)) return b;
  }
}

/** Sweets fall into the gaps and new ones drop in from the top. */
function collapse(b: Board): Board {
  const n: Board = [...b];
  for (let c = 0; c < SIZE; c++) {
    const col: number[] = [];
    for (let r = SIZE - 1; r >= 0; r--) {
      const v = n[r * SIZE + c];
      if (v != null) col.push(v);
    }
    for (let r = SIZE - 1, k = 0; r >= 0; r--, k++) n[r * SIZE + c] = k < col.length ? col[k] : rand();
  }
  return n;
}

export const CandyGame: React.FC<GameProps> = ({ content, teams, onAnswer, onFinish, sound }) => {
  const dir = contentDir(content);
  const order = useMemo(() => questionOrder(content, Math.min(MAX_MOVES, content.questions.length)), [content]);
  const [board, setBoard] = useState<Board>(freshBoard);
  const [sel, setSel] = useState<number | null>(null);
  const [popping, setPopping] = useState<Set<number>>(new Set());
  const [pending, setPending] = useState<{ a: number; b: number } | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [n, setN] = useState(0);
  const [score, setScore] = useState(0);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState<number | null>(null);
  const movesLeft = order.length - n;
  const qi = order[Math.min(n, order.length - 1)];
  const q = content.questions[qi];

  // Burst lines, let the sweets fall, and keep going while new lines appear.
  const cascade = (b: Board, chain = 1) => {
    const m = findMatches(b);
    if (!m.size) {
      setBoard(hasMove(b) ? b : freshBoard());
      setBusy(false);
      return;
    }
    setPopping(m);
    sound.pop();
    setScore((s) => s + m.size * 10 * chain);
    setTimeout(() => {
      const cleared = b.map((v, i) => (m.has(i) ? null : v));
      const next = collapse(cleared);
      setPopping(new Set());
      setBoard(next);
      setTimeout(() => cascade(next, chain + 1), 250);
    }, 320);
  };

  const trySwap = (a: number, b: number) => {
    if (busy || pending || movesLeft <= 0) return;
    setSel(null);
    if (!neighbours(a, b)) {
      setSel(b);
      return;
    }
    if (!findMatches(swapped(board, a, b)).size) {
      // Not a line: the sweets wiggle back.
      setShake(b);
      setTimeout(() => setShake(null), 400);
      return;
    }
    setPending({ a, b });
    setPicked(null);
  };

  const tap = (i: number) => {
    if (busy || pending) return;
    if (sel === null) setSel(i);
    else if (sel === i) setSel(null);
    else trySwap(sel, i);
  };

  // Swipe from one sweet towards a neighbour.
  const down = useRef<{ i: number; x: number; y: number } | null>(null);
  const onDown = (i: number, e: React.PointerEvent) => {
    down.current = { i, x: e.clientX, y: e.clientY };
  };
  const onUp = (e: React.PointerEvent) => {
    const d = down.current;
    down.current = null;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 20) {
      tap(d.i);
      return;
    }
    const r = Math.floor(d.i / SIZE), c = d.i % SIZE;
    let t: number | null = null;
    if (Math.abs(dx) > Math.abs(dy)) t = dx > 0 && c < SIZE - 1 ? d.i + 1 : dx < 0 && c > 0 ? d.i - 1 : null;
    else t = dy > 0 && r < SIZE - 1 ? d.i + SIZE : dy < 0 && r > 0 ? d.i - SIZE : null;
    if (t !== null) trySwap(d.i, t);
  };

  const answer = (i: number) => {
    if (picked !== null || !pending) return;
    setPicked(i);
    const ok = i === q.correct;
    onAnswer({ kind: 'q', i: qi, choice: i }, ok);
    if (ok) {
      sound.right();
      const { a, b } = pending;
      setTimeout(() => {
        setPending(null);
        setN((x) => x + 1);
        setBusy(true);
        const next = swapped(board, a, b);
        setBoard(next);
        setTimeout(() => cascade(next), 150);
      }, 600);
    } else sound.wrong();
  };

  const afterWrong = () => {
    setPending(null);
    setN((x) => x + 1);
  };

  const stateOf = (i: number): OptionState => {
    if (picked === null) return 'idle';
    if (i === q.correct) return 'right';
    if (i === picked) return 'wrong';
    return 'dim';
  };

  const over = movesLeft <= 0 && !busy && !pending;

  return (
    <div className="flex flex-col gap-3 text-white">
      <div className="flex items-center justify-between text-xs font-bold">
        <span className="bg-white/10 rounded-full px-3 py-1">الحركات: {Math.max(0, movesLeft)}</span>
        <span className="text-[#FBBF24] text-sm font-black">⭐ {score.toLocaleString('en')}</span>
      </div>

      <div className="relative">
        <div dir="ltr" className={`${pending ? 'hidden' : 'grid'} gap-1 p-2 rounded-2xl bg-white/10 border-2 border-white/20 select-none`} style={{ gridTemplateColumns: `repeat(${SIZE}, 1fr)`, touchAction: 'none' }}>
          {board.map((v, i) => (
            <button
              key={i}
              type="button"
              onPointerDown={(e) => onDown(i, e)}
              onPointerUp={onUp}
              className={`aspect-square rounded-xl flex items-center justify-center text-[26px] leading-none transition-all duration-200 cursor-pointer ${
                sel === i || pending?.a === i || pending?.b === i ? 'bg-[#FBBF24]/60 scale-110' : 'bg-white/15'
              } ${popping.has(i) ? 'scale-0 opacity-0' : ''} ${shake === i ? 'animate-[gameShake_0.4s]' : ''}`}
              aria-label="حلوى"
            >
              {v == null ? '' : KINDS[v]}
            </button>
          ))}
        </div>

        {pending && (
          <div className="rounded-2xl bg-[#152A45]/95 border-2 border-[#FBBF24]/50 p-3 flex flex-col gap-2">
            <div className="text-center text-[11px] font-bold text-[#FBBF24]">جاوب صح لتفجّر الحلوى 💥</div>
            <p dir={dir} className="text-center text-base font-bold leading-relaxed">
              {q.text}
            </p>
            {q.options.map((o, i) => (
              <OptionButton key={i} letter={OPTION_LETTERS[i]} text={o} state={stateOf(i)} disabled={picked !== null} onClick={() => answer(i)} dir={dir} />
            ))}
            {picked !== null && picked !== q.correct && (
              <>
                <ExplainLine q={q} dir={dir} />
                <button type="button" onClick={afterWrong} className="w-full py-2.5 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] font-black cursor-pointer">
                  كمّل
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {over ? (
        <button type="button" onClick={onFinish} className="w-full py-3 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] font-black cursor-pointer animate-pulse">
          خلصت الحركات، شوف نتيجتك 🎉
        </button>
      ) : (
        <p className="text-center text-[12px] text-white/70">
          {teams ? 'الفريق اللي عليه الدور يختار حلوتين متجاورتين، ويجاوب السؤال.' : 'اسحب حلوى نحو جارتها (أو اضغط على حلوتين متجاورتين) لتصفّ 3 من نفس النوع.'}
        </p>
      )}
    </div>
  );
};
