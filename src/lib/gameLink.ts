// The student game link (/g/<code>) talks to the student-game Edge Function.
// Students have no account; the server checks their 4-digit code and the answers.
import { isSupabaseConfigured } from './supabase';
import { MOCK_ENTITIES, MOCK_STUDENTS } from '../mockData';
import { sampleGameContent } from '../data/games';
import { checkAnswers, type GameContent, type GameType, type PlayAnswer } from '../../supabase/functions/_shared/gameContent.ts';

export interface GameLinkInfo {
  title: string;
  gameType: GameType;
  organizationName: string;
  open: boolean;
  content: GameContent | null;
}

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const endpoint = () => `${url}/functions/v1/student-game`;
const headers = () => ({ apikey: anonKey ?? '', Authorization: `Bearer ${anonKey ?? ''}`, 'Content-Type': 'application/json' });

export class GameLinkError extends Error {
  constructor(message: string, readonly offline = false) {
    super(message);
  }
}

async function call<T>(input: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch {
    throw new GameLinkError('لا يوجد اتصال بالإنترنت.', true);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new GameLinkError(body?.error ?? 'حدث خطأ. حاول مرة أخرى.');
  return body as T;
}

const demoType = (code: string): GameType => {
  const t = code.replace(/^demo-?/, '');
  return (['ladder', 'letters', 'race', 'runner', 'candy'] as const).find((x) => x === t) ?? 'ladder';
};

export async function getGame(code: string): Promise<GameLinkInfo> {
  if (!isSupabaseConfigured) {
    // Demo mode: /g/demo-race, /g/demo-letters… show that game with sample content.
    return { title: 'حالات المادة (تجربة)', gameType: demoType(code), organizationName: MOCK_ENTITIES[0].name, open: true, content: sampleGameContent() };
  }
  return call<GameLinkInfo>(`${endpoint()}?code=${encodeURIComponent(code)}`, { headers: headers() });
}

export async function startGame(code: string, studentCode: string): Promise<{ firstName: string; best: { score: number; total: number } | null }> {
  if (!isSupabaseConfigured) {
    const st = MOCK_STUDENTS.find((s) => s.studentCode === studentCode);
    if (!st) throw new GameLinkError('رمز الطالب غير صحيح. تأكد منه مع المدرّس.');
    return { firstName: st.name.split(' ')[0], best: null };
  }
  return call(endpoint(), { method: 'POST', headers: headers(), body: JSON.stringify({ code, action: 'start', studentCode }) });
}

export async function finishGame(
  code: string,
  studentCode: string,
  answers: PlayAnswer[],
  seconds: number,
): Promise<{ saved: boolean; score: number; total: number }> {
  if (!isSupabaseConfigured) {
    const r = checkAnswers(sampleGameContent(), answers);
    return { saved: true, score: r.score, total: r.total };
  }
  return call(endpoint(), { method: 'POST', headers: headers(), body: JSON.stringify({ code, action: 'finish', studentCode, answers, seconds }) });
}

/** The address students open at home. */
export function gameLinkUrl(playCode: string): string {
  return `${window.location.origin}/g/${playCode}`;
}
