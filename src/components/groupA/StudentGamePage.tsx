// The student's game link /g/<code>: no account. The student types their
// private 4-digit code (so the teacher sees their result), then plays.
// Results that can't be sent (no internet) wait on the phone and are sent later.
import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Lock } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { GamePlayer, type GameOutcome } from '../games/GamePlayer';
import { finishGame, getGame, startGame, GameLinkError, type GameLinkInfo } from '../../lib/gameLink';
import type { PlayAnswer } from '../../../supabase/functions/_shared/gameContent.ts';

const PENDING_KEY = 'daqa.gamePending';
type Pending = { code: string; studentCode: string; answers: PlayAnswer[]; seconds: number };

const readPending = (): Pending[] => {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) ?? '[]') as Pending[];
  } catch {
    return [];
  }
};
const writePending = (list: Pending[]) => {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-20)));
  } catch {
    // Private mode: nothing to keep.
  }
};

/** Sends results saved while offline. */
async function flushPending() {
  const list = readPending();
  if (!list.length) return;
  const left: Pending[] = [];
  for (const p of list) {
    try {
      await finishGame(p.code, p.studentCode, p.answers, p.seconds);
    } catch (e) {
      if (e instanceof GameLinkError && e.offline) left.push(p);
    }
  }
  writePending(left);
}

const codeKey = (code: string) => `daqa.gameStudent.${code}`;

export const StudentGamePage: React.FC = () => {
  const location = useLocation();
  const code = decodeURIComponent(location.pathname.replace(/^\/g\//, '').replace(/\/+$/, ''));
  const [info, setInfo] = useState<GameLinkInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [studentCode, setStudentCode] = useState('');
  const [player, setPlayer] = useState<{ firstName: string; code: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getGame(code)
      .then((g) => alive && setInfo(g))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : 'تعذّر فتح اللعبة.'));
    void flushPending();
    const online = () => void flushPending();
    window.addEventListener('online', online);
    try {
      const saved = localStorage.getItem(codeKey(code));
      if (saved && /^[0-9]{4}$/.test(saved)) setStudentCode(saved);
    } catch {
      // ignore
    }
    return () => {
      alive = false;
      window.removeEventListener('online', online);
    };
  }, [code]);

  const start = async () => {
    const c = studentCode.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    if (!/^[0-9]{4}$/.test(c)) {
      setCodeError('رمزك 4 أرقام.');
      return;
    }
    setChecking(true);
    setCodeError(null);
    try {
      const r = await startGame(code, c);
      try {
        localStorage.setItem(codeKey(code), c);
      } catch {
        // ignore
      }
      setPlayer({ firstName: r.firstName, code: c });
    } catch (e) {
      setCodeError(e instanceof Error ? e.message : 'حدث خطأ.');
    } finally {
      setChecking(false);
    }
  };

  const complete = useCallback(
    async (o: GameOutcome) => {
      if (!player) return;
      setSavedNote('جارٍ إرسال نتيجتك للمدرّس…');
      try {
        const r = await finishGame(code, player.code, o.answers, o.seconds);
        setSavedNote(r.saved ? 'وصلت نتيجتك للمدرّس ✓' : 'لعبت كثير اليوم 😄 نتيجتك ما انحفظت هالمرة، بس التدريب بفيدك.');
      } catch (e) {
        if (e instanceof GameLinkError && e.offline) {
          writePending([...readPending(), { code, studentCode: player.code, answers: o.answers, seconds: o.seconds }]);
          setSavedNote('ما في إنترنت. نتيجتك محفوظة على الجوال وبتنبعت لحالها لما يرجع النت.');
        } else setSavedNote(e instanceof Error ? e.message : 'تعذّر إرسال النتيجة.');
      }
    },
    [code, player],
  );

  if (error) {
    return (
      <div className="max-w-md mx-auto py-16 text-center">
        <div className="text-5xl mb-3">🎮</div>
        <p className="text-sm text-slate-600">{error}</p>
      </div>
    );
  }
  if (!info) {
    return (
      <div className="py-24 flex items-center justify-center gap-2 text-sm text-slate-500" role="status">
        <Loader2 className="w-4 h-4 animate-spin" /> جارٍ فتح اللعبة…
      </div>
    );
  }
  if (!info.open || !info.content) {
    return (
      <div className="max-w-md mx-auto py-16 text-center">
        <Lock className="w-10 h-10 mx-auto text-slate-400 mb-3" />
        <div className="font-bold text-[#1E3A5F]">{info.title}</div>
        <p className="text-sm text-slate-600 mt-2">المدرّس أغلق رابط هذه اللعبة.</p>
      </div>
    );
  }

  if (player) {
    return (
      <div className="max-w-lg mx-auto">
        <GamePlayer type={info.gameType} content={info.content} title={info.title} playerName={player.firstName} onComplete={complete} savedNote={savedNote} />
        <button type="button" onClick={() => setPlayer(null)} className="mt-3 w-full text-center text-xs text-slate-500 underline cursor-pointer">
          مش أنت؟ غيّر الرمز
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-md mx-auto">
      <div className="game-stage rounded-3xl p-6 text-white text-center shadow-xl">
        <div className="text-6xl mb-2">🎮</div>
        <div className="text-xs text-white/70">{info.organizationName}</div>
        <h1 className="text-xl font-black mt-1">{info.title}</h1>
        <p className="text-sm text-white/80 mt-3">اكتب رمزك الخاص (4 أرقام) عشان توصل نتيجتك للمدرّس.</p>
        <input
          value={studentCode}
          onChange={(e) => setStudentCode(e.target.value.replace(/[^0-9٠-٩]/g, '').slice(0, 4))}
          onKeyDown={(e) => e.key === 'Enter' && void start()}
          inputMode="numeric"
          autoComplete="off"
          placeholder="••••"
          aria-label="رمز الطالب"
          dir="ltr"
          className="mt-4 w-40 mx-auto block text-center text-3xl tracking-[0.5em] font-black rounded-2xl bg-white text-[#1E3A5F] py-3 outline-none"
          style={{ fontSize: 30 }}
        />
        {codeError && <p className="mt-2 text-sm text-red-200 font-bold">{codeError}</p>}
        <button
          type="button"
          onClick={() => void start()}
          disabled={checking}
          className="mt-4 w-full py-3.5 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] text-lg font-black cursor-pointer disabled:opacity-60"
        >
          {checking ? 'لحظة…' : 'ادخل للعبة ▶'}
        </button>
        <p className="mt-3 text-[11px] text-white/60">ما بتعرف رمزك؟ اطلبه من المدرّس، أو شوفه برسالة التقرير.</p>
      </div>
    </div>
  );
};

export default StudentGamePage;
