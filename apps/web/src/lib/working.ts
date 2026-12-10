import { useIsMutating } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';

/*
 * „Es wird gearbeitet“ für den Verwaltungsbereich: zählt laufende Mutationen (react-query) und
 * Arbeit ohne Mutation (`track`, z. B. Folien löschen). Die Leiste oben (`WorkingBar`) erscheint
 * erst nach `DELAY_MS` – schnelle Aktionen flackern nicht. Nie fürs Steuerpult (Blättern sperrt nie).
 */

const DELAY_MS = 300;
let running = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Arbeit sichtbar machen, solange das Versprechen läuft (nur Netz/Rechnen – keine Rückfragen darin) */
export async function track<T>(work: Promise<T>): Promise<T> {
  running += 1;
  emit();
  try {
    return await work;
  } finally {
    running -= 1;
    emit();
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** `true`, sobald seit `DELAY_MS` ohne Pause etwas läuft */
export function useWorking(): boolean {
  const mutating = useIsMutating();
  const tracked = useSyncExternalStore(subscribe, () => running);
  const busy = mutating + tracked > 0;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(true), DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [busy]);
  return shown;
}
