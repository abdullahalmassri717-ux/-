// «الألعاب التعليمية»: games the teacher makes from lessons, plays in class
// (teams, on the teacher's phone/screen) or sends home (/g/<code>, student code).
// Real mode reads public.learning_games / learning_game_plays with the teacher's
// own permissions; the AI content comes from the ai-tools Edge Function.
import type { SupabaseClient } from '@supabase/supabase-js';
import { MOCK_STUDENTS } from '../mockData';
import {
  checkAnswers,
  normalizeGameContent,
  type GameContent,
  type GameType,
  type PlayAnswer,
  type PlayResult,
} from '../../supabase/functions/_shared/gameContent.ts';

export interface GameRow {
  id: string;
  groupId: string;
  subjectId: string | null;
  lessonIds: string[];
  title: string;
  gameType: GameType;
  content: GameContent;
  playCode: string;
  linkOpen: boolean;
  createdAt: string;
  /** How many times it was played (home + class). */
  plays: number;
  /** Different students who played it at home. */
  players: number;
  /** Average % right over all plays (null = not played yet). */
  average: number | null;
}

export interface GamePlayRow {
  id: string;
  studentId: string | null;
  studentName: string | null;
  mode: 'home' | 'class';
  teams: { name: string; score: number }[] | null;
  score: number;
  total: number;
  results: PlayResult[];
  seconds: number | null;
  createdAt: string;
}

export interface NewGameInput {
  groupId: string;
  subjectId: string | null;
  lessonIds: string[];
  title: string;
  gameType: GameType;
  content: GameContent;
}

export interface GameContentInput {
  subjectId: string;
  groupId: string;
  lessonIds: string[];
  note?: string;
}

export interface GamesStore {
  listGames(): Promise<GameRow[]>;
  createGame(input: NewGameInput): Promise<GameRow>;
  updateGame(id: string, patch: Partial<{ title: string; gameType: GameType; linkOpen: boolean; content: GameContent }>): Promise<void>;
  deleteGame(id: string): Promise<void>;
  listGamePlays(gameId: string): Promise<GamePlayRow[]>;
  /** A class game on the teacher's device (teams, no student names). */
  saveClassPlay(gameId: string, teams: { name: string; score: number }[], answers: PlayAnswer[], seconds: number): Promise<void>;
  /** AI: short questions + lesson terms from the chosen lessons. */
  aiGameContent(input: GameContentInput): Promise<GameContent>;
}

const COLUMNS = 'id, group_id, subject_id, lesson_ids, title, game_type, content, play_code, link_open, created_at';

type GameDbRow = {
  id: string; group_id: string; subject_id: string | null; lesson_ids: string[] | null; title: string;
  game_type: GameType; content: unknown; play_code: string; link_open: boolean; created_at: string;
};

const fromDb = (r: GameDbRow, stats?: { plays: number; players: number; average: number | null }): GameRow => ({
  id: r.id,
  groupId: r.group_id,
  subjectId: r.subject_id,
  lessonIds: r.lesson_ids ?? [],
  title: r.title,
  gameType: r.game_type,
  content: normalizeGameContent(r.content),
  playCode: r.play_code,
  linkOpen: r.link_open,
  createdAt: r.created_at,
  plays: stats?.plays ?? 0,
  players: stats?.players ?? 0,
  average: stats?.average ?? null,
});

const arabicError = (e: { message?: string } | null, fallback: string): Error => {
  const msg = e?.message ?? '';
  return new Error(/[؀-ۿ]/.test(msg) ? msg : fallback);
};

export function createSupabaseGames(db: SupabaseClient, orgId: string): GamesStore {
  return {
    async listGames() {
      const { data, error } = await db
        .from('learning_games')
        .select(COLUMNS)
        .eq('organization_id', orgId)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw arabicError(error, 'تعذّر تحميل الألعاب.');
      const games = (data ?? []) as GameDbRow[];
      if (!games.length) return [];
      const { data: plays } = await db
        .from('learning_game_plays')
        .select('game_id, student_id, score, total')
        .in('game_id', games.map((g) => g.id))
        .limit(5000);
      const stats = new Map<string, { plays: number; students: Set<string>; right: number; all: number }>();
      for (const p of (plays ?? []) as { game_id: string; student_id: string | null; score: number; total: number }[]) {
        const s = stats.get(p.game_id) ?? { plays: 0, students: new Set<string>(), right: 0, all: 0 };
        s.plays++;
        if (p.student_id) s.students.add(p.student_id);
        s.right += p.score;
        s.all += p.total;
        stats.set(p.game_id, s);
      }
      return games.map((g) => {
        const s = stats.get(g.id);
        return fromDb(g, s ? { plays: s.plays, players: s.students.size, average: s.all ? Math.round((100 * s.right) / s.all) : null } : undefined);
      });
    },
    async createGame(input) {
      const { data, error } = await db
        .from('learning_games')
        .insert({
          organization_id: orgId,
          group_id: input.groupId,
          subject_id: input.subjectId,
          lesson_ids: input.lessonIds,
          title: input.title.trim().slice(0, 200) || 'لعبة',
          game_type: input.gameType,
          content: input.content,
        })
        .select(COLUMNS)
        .single();
      if (error || !data) throw arabicError(error, 'تعذّر حفظ اللعبة.');
      return fromDb(data as GameDbRow);
    },
    async updateGame(id, patch) {
      const row: Record<string, unknown> = {};
      if (patch.title !== undefined) row.title = patch.title.trim().slice(0, 200) || 'لعبة';
      if (patch.gameType) row.game_type = patch.gameType;
      if (patch.linkOpen !== undefined) row.link_open = patch.linkOpen;
      if (patch.content) row.content = patch.content;
      const { error } = await db.from('learning_games').update(row).eq('id', id);
      if (error) throw arabicError(error, 'تعذّر حفظ التغييرات.');
    },
    async deleteGame(id) {
      const { error } = await db.from('learning_games').delete().eq('id', id);
      if (error) throw arabicError(error, 'تعذّر حذف اللعبة.');
    },
    async listGamePlays(gameId) {
      const { data, error } = await db
        .from('learning_game_plays')
        .select('id, student_id, mode, teams, score, total, results, duration_seconds, created_at')
        .eq('game_id', gameId)
        .order('created_at', { ascending: false })
        .limit(2000);
      if (error) throw arabicError(error, 'تعذّر تحميل النتائج.');
      type Row = { id: string; student_id: string | null; mode: 'home' | 'class'; teams: { name: string; score: number }[] | null; score: number; total: number; results: PlayResult[]; duration_seconds: number | null; created_at: string };
      const rows = (data ?? []) as Row[];
      const ids = [...new Set(rows.map((r) => r.student_id).filter((x): x is string => !!x))];
      const names = new Map<string, string>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data: st } = await db.from('students').select('id, full_name').in('id', ids.slice(i, i + 200));
        for (const s of (st ?? []) as { id: string; full_name: string }[]) names.set(s.id, s.full_name);
      }
      return rows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        studentName: r.student_id ? names.get(r.student_id) ?? null : null,
        mode: r.mode,
        teams: r.teams,
        score: r.score,
        total: r.total,
        results: Array.isArray(r.results) ? r.results : [],
        seconds: r.duration_seconds,
        createdAt: r.created_at,
      }));
    },
    async saveClassPlay(gameId, teams, answers, seconds) {
      const { data: g, error: ge } = await db.from('learning_games').select('content').eq('id', gameId).maybeSingle();
      if (ge || !g) throw arabicError(ge, 'تعذّر حفظ نتيجة الصف.');
      const { results, score, total } = checkAnswers(normalizeGameContent((g as { content: unknown }).content), answers);
      if (!total) return;
      const { error } = await db.from('learning_game_plays').insert({
        game_id: gameId,
        organization_id: orgId,
        mode: 'class',
        teams: teams.slice(0, 8).map((t) => ({ name: t.name.slice(0, 40), score: Math.max(0, Math.round(t.score)) })),
        score,
        total,
        results,
        duration_seconds: Math.min(Math.max(Math.round(seconds), 0), 86400),
      });
      if (error) throw arabicError(error, 'تعذّر حفظ نتيجة الصف.');
    },
    async aiGameContent(input) {
      const { data, error } = await db.functions.invoke('ai-tools', {
        body: { task: 'game_content', organizationId: orgId, subjectId: input.subjectId, groupId: input.groupId, lessonIds: input.lessonIds, note: input.note ?? '', count: 15 },
      });
      if (error) {
        let message = 'تعذّر صنع اللعبة الآن. حاول بعد قليل.';
        const ctx = (error as { context?: Response }).context;
        try {
          const body = ctx ? await ctx.json() : null;
          if (body?.error) message = body.error;
        } catch {
          // keep the generic message
        }
        throw new Error(message);
      }
      return normalizeGameContent(data, new Set(input.lessonIds));
    },
  };
}

/** A sample pack (states of matter), used by demo mode and the /g/demo link. */
export function sampleGameContent(lessonId: string | null = null): GameContent {
  const q = (text: string, options: string[], correct: number, difficulty: 1 | 2 | 3, explain: string) => ({ text, options, correct, lessonId, difficulty, explain });
  return {
    questions: [
      q('تحوّل الماء من سائل إلى غاز يسمّى:', ['التبخّر', 'التكاثف', 'التجمّد', 'الانصهار'], 0, 1, 'التبخّر: السائل يصير غازاً بالتسخين.'),
      q('تحوّل بخار الماء إلى قطرات على زجاج بارد يسمّى:', ['الانصهار', 'التكاثف', 'التسامي', 'الغليان'], 1, 1, 'التكاثف: الغاز يبرد فيصير سائلاً.'),
      q('درجة غليان الماء النقي عند سطح البحر:', ['50 °س', '0 °س', '100 °س', '200 °س'], 2, 1, 'الماء النقي يغلي عند 100 °س.'),
      q('درجة تجمّد الماء النقي:', ['100 °س', '0 °س', '-50 °س', '37 °س'], 1, 1, 'الماء يتجمّد عند 0 °س.'),
      q('أي حالة للمادة لها شكل ثابت وحجم ثابت؟', ['الغازية', 'السائلة', 'الصلبة', 'البلازما'], 2, 1, 'الصلب: جزيئاته متقاربة جداً فيحافظ على شكله.'),
      q('السائل يأخذ شكل:', ['الإناء الذي يوضع فيه', 'المكعب دائماً', 'الكرة دائماً', 'لا شكل له ولا حجم'], 0, 2, 'السائل حجمه ثابت لكن شكله يتبع الإناء.'),
      q('تحوّل الجليد الجاف مباشرة إلى غاز يسمّى:', ['الانصهار', 'التسامي', 'التكاثف', 'التجمّد'], 1, 2, 'التسامي: من صلب إلى غاز دون المرور بالسائل.'),
      q('عند تسخين المادة، حركة جزيئاتها:', ['تقل', 'تتوقف', 'تزداد', 'لا تتغير'], 2, 2, 'الحرارة تعطي الجزيئات طاقة فتتحرك أسرع.'),
      q('الغاز يملأ:', ['نصف الإناء', 'كل الإناء', 'قاع الإناء فقط', 'لا شيء'], 1, 2, 'جزيئات الغاز متباعدة وتنتشر في كل الإناء.'),
      q('لماذا تُترك فراغات بين قضبان سكة الحديد؟', ['للزينة', 'بسبب التمدد بالحرارة', 'لتوفير الحديد', 'لتصريف الماء'], 1, 3, 'الحديد يتمدد في الحر، والفراغ يمنع انحناء السكة.'),
      q('ملابس مبلولة تجف أسرع في يوم:', ['بارد ورطب', 'حار وفيه هواء', 'بارد بلا هواء', 'ممطر'], 1, 3, 'الحرارة والهواء يسرّعان التبخّر.'),
      q('قطعة زبدة في الشمس تتحول إلى سائل. هذا:', ['تجمّد', 'تكاثف', 'انصهار', 'تسامي'], 2, 1, 'الانصهار: الصلب يصير سائلاً بالحرارة.'),
      q('أي مما يلي ليس من حالات المادة الثلاث المعروفة؟', ['الصلبة', 'السائلة', 'الغازية', 'الضوئية'], 3, 2, 'الحالات الثلاث: صلبة وسائلة وغازية.'),
      q('عند تبريد الغاز كثيراً يتحول إلى:', ['صلب مباشرة دائماً', 'سائل', 'ضوء', 'لا يتغير'], 1, 3, 'تبريد الغاز يقرّب جزيئاته فيتكاثف إلى سائل.'),
      q('الجزيئات أكثر تباعداً في:', ['الصلب', 'السائل', 'الغاز', 'الجليد'], 2, 2, 'في الغاز الجزيئات متباعدة وحرّة الحركة.'),
    ],
    words: [
      { word: 'تبخر', clue: 'تحوّل السائل إلى غاز', lessonId },
      { word: 'تكاثف', clue: 'تحوّل الغاز إلى سائل', lessonId },
      { word: 'انصهار', clue: 'تحوّل الصلب إلى سائل', lessonId },
      { word: 'تجمد', clue: 'تحوّل السائل إلى صلب', lessonId },
      { word: 'تسامي', clue: 'من صلب إلى غاز مباشرة', lessonId },
      { word: 'جزيء', clue: 'أصغر جزء من المادة يحمل خواصها', lessonId },
    ],
  };
}

const demoWait = <T,>(v: T, ms = 300) => new Promise<T>((r) => setTimeout(() => r(v), ms));

export function createDemoGames(): GamesStore {
  const games: (GameRow & { _plays: GamePlayRow[] })[] = [];
  let seq = 0;
  const statsOf = (g: (typeof games)[number]): GameRow => {
    const all = g._plays.reduce((n, p) => n + p.total, 0);
    const right = g._plays.reduce((n, p) => n + p.score, 0);
    const { _plays: _omit, ...row } = g;
    return {
      ...row,
      plays: g._plays.length,
      players: new Set(g._plays.map((p) => p.studentId).filter(Boolean)).size,
      average: all ? Math.round((100 * right) / all) : null,
    };
  };
  return {
    listGames: () => demoWait(games.map(statsOf)),
    async createGame(input) {
      const id = `game_${Date.now().toString(36)}_${seq++}`;
      // A few sample results from demo students, so the results screen can be tried.
      const plays: GamePlayRow[] = MOCK_STUDENTS.slice(0, 4).map((s, k) => {
        const answers = input.content.questions.slice(0, 8).map((q, i) => ({ kind: 'q' as const, i, choice: (i + k) % 3 === 0 ? (q.correct + 1) % q.options.length : q.correct }));
        const r = checkAnswers(input.content, answers);
        return { id: `${id}_p${k}`, studentId: s.id, studentName: s.name, mode: 'home', teams: null, score: r.score, total: r.total, results: r.results, seconds: 120 + k * 30, createdAt: new Date(Date.now() - k * 3600_000).toISOString() };
      });
      const row = { ...input, id, playCode: 'demo', linkOpen: true, createdAt: new Date().toISOString(), plays: 0, players: 0, average: null, _plays: plays };
      games.unshift(row);
      return demoWait(statsOf(row));
    },
    async updateGame(id, patch) {
      const g = games.find((x) => x.id === id);
      if (g) Object.assign(g, patch);
      await demoWait(null, 100);
    },
    async deleteGame(id) {
      const i = games.findIndex((x) => x.id === id);
      if (i >= 0) games.splice(i, 1);
      await demoWait(null, 100);
    },
    listGamePlays: (gameId) => demoWait([...(games.find((g) => g.id === gameId)?._plays ?? [])]),
    async saveClassPlay(gameId, teams, answers, seconds) {
      const g = games.find((x) => x.id === gameId);
      if (!g) return;
      const r = checkAnswers(g.content, answers);
      if (!r.total) return;
      g._plays.unshift({ id: `${gameId}_c${seq++}`, studentId: null, studentName: null, mode: 'class', teams, score: r.score, total: r.total, results: r.results, seconds, createdAt: new Date().toISOString() });
      await demoWait(null, 100);
    },
    aiGameContent: (input) => demoWait(sampleGameContent(input.lessonIds[0] ?? null), 1500),
  };
}
