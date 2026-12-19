// Shared pieces of the educational games: sounds, hearts, timer, answer buttons.
// Everything is drawn with CSS and emoji (no image files), so a game opens fast
// on a parent's phone with weak internet.
import React, { useEffect, useRef, useState } from 'react';
import type { GameContent, GameQuestion, PlayAnswer } from '../../../supabase/functions/_shared/gameContent.ts';

export interface GameProps {
  content: GameContent;
  /** Class mode: team names, taking turns. Null = one player at home. */
  teams: string[] | null;
  /** Index of the team whose turn it is (class mode). */
  turn: number;
  /** Every answer: the wrapper saves it and moves the turn. */
  onAnswer: (a: PlayAnswer, ok: boolean) => void;
  onFinish: () => void;
  sound: GameSound;
}

export const OPTION_LETTERS = ['أ', 'ب', 'ج', 'د'];

/** Tiny beeps made in the browser (WebAudio). Started on the first tap (iPhone needs a tap). */
export class GameSound {
  private ctx: AudioContext | null = null;
  muted = false;
  unlock() {
    if (this.ctx) return;
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) this.ctx = new Ctx();
    } catch {
      this.ctx = null;
    }
  }
  private tone(freq: number, ms: number, type: OscillatorType = 'sine', when = 0, gain = 0.08) {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime + when;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    o.connect(g).connect(this.ctx.destination);
    o.start(t);
    o.stop(t + ms / 1000 + 0.02);
  }
  right() {
    this.tone(660, 120, 'triangle');
    this.tone(990, 180, 'triangle', 0.1);
  }
  wrong() {
    this.tone(220, 250, 'sawtooth', 0, 0.05);
  }
  tick() {
    this.tone(1200, 40, 'square', 0, 0.02);
  }
  win() {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 180, 'triangle', i * 0.12));
  }
  pop() {
    this.tone(880, 60, 'sine', 0, 0.06);
  }
}

export const Hearts: React.FC<{ left: number; of?: number }> = ({ left, of = 3 }) => (
  <span className="inline-flex gap-0.5 text-base" aria-label={`${left} قلوب`}>
    {Array.from({ length: of }, (_, i) => (
      <span key={i} className={i < left ? '' : 'opacity-25 grayscale'}>
        ❤️
      </span>
    ))}
  </span>
);

/** Seconds left on a countdown that restarts whenever `resetKey` changes. Calls onEnd once at 0. */
export function useCountdown(seconds: number, resetKey: unknown, running: boolean, onEnd: () => void, onTick?: (left: number) => void) {
  const [left, setLeft] = useState(seconds);
  // A new question: start again from the full time (set during render, so the
  // old 0 never reaches the effect below and ends the new question at once).
  const [key, setKey] = useState(resetKey);
  if (key !== resetKey) {
    setKey(resetKey);
    setLeft(seconds);
  }
  const endRef = useRef(onEnd);
  endRef.current = onEnd;
  const tickRef = useRef(onTick);
  tickRef.current = onTick;
  useEffect(() => {
    if (!running) return;
    if (left <= 0) {
      endRef.current();
      return;
    }
    const t = setTimeout(() => {
      setLeft((x) => x - 1);
      tickRef.current?.(left - 1);
    }, 1000);
    return () => clearTimeout(t);
  }, [left, running]);
  return left;
}

export const TimerBar: React.FC<{ left: number; of: number }> = ({ left, of }) => {
  const pct = Math.max(0, Math.min(100, (left / of) * 100));
  return (
    <div className="h-2 w-full bg-white/20 rounded-full overflow-hidden" role="timer" aria-label={`${left} ثانية`}>
      <div
        className={`h-full rounded-full transition-all duration-1000 ease-linear ${pct > 50 ? 'bg-emerald-400' : pct > 25 ? 'bg-amber-400' : 'bg-red-500'}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
};

/** Text direction of the subject (English/French content reads left to right). */
export const contentDir = (c: GameContent) => (c.language && c.language !== 'ar' ? 'ltr' : 'rtl');

export type OptionState = 'idle' | 'right' | 'wrong' | 'dim' | 'hidden';

export const OptionButton: React.FC<{
  letter: string;
  text: string;
  state: OptionState;
  disabled: boolean;
  onClick: () => void;
  dir: 'rtl' | 'ltr';
}> = ({ letter, text, state, disabled, onClick, dir }) => {
  if (state === 'hidden') return <div className="min-h-[52px]" aria-hidden />;
  const look =
    state === 'right'
      ? 'bg-emerald-500 border-emerald-300 text-white scale-[1.02]'
      : state === 'wrong'
        ? 'bg-red-500 border-red-300 text-white animate-[gameShake_0.4s]'
        : state === 'dim'
          ? 'bg-white/10 border-white/10 text-white/50'
          : 'bg-white/10 border-white/30 text-white active:bg-white/25';
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`min-h-[52px] w-full flex items-center gap-2 px-3 py-2 rounded-2xl border-2 text-[15px] font-bold transition-all cursor-pointer ${look}`}
    >
      <span className="w-7 h-7 shrink-0 rounded-full bg-[#FBBF24] text-[#1E3A5F] text-sm font-black flex items-center justify-center">{letter}</span>
      <span dir={dir} className="flex-1 text-start leading-snug">
        {text}
      </span>
    </button>
  );
};

/** One line under a wrong answer, so the student learns why. */
export const ExplainLine: React.FC<{ q: GameQuestion; dir: 'rtl' | 'ltr' }> = ({ q, dir }) => (
  <div className="mt-2 rounded-xl bg-white text-[#1F2937] px-3 py-2 text-[13px] leading-relaxed shadow">
    <span className="font-bold text-emerald-700">الجواب: </span>
    <span dir={dir}>{q.options[q.correct]}</span>
    {q.explain && (
      <>
        <br />
        <span dir={dir} className="text-slate-600">
          {q.explain}
        </span>
      </>
    )}
  </div>
);

/** Questions in a fair order: easy first, a little shuffled inside each level. */
export function questionOrder(content: GameContent, max: number, seed = Date.now()): number[] {
  const idx = content.questions.map((q, i) => ({ i, d: q.difficulty, r: ((i + 1) * 9301 + seed) % 233280 }));
  idx.sort((a, b) => a.d - b.d || a.r - b.r);
  return idx.slice(0, max).map((x) => x.i);
}

/** Short choices only (lanes, cars): the right one + up to `n - 1` wrong ones, shuffled. */
export function pickOptions(q: GameQuestion, n: number, seed: number): { text: string; index: number }[] {
  const wrong = q.options.map((text, index) => ({ text, index })).filter((o) => o.index !== q.correct);
  const chosen = [{ text: q.options[q.correct], index: q.correct }, ...wrong.slice(0, n - 1)];
  // Simple seeded shuffle so the right answer is not always first.
  let s = (seed % 2147483646) + 1;
  for (let i = chosen.length - 1; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
  }
  return chosen;
}
