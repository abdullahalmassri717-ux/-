// «الألعاب التعليمية»: the teacher picks a group, lessons and a game; the AI
// writes short questions and terms from those lessons in seconds; the teacher
// checks them and saves. Then the game is:
//   - played in class on the teacher's phone/screen with teams («العب بالصف»),
//   - sent home as a link /g/<code> (each student types their private code),
//   - followed in «النتائج»: who played, each student's best score, and the
//     questions most students got wrong (the weak parts to explain again).
import React, { useMemo, useState } from 'react';
import { BarChart3, Copy, Gamepad2, Loader2, Lock, Play, Plus, Share2, Sparkles, Trash2, Unlock, X } from 'lucide-react';
import { ScreenId } from '../../types';
import { useData, useLoad, errorMessage } from '../../data/DataContext';
import { notify } from '../../lib/notify';
import { takeGameScope, type ExamScope } from '../../data/examScope';
import type { TaughtLessons } from '../../data/types';
import type { GameRow, GamePlayRow } from '../../data/games';
import { gameLinkUrl } from '../../lib/gameLink';
import { GamePlayer } from '../games/GamePlayer';
import {
  GAME_INFO,
  GAME_NEEDS,
  GAME_TYPES,
  gameReady,
  type GameContent,
  type GameType,
} from '../../../supabase/functions/_shared/gameContent.ts';

const card = 'bg-white border border-slate-200 rounded-2xl shadow-xs';

export const GamesPage: React.FC<{ onNavigate: (s: ScreenId) => void }> = () => {
  const [scope] = useState<ExamScope | null>(() => takeGameScope());
  const gamesQ = useLoad((st) => st.listGames());
  const groupsQ = useLoad((st) => st.listGroups());
  const groups = useMemo(() => (groupsQ.data ?? []).filter((g) => !!g.subjectId), [groupsQ.data]);
  const [creating, setCreating] = useState(!!scope);
  const [playing, setPlaying] = useState<{ game: GameRow; teams: string[] | null } | null>(null);
  const [teamSetup, setTeamSetup] = useState<GameRow | null>(null);
  const [resultsOf, setResultsOf] = useState<string | null>(null);
  const store = useData();

  const games = gamesQ.data ?? [];
  const groupName = (id: string) => groupsQ.data?.find((g) => g.id === id)?.name ?? '';

  return (
    <div className="space-y-5 max-w-4xl mx-auto" dir="rtl">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#1E3A5F] flex items-center gap-2">
            <Gamepad2 className="w-6 h-6" /> الألعاب التعليمية
          </h1>
          <p className="text-sm text-slate-600 mt-1 leading-relaxed">
            اختر درساً ونوع لعبة، والذكاء الاصطناعي يجهّزها من الدرس بثواني. العبها بالصف على جوالك أو شاشة العرض بفرق، أو ابعت رابطها للبيت، وشوف وين ضعف كل طالب.
          </p>
        </div>
        {!creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1E3A5F] text-white text-sm font-bold hover:bg-[#152a45] cursor-pointer"
          >
            <Plus className="w-4 h-4" /> لعبة جديدة
          </button>
        )}
      </div>

      {creating && (
        <NewGamePanel
          scope={scope}
          groups={groups}
          onCancel={() => setCreating(false)}
          onSaved={(g) => {
            setCreating(false);
            gamesQ.setData((list) => [g, ...(list ?? [])]);
            notify('انحفظت اللعبة. العبها بالصف أو ابعت رابطها للبيت.', 'success');
          }}
        />
      )}

      {gamesQ.loading ? (
        <div className="py-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> جارٍ التحميل…
        </div>
      ) : gamesQ.error ? (
        <div className="py-10 text-center text-sm text-red-600">{gamesQ.error}</div>
      ) : !games.length && !creating ? (
        <div className={`${card} p-8 text-center`}>
          <div className="text-5xl mb-2">🎮</div>
          <div className="font-bold text-[#1E3A5F]">ما في ألعاب بعد</div>
          <p className="text-sm text-slate-600 mt-1">اضغط «لعبة جديدة» واختر الدرس اللي شرحته.</p>
        </div>
      ) : (
        <div className="grid gap-3">
          {games.map((g) => (
            <GameCard
              key={g.id}
              game={g}
              groupName={groupName(g.groupId)}
              showResults={resultsOf === g.id}
              onToggleResults={() => setResultsOf((x) => (x === g.id ? null : g.id))}
              onPlayClass={() => setTeamSetup(g)}
              onTry={() => setPlaying({ game: g, teams: null })}
              onChange={async (patch) => {
                try {
                  await store.updateGame(g.id, patch);
                  gamesQ.setData((list) => list?.map((x) => (x.id === g.id ? { ...x, ...patch } : x)));
                } catch (e) {
                  notify(errorMessage(e), 'warning');
                }
              }}
              onDelete={async () => {
                if (!window.confirm(`حذف «${g.title}» ونتائجها؟`)) return;
                try {
                  await store.deleteGame(g.id);
                  gamesQ.setData((list) => list?.filter((x) => x.id !== g.id));
                } catch (e) {
                  notify(errorMessage(e), 'warning');
                }
              }}
            />
          ))}
        </div>
      )}

      {teamSetup && (
        <TeamSetup
          game={teamSetup}
          onCancel={() => setTeamSetup(null)}
          onStart={(teams) => {
            setPlaying({ game: teamSetup, teams });
            setTeamSetup(null);
          }}
        />
      )}

      {playing && (
        <div className="fixed inset-0 z-[60] bg-[#0f1f33] overflow-y-auto">
          <div className="max-w-2xl mx-auto p-2 sm:p-4">
            <GamePlayer
              type={playing.game.gameType}
              content={playing.game.content}
              title={playing.game.title}
              teams={playing.teams}
              savedNote={playing.teams ? 'انحفظت نتيجة الصف ✓' : 'هذه تجربة: نتيجتها ما بتنحفظ.'}
              onComplete={async (o) => {
                if (!playing.teams || !o.teamScores) return;
                try {
                  await store.saveClassPlay(playing.game.id, o.teamScores, o.answers, o.seconds);
                  gamesQ.reload();
                } catch (e) {
                  notify(errorMessage(e, 'تعذّر حفظ نتيجة الصف.'), 'warning');
                }
              }}
              onExit={() => setPlaying(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const NewGamePanel: React.FC<{
  scope: ExamScope | null;
  groups: { id: string; name: string; subjectId: string; subjectName: string; gradeName: string }[];
  onCancel: () => void;
  onSaved: (g: GameRow) => void;
}> = ({ scope, groups, onCancel, onSaved }) => {
  const store = useData();
  const curriculaQ = useLoad((st) => st.listCurricula());
  const [groupId, setGroupId] = useState(scope?.groupId ?? '');
  const gid = groupId || groups[0]?.id || '';
  const group = groups.find((g) => g.id === gid);
  const subjectId = (scope?.groupId === gid ? scope?.subjectId : '') || group?.subjectId || '';
  const lessons = useMemo(() => {
    for (const c of curriculaQ.data ?? [])
      for (const g of c.grades)
        for (const s of g.subjects)
          if (s.id === subjectId) return s.units.flatMap((u) => u.lessons.map((l) => ({ id: l.id, title: l.title, unit: u.title })));
    return [];
  }, [curriculaQ.data, subjectId]);
  const taughtQ = useLoad((st) => (gid ? st.getTaughtLessons(gid) : Promise.resolve<TaughtLessons>({})), [gid]);
  const taught = taughtQ.data ?? {};
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(scope?.lessonIds ?? null);
  // Default: the lesson taught most recently.
  const defaultPick = useMemo(() => {
    const recent = Object.entries(taught)
      .sort((a, b) => b[1].localeCompare(a[1]))
      .map(([id]) => id)
      .filter((id) => lessons.some((l) => l.id === id));
    return recent.slice(0, 1);
  }, [taught, lessons]);
  const selected = picked ?? defaultPick;
  const taughtLessons = lessons.filter((l) => taught[l.id]);
  const visible = showAll || !taughtLessons.length ? lessons : taughtLessons;

  const [gameType, setGameType] = useState<GameType>('ladder');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [content, setContent] = useState<GameContent | null>(null);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);

  const toggle = (id: string) => {
    const cur = selected;
    setPicked(cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= 6 ? cur : [...cur, id]);
  };

  const make = async () => {
    if (!gid || !subjectId) return notify('اختر المجموعة أولاً.', 'warning');
    if (!selected.length) return notify('اختر درساً واحداً على الأقل.', 'warning');
    setBusy(true);
    try {
      const c = await store.aiGameContent({ subjectId, groupId: gid, lessonIds: selected, note });
      setContent(c);
      const first = lessons.find((l) => l.id === selected[0])?.title ?? '';
      setTitle(`${first}${selected.length > 1 ? ` (+${selected.length - 1})` : ''}`);
      if (!gameReady(gameType, c)) {
        const alt = GAME_TYPES.find((t) => gameReady(t, c));
        if (alt) setGameType(alt);
      }
    } catch (e) {
      notify(errorMessage(e, 'تعذّر صنع اللعبة الآن.'), 'warning');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!content || !gid) return;
    if (!gameReady(gameType, content)) return notify('المحتوى لا يكفي لهذه اللعبة. اختر لعبة ثانية.', 'warning');
    setSaving(true);
    try {
      const g = await store.createGame({ groupId: gid, subjectId: subjectId || null, lessonIds: selected, title: title || 'لعبة', gameType, content });
      onSaved(g);
    } catch (e) {
      notify(errorMessage(e, 'تعذّر حفظ اللعبة.'), 'warning');
    } finally {
      setSaving(false);
    }
  };

  const dropQ = (i: number) => setContent((c) => (c ? { ...c, questions: c.questions.filter((_, k) => k !== i) } : c));
  const dropW = (i: number) => setContent((c) => (c ? { ...c, words: c.words.filter((_, k) => k !== i) } : c));

  if (!groups.length) {
    return (
      <div className={`${card} p-5 text-sm text-slate-600`}>
        ما في مجموعة مربوطة بمادة. أضف مجموعة لمادة من «الطلاب والمجموعات» أولاً.
        <button type="button" onClick={onCancel} className="mr-2 underline cursor-pointer">
          إغلاق
        </button>
      </div>
    );
  }

  return (
    <div className={`${card} p-4 sm:p-5 space-y-4`}>
      <div className="flex items-center justify-between">
        <div className="font-bold text-[#1E3A5F]">لعبة جديدة</div>
        <button type="button" onClick={onCancel} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer" aria-label="إغلاق">
          <X className="w-4 h-4" />
        </button>
      </div>

      {!content ? (
        <>
          <label className="block">
            <span className="text-xs font-bold text-slate-700">المجموعة</span>
            <select
              value={gid}
              onChange={(e) => {
                setGroupId(e.target.value);
                setPicked(null);
              }}
              className="mt-1 w-full border border-slate-300 rounded-xl px-3 py-2 text-sm bg-white"
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} — {g.subjectName}
                </option>
              ))}
            </select>
          </label>

          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700">الدروس (حتى 6)</span>
              {taughtLessons.length > 0 && (
                <button type="button" onClick={() => setShowAll((x) => !x)} className="text-[11px] text-[#1B598A] font-bold underline cursor-pointer">
                  {showAll ? 'الدروس اللي شرحتها بس' : 'كل دروس المادة'}
                </button>
              )}
            </div>
            <div className="mt-1 max-h-56 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
              {curriculaQ.loading ? (
                <div className="p-3 text-xs text-slate-500">جارٍ التحميل…</div>
              ) : !visible.length ? (
                <div className="p-3 text-xs text-slate-500">ما في دروس لهذه المادة.</div>
              ) : (
                visible.map((l) => (
                  <label key={l.id} className="flex items-start gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-slate-50">
                    <input type="checkbox" checked={selected.includes(l.id)} onChange={() => toggle(l.id)} className="mt-1" />
                    <span>
                      <span className="font-medium">{l.title}</span>
                      <span className="block text-[11px] text-slate-500">{l.unit}</span>
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div>
            <span className="text-xs font-bold text-slate-700">نوع اللعبة</span>
            <TypePicker value={gameType} onChange={setGameType} />
          </div>

          <label className="block">
            <span className="text-xs font-bold text-slate-700">ملاحظة للذكاء (اختياري)</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, 600))}
              placeholder="مثلاً: ركّز على المصطلحات، أو على الفقرة الأولى من الدرس"
              className="mt-1 w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
            />
          </label>

          <button
            type="button"
            onClick={() => void make()}
            disabled={busy}
            className="w-full py-3 rounded-xl bg-[#1E3A5F] text-white font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {busy ? 'الذكاء يجهّز اللعبة من الدرس…' : 'جهّز اللعبة'}
          </button>
          <p className="text-[11px] text-slate-500 text-center">نفس المحتوى بصلح للألعاب الخمس، وبتقدر تغيّر نوع اللعبة بعدين بدون تكلفة.</p>
        </>
      ) : (
        <>
          <label className="block">
            <span className="text-xs font-bold text-slate-700">اسم اللعبة (بشوفه الطلاب)</span>
            <input value={title} onChange={(e) => setTitle(e.target.value.slice(0, 200))} className="mt-1 w-full border border-slate-300 rounded-xl px-3 py-2 text-sm" />
          </label>
          <div>
            <span className="text-xs font-bold text-slate-700">نوع اللعبة</span>
            <TypePicker value={gameType} onChange={setGameType} content={content} />
          </div>

          <ContentReview content={content} onDropQ={dropQ} onDropW={dropW} />

          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !gameReady(gameType, content)}
              className="flex-1 py-3 rounded-xl bg-emerald-600 text-white font-bold text-sm disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'جارٍ الحفظ…' : 'احفظ اللعبة'}
            </button>
            <button type="button" onClick={() => setContent(null)} className="py-3 px-4 rounded-xl border border-slate-300 text-sm font-bold text-slate-700 cursor-pointer">
              رجوع للدروس
            </button>
          </div>
        </>
      )}
    </div>
  );
};

const TypePicker: React.FC<{ value: GameType; onChange: (t: GameType) => void; content?: GameContent }> = ({ value, onChange, content }) => (
  <div className="mt-1 grid grid-cols-2 sm:grid-cols-5 gap-2">
    {GAME_TYPES.map((t) => {
      const ok = !content || gameReady(t, content);
      return (
        <button
          key={t}
          type="button"
          disabled={!ok}
          onClick={() => onChange(t)}
          className={`rounded-xl border-2 p-2 text-center transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            value === t ? 'border-[#1E3A5F] bg-[#E8F0F8]' : 'border-slate-200 bg-white hover:border-slate-300'
          }`}
        >
          <div className="text-2xl">{GAME_INFO[t].emoji}</div>
          <div className="text-xs font-bold text-[#1E3A5F] mt-0.5">{GAME_INFO[t].name}</div>
          <div className="text-[10px] text-slate-500 leading-snug mt-0.5">{ok ? GAME_INFO[t].short : `بدها ${GAME_NEEDS[t].words} مصطلحات على الأقل`}</div>
        </button>
      );
    })}
  </div>
);

const ContentReview: React.FC<{ content: GameContent; onDropQ?: (i: number) => void; onDropW?: (i: number) => void }> = ({ content, onDropQ, onDropW }) => {
  const dir = content.language && content.language !== 'ar' ? 'ltr' : 'rtl';
  const levels = ['', 'سهل', 'متوسط', 'صعب'];
  return (
    <div className="space-y-3">
      <div className="text-xs font-bold text-slate-700">راجع الأسئلة ({content.questions.length}) واحذف اللي ما بدك ياه</div>
      <div className="space-y-2 max-h-[420px] overflow-y-auto">
        {content.questions.map((q, i) => (
          <div key={i} className="rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <div dir={dir} className="font-bold text-[#1F2937] leading-relaxed">
                  {i + 1}. {q.text}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {q.options.map((o, k) => (
                    <span key={k} dir={dir} className={`px-2 py-0.5 rounded-full text-xs ${k === q.correct ? 'bg-emerald-100 text-emerald-800 font-bold' : 'bg-slate-100 text-slate-600'}`}>
                      {k === q.correct ? '✓ ' : ''}
                      {o}
                    </span>
                  ))}
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-50 text-amber-700">{levels[q.difficulty]}</span>
                </div>
              </div>
              {onDropQ && (
                <button type="button" onClick={() => onDropQ(i)} className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer" aria-label="حذف السؤال">
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {content.words.length > 0 && (
        <>
          <div className="text-xs font-bold text-slate-700">مصطلحات لعبة الحروف ({content.words.length})</div>
          <div className="flex flex-wrap gap-2">
            {content.words.map((w, i) => (
              <span key={i} className="inline-flex items-center gap-1 rounded-full bg-[#E8F0F8] text-[#1E3A5F] px-3 py-1 text-xs">
                <b dir={dir}>{w.word}</b>
                <span className="text-slate-500" dir={dir}>
                  ({w.clue})
                </span>
                {onDropW && (
                  <button type="button" onClick={() => onDropW(i)} className="text-slate-400 hover:text-red-600 cursor-pointer" aria-label="حذف المصطلح">
                    <X className="w-3 h-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const GameCard: React.FC<{
  game: GameRow;
  groupName: string;
  showResults: boolean;
  onToggleResults: () => void;
  onPlayClass: () => void;
  onTry: () => void;
  onChange: (patch: Partial<Pick<GameRow, 'gameType' | 'linkOpen' | 'title'>>) => Promise<void>;
  onDelete: () => void;
}> = ({ game, groupName, showResults, onToggleResults, onPlayClass, onTry, onChange, onDelete }) => {
  const info = GAME_INFO[game.gameType];
  const link = gameLinkUrl(game.playCode);
  const shareText = `🎮 لعبة «${game.title}» من المدرّس\nافتح الرابط واكتب رمزك الخاص (4 أرقام) والعب:\n${link}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      notify('انسخ الرابط ✓', 'success');
    } catch {
      window.prompt('انسخ الرابط:', link);
    }
  };
  return (
    <div className={`${card} p-4`}>
      <div className="flex items-start gap-3">
        <div className="w-12 h-12 shrink-0 rounded-2xl bg-[#E8F0F8] flex items-center justify-center text-2xl">{info.emoji}</div>
        <div className="flex-1 min-w-0">
          <div className="font-bold text-[#1E3A5F] truncate">{game.title}</div>
          <div className="text-xs text-slate-500 mt-0.5">
            {info.name} · {groupName}
          </div>
          <div className="text-xs text-slate-600 mt-1">
            {game.plays ? (
              <>
                لُعبت {game.plays} مرة · {game.players} طالب من البيت · المعدّل <b>{game.average ?? 0}%</b>
              </>
            ) : (
              'ما حدا لعبها بعد'
            )}
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
        <button type="button" onClick={onPlayClass} className="py-2.5 rounded-xl bg-[#1E3A5F] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer">
          <Play className="w-4 h-4" /> العب بالصف
        </button>
        <a
          href={`https://wa.me/?text=${encodeURIComponent(shareText)}`}
          target="_blank"
          rel="noopener noreferrer"
          className={`py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 ${game.linkOpen ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-500 pointer-events-none'}`}
        >
          <Share2 className="w-4 h-4" /> رابط للبيت
        </a>
        <button type="button" onClick={onToggleResults} className="py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer">
          <BarChart3 className="w-4 h-4" /> النتائج
        </button>
        <button type="button" onClick={onTry} className="py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer">
          🎯 جرّبها
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
        <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-slate-700 cursor-pointer">
          <Copy className="w-3 h-3" /> نسخ الرابط
        </button>
        <button
          type="button"
          onClick={() => void onChange({ linkOpen: !game.linkOpen })}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-slate-700 cursor-pointer"
        >
          {game.linkOpen ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
          {game.linkOpen ? 'الرابط مفتوح (اضغط للإغلاق)' : 'الرابط مغلق (اضغط للفتح)'}
        </button>
        <label className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-slate-700">
          غيّر اللعبة:
          <select
            value={game.gameType}
            onChange={(e) => void onChange({ gameType: e.target.value as GameType })}
            className="bg-transparent font-bold text-[#1E3A5F]"
            style={{ fontSize: 16 }}
          >
            {GAME_TYPES.filter((t) => gameReady(t, game.content)).map((t) => (
              <option key={t} value={t}>
                {GAME_INFO[t].name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={onDelete} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-red-600 hover:bg-red-50 cursor-pointer mr-auto">
          <Trash2 className="w-3 h-3" /> حذف
        </button>
      </div>

      {showResults && <GameResults game={game} />}
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const GameResults: React.FC<{ game: GameRow }> = ({ game }) => {
  const playsQ = useLoad((st) => st.listGamePlays(game.id), [game.id]);
  const studentsQ = useLoad((st) => st.listStudents());
  const plays = playsQ.data ?? [];
  const home = plays.filter((p) => p.mode === 'home');
  const dir = game.content.language && game.content.language !== 'ar' ? 'ltr' : 'rtl';

  // Each student's best try, and how many times they played.
  const byStudent = useMemo(() => {
    const m = new Map<string, { name: string; best: GamePlayRow; tries: number; last: string }>();
    for (const p of home) {
      if (!p.studentId) continue;
      const cur = m.get(p.studentId);
      const pct = (x: GamePlayRow) => x.score / Math.max(1, x.total);
      if (!cur) m.set(p.studentId, { name: p.studentName ?? '—', best: p, tries: 1, last: p.createdAt });
      else {
        cur.tries++;
        if (pct(p) > pct(cur.best)) cur.best = p;
        if (p.createdAt > cur.last) cur.last = p.createdAt;
      }
    }
    return [...m.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.best.score / Math.max(1, b.best.total) - a.best.score / Math.max(1, a.best.total));
  }, [home]);

  const notPlayed = useMemo(() => {
    const played = new Set(byStudent.map((s) => s.id));
    return (studentsQ.data ?? []).filter((s) => s.groupIds?.includes(game.groupId) && !played.has(s.id));
  }, [studentsQ.data, byStudent, game.groupId]);

  // The questions most players got wrong (home + class): the weak parts.
  const weak = useMemo(() => {
    const stat = new Map<string, { right: number; all: number }>();
    for (const p of plays)
      for (const r of p.results) {
        const key = `${r.kind}${r.i}`;
        const s = stat.get(key) ?? { right: 0, all: 0 };
        s.all++;
        if (r.ok) s.right++;
        stat.set(key, s);
      }
    return [...stat.entries()]
      .map(([key, s]) => ({ kind: key[0] as 'q' | 'w', i: Number(key.slice(1)), pct: Math.round((100 * s.right) / s.all), all: s.all }))
      .filter((x) => x.all >= 2 && x.pct < 60)
      .sort((a, b) => a.pct - b.pct)
      .slice(0, 6);
  }, [plays]);

  const classPlays = plays.filter((p) => p.mode === 'class');

  if (playsQ.loading) return <div className="mt-3 text-xs text-slate-500">جارٍ تحميل النتائج…</div>;
  if (!plays.length) return <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">ما في نتائج بعد. ابعت الرابط للطلاب أو العبها بالصف.</div>;

  return (
    <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
      {weak.length > 0 && (
        <div>
          <div className="text-xs font-bold text-red-700 mb-1.5">⚠️ أكثر شي غلطوا فيه (اشرحه مرة ثانية)</div>
          <div className="space-y-1.5">
            {weak.map((w) => {
              const q = w.kind === 'q' ? game.content.questions[w.i] : null;
              const word = w.kind === 'w' ? game.content.words[w.i] : null;
              if (!q && !word) return null;
              return (
                <div key={`${w.kind}${w.i}`} className="rounded-xl bg-red-50 border border-red-100 px-3 py-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <span dir={dir} className="font-bold text-[#1F2937]">
                      {q ? q.text : word!.clue}
                    </span>
                    <span className="shrink-0 font-black text-red-700">{w.pct}% صح</span>
                  </div>
                  <div className="text-emerald-700 mt-0.5" dir={dir}>
                    ✓ {q ? q.options[q.correct] : word!.word}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {byStudent.length > 0 && (
        <div>
          <div className="text-xs font-bold text-slate-700 mb-1.5">من البيت ({byStudent.length} طالب)</div>
          <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
            {byStudent.map((s) => {
              const pct = Math.round((100 * s.best.score) / Math.max(1, s.best.total));
              return (
                <div key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                  <span className="font-medium truncate">{s.name}</span>
                  <span className="shrink-0 text-slate-500">
                    {s.tries > 1 ? `${s.tries} مرات · ` : ''}أفضل نتيجة{' '}
                    <b className={pct >= 80 ? 'text-emerald-700' : pct >= 50 ? 'text-amber-700' : 'text-red-700'}>
                      {s.best.score}/{s.best.total}
                    </b>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {notPlayed.length > 0 && (
        <div className="text-xs text-slate-600">
          <b>ما لعبوا بعد ({notPlayed.length}):</b> {notPlayed.map((s) => s.name.split(' ').slice(0, 2).join(' ')).join('، ')}
        </div>
      )}

      {classPlays.length > 0 && (
        <div>
          <div className="text-xs font-bold text-slate-700 mb-1.5">بالصف</div>
          <div className="space-y-1.5">
            {classPlays.slice(0, 5).map((p) => (
              <div key={p.id} className="rounded-xl bg-slate-50 px-3 py-2 text-xs flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-slate-500">{new Date(p.createdAt).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'numeric' })}</span>
                {(p.teams ?? []).map((t, i) => (
                  <span key={i}>
                    {t.name}: <b>{t.score}</b>
                  </span>
                ))}
                <span className="text-slate-500">
                  ({p.score}/{p.total} صح)
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------------ */

const TEAM_NAMES = ['فريق النجوم ⭐', 'فريق الصقور 🦅', 'فريق الأبطال 🏅', 'فريق العباقرة 💡'];

const TeamSetup: React.FC<{ game: GameRow; onCancel: () => void; onStart: (teams: string[]) => void }> = ({ game, onCancel, onStart }) => {
  const [count, setCount] = useState(2);
  const [names, setNames] = useState(TEAM_NAMES);
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-end sm:items-center justify-center p-3" onClick={onCancel}>
      <div className="bg-white rounded-3xl w-full max-w-md p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="font-bold text-[#1E3A5F]">
            {GAME_INFO[game.gameType].emoji} العب «{game.title}» بالصف
          </div>
          <button type="button" onClick={onCancel} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer" aria-label="إغلاق">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">قسّم الصف لفرق. كل سؤال لفريق بالدور، والفريق يتشاور ويحكيلك الجواب وانت بتضغطه. وصّل جوالك بالشاشة إذا في.</p>
        <div className="flex gap-2">
          {[2, 3, 4].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setCount(n)}
              className={`flex-1 py-2 rounded-xl border-2 text-sm font-bold cursor-pointer ${count === n ? 'border-[#1E3A5F] bg-[#E8F0F8] text-[#1E3A5F]' : 'border-slate-200 text-slate-600'}`}
            >
              {n} فرق
            </button>
          ))}
        </div>
        <div className="space-y-2">
          {names.slice(0, count).map((n, i) => (
            <input
              key={i}
              value={n}
              onChange={(e) => setNames((list) => list.map((x, k) => (k === i ? e.target.value.slice(0, 30) : x)))}
              className="w-full border border-slate-300 rounded-xl px-3 py-2"
              style={{ fontSize: 16 }}
              aria-label={`اسم الفريق ${i + 1}`}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={() => onStart(names.slice(0, count).map((n, i) => n.trim() || `فريق ${i + 1}`))}
          className="w-full py-3 rounded-xl bg-[#1E3A5F] text-white font-bold cursor-pointer"
        >
          ابدأ اللعب ▶
        </button>
      </div>
    </div>
  );
};

export default GamesPage;
