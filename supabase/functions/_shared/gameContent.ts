// Content of an educational game (الألعاب التعليمية). Plain TypeScript with no
// Deno or browser APIs: the server (AI writer, student-game link) and the
// browser (games, teacher screen) use the same rules.
//
// One content pack feeds every game type: short multiple-choice questions
// (ladder, race, runner, candy) and lesson terms with a clue (letters game).

export const GAME_TYPES = ['ladder', 'letters', 'race', 'runner', 'candy'] as const;
export type GameType = (typeof GAME_TYPES)[number];

export function isGameType(v: unknown): v is GameType {
  return typeof v === 'string' && (GAME_TYPES as readonly string[]).includes(v);
}

export interface GameQuestion {
  text: string;
  /** 2 to 4 short choices. */
  options: string[];
  /** Index of the right choice in options. */
  correct: number;
  lessonId: string | null;
  /** 1 easy, 2 medium, 3 hard. */
  difficulty: 1 | 2 | 3;
  /** One short line shown after a wrong answer, so the student learns. */
  explain: string;
}

export interface GameWord {
  /** One word, letters only (no spaces, no diacritics). */
  word: string;
  clue: string;
  lessonId: string | null;
}

export interface GameContent {
  questions: GameQuestion[];
  words: GameWord[];
  /** Subject language (ar/en/fr): English content reads left to right. */
  language?: string;
}

export const MAX_GAME_QUESTIONS = 30;
export const MAX_GAME_WORDS = 12;
export const WORD_MIN = 3;
export const WORD_MAX = 7;

/** What each game needs from the pack. */
export const GAME_NEEDS: Record<GameType, { questions: number; words: number }> = {
  ladder: { questions: 5, words: 0 },
  race: { questions: 5, words: 0 },
  runner: { questions: 5, words: 0 },
  candy: { questions: 5, words: 0 },
  letters: { questions: 0, words: 3 },
};

export function gameReady(type: GameType, c: GameContent): boolean {
  const need = GAME_NEEDS[type];
  return c.questions.length >= need.questions && c.words.length >= need.words;
}

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Arabic diacritics, tatweel and anything that is not a letter go away; hamza forms stay. */
export function cleanWord(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
    .replace(/[^\p{L}]/gu, '');
}

/** Checks and trims a pack (from the AI or saved by a teacher). Bad items are dropped. */
export function normalizeGameContent(raw: unknown, lessonIds?: Set<string>): GameContent {
  const r = (raw ?? {}) as { questions?: unknown; words?: unknown; language?: unknown };
  const lessonOf = (v: unknown) => (typeof v === 'string' && (!lessonIds || lessonIds.has(v)) ? v : null);
  const seenQ = new Set<string>();
  const questions: GameQuestion[] = [];
  for (const item of Array.isArray(r.questions) ? r.questions : []) {
    const q = item as Record<string, unknown>;
    const text = clip(q.text, 200);
    const rawOptions = Array.isArray(q.options) ? q.options.map((o) => clip(o, 60)) : [];
    const correctText = rawOptions[Number(q.correct)];
    if (!text || !correctText || seenQ.has(text)) continue;
    const options: string[] = [];
    for (const o of rawOptions) if (o && !options.includes(o) && options.length < 4) options.push(o);
    if (!options.includes(correctText)) options[options.length - 1] = correctText;
    if (options.length < 2) continue;
    const d = Number(q.difficulty);
    seenQ.add(text);
    questions.push({
      text,
      options,
      correct: options.indexOf(correctText),
      lessonId: lessonOf(q.lessonId ?? q.lesson_id),
      difficulty: d >= 3 ? 3 : d <= 1 ? 1 : 2,
      explain: clip(q.explain, 200),
    });
    if (questions.length >= MAX_GAME_QUESTIONS) break;
  }
  const seenW = new Set<string>();
  const words: GameWord[] = [];
  for (const item of Array.isArray(r.words) ? r.words : []) {
    const w = item as Record<string, unknown>;
    const word = cleanWord(String(w.word ?? ''));
    const len = [...word].length;
    const clue = clip(w.clue, 160);
    if (len < WORD_MIN || len > WORD_MAX || !clue || seenW.has(word.toLowerCase())) continue;
    seenW.add(word.toLowerCase());
    words.push({ word, clue, lessonId: lessonOf(w.lessonId ?? w.lesson_id) });
    if (words.length >= MAX_GAME_WORDS) break;
  }
  const language = typeof r.language === 'string' && /^[a-z]{2}$/.test(r.language) ? r.language : undefined;
  return { questions, words, ...(language ? { language } : {}) };
}

/** One answer the player gave: a question (with the chosen option) or a word (found or not). */
export interface PlayAnswer {
  kind: 'q' | 'w';
  i: number;
  choice?: number;
  ok?: boolean;
}

export interface PlayResult {
  kind: 'q' | 'w';
  i: number;
  ok: boolean;
}

/**
 * Turns what the player sent into checked results: a question is right only if
 * the chosen option is the right one in the saved pack (the browser's own "ok"
 * is ignored). Unknown indexes are dropped.
 */
export function checkAnswers(content: GameContent, answers: unknown, max = 400): { results: PlayResult[]; score: number; total: number } {
  const results: PlayResult[] = [];
  for (const item of (Array.isArray(answers) ? answers : []).slice(0, max)) {
    const a = item as Partial<PlayAnswer>;
    const i = Number(a.i);
    if (!Number.isInteger(i) || i < 0) continue;
    if (a.kind === 'q' && i < content.questions.length) {
      results.push({ kind: 'q', i, ok: Number(a.choice) === content.questions[i].correct });
    } else if (a.kind === 'w' && i < content.words.length) {
      results.push({ kind: 'w', i, ok: a.ok === true });
    }
  }
  const score = results.filter((r) => r.ok).length;
  return { results, score, total: results.length };
}

/** Same order every time for a given seed (so a class replay is fair, and tests are stable). */
export function shuffled<T>(list: T[], seed = Math.random() * 1e9): T[] {
  const out = [...list];
  let s = Math.floor(seed) % 2147483647 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export const GAME_INFO: Record<GameType, { name: string; short: string; emoji: string }> = {
  ladder: { name: 'سلّم الأسئلة', short: 'أسئلة تصعب درجة درجة، مع وسائل مساعدة', emoji: '🪜' },
  letters: { name: 'لعبة الحروف', short: 'اسحب إصبعك على الحروف لتكوّن مصطلحات الدرس', emoji: '🔤' },
  race: { name: 'سباق السيارات', short: 'كل جواب صح يسرّع سيارتك لتسبق', emoji: '🏎️' },
  runner: { name: 'لعبة الركض', short: 'اركض وادخل المسار اللي فيه الجواب الصح', emoji: '🏃' },
  candy: { name: 'لعبة الحلوى', short: 'طابق 3 حلويات وجاوب لتفجّرها', emoji: '🍬' },
};
