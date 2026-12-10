import { useEffect, useRef } from 'react';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function useDialogEffect(getEl: () => HTMLElement | null | undefined, onClose?: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = getEl();
    if (el && !el.contains(document.activeElement)) {
      const first = el.querySelector<HTMLElement>(FOCUSABLE);
      if (first) first.focus();
      else { el.tabIndex = -1; el.focus(); }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && closeRef.current) { e.stopPropagation(); closeRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (prev && document.contains(prev)) prev.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Render-less helper: drop it inside any dialog container. On open it moves
 *  focus into that container, Escape calls `onClose` (omit it for decisions
 *  that must be answered), and focus returns to the opener when it unmounts. */
export default function DialogFocus({ onClose }: { onClose?: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useDialogEffect(() => ref.current?.parentElement, onClose);
  return <span ref={ref} hidden />;
}
