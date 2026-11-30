import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { VoiceInputButton } from './common/VoiceInputButton';
import { AutoGrowTextarea } from './common/AutoGrowTextarea';
import { ScreenId } from '../types';
import { useData, errorMessage } from '../data/DataContext';
import { roleForPath } from '../routes';
import { screensForArea, type GuideArea } from '../../supabase/functions/_shared/platformGuide.ts';
import { Sparkles, X, Send, Bot, User, Loader2, ChevronLeft } from 'lucide-react';

// «مساعد دقة»: a guide to the platform. It knows the real screens of the area the
// person is in, answers only about using Dequa, and its links open the screen.

interface AIAssistantDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  currentScreen: ScreenId;
  onNavigate: (screen: ScreenId) => void;
}

interface ChatMessage {
  id: string;
  sender: 'ai' | 'user';
  text: string;
}

const WELCOME =
  'أهلاً! أنا دليل منصة دقة. اسألني أين أجد أي ميزة أو كيف أعمل أي خطوة في المنصة، وأعطيك الطريقة ورابطاً يفتح الشاشة مباشرة.';

const SUGGESTIONS: Record<GuideArea, string[]> = {
  teacher: [
    'من وين أبدأ أول مرة؟',
    'كيف أرسل رابط التسليم للطلاب؟',
    'كيف أولّد امتحان أو واجب بالذكاء الاصطناعي؟',
    'كيف أراجع التصحيح وأعتمده؟',
    'كيف أستورد الطلاب من Excel؟',
  ],
  school: [
    'كيف أضيف معلماً وأسند له صفاً؟',
    'كيف أستورد طلاب المدرسة؟',
    'وين أشوف تقرير المدرسة؟',
    'وين أشوف عقد الاشتراك؟',
  ],
  admin: ['وين أأكد إيصالات التحويل؟', 'كيف أستورد منهاجاً؟', 'وين أشوف تكلفة الذكاء الاصطناعي؟'],
};

function areaForPath(pathname: string): GuideArea {
  const role = roleForPath(pathname);
  if (role === 'school_principal') return 'school';
  if (role === 'platform_admin') return 'admin';
  return 'teacher';
}

// Renders the reply: [name](#B7) becomes a button that opens the screen,
// **bold** becomes bold. A link to a screen outside this area stays plain text.
function renderReply(text: string, allowed: Set<string>, open: (id: ScreenId) => void): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /\[([^\]\n]{1,60})\]\(#([A-Z0-9_]{1,10})\)|\*\*([^*\n]{1,120})\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[3] !== undefined) {
      out.push(<strong key={k++}>{m[3]}</strong>);
    } else if (allowed.has(m[2])) {
      const id = m[2] as ScreenId;
      out.push(
        <button
          key={k++}
          type="button"
          onClick={() => open(id)}
          className="inline-flex items-center gap-0.5 mx-0.5 px-2 py-0.5 rounded-full bg-[#1E3A5F] text-white text-[11px] font-bold hover:bg-[#152a45] cursor-pointer align-baseline"
        >
          {m[1]}
          <ChevronLeft className="w-3 h-3" />
        </button>,
      );
    } else {
      out.push(<strong key={k++}>{m[1]}</strong>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export const AIAssistantDrawer: React.FC<AIAssistantDrawerProps> = ({ isOpen, onClose, currentScreen, onNavigate }) => {
  const store = useData();
  const location = useLocation();
  const area = areaForPath(location.pathname);
  const allowed = useMemo(() => new Set(screensForArea(area).map((s) => s.id)), [area]);

  const [messages, setMessages] = useState<ChatMessage[]>([{ id: 'm1', sender: 'ai', text: WELCOME }]);
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, isLoading]);

  const handleSend = async (textToSend?: string) => {
    const text = textToSend || input;
    if (!text.trim() || isLoading) return;
    const userMsg: ChatMessage = { id: Date.now().toString(), sender: 'user', text };
    const history = [...messages.filter((m) => m.id !== 'm1'), userMsg];
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setIsLoading(true);
    try {
      const reply = await store.aiAssistant(
        history.map((m) => ({ role: m.sender === 'user' ? 'user' : 'assistant', text: m.text })),
        { area, screen: currentScreen },
      );
      setMessages((prev) => [...prev, { id: `${Date.now()}a`, sender: 'ai', text: reply || 'لم أفهم الطلب، جرّب صياغة أخرى.' }]);
    } catch (e) {
      setMessages((prev) => [...prev, { id: `${Date.now()}e`, sender: 'ai', text: errorMessage(e) }]);
    } finally {
      setIsLoading(false);
    }
  };

  const openScreen = (id: ScreenId) => {
    onClose();
    onNavigate(id);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity" onClick={onClose} />

      <div className="fixed inset-y-0 left-0 max-w-full flex">
        <aside className="w-screen max-w-md bg-white shadow-2xl flex flex-col border-r border-slate-200">
          {/* Header */}
          <div className="px-4 py-3.5 bg-[#1E3A5F] text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center">
                <Sparkles className="w-4 h-4 text-emerald-400" />
              </div>
              <div>
                <h3 className="font-bold text-sm">مساعد دقة</h3>
                <p className="text-[11px] text-blue-200">دليلك لاستخدام المنصة خطوة بخطوة</p>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="إغلاق"
              className="text-white/80 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Quick Suggestion Pills */}
          <div className="p-3 bg-[#E8F0F8]/50 border-b border-blue-100 overflow-x-auto no-scrollbar flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[#1E3A5F] shrink-0">اسأل مثلاً:</span>
            {SUGGESTIONS[area].map((s) => (
              <button
                key={s}
                onClick={() => handleSend(s)}
                disabled={isLoading}
                className="text-[11px] bg-white border border-blue-200 hover:border-blue-400 text-slate-700 px-2.5 py-1 rounded-full whitespace-nowrap transition-colors cursor-pointer hover:bg-blue-50/50 shadow-2xs disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>

          {/* Messages Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.map((msg) => (
              <div key={msg.id} className={`flex gap-2.5 ${msg.sender === 'user' ? 'flex-row-reverse' : ''}`}>
                <div
                  className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                    msg.sender === 'user' ? 'bg-blue-600 text-white' : 'bg-[#1E3A5F] text-emerald-400'
                  }`}
                >
                  {msg.sender === 'user' ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                </div>
                <div
                  className={`max-w-[85%] rounded-xl p-3 text-xs leading-relaxed ${
                    msg.sender === 'user'
                      ? 'bg-blue-600 text-white rounded-tl-none'
                      : 'bg-[#F7F8FA] text-slate-800 border border-slate-200 rounded-tr-none'
                  }`}
                >
                  <p className="whitespace-pre-wrap break-words">
                    {msg.sender === 'ai' ? renderReply(msg.text, allowed, openScreen) : msg.text}
                  </p>
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="flex gap-2.5 items-center text-slate-500 text-xs py-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#1E3A5F]" />
                <span>يكتب الرد...</span>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Input Bar */}
          <div className="p-3 bg-white border-t border-slate-200">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSend();
              }}
              className="flex items-end gap-2"
            >
              <AutoGrowTextarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onEnter={() => handleSend()}
                placeholder="اسأل عن أي شيء في المنصة..."
                className="flex-1 min-w-0 px-3 py-2 bg-[#F7F8FA] border border-slate-300 rounded-lg text-xs leading-relaxed focus:outline-hidden focus:border-[#1E3A5F] transition-colors"
                disabled={isLoading}
              />
              <VoiceInputButton value={input} onChange={setInput} disabled={isLoading} fallbackFocus={inputRef} />
              <button
                type="submit"
                disabled={!input.trim() || isLoading}
                aria-label="إرسال"
                className="bg-[#1E3A5F] hover:bg-[#152a45] disabled:opacity-50 text-white p-2 rounded-lg cursor-pointer transition-colors"
              >
                <Send className="w-4 h-4 rtl:rotate-180" />
              </button>
            </form>
            <p className="text-[10px] text-slate-400 mt-1.5 text-center">
              المساعد يجيب عن استخدام منصة دقة فقط، وقد يخطئ أحياناً.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
};
