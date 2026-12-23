// «متابعة العملاء» (CRM) in the platform admin area.
// Who signed up and needs a welcome, whose birthday is near, who hasn't opened
// the platform for a long time, and whose free trial ends or ended without paying.
// Each person has a ready message: one tap opens the admin's own WhatsApp with
// the text typed in (the platform's WhatsApp number is blocked), or it can go by
// SMS from the platform balance. Every contact and note is saved in the log.
import React, { useMemo, useRef, useState } from 'react';
import {
  MessageCircle,
  MessageSquareText,
  Phone,
  Cake,
  UserPlus,
  Clock,
  Hourglass,
  Search,
  Settings2,
  StickyNote,
  Trash2,
  ChevronDown,
  Check,
  SkipForward,
} from 'lucide-react';
import {
  crmApi,
  fillTemplate,
  smsParts,
  whatsappLinks,
  SMS_ONE,
  TEMPLATE_LABEL,
  type CrmEvent,
  type CrmKind,
  type CrmOverview,
  type CrmPerson,
  type CrmSettings,
  type TemplateKey,
} from '../../data/crm';
import { useAsync, Spinner, ErrorBox, Modal, dateLabel, errText } from './adminUi';
import { notify } from '../../lib/notify';
import { timeAgo } from '../../lib/timeAgo';
import { localPhone as toLocalPhone } from '../../lib/phone';

const api = crmApi();

type Task = 'welcome' | 'birthday' | 'trial' | 'inactive';
type Status = 'all' | 'new' | 'in_trial' | 'trial_ended' | 'paying' | 'inactive' | 'birthday_week';
type Segment = 'all' | 'tutor' | 'school' | 'school_teacher';

const TASKS: { id: Task; label: string; icon: React.ElementType; tone: string }[] = [
  { id: 'welcome', label: 'ترحيب بالجدد', icon: UserPlus, tone: 'text-emerald-700' },
  { id: 'birthday', label: 'أعياد ميلاد', icon: Cake, tone: 'text-pink-700' },
  { id: 'trial', label: 'الفترة التجريبية', icon: Hourglass, tone: 'text-amber-700' },
  { id: 'inactive', label: 'غائبون', icon: Clock, tone: 'text-slate-700' },
];

const STATUS_LABEL: Record<Status, string> = {
  all: 'كل الحالات',
  new: 'جدد (آخر 14 يوماً)',
  in_trial: 'في الفترة التجريبية',
  trial_ended: 'انتهت تجربتهم بلا دفع',
  paying: 'مشتركون (دفعوا)',
  inactive: 'غائبون طويلاً',
  birthday_week: 'عيد ميلادهم هذا الأسبوع',
};

const SEGMENT_LABEL: Record<Segment, string> = {
  all: 'الكل',
  tutor: 'مدرّسون خصوصيون',
  school: 'مدارس ومراكز',
  school_teacher: 'معلمون في مدارس',
};

const PERSON_KIND: Record<CrmPerson['segment'], string> = {
  tutor: 'مدرّس خصوصي',
  school: 'مدير مدرسة أو مركز',
  school_teacher: 'معلم في مدرسة',
};

const KIND_LABEL: Record<CrmKind, string> = {
  welcome: 'ترحيب',
  birthday: 'عيد ميلاد',
  inactive: 'تذكير غياب',
  trial: 'الفترة التجريبية',
  note: 'ملاحظة',
  other: 'رسالة',
};
const CHANNEL_LABEL: Record<CrmEvent['channel'], string> = {
  whatsapp: 'واتساب',
  sms: 'SMS',
  call: 'اتصال',
  skip: 'تخطّي بلا رسالة',
  note: '',
};

const isDue = (p: CrmPerson, t: Task) =>
  t === 'welcome' ? p.needsWelcome : t === 'birthday' ? p.birthdayDue : t === 'trial' ? p.trialDue : p.inactiveDue;

const matchStatus = (p: CrmPerson, s: Status, inactiveDays: number) => {
  switch (s) {
    case 'all':
      return true;
    case 'new':
      return p.isNew;
    case 'in_trial':
      return p.trialState === 'trial';
    case 'trial_ended':
      return p.trialState === 'ended';
    case 'paying':
      return p.paying;
    case 'inactive':
      return p.inactiveDays >= inactiveDays;
    case 'birthday_week':
      return p.birthdayIn != null && p.birthdayIn <= 7;
  }
};

/** The ready message that fits this person now (task first, then whatever is due). */
function suggestedTemplate(p: CrmPerson, task: Task | null): TemplateKey | null {
  const order: Task[] = task ? [task] : ['welcome', 'birthday', 'trial', 'inactive'];
  for (const t of order) {
    if (task || isDue(p, t)) {
      if (t === 'welcome') return p.welcomeKind;
      if (t === 'birthday') return 'birthday';
      if (t === 'trial') return p.trialState === 'ended' ? 'trial_ended' : 'trial_soon';
      return 'inactive';
    }
  }
  return null;
}

const kindOfTemplate = (k: TemplateKey | 'custom'): CrmKind =>
  k === 'custom' ? 'other' : k.startsWith('welcome') ? 'welcome' : k === 'birthday' ? 'birthday' : k.startsWith('trial') ? 'trial' : 'inactive';

const daysFor = (k: TemplateKey | 'custom', p: CrmPerson) =>
  k === 'inactive' ? p.inactiveDays : k === 'trial_soon' ? p.trialDays : k === 'trial_ended' && p.trialDays != null ? -p.trialDays : null;

export const AdminCrmTab: React.FC = () => {
  const q = useAsync(() => api.overview());
  const [data, setData] = useState<CrmOverview | null>(null);
  const view = data ?? q.data;
  const [task, setTask] = useState<Task | null>(null);
  const [status, setStatus] = useState<Status>('all');
  const [segment, setSegment] = useState<Segment>('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const people = useMemo(() => view?.people ?? [], [view]);
  const counts = useMemo(() => {
    const c = {} as Record<Task, number>;
    for (const t of TASKS) c[t.id] = people.filter((p) => isDue(p, t.id)).length;
    return c;
  }, [people]);

  const list = useMemo(() => {
    const term = search.trim().replace(/\s+/g, ' ');
    const digits = term.replace(/\D/g, '');
    return people
      .filter((p) => !task || isDue(p, task))
      .filter((p) => segment === 'all' || p.segment === segment)
      .filter((p) => matchStatus(p, status, view?.settings.inactive_days ?? 14))
      .filter(
        (p) =>
          !term ||
          p.name.includes(term) ||
          p.orgs.some((o) => o.name.includes(term)) ||
          (digits.length >= 3 && (p.phone ?? '').replace(/\D/g, '').includes(digits.replace(/^0/, '')))
      )
      .sort((a, b) => {
        if (task === 'birthday') return (a.birthdayIn ?? 99) - (b.birthdayIn ?? 99);
        if (task === 'trial') return (a.trialDays ?? 0) - (b.trialDays ?? 0);
        if (task === 'inactive') return b.inactiveDays - a.inactiveDays;
        return b.joinedAt.localeCompare(a.joinedAt);
      });
  }, [people, task, segment, status, search, view]);

  if (q.error) return <ErrorBox text={q.error} />;
  if (!view) return <Spinner />;

  // Updates one person in place after a message or note (and re-checks what is still due).
  const patchPerson = (id: string, fn: (p: CrmPerson) => CrmPerson) =>
    setData({ ...view, people: view.people.map((p) => (p.id === id ? fn(p) : p)) });

  const afterEvent = (p: CrmPerson, ev: CrmEvent) =>
    patchPerson(p.id, (x) => {
      const next = { ...x, events: [ev, ...x.events] };
      if (ev.kind === 'welcome') next.needsWelcome = false;
      if (ev.kind === 'birthday') next.birthdayDue = false;
      if (ev.kind === 'inactive') next.inactiveDue = false;
      if (ev.kind === 'trial') next.trialDue = false;
      return next;
    });

  const afterRemove = (p: CrmPerson, ev: CrmEvent) =>
    patchPerson(p.id, (x) => ({
      ...x,
      events: x.events.filter((e) => e.id !== ev.id),
      needsWelcome: ev.kind === 'welcome' && x.isNew && !x.events.some((e) => e.id !== ev.id && e.kind === 'welcome') ? true : x.needsWelcome,
    }));

  const totalDue = TASKS.reduce((n, t) => n + counts[t.id], 0);

  return (
    <div className="space-y-4 text-xs">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-extrabold text-[#1E3A5F] text-sm">متابعة المدرّسين والمدارس</h2>
          <p className="text-slate-500 mt-0.5">
            {totalDue ? `${totalDue} رسالة جاهزة تنتظر الإرسال اليوم.` : 'لا رسائل مستحقة الآن. أحسنت!'} الرسالة تفتح من واتساب هاتفك بضغطة.
          </p>
        </div>
        <button
          onClick={() => setShowSettings(true)}
          className="shrink-0 flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-50"
        >
          <Settings2 className="w-4 h-4" /> الرسائل الجاهزة
        </button>
      </div>

      {/* What needs a message today */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {TASKS.map((t) => {
          const Icon = t.icon;
          const on = task === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                setTask(on ? null : t.id);
                setOpen(null);
              }}
              className={`p-3 rounded-2xl border text-right transition-all ${on ? 'border-[#1E3A5F] bg-[#E8F0F8] shadow-xs' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
            >
              <span className={`flex items-center gap-1.5 font-bold ${t.tone}`}>
                <Icon className="w-4 h-4" /> {t.label}
              </span>
              <span className="block text-xl font-black text-[#1E3A5F] tabular-nums mt-1">{counts[t.id]}</span>
              <span className="block text-[10px] text-slate-500">{on ? 'اضغط لعرض الكل' : 'بحاجة لرسالة'}</span>
            </button>
          );
        })}
      </div>

      {/* Segments and search */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3 space-y-2">
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {(Object.keys(SEGMENT_LABEL) as Segment[]).map((s) => (
            <button
              key={s}
              onClick={() => setSegment(s)}
              className={`px-3 py-1.5 rounded-full font-bold whitespace-nowrap shrink-0 ${segment === s ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'}`}
            >
              {SEGMENT_LABEL[s]} <span className="opacity-70 tabular-nums">({s === 'all' ? people.length : people.filter((p) => p.segment === s).length})</span>
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as Status)}
            className="w-full p-2 border border-slate-300 rounded-xl bg-white text-base sm:text-xs"
            aria-label="الحالة"
          >
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]} ({people.filter((p) => matchStatus(p, s, view.settings.inactive_days)).length})
              </option>
            ))}
          </select>
          <label className="relative block">
            <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 right-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث بالاسم أو الجهة أو الرقم"
              className="w-full p-2 pr-8 border border-slate-300 rounded-xl text-base sm:text-xs"
            />
          </label>
        </div>
      </div>

      <p className="text-slate-500">
        {list.length} {task ? `من «${TASKS.find((t) => t.id === task)?.label}»` : 'شخص'}
      </p>

      {!list.length ? (
        <div className="p-6 bg-white border border-slate-200 rounded-2xl text-center text-slate-500">
          {task ? 'لا أحد يحتاج رسالة هنا الآن.' : 'لا نتائج بهذه التصفية.'}
        </div>
      ) : (
        <div className="space-y-2">
          {list.map((p) => (
            <PersonCard
              key={`${p.id}-${task ?? ''}`}
              person={p}
              task={task}
              settings={view.settings}
              expanded={open === p.id}
              onToggle={() => setOpen(open === p.id ? null : p.id)}
              onEvent={(ev) => afterEvent(p, ev)}
              onRemove={(ev) => afterRemove(p, ev)}
            />
          ))}
        </div>
      )}

      {showSettings && (
        <SettingsModal
          settings={view.settings}
          onClose={() => setShowSettings(false)}
          onSaved={(s) => {
            setData({ ...view, settings: s });
            setShowSettings(false);
            // Days settings change who is due: read the lists again.
            api.overview().then(setData).catch(() => undefined);
          }}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------- One person
const PersonCard: React.FC<{
  person: CrmPerson;
  task: Task | null;
  settings: CrmSettings;
  expanded: boolean;
  onToggle: () => void;
  onEvent: (ev: CrmEvent) => void;
  onRemove: (ev: CrmEvent) => void;
}> = ({ person: p, task, settings, expanded, onToggle, onEvent, onRemove }) => {
  const suggested = suggestedTemplate(p, task);
  const [tpl, setTpl] = useState<TemplateKey | 'custom'>(suggested ?? 'custom');
  const textFor = (k: TemplateKey | 'custom') => (k === 'custom' ? '' : fillTemplate(settings.templates[k] ?? '', p, settings, daysFor(k, p)));
  // The short SMS version (one message = 70 Arabic letters).
  const smsFor = (k: TemplateKey | 'custom') => (k === 'custom' ? '' : fillTemplate(settings.sms_templates[k] ?? '', p, settings, daysFor(k, p)));
  const [text, setText] = useState(() => textFor(suggested ?? 'custom'));
  const [smsText, setSmsText] = useState(() => smsFor(suggested ?? 'custom'));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmSms, setConfirmSms] = useState(false);
  const waTried = useRef<string | null>(null);

  const kind = kindOfTemplate(tpl);
  const org = p.orgs.find((o) => o.id === p.trialOrg) ?? p.orgs.find((o) => o.role === 'owner') ?? p.orgs[0];
  const wa = whatsappLinks(p.phone, text);
  const localPhone = toLocalPhone(p.phone);

  const log = async (channel: CrmEvent['channel'], body: string | null, k: CrmKind = kind) => {
    setBusy(true);
    try {
      const ev = await api.log({ userId: p.id, kind: k, channel, body, organizationId: org?.id ?? null });
      onEvent(ev);
      return ev;
    } catch (e) {
      notify(errText(e, 'تعذّر الحفظ.'), 'warning');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const sendSms = async () => {
    setConfirmSms(false);
    setBusy(true);
    try {
      const ev = await api.sendSms({ userId: p.id, kind, body: smsText.trim(), organizationId: org?.id ?? null });
      if (ev) onEvent(ev);
      notify('أُرسلت الرسالة النصية.', 'success');
    } catch (e) {
      notify(errText(e, 'تعذّر إرسال الرسالة النصية.'), 'warning');
    } finally {
      setBusy(false);
    }
  };

  const badges: { t: string; c: string }[] = [];
  if (p.needsWelcome) badges.push({ t: 'يحتاج ترحيباً', c: 'bg-emerald-100 text-emerald-800' });
  if (p.birthdayIn != null && p.birthdayIn <= 7)
    badges.push({ t: p.birthdayIn === 0 ? '🎂 عيد ميلاده اليوم' : p.birthdayIn === 1 ? '🎂 عيد ميلاده غداً' : `🎂 عيد ميلاده بعد ${p.birthdayIn} أيام`, c: 'bg-pink-100 text-pink-800' });
  if (p.trialState === 'trial' && p.trialDays != null)
    badges.push({ t: p.trialDays === 0 ? 'التجربة تنتهي اليوم' : `التجربة: باقي ${p.trialDays} يوم`, c: p.trialDue ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600' });
  if (p.trialState === 'ended' && p.trialDays != null)
    badges.push({ t: `انتهت التجربة قبل ${-p.trialDays} يوم بلا دفع`, c: 'bg-rose-100 text-rose-800' });
  if (p.paying) badges.push({ t: 'مشترك', c: 'bg-blue-100 text-blue-800' });
  if (p.inactiveDue) badges.push({ t: `غائب منذ ${p.inactiveDays} يوماً`, c: 'bg-slate-200 text-slate-700' });

  const quickTpl = suggested;
  const quickText = quickTpl ? textFor(quickTpl) : '';
  const quickWa = quickTpl ? whatsappLinks(p.phone, quickText) : [];
  // Trying the second code after the first one must not log the same message twice.
  const logQuick = () => {
    if (waTried.current === quickText) return;
    waTried.current = quickText;
    void log('whatsapp', quickText, kindOfTemplate(quickTpl!)).then((ev) => ev && notify('فُتح واتساب، وسُجّلت الرسالة كمُرسلة.', 'success'));
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
      <div className="p-3 flex items-start gap-3">
        <button onClick={onToggle} className="flex-1 min-w-0 text-right">
          <div className="flex items-center gap-1.5">
            <strong className="text-sm text-slate-900 truncate">{p.name || 'بدون اسم'}</strong>
            <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </div>
          <div className="text-[11px] text-slate-500 truncate">
            {PERSON_KIND[p.segment]} · {p.orgs.map((o) => o.name).join('، ')}
          </div>
          <div className="text-[11px] text-slate-500">
            سجّل {timeAgo(p.joinedAt)} · آخر دخول: {p.lastSeen ? timeAgo(p.lastSeen) : 'لم يُسجَّل'}
          </div>
          {badges.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {badges.map((b) => (
                <span key={b.t} className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${b.c}`}>
                  {b.t}
                </span>
              ))}
            </div>
          )}
        </button>
        {/* One tap: open WhatsApp with the ready message, and mark it sent. */}
        {quickWa.length > 0 && !expanded && (
          <div className="shrink-0 flex flex-col items-stretch gap-1">
            <a
              href={quickWa[0].href}
              target="_blank"
              rel="noreferrer"
              onClick={logQuick}
              className="flex flex-col items-center gap-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl px-3 py-2 font-bold"
            >
              <MessageCircle className="w-5 h-5" />
              <span className="text-[10px]">واتساب <span dir="ltr">{quickWa[0].code}</span></span>
            </a>
            {quickWa[1] && (
              <a
                href={quickWa[1].href}
                target="_blank"
                rel="noreferrer"
                onClick={logQuick}
                title="إذا كان واتساب الشخص على المقدمة الأخرى"
                className="text-center border border-emerald-600 text-emerald-700 bg-white rounded-lg px-2 py-1 text-[10px] font-bold"
              >
                أو <span dir="ltr">{quickWa[1].code}</span>
              </a>
            )}
          </div>
        )}
      </div>

      {expanded && (
        <div className="border-t border-slate-100 p-3 space-y-3 bg-slate-50/60">
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <Info label="الرقم" value={<span dir="ltr" className="tabular-nums">{localPhone || '—'}</span>} />
            <Info label="تاريخ الميلاد" value={p.birthDate ? dateLabel(p.birthDate) : 'غير مسجّل'} />
            <Info label="تاريخ التسجيل" value={dateLabel(p.joinedAt)} />
            <Info label="آخر دخول" value={p.lastSeen ? dateLabel(p.lastSeen) : 'لم يُسجَّل'} />
            {p.orgs.map((o) => (
              <Info
                key={o.id}
                wide
                label={`${o.name} (${o.role === 'owner' ? 'المالك' : 'معلم'})`}
                value={`${o.students} طالب · ${o.papers30d} ورقة آخر 30 يوماً${o.trialEndsOn && !o.paid ? ` · التجربة حتى ${dateLabel(o.trialEndsOn)}` : ''}${o.paid ? ' · دفع' : ''}`}
              />
            ))}
          </div>

          {/* Message */}
          <div className="space-y-2">
            <select
              value={tpl}
              onChange={(e) => {
                const k = e.target.value as TemplateKey | 'custom';
                setTpl(k);
                setText(textFor(k));
                setSmsText(smsFor(k));
              }}
              className="w-full p-2 border border-slate-300 rounded-xl bg-white text-base sm:text-xs"
              aria-label="الرسالة الجاهزة"
            >
              {(Object.keys(TEMPLATE_LABEL) as TemplateKey[]).map((k) => (
                <option key={k} value={k}>
                  {TEMPLATE_LABEL[k]}
                </option>
              ))}
              <option value="custom">رسالة أكتبها بنفسي</option>
            </select>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              placeholder="اكتب الرسالة…"
              className="w-full p-2.5 border border-slate-300 rounded-xl bg-white leading-relaxed text-base sm:text-xs"
            />
            <div className="flex flex-wrap gap-2">
              {wa.length > 0 && text.trim() ? (
                wa.map((w, i) => (
                  <a
                    key={w.code}
                    href={w.href}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => {
                      if (waTried.current === text) return;
                      waTried.current = text;
                      void log('whatsapp', text);
                    }}
                    className={
                      i === 0
                        ? 'flex-1 min-w-[8rem] flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl px-3 py-2.5 font-bold'
                        : 'flex items-center justify-center gap-1.5 border border-emerald-600 text-emerald-700 bg-white rounded-xl px-3 py-2.5 font-bold'
                    }
                  >
                    <MessageCircle className="w-4 h-4" /> {i === 0 ? 'واتساب' : 'أو واتساب'} <span dir="ltr">{w.code}</span>
                  </a>
                ))
              ) : (
                <span className="flex-1 text-slate-500 p-2">{p.phone ? 'اكتب الرسالة أولاً.' : 'لا يوجد رقم لهذا الشخص.'}</span>
              )}
              {p.phone && (
                <button
                  disabled={busy}
                  onClick={() => setConfirmSms(!confirmSms)}
                  className="flex items-center gap-1.5 border border-slate-300 bg-white rounded-xl px-3 py-2.5 font-bold text-slate-700 disabled:opacity-50"
                >
                  <MessageSquareText className="w-4 h-4" /> SMS من دقة
                </button>
              )}
              {p.phone && (
                <a
                  href={`tel:${p.phone}`}
                  onClick={() => void log('call', null)}
                  className="flex items-center gap-1.5 border border-slate-300 bg-white rounded-xl px-3 py-2.5 font-bold text-slate-700"
                >
                  <Phone className="w-4 h-4" /> اتصال
                </a>
              )}
              {kind !== 'other' && isDue(p, kind as Task) && (
                <button
                  disabled={busy}
                  onClick={() => void log('skip', null)}
                  className="flex items-center gap-1.5 text-slate-500 rounded-xl px-2 py-2.5 font-bold disabled:opacity-50"
                  title="يخرج من القائمة بدون رسالة"
                >
                  <SkipForward className="w-4 h-4" /> تخطّي
                </button>
              )}
            </div>
            {confirmSms && (
              <SmsBox text={smsText} onChange={setSmsText} busy={busy} onSend={sendSms} onCancel={() => setConfirmSms(false)} />
            )}
          </div>

          {/* Note */}
          <div className="flex gap-2 items-start">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="ملاحظة (مثلاً: اتصلت به، يريد تجربة امتحان رياضيات…)"
              className="flex-1 p-2 border border-slate-300 rounded-xl bg-white text-base sm:text-xs"
            />
            <button
              disabled={busy || !note.trim()}
              onClick={async () => {
                if (await log('note', note.trim(), 'note')) setNote('');
              }}
              className="shrink-0 flex items-center gap-1 bg-[#1E3A5F] text-white rounded-xl px-3 py-2 font-bold disabled:opacity-40"
            >
              <StickyNote className="w-4 h-4" /> حفظ
            </button>
          </div>

          {/* History */}
          <div className="space-y-1.5">
            <strong className="text-slate-700">سجل التواصل</strong>
            {!p.events.length ? (
              <p className="text-slate-500">لا تواصل مسجّل بعد.</p>
            ) : (
              p.events.map((e) => (
                <div key={e.id} className="flex items-start gap-2 bg-white border border-slate-200 rounded-xl p-2">
                  {e.channel === 'note' ? <StickyNote className="w-4 h-4 text-slate-400 shrink-0" /> : <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-slate-700">
                      {KIND_LABEL[e.kind]}
                      {CHANNEL_LABEL[e.channel] ? ` · ${CHANNEL_LABEL[e.channel]}` : ''}
                      <span className="font-normal text-slate-500"> · {timeAgo(e.at)}{e.by ? ` · ${e.by}` : ''}</span>
                    </div>
                    {e.body && <p className="text-slate-600 whitespace-pre-line break-words line-clamp-3">{e.body}</p>}
                  </div>
                  <button
                    onClick={async () => {
                      try {
                        await api.remove(e.id);
                        onRemove(e);
                      } catch (err) {
                        notify(errText(err, 'تعذّر الحذف.'), 'warning');
                      }
                    }}
                    className="text-slate-400 hover:text-rose-600 shrink-0 p-1"
                    aria-label="حذف من السجل"
                    title="حذف (مثلاً إذا لم تُرسل الرسالة فعلاً)"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** Letters used out of the 70 of one Arabic SMS, in green while it fits one message. */
const SmsCounter: React.FC<{ text: string; approx?: boolean }> = ({ text, approx }) => {
  const parts = smsParts(text);
  const ok = parts <= 1;
  return (
    <span className={`font-bold tabular-nums ${ok ? 'text-emerald-700' : 'text-rose-700'}`}>
      {approx ? 'تقريباً ' : ''}
      {text.length}/{SMS_ONE} حرف · {ok ? 'رسالة واحدة' : `${parts} رسائل`}
    </span>
  );
};

// The short SMS text: editable, with the live counter. Sending more than one
// message needs a second, clearly labelled tap.
const SmsBox: React.FC<{ text: string; onChange: (t: string) => void; busy: boolean; onSend: () => void; onCancel: () => void }> = ({
  text,
  onChange,
  busy,
  onSend,
  onCancel,
}) => {
  const parts = smsParts(text);
  return (
    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-2">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-amber-900">رسالة SMS قصيرة (من رصيد المنصة)</strong>
        <SmsCounter text={text} />
      </div>
      <textarea
        value={text}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        placeholder="اكتب رسالة قصيرة…"
        className="w-full p-2.5 border border-amber-300 rounded-xl bg-white leading-relaxed text-base sm:text-xs"
      />
      {parts > 1 && (
        <p className="text-rose-700">
          الرسالة أطول من 70 حرفاً، فستُحسب {parts} رسائل من الرصيد. اختصرها لتصبح رسالة واحدة.
        </p>
      )}
      <div className="flex gap-2">
        <button
          onClick={onSend}
          disabled={busy || !text.trim()}
          className={`${parts > 1 ? 'bg-rose-700' : 'bg-[#1E3A5F]'} text-white rounded-lg px-3 py-1.5 font-bold disabled:opacity-50`}
        >
          {parts > 1 ? `أرسل رغم ذلك (${parts} رسائل)` : 'أرسل SMS'}
        </button>
        <button onClick={onCancel} className="text-slate-600 px-3 py-1.5">
          إلغاء
        </button>
      </div>
    </div>
  );
};

const Info: React.FC<{ label: string; value: React.ReactNode; wide?: boolean }> = ({ label, value, wide }) => (
  <div className={`bg-white border border-slate-200 rounded-xl p-2 ${wide ? 'col-span-2' : ''}`}>
    <span className="block text-slate-500 truncate">{label}</span>
    <span className="block font-bold text-slate-800">{value}</span>
  </div>
);

// ---------------------------------------------------------------- Ready messages & days
/** Fills the words with typical lengths, to estimate the SMS size while editing. */
const sampleFill = (t: string) =>
  t.replaceAll('{الاسم}', 'عبدالرحمن').replaceAll('{الجهة}', 'مدرسة الأمل').replaceAll('{الأيام}', '14').replaceAll('{الرابط}', 'https://dequa.study');
const SettingsModal: React.FC<{ settings: CrmSettings; onClose: () => void; onSaved: (s: CrmSettings) => void }> = ({ settings, onClose, onSaved }) => {
  const [s, setS] = useState<CrmSettings>(settings);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.saveSettings(s);
      notify('حُفظت الرسائل والإعدادات.', 'success');
      onSaved(s);
    } catch (e) {
      notify(errText(e, 'تعذّر الحفظ. تأكد أن الأيام أرقام معقولة.'), 'warning');
    } finally {
      setBusy(false);
    }
  };
  const num = 'w-full p-2 border border-slate-300 rounded-lg text-base sm:text-xs';
  return (
    <Modal title="الرسائل الجاهزة وإعدادات المتابعة" onClose={onClose} wide>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="font-bold text-slate-700">يُعتبر غائباً بعد (يوم)</span>
          <input type="number" min={3} max={365} value={s.inactive_days} onChange={(e) => setS({ ...s, inactive_days: Number(e.target.value) })} className={num} />
        </label>
        <label className="space-y-1">
          <span className="font-bold text-slate-700">تذكير قبل نهاية التجربة بـ (يوم)</span>
          <input type="number" min={0} max={30} value={s.trial_soon_days} onChange={(e) => setS({ ...s, trial_soon_days: Number(e.target.value) })} className={num} />
        </label>
        <label className="space-y-1 col-span-2">
          <span className="font-bold text-slate-700">الرابط داخل الرسائل {'{الرابط}'}</span>
          <input dir="ltr" value={s.link} onChange={(e) => setS({ ...s, link: e.target.value })} className={num} />
        </label>
      </div>
      <p className="text-slate-500 bg-slate-50 rounded-xl p-2">
        تُستبدل هذه الكلمات تلقائياً: {'{الاسم}'} الاسم الأول، {'{الجهة}'} اسم المدرسة أو الأكاديمية، {'{الأيام}'} عدد الأيام، {'{الرابط}'} رابط المنصة.
      </p>
      <p className="text-slate-500 bg-amber-50 rounded-xl p-2">
        لكل رسالة نسختان: الطويلة لواتساب، والقصيرة للـSMS. الرسالة النصية بالعربي تتسع لـ70 حرفاً فقط، وما زاد يُحسب رسالتين أو أكثر من الرصيد.
        العدّاد يحسب الاسم والجهة بطول تقريبي.
      </p>
      {(Object.keys(TEMPLATE_LABEL) as TemplateKey[]).map((k) => (
        <div key={k} className="space-y-1 border-t border-slate-100 pt-2">
          <span className="font-bold text-slate-700 block">{TEMPLATE_LABEL[k]}</span>
          <span className="text-slate-500 block">واتساب</span>
          <textarea
            value={s.templates[k] ?? ''}
            onChange={(e) => setS({ ...s, templates: { ...s.templates, [k]: e.target.value } })}
            rows={4}
            aria-label={`${TEMPLATE_LABEL[k]}: واتساب`}
            className="w-full p-2 border border-slate-300 rounded-lg leading-relaxed text-base sm:text-xs"
          />
          <span className="flex items-center justify-between gap-2 text-slate-500">
            <span>SMS قصيرة</span>
            <SmsCounter text={sampleFill(s.sms_templates[k] ?? '')} approx />
          </span>
          <textarea
            value={s.sms_templates[k] ?? ''}
            onChange={(e) => setS({ ...s, sms_templates: { ...s.sms_templates, [k]: e.target.value } })}
            rows={2}
            aria-label={`${TEMPLATE_LABEL[k]}: SMS`}
            className="w-full p-2 border border-amber-300 rounded-lg leading-relaxed text-base sm:text-xs"
          />
        </div>
      ))}
      <div className="flex gap-2 pt-1">
        <button onClick={save} disabled={busy} className="bg-[#1E3A5F] text-white rounded-xl px-4 py-2 font-bold disabled:opacity-50">
          {busy ? 'جارٍ الحفظ…' : 'حفظ'}
        </button>
        <button onClick={onClose} className="text-slate-600 px-4 py-2">
          إلغاء
        </button>
      </div>
    </Modal>
  );
};
