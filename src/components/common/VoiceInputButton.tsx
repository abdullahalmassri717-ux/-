import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { notify } from '../../lib/notify';

// Voice typing (speech to text) using the browser's own speech recognition.
// Works in Chrome/Edge and Safari (iPhone/Mac). Nothing is sent to our server:
// the browser turns speech into text, and we append that text to the field.

type Lang = 'ar' | 'en';
const LANG_KEY = 'daqa:voiceLang';
const LANG_CODES: Record<Lang, string> = { ar: 'ar-SA', en: 'en-US' };

/* eslint-disable @typescript-eslint/no-explicit-any */
function getRecognitionCtor(): any {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function readLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'ar';
  } catch {
    return 'ar';
  }
}

const KEYBOARD_HINT = 'الإدخال الصوتي غير متاح في هذا المتصفح. استخدم زر الميكروفون 🎤 في لوحة مفاتيح هاتفك للكتابة بالصوت.';

interface Props {
  /** Current text of the field (voice text is appended to it). */
  value: string;
  onChange: (text: string) => void;
  disabled?: boolean;
  /** Element to focus when voice is not available, so the phone keyboard (with its own mic) opens. */
  fallbackFocus?: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  className?: string;
}

export const VoiceInputButton: React.FC<Props> = ({ value, onChange, disabled, fallbackFocus, className = '' }) => {
  const [listening, setListening] = useState(false);
  const [lang, setLang] = useState<Lang>(readLang);
  const recRef = useRef<any>(null);
  const baseRef = useRef('');
  const gotTextRef = useRef(false);

  useEffect(() => () => recRef.current?.abort?.(), []);
  // Stop listening when the field gets locked (e.g. the message was sent).
  useEffect(() => {
    if (disabled) recRef.current?.abort?.();
  }, [disabled]);

  const toggleLang = () => {
    const next: Lang = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      /* ignore */
    }
    if (listening) recRef.current?.stop?.();
  };

  const showFallback = (msg = KEYBOARD_HINT) => {
    notify(msg, 'warning');
    fallbackFocus?.current?.focus();
  };

  const start = () => {
    const Ctor = getRecognitionCtor();
    if (!Ctor) {
      showFallback();
      return;
    }
    let rec: any;
    try {
      rec = new Ctor();
    } catch {
      showFallback();
      return;
    }
    rec.lang = LANG_CODES[lang];
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;

    const base = value.trim();
    baseRef.current = base;
    gotTextRef.current = false;

    rec.onresult = (event: any) => {
      let text = '';
      for (let i = 0; i < event.results.length; i++) text += event.results[i][0]?.transcript ?? '';
      text = text.trim();
      if (!text) return;
      gotTextRef.current = true;
      onChange(baseRef.current ? `${baseRef.current} ${text}` : text);
    };
    rec.onerror = (event: any) => {
      const err = String(event?.error || '');
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        showFallback(
          'لم يُسمح باستخدام الميكروفون. اسمح للموقع بالميكروفون من إعدادات المتصفح، أو استخدم زر الميكروفون 🎤 في لوحة مفاتيح هاتفك.',
        );
      } else if (err === 'no-speech') {
        notify('لم أسمع صوتاً. اضغط الميكروفون وتكلّم بوضوح.', 'info');
      } else if (err === 'language-not-supported') {
        showFallback('هذه اللغة غير مدعومة للإدخال الصوتي في متصفحك. استخدم زر الميكروفون 🎤 في لوحة المفاتيح.');
      } else if (err && err !== 'aborted') {
        showFallback();
      }
    };
    rec.onend = () => {
      setListening(false);
      recRef.current = null;
    };

    try {
      rec.start();
      recRef.current = rec;
      setListening(true);
    } catch {
      showFallback();
    }
  };

  const stop = () => recRef.current?.stop?.();

  return (
    <div className={`flex items-center gap-1 shrink-0 ${className}`}>
      <button
        type="button"
        onClick={toggleLang}
        disabled={disabled}
        title="لغة الإدخال الصوتي"
        aria-label={lang === 'ar' ? 'لغة الصوت: عربي (اضغط للإنجليزية)' : 'Voice language: English (tap for Arabic)'}
        className="text-[10px] font-bold w-7 h-8 rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
      >
        {lang === 'ar' ? 'ع' : 'EN'}
      </button>
      <button
        type="button"
        onClick={listening ? stop : start}
        disabled={disabled}
        title={listening ? 'إيقاف التسجيل' : 'تكلّم بدل الكتابة'}
        aria-label={listening ? 'إيقاف الإدخال الصوتي' : 'إدخال صوتي'}
        aria-pressed={listening}
        className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
          listening ? 'bg-red-600 text-white animate-pulse' : 'bg-[#F7F8FA] border border-slate-300 text-[#1E3A5F] hover:bg-slate-100'
        }`}
      >
        {listening ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-4 h-4" />}
      </button>
    </div>
  );
};
