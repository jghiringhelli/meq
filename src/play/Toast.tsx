import { useEffect, useState } from 'react';

export type ToastKind = 'info' | 'error' | 'success';
interface ToastItem { id: number; msg: string; kind: ToastKind }

type Listener = (t: ToastItem) => void;
const listeners = new Set<Listener>();
let nextId = 1;

/** Show a short message from anywhere (also non-React code such as persistence). */
export function toast(msg: string, kind: ToastKind = 'info'): void {
  const item = { id: nextId++, msg, kind };
  listeners.forEach((l) => l(item));
}

export default function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    const l: Listener = (t) => {
      setItems((cur) => [...cur.filter((c) => c.msg !== t.msg).slice(-3), t]);
      setTimeout(() => setItems((cur) => cur.filter((c) => c.id !== t.id)), t.kind === 'error' ? 8000 : 4500);
    };
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  if (!items.length) return null;
  return (
    <div className="toaster" role="region" aria-label="Notifications">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span>{t.msg}</span>
          <button className="ghost" aria-label="Dismiss" onClick={() => setItems((cur) => cur.filter((c) => c.id !== t.id))}>✕</button>
        </div>
      ))}
    </div>
  );
}
