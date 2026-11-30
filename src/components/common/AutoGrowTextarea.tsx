import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react';

// A text box that grows with its text (up to maxRows, then it scrolls), so a long
// note or question stays fully visible instead of running off the side.

interface Props extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'> {
  value: string;
  maxRows?: number;
  /** Enter sends (Shift+Enter makes a new line). */
  onEnter?: () => void;
}

export const AutoGrowTextarea = forwardRef<HTMLTextAreaElement, Props>(
  ({ value, maxRows = 6, onEnter, onKeyDown, className = '', style, ...rest }, ref) => {
    const inner = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(ref, () => inner.current as HTMLTextAreaElement);

    useLayoutEffect(() => {
      const el = inner.current;
      if (!el) return;
      el.style.height = 'auto';
      const cs = getComputedStyle(el);
      const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 || 20;
      const extra =
        parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
      const max = line * maxRows + extra;
      const h = Math.min(el.scrollHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth), max);
      el.style.height = `${h}px`;
      el.style.overflowY = el.scrollHeight + extra > max + 1 ? 'auto' : 'hidden';
    }, [value, maxRows]);

    return (
      <textarea
        {...rest}
        ref={inner}
        rows={1}
        value={value}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (onEnter && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onEnter();
          }
        }}
        style={{ resize: 'none', ...style }}
        className={className}
      />
    );
  },
);
AutoGrowTextarea.displayName = 'AutoGrowTextarea';
