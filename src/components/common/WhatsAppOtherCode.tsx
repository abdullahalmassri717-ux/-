import { countryCodeOf, whatsappNumbers } from '../../lib/phone';

/**
 * A Palestinian mobile may have its WhatsApp on +970 or on +972. Next to the main
 * WhatsApp button, this small button opens the same chat on the other code.
 * Shows nothing for numbers that have only one code.
 */
export function WhatsAppOtherCode({ phone, text, className = '' }: { phone: string | null | undefined; text: string; className?: string }) {
  const other = whatsappNumbers(phone)[1];
  if (!other) return null;
  return (
    <a
      href={`https://wa.me/${other}?text=${encodeURIComponent(text)}`}
      target="_blank"
      rel="noreferrer"
      title="إذا كان واتساب الشخص على المقدمة الأخرى"
      className={`shrink-0 border border-emerald-600 text-emerald-700 bg-white rounded-xl px-3 py-2.5 font-bold text-xs flex items-center justify-center ${className}`}
    >
      أو&nbsp;<span dir="ltr">{countryCodeOf(other)}</span>
    </a>
  );
}
