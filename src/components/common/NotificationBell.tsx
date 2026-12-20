import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, BellRing, CheckCheck, Smartphone, X } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import {
  AppNotification,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../lib/notifications';
import { timeAgo } from '../../lib/timeAgo';
import { PushState, disablePush, enablePush, getPushState, sendTestPush, syncPush } from '../../lib/push';
import { notify } from '../../lib/notify';

const REFRESH_MS = 60_000;

/** The bell in the top bar: the person's notifications + turning on phone notifications. */
// The «turn on phone notifications» card: after «لاحقاً» it comes back a week later.
const PROMPT_KEY = 'daqa.pushPrompt.dismissedAt';
const PROMPT_HIDE_MS = 7 * 24 * 60 * 60 * 1000;
function promptDismissedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(PROMPT_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < PROMPT_HIDE_MS;
  } catch {
    return false;
  }
}

export const NotificationBell: React.FC = () => {
  const auth = useAuth();
  const navigate = useNavigate();
  const enabled = auth.mode === 'real' && auth.status === 'signed_in';
  const [items, setItems] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [pushState, setPushState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [promptHidden, setPromptHidden] = useState(promptDismissedRecently);
  const boxRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    if (!enabled) return;
    setItems(await fetchNotifications());
  }, [enabled]);

  // Refresh every minute while the page is visible, and when coming back to it.
  useEffect(() => {
    if (!enabled) return;
    void load();
    const tick = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [enabled, load]);

  // On app start: keep this device registered if notifications are already allowed,
  // then learn whether to invite the person to turn them on.
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void syncPush().then(async () => {
      const state = await getPushState();
      if (alive) setPushState(state);
    });
    return () => {
      alive = false;
    };
  }, [enabled]);

  // Seeing the list counts as reading it: everything is marked read on the server
  // as soon as the panel opens, so nothing comes back as new. The blue highlight stays
  // while the panel is open (to show what was new) and clears when it closes.
  const hadOpen = useRef(false);
  useEffect(() => {
    if (open) {
      hadOpen.current = true;
      return;
    }
    if (hadOpen.current) {
      setItems((list) => list.map((x) => (x.readAt ? x : { ...x, readAt: new Date().toISOString() })));
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void fetchNotifications().then((list) => {
      setItems(list);
      if (list.some((n) => !n.readAt)) void markAllNotificationsRead();
    });
    void getPushState().then(setPushState);
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, load]);

  if (!enabled) return null;

  const unread = items.filter((n) => !n.readAt).length;

  const openItem = (n: AppNotification) => {
    setOpen(false);
    if (!n.readAt) {
      setItems((list) => list.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
      void markNotificationRead(n.id);
    }
    if (n.link && n.link.startsWith('/') && !n.link.startsWith('//')) navigate(n.link);
  };

  const readAll = () => {
    setItems((list) => list.map((x) => (x.readAt ? x : { ...x, readAt: new Date().toISOString() })));
    void markAllNotificationsRead();
  };

  const turnOn = async () => {
    setBusy(true);
    const error = await enablePush();
    setBusy(false);
    setPushState(await getPushState());
    if (error) {
      notify(error, 'warning');
      return;
    }
    hidePrompt();
    // Show right away that it works: a test notification on this phone.
    const testError = await sendTestPush();
    notify(
      testError ? 'تم تفعيل الإشعارات على هذا الجهاز ✓' : 'تم التفعيل ✓ أرسلنا إشعار تجربة، سيظهر على جوالك خلال ثوانٍ.',
      'success',
    );
  };

  const hidePrompt = () => {
    try {
      localStorage.setItem(PROMPT_KEY, String(Date.now()));
    } catch {
      // Private browsing: it will just show again next time.
    }
    setPromptHidden(true);
  };

  const turnOff = async () => {
    setBusy(true);
    await disablePush();
    setBusy(false);
    setPushState(await getPushState());
    notify('أوقفنا الإشعارات على هذا الجهاز.', 'info');
  };

  const test = async () => {
    setBusy(true);
    const error = await sendTestPush();
    setBusy(false);
    notify(error ?? 'أرسلنا إشعار تجربة، سيظهر على جهازك خلال ثوانٍ.', error ? 'warning' : 'success');
  };

  return (
    <div className="relative" ref={boxRef}>
      {pushState === 'off' && !promptHidden && !open && (
        <div
          role="dialog"
          aria-label="فعّل إشعارات الجوال"
          className="fixed top-[4.5rem] inset-x-3 sm:inset-x-auto sm:right-6 sm:w-96 z-50"
        >
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xl p-4 flex items-start gap-3 text-right">
            <span className="w-10 h-10 rounded-xl bg-blue-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
              <BellRing className="w-5 h-5" />
            </span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-sm text-[#1E3A5F]">خلّي تنبيهات دقة توصلك على الجوال</p>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                مثل: أوراق جاهزة للمراجعة، انتهاء قراءة كتاب، ردّ الدعم الفني. حتى لو كان التطبيق مسكّراً.
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  onClick={turnOn}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 bg-[#1E3A5F] hover:bg-[#152a45] text-white text-xs font-bold px-4 py-2 rounded-lg cursor-pointer disabled:opacity-60"
                >
                  <Smartphone className="w-4 h-4" />
                  {busy ? 'جارٍ التفعيل…' : 'فعّل الإشعارات'}
                </button>
                <button
                  onClick={hidePrompt}
                  className="text-xs font-bold px-3 py-2 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                >
                  لاحقاً
                </button>
              </div>
            </div>
            <button onClick={hidePrompt} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer shrink-0" aria-label="إغلاق">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
      <button
        onClick={() => setOpen((v) => !v)}
        className={`relative p-2 rounded-xl border transition-colors cursor-pointer ${
          open ? 'bg-blue-50 border-blue-300 text-[#1E3A5F]' : 'border-slate-200 text-slate-600 hover:bg-slate-50'
        }`}
        title="الإشعارات"
        aria-label={unread > 0 ? `الإشعارات، ${unread} غير مقروءة` : 'الإشعارات'}
      >
        {unread > 0 ? <BellRing className="w-4 h-4 text-[#1E3A5F]" /> : <Bell className="w-4 h-4" />}
        {unread > 0 && (
          <span className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center leading-none">
            {unread > 9 ? '+9' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed top-16 left-3 right-3 sm:absolute sm:top-auto sm:right-auto sm:left-0 sm:mt-2 sm:w-96 bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 text-right overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
            <span className="font-bold text-sm text-slate-800">الإشعارات</span>
            <div className="flex items-center gap-1">
              {unread > 0 && (
                <button
                  onClick={readAll}
                  className="text-[11px] font-bold text-blue-700 hover:bg-blue-50 rounded-lg px-2 py-1 flex items-center gap-1 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" /> تعليم الكل كمقروء
                </button>
              )}
              <button
                onClick={() => setOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="max-h-[55vh] overflow-y-auto divide-y divide-slate-100">
            {items.length === 0 ? (
              <div className="py-10 px-6 text-center text-xs text-slate-500">
                <Bell className="w-6 h-6 mx-auto mb-2 text-slate-300" />
                لا توجد إشعارات بعد. سننبّهك هنا عندما تحتاج أوراقك أو اشتراكك إلى انتباهك.
              </div>
            ) : (
              items.map((n) => (
                <button
                  key={n.id}
                  onClick={() => openItem(n)}
                  className={`w-full text-right px-4 py-3 flex gap-2.5 items-start cursor-pointer transition-colors ${
                    n.readAt ? 'hover:bg-slate-50' : 'bg-blue-50/60 hover:bg-blue-50'
                  }`}
                >
                  <span
                    className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${n.readAt ? 'bg-transparent' : 'bg-blue-600'}`}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-bold text-slate-900">{n.title}</span>
                    {n.body && <span className="block text-[11px] text-slate-600 mt-0.5 leading-relaxed break-words">{n.body}</span>}
                    <span className="block text-[10px] text-slate-400 mt-1">{timeAgo(n.createdAt)}</span>
                  </span>
                </button>
              ))
            )}
          </div>

          <div className="border-t border-slate-100 bg-slate-50 px-4 py-3 text-xs">
            {pushState === null ? null : pushState === 'on' ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-emerald-700 font-bold flex items-center gap-1.5">
                  <Smartphone className="w-4 h-4" /> الإشعارات مفعّلة على هذا الجهاز
                </span>
                <span className="flex gap-1 shrink-0">
                  <button
                    onClick={test}
                    disabled={busy}
                    className="px-2 py-1 rounded-lg border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                  >
                    جرّب
                  </button>
                  <button
                    onClick={turnOff}
                    disabled={busy}
                    className="px-2 py-1 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                  >
                    إيقاف
                  </button>
                </span>
              </div>
            ) : pushState === 'off' ? (
              <button
                onClick={turnOn}
                disabled={busy}
                className="w-full flex items-center justify-center gap-1.5 bg-[#1E3A5F] hover:bg-[#152a45] text-white rounded-xl py-2 font-bold cursor-pointer disabled:opacity-60"
              >
                <Smartphone className="w-4 h-4" />
                {busy ? 'جارٍ التفعيل…' : 'فعّل الإشعارات على هذا الجهاز'}
              </button>
            ) : pushState === 'needs_install' ? (
              <p className="text-slate-600 leading-relaxed">
                <span className="font-bold text-slate-800">لتصلك الإشعارات على الآيفون:</span> ثبّت دقة على الشاشة الرئيسية
                (زر المشاركة ثم «إضافة إلى الشاشة الرئيسية»)، افتحها من الأيقونة، ثم فعّل الإشعارات من هذا الجرس.
              </p>
            ) : pushState === 'denied' ? (
              <p className="text-slate-600 leading-relaxed">
                الإشعارات محظورة لهذا الموقع. اسمح بها من إعدادات المتصفح أو الجوال، ثم ارجع هنا.
              </p>
            ) : (
              <p className="text-slate-600">هذا المتصفح لا يدعم إشعارات الجوال. ستبقى الإشعارات تظهر هنا في الجرس.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
