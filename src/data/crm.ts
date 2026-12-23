// Platform admin «متابعة العملاء» (CRM): new sign-ups, welcome and birthday
// messages, reminders for inactive teachers and trials, notes per person.
// Messages leave from the admin's own WhatsApp (wa.me link) or by SMS from the
// platform balance (crm-sms function). The database checks the «crm» section.
import { supabase } from '../lib/supabase';
import { countryCodeOf, whatsappNumbers } from '../lib/phone';

export type CrmKind = 'welcome' | 'birthday' | 'inactive' | 'trial' | 'note' | 'other';
export type CrmChannel = 'whatsapp' | 'sms' | 'call' | 'skip' | 'note';
export type CrmSegment = 'tutor' | 'school' | 'school_teacher';
export type TemplateKey =
  | 'welcome_tutor'
  | 'welcome_school'
  | 'welcome_teacher'
  | 'birthday'
  | 'inactive'
  | 'trial_soon'
  | 'trial_ended';

export interface CrmOrg {
  id: string;
  name: string;
  kind: 'individual_teacher' | 'school' | 'learning_center';
  role: 'owner' | 'teacher';
  status: string;
  subStatus: string | null;
  trialEndsOn: string | null;
  paid: boolean;
  students: number;
  papers30d: number;
}

export interface CrmEvent {
  id: string;
  kind: CrmKind;
  channel: CrmChannel;
  body: string | null;
  at: string;
  by: string | null;
}

export interface CrmPerson {
  id: string;
  name: string;
  phone: string | null;
  birthDate: string | null;
  joinedAt: string;
  lastSeen: string | null;
  orgs: CrmOrg[];
  events: CrmEvent[];
  isNew: boolean;
  needsWelcome: boolean;
  welcomeKind: TemplateKey;
  birthdayIn: number | null;
  birthdayDue: boolean;
  inactiveDays: number;
  inactiveDue: boolean;
  trialState: 'trial' | 'ended' | null;
  trialDays: number | null;
  trialOrg: string | null;
  trialDue: boolean;
  paying: boolean;
  segment: CrmSegment;
}

export interface CrmSettings {
  inactive_days: number;
  trial_soon_days: number;
  link: string;
  templates: Partial<Record<TemplateKey, string>>;
  /** Short versions for SMS: one Arabic SMS holds only 70 letters. */
  sms_templates: Partial<Record<TemplateKey, string>>;
}

/** One Arabic SMS holds 70 letters; longer text is sent and charged as several messages. */
export const SMS_ONE = 70;

export interface CrmOverview {
  settings: CrmSettings;
  today: string;
  people: CrmPerson[];
}

export const TEMPLATE_LABEL: Record<TemplateKey, string> = {
  welcome_tutor: 'ترحيب: مدرّس خصوصي',
  welcome_school: 'ترحيب: مدرسة أو مركز',
  welcome_teacher: 'ترحيب: معلم في مدرسة',
  birthday: 'تهنئة عيد ميلاد',
  inactive: 'تذكير من غاب طويلاً',
  trial_soon: 'التجربة تنتهي قريباً',
  trial_ended: 'انتهت التجربة بلا اشتراك',
};

/** Fills {الاسم} {الجهة} {الأيام} {الرابط} in a ready message. */
export function fillTemplate(text: string, p: CrmPerson, settings: CrmSettings, days?: number | null): string {
  const first = (p.name || '').replace(/^(أ\.|د\.|م\.|الأستاذ|الأستاذة|أستاذ|أستاذة)\s*/, '').trim().split(/\s+/)[0] || '';
  const org = p.orgs.find((o) => o.id === p.trialOrg) ?? p.orgs.find((o) => o.role === 'owner') ?? p.orgs[0];
  return text
    .replaceAll('{الاسم}', first)
    .replaceAll('{الجهة}', org?.name ?? '')
    .replaceAll('{الأيام}', days == null ? '' : String(days))
    .replaceAll('{الرابط}', settings.link || '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * WhatsApp links that open the admin's own WhatsApp with the message typed in: the
 * number as saved first, then (for Palestinian mobiles) the same number on the other
 * code, because a WhatsApp account may be on +970 or on +972.
 */
export function whatsappLinks(phone: string | null, text: string): { code: string; href: string }[] {
  return whatsappNumbers(phone).map((n) => ({ code: countryCodeOf(n), href: `https://wa.me/${n}?text=${encodeURIComponent(text)}` }));
}

/** SMS parts: Arabic text uses 70 letters per message (67 when split). */
export function smsParts(text: string): number {
  const arabic = /[^\u0000-\u007f]/.test(text);
  const single = arabic ? 70 : 160;
  const multi = arabic ? 67 : 153;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

type Row = {
  user_id: string;
  full_name: string | null;
  phone: string | null;
  birth_date: string | null;
  joined_at: string;
  last_seen: string | null;
  orgs: { id: string; name: string; kind: CrmOrg['kind']; role: CrmOrg['role']; status: string; sub_status: string | null; trial_ends_on: string | null; paid: boolean; students: number; papers_30d: number }[] | null;
  events: CrmEvent[] | null;
  is_new: boolean;
  needs_welcome: boolean;
  welcome_kind: TemplateKey;
  birthday_in: number | null;
  birthday_due: boolean;
  inactive_days: number;
  inactive_due: boolean;
  trial_state: 'trial' | 'ended' | null;
  trial_days: number | null;
  trial_org: string | null;
  trial_due: boolean;
  paying: boolean;
  segment: CrmSegment;
};

const toPerson = (r: Row): CrmPerson => ({
  id: r.user_id,
  name: r.full_name ?? '',
  phone: r.phone,
  birthDate: r.birth_date,
  joinedAt: r.joined_at,
  lastSeen: r.last_seen,
  orgs: (r.orgs ?? []).map((o) => ({
    id: o.id,
    name: o.name,
    kind: o.kind,
    role: o.role,
    status: o.status,
    subStatus: o.sub_status,
    trialEndsOn: o.trial_ends_on,
    paid: !!o.paid,
    students: o.students ?? 0,
    papers30d: o.papers_30d ?? 0,
  })),
  events: r.events ?? [],
  isNew: r.is_new,
  needsWelcome: r.needs_welcome,
  welcomeKind: r.welcome_kind,
  birthdayIn: r.birthday_in,
  birthdayDue: r.birthday_due,
  inactiveDays: r.inactive_days ?? 0,
  inactiveDue: r.inactive_due,
  trialState: r.trial_state,
  trialDays: r.trial_days,
  trialOrg: r.trial_org,
  trialDue: r.trial_due,
  paying: r.paying,
  segment: r.segment,
});

export interface CrmApi {
  overview(): Promise<CrmOverview>;
  log(input: { userId: string; kind: CrmKind; channel: CrmChannel; body?: string | null; organizationId?: string | null }): Promise<CrmEvent>;
  remove(eventId: string): Promise<void>;
  sendSms(input: { userId: string; kind: CrmKind; body: string; organizationId?: string | null }): Promise<CrmEvent | null>;
  saveSettings(s: CrmSettings): Promise<void>;
}

function realApi(): CrmApi {
  const db = supabase!;
  return {
    async overview() {
      const { data, error } = await db.rpc('admin_crm_overview');
      if (error) throw new Error(error.message);
      const d = data as { settings: Partial<CrmSettings> | null; today: string; people: Row[] };
      const st = d.settings ?? {};
      return {
        settings: {
          inactive_days: st.inactive_days ?? 14,
          trial_soon_days: st.trial_soon_days ?? 3,
          link: st.link ?? '',
          templates: st.templates ?? {},
          sms_templates: st.sms_templates ?? {},
        },
        today: d.today,
        people: (d.people ?? []).map(toPerson),
      };
    },
    async log(input) {
      const { data, error } = await db
        .from('crm_events')
        .insert({
          user_id: input.userId,
          kind: input.kind,
          channel: input.channel,
          body: input.body ?? null,
          organization_id: input.organizationId ?? null,
        })
        .select('id, kind, channel, body, created_at')
        .single();
      if (error) throw new Error('تعذّر الحفظ. حاول مرة أخرى.');
      return { id: data.id, kind: data.kind, channel: data.channel, body: data.body, at: data.created_at, by: null };
    },
    async remove(eventId) {
      const { error } = await db.from('crm_events').delete().eq('id', eventId);
      if (error) throw new Error('تعذّر الحذف.');
    },
    async sendSms(input) {
      const { data, error } = await db.functions.invoke('crm-sms', { body: input });
      if (error) {
        let msg = 'تعذّر إرسال الرسالة النصية الآن.';
        try {
          const body = await (error as { context?: Response }).context?.json();
          if (body?.error) msg = body.error;
        } catch {
          // keep the general message
        }
        throw new Error(msg);
      }
      const ev = (data as { event?: { id: string; created_at: string } | null })?.event;
      return ev ? { id: ev.id, kind: input.kind, channel: 'sms', body: input.body, at: ev.created_at, by: null } : null;
    },
    async saveSettings(s) {
      const { error } = await db.rpc('admin_crm_save_settings', { p_value: s });
      if (error) throw new Error(error.message);
    },
  };
}

// Demo mode: a few made-up people so the screen can be tried without a database.
function demoApi(): CrmApi {
  const day = 86400000;
  const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString();
  const date = (offsetDays: number) => iso(offsetDays).slice(0, 10);
  const base = {
    events: [] as CrmEvent[],
    isNew: false,
    needsWelcome: false,
    birthdayIn: null,
    birthdayDue: false,
    inactiveDays: 1,
    inactiveDue: false,
    trialState: null,
    trialDays: null,
    trialOrg: null,
    trialDue: false,
    paying: false,
    birthDate: null,
  };
  const org = (id: string, name: string, kind: CrmOrg['kind'], role: CrmOrg['role'], extra: Partial<CrmOrg> = {}): CrmOrg => ({
    id, name, kind, role, status: 'active', subStatus: 'trial', trialEndsOn: date(20), paid: false, students: 25, papers30d: 40, ...extra,
  });
  const people: CrmPerson[] = [
    { ...base, id: 'd1', name: 'أ. محمد المصري', phone: '+970599123456', joinedAt: iso(-1), lastSeen: iso(0), isNew: true, needsWelcome: true, welcomeKind: 'welcome_tutor', segment: 'tutor', trialState: 'trial', trialDays: 29, trialOrg: 'o1', orgs: [org('o1', 'أكاديمية محمد المصري', 'individual_teacher', 'owner', { trialEndsOn: date(29), students: 0, papers30d: 0 })] },
    { ...base, id: 'd2', name: 'أ. سميرة عكيلة', phone: '+970599222333', joinedAt: iso(-3), lastSeen: iso(-1), isNew: true, needsWelcome: true, welcomeKind: 'welcome_school', segment: 'school', trialState: 'trial', trialDays: 27, trialOrg: 'o2', orgs: [org('o2', 'مدرسة الأمل الخاصة', 'school', 'owner', { trialEndsOn: date(27), students: 280 })] },
    { ...base, id: 'd3', name: 'أ. ريم شملخ', phone: '+970599444555', birthDate: '1991' + date(0).slice(4), birthdayIn: 0, birthdayDue: true, joinedAt: iso(-40), lastSeen: iso(-2), welcomeKind: 'welcome_teacher', segment: 'school_teacher', paying: true, orgs: [org('o2', 'مدرسة الأمل الخاصة', 'school', 'teacher', { paid: true, subStatus: 'active' })] },
    { ...base, id: 'd4', name: 'أ. تامر السراج', phone: '+970599666777', joinedAt: iso(-45), lastSeen: iso(-21), inactiveDays: 21, inactiveDue: true, welcomeKind: 'welcome_tutor', segment: 'tutor', trialState: 'ended', trialDays: -5, trialOrg: 'o4', trialDue: true, orgs: [org('o4', 'أكاديمية تامر السراج', 'individual_teacher', 'owner', { trialEndsOn: date(-5), subStatus: 'active', papers30d: 3 })] },
    { ...base, id: 'd5', name: 'د. خالد التميمي', phone: '+970599888999', joinedAt: iso(-28), lastSeen: iso(-1), welcomeKind: 'welcome_tutor', segment: 'tutor', trialState: 'trial', trialDays: 2, trialOrg: 'o5', trialDue: true, orgs: [org('o5', 'أكاديمية خالد التميمي', 'individual_teacher', 'owner', { trialEndsOn: date(2) })] },
    { ...base, id: 'd6', name: 'أ. أحمد حلس', phone: '+970599000111', joinedAt: iso(-90), lastSeen: iso(0), welcomeKind: 'welcome_tutor', segment: 'tutor', paying: true, orgs: [org('o6', 'أكاديمية أحمد حلس', 'individual_teacher', 'owner', { paid: true, subStatus: 'active', trialEndsOn: date(-60) })] },
  ];
  let settings: CrmSettings = {
    inactive_days: 14,
    trial_soon_days: 3,
    link: 'https://dequa.study',
    templates: {
      welcome_tutor: 'أهلاً {الاسم} 🌷\nنوّرت منصة دقة! حسابك جاهز وتقدر تبدأ فوراً.\n{الرابط}',
      welcome_school: 'أهلاً {الاسم} 🌷\nسعداء بانضمام {الجهة} لمنصة دقة!\n{الرابط}',
      welcome_teacher: 'أهلاً {الاسم} 🌷 أهلاً فيك ضمن فريق {الجهة} على دقة.\n{الرابط}',
      birthday: 'كل عام وأنت بخير {الاسم} 🎉',
      inactive: 'مرحباً {الاسم} 👋 اشتقنالك! صار لك {الأيام} يوم ما دخلت.\n{الرابط}',
      trial_soon: 'مرحباً {الاسم}، فترتك التجريبية بتخلص بعد {الأيام} أيام.',
      trial_ended: 'مرحباً {الاسم}، خلصت فترتك التجريبية على دقة.',
    },
    sms_templates: {
      welcome_tutor: 'أهلاً {الاسم}، حسابك على دقة جاهز. لأي مساعدة راسلنا. dequa.study',
      welcome_school: 'أهلاً {الاسم}، حساب {الجهة} على دقة جاهز. بخدمتكم دائماً',
      welcome_teacher: 'أهلاً {الاسم}، صرت ضمن فريق {الجهة} على دقة. بالتوفيق',
      birthday: 'كل عام وأنت بخير {الاسم}، فريق دقة يتمنى لك سنة كلها نجاح',
      inactive: 'اشتقنالك {الاسم}! صار لك {الأيام} يوم ما دخلت دقة. بتحتاج مساعدة؟',
      trial_soon: '{الاسم}، تجربتك على دقة بتخلص بعد {الأيام} أيام. اشترك من المنصة',
      trial_ended: '{الاسم}، خلصت تجربتك على دقة وبياناتك محفوظة. اشترك لتكمل',
    },
  };
  const refresh = (p: CrmPerson) => {
    const has = (k: CrmKind) => p.events.some((e) => e.kind === k);
    p.needsWelcome = p.isNew && !has('welcome');
    if (has('birthday')) p.birthdayDue = false;
    if (has('inactive')) p.inactiveDue = false;
    if (has('trial')) p.trialDue = false;
  };
  return {
    async overview() {
      return { settings, today: date(0), people: people.map((p) => ({ ...p, events: [...p.events] })) };
    },
    async log(input) {
      const ev: CrmEvent = { id: `e${Date.now()}`, kind: input.kind, channel: input.channel, body: input.body ?? null, at: new Date().toISOString(), by: 'أنت' };
      const p = people.find((x) => x.id === input.userId);
      if (p) {
        p.events.unshift(ev);
        refresh(p);
      }
      return ev;
    },
    async remove(eventId) {
      for (const p of people) {
        const before = p.events.length;
        p.events = p.events.filter((e) => e.id !== eventId);
        if (p.events.length !== before && p.isNew) p.needsWelcome = !p.events.some((e) => e.kind === 'welcome');
      }
    },
    async sendSms(input) {
      return this.log({ ...input, channel: 'sms' });
    },
    async saveSettings(s) {
      settings = s;
    },
  };
}

let api: CrmApi | null = null;
export function crmApi(): CrmApi {
  api ??= supabase ? realApi() : demoApi();
  return api;
}
