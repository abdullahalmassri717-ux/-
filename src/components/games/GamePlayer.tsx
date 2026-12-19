// Plays one educational game: start screen, the game itself, then the result
// with the questions the player got wrong (right answer + short reason).
// Used by the teacher (class mode with teams, or a quick try) and by the
// student link /g/<code> (home mode).
import React, { useMemo, useRef, useState } from 'react';
import { Volume2, VolumeX, X } from 'lucide-react';
import { GAME_INFO, gameReady, type GameContent, type GameType, type PlayAnswer } from '../../../supabase/functions/_shared/gameContent.ts';
import { GameSound, contentDir } from './gameKit';
import { LadderGame } from './LadderGame';
import { LettersGame } from './LettersGame';
import { RaceGame } from './RaceGame';
import { RunnerGame } from './RunnerGame';
import { CandyGame } from './CandyGame';

export interface GameOutcome {
  answers: PlayAnswer[];
  seconds: number;
  /** Class mode: each team's right answers. */
  teamScores: { name: string; score: number }[] | null;
}

const GAMES = { ladder: LadderGame, letters: LettersGame, race: RaceGame, runner: RunnerGame, candy: CandyGame };

const HOW_TO: Record<GameType, string> = {
  ladder: 'جاوب صح لتطلع درجة على السلّم. معك 3 قلوب، ووسيلتين مساعدة: احذف جوابين وبدّل السؤال.',
  letters: 'اقرأ التلميح، ثم اسحب إصبعك على الحروف بالترتيب لتكوّن الكلمة (أو اضغط الحروف واحد واحد).',
  race: 'كل جواب صح يقدّم سيارتك. جاوب بسرعة قبل ما يسبقك المنافس. السؤال الغلط برجعلك آخر السباق.',
  runner: 'اسحب يمين أو يسار لتدخل المسار اللي فيه الجواب الصح قبل ما توصلك البوابات.',
  candy: 'صفّ 3 حلويات متشابهة، وجاوب السؤال لتفجّرها. عندك عدد محدود من الحركات.',
};

export const GamePlayer: React.FC<{
  type: GameType;
  content: GameContent;
  title: string;
  /** Class mode: team names (2-8). Null = one player. */
  teams?: string[] | null;
  /** Who is playing, shown on the start screen («أهلاً أحمد»). */
  playerName?: string | null;
  /** Called once when the game ends (save the result here). */
  onComplete?: (o: GameOutcome) => Promise<void> | void;
  /** Shown under the result, e.g. «تم حفظ نتيجتك». */
  savedNote?: string | null;
  onExit?: () => void;
}> = ({ type, content, title, teams = null, playerName, onComplete, savedNote, onExit }) => {
  const info = GAME_INFO[type];
  const Game = GAMES[type];
  const sound = useMemo(() => new GameSound(), []);
  const [muted, setMuted] = useState(false);
  const [phase, setPhase] = useState<'start' | 'play' | 'end'>('start');
  const [run, setRun] = useState(0);
  const [turn, setTurn] = useState(0);
  const [teamScores, setTeamScores] = useState<number[]>(() => (teams ?? []).map(() => 0));
  const answers = useRef<PlayAnswer[]>([]);
  const started = useRef(0);
  const [summary, setSummary] = useState<{ right: number; total: number; wrong: PlayAnswer[] } | null>(null);
  const dir = contentDir(content);
  // Latest team scores for onFinish (state updates of the last answer land first).
  const teamScoresRef = useRef(teamScores);
  teamScoresRef.current = teamScores;

  if (!gameReady(type, content)) {
    return <div className="p-6 text-center text-sm text-white">محتوى هذه اللعبة لا يكفي لتشغيلها.</div>;
  }

  const begin = () => {
    sound.unlock();
    answers.current = [];
    started.current = Date.now();
    setTurn(0);
    setTeamScores((teams ?? []).map(() => 0));
    setSummary(null);
    setRun((r) => r + 1);
    setPhase('play');
  };

  const onAnswer = (a: PlayAnswer, ok: boolean) => {
    answers.current.push(a);
    if (teams?.length) {
      setTeamScores((s) => s.map((v, i) => (i === turn && ok ? v + 1 : v)));
      setTurn((t) => (t + 1) % teams.length);
    }
  };

  const onFinish = () => {
    if (phase !== 'play') return;
    const list = answers.current;
    const isRight = (a: PlayAnswer) => (a.kind === 'q' ? content.questions[a.i]?.correct === a.choice : a.ok === true);
    const right = list.filter(isRight).length;
    // The same question answered twice (race): the last try counts for the review.
    const wrongByItem = new Map<string, PlayAnswer>();
    for (const a of list) {
      const key = `${a.kind}${a.i}`;
      if (isRight(a)) wrongByItem.delete(key);
      else wrongByItem.set(key, a);
    }
    setSummary({ right, total: list.length, wrong: [...wrongByItem.values()] });
    setPhase('end');
    if (right / Math.max(1, list.length) >= 0.6) sound.win();
    const seconds = Math.round((Date.now() - started.current) / 1000);
    void onComplete?.({
      answers: list,
      seconds,
      teamScores: teams ? teams.map((name, i) => ({ name, score: teamScoresRef.current[i] ?? 0 })) : null,
    });
  };
  const pct = summary ? Math.round((100 * summary.right) / Math.max(1, summary.total)) : 0;
  const stars = pct >= 90 ? 3 : pct >= 60 ? 2 : pct > 0 ? 1 : 0;
  const ranking = teams ? teams.map((name, i) => ({ name, score: teamScores[i] ?? 0 })).sort((a, b) => b.score - a.score) : [];

  return (
    <div className="game-stage rounded-3xl p-3 sm:p-5 min-h-[560px] text-white relative overflow-hidden">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <div className="text-[11px] text-white/70 font-bold">
            {info.emoji} {info.name}
          </div>
          <div className="text-sm font-black truncate">{title}</div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              sound.muted = !muted;
              setMuted(!muted);
            }}
            className="p-2 rounded-full bg-white/10 cursor-pointer"
            aria-label={muted ? 'شغّل الصوت' : 'اكتم الصوت'}
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          {onExit && (
            <button type="button" onClick={onExit} className="p-2 rounded-full bg-white/10 cursor-pointer" aria-label="إغلاق">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {teams && phase === 'play' && (
        <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
          {teams.map((t, i) => (
            <div
              key={i}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-black transition-all ${i === turn ? 'bg-[#FBBF24] text-[#1E3A5F] scale-105 shadow-lg' : 'bg-white/10 text-white/80'}`}
            >
              {i === turn ? '👉 ' : ''}
              {t}: {teamScores[i] ?? 0}
            </div>
          ))}
        </div>
      )}

      {phase === 'start' && (
        <div className="flex flex-col items-center text-center gap-4 pt-6">
          <div className="text-7xl animate-[gameBob_0.8s_ease-in-out_infinite_alternate]">{info.emoji}</div>
          <div>
            <div className="text-2xl font-black">{info.name}</div>
            {playerName && <div className="mt-1 text-sm text-[#FBBF24] font-bold">أهلاً {playerName}! 👋</div>}
          </div>
          <p className="text-sm leading-relaxed text-white/85 max-w-sm">{HOW_TO[type]}</p>
          {teams && <p className="text-xs text-white/70">الفرق تلعب بالدور: {teams.join('، ')}</p>}
          <button
            type="button"
            onClick={begin}
            className="mt-2 px-10 py-4 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] text-xl font-black shadow-xl cursor-pointer active:scale-95 transition-transform"
          >
            يلّا نلعب ▶
          </button>
        </div>
      )}

      {phase === 'play' && <Game key={run} content={content} teams={teams} turn={turn} onAnswer={onAnswer} onFinish={onFinish} sound={sound} />}

      {phase === 'end' && summary && (
        <div className="flex flex-col gap-3 pt-2">
          <div className="rounded-3xl bg-white text-[#1E3A5F] p-5 text-center shadow-xl">
            {teams ? (
              <>
                <div className="text-4xl">🏆</div>
                <div className="text-xl font-black mt-1">{ranking[0]?.score === ranking[1]?.score ? 'تعادل!' : `فاز ${ranking[0]?.name}!`}</div>
                <div className="mt-3 space-y-1.5">
                  {ranking.map((t, i) => (
                    <div key={i} className="flex items-center justify-between rounded-xl bg-slate-100 px-3 py-2 text-sm font-bold">
                      <span>
                        {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : '🎖️'} {t.name}
                      </span>
                      <span>{t.score}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="text-4xl tracking-widest">{'⭐'.repeat(stars) || '💪'}</div>
                <div className="text-xl font-black mt-1">{pct >= 90 ? 'ممتاز!' : pct >= 60 ? 'أحسنت!' : 'كمّل تدرّب، رح تتحسّن!'}</div>
              </>
            )}
            <div className="mt-2 text-sm text-slate-600">
              إجابات صحيحة: <b className="text-[#1E3A5F]">{summary.right}</b> من {summary.total}
            </div>
            {savedNote && <div className="mt-2 text-xs font-bold text-emerald-700">{savedNote}</div>}
          </div>

          {summary.wrong.length > 0 && (
            <div className="rounded-2xl bg-white/10 p-3">
              <div className="text-sm font-black mb-2">راجع هدول 👇</div>
              <div className="space-y-2">
                {summary.wrong.map((a, k) =>
                  a.kind === 'q' ? (
                    <div key={k} className="rounded-xl bg-white text-[#1F2937] p-3 text-[13px] leading-relaxed">
                      <div dir={dir} className="font-bold">
                        {content.questions[a.i].text}
                      </div>
                      <div className="mt-1">
                        <span className="text-emerald-700 font-bold">✓ </span>
                        <span dir={dir}>{content.questions[a.i].options[content.questions[a.i].correct]}</span>
                      </div>
                      {content.questions[a.i].explain && (
                        <div dir={dir} className="text-slate-500 mt-0.5">
                          {content.questions[a.i].explain}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div key={k} className="rounded-xl bg-white text-[#1F2937] p-3 text-[13px] leading-relaxed">
                      <span dir={dir}>{content.words[a.i].clue}</span>: <b dir={dir}>{content.words[a.i].word}</b>
                    </div>
                  ),
                )}
              </div>
            </div>
          )}

          <button type="button" onClick={begin} className="w-full py-3.5 rounded-2xl bg-[#FBBF24] text-[#1E3A5F] text-lg font-black cursor-pointer active:scale-95 transition-transform">
            العب مرة ثانية 🔁
          </button>
        </div>
      )}
    </div>
  );
};
