import { type ParticipantView, type ResponsePayloads } from '@slides/shared';
import { Check, LifeBuoy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../../lib/api.ts';
import { useToast } from '../ui.tsx';

/**
 * Haken auf dem Handy. Jeder Klick schickt nur die Änderung dieser Unteraufgabe
 * (`/api/p/task-check`) – meldet die Gruppe gemeinsam fertig, haken andere Mitglieder
 * gleichzeitig ab, und der ganze Stand würde ihre Klicks überschreiben. Angezeigt wird
 * der Stand des Servers (bei Gruppen der gemeinsame), darüber je Unteraufgabe der eigene
 * Klick, bis der Server ihn bestätigt. Bei einem Fehler gilt wieder der Server.
 */
export function useTaskChecks(view: ParticipantView, slideId: number, token: string) {
  const server = view.task?.done ?? (view.response as ResponsePayloads['tasks'] | null)?.done ?? [];
  // Eigene, noch nicht bestätigte Klicks: Unteraufgabe → gewünschter Zustand
  const [overrides, setOverrides] = useState<Record<number, boolean>>({});
  const pending = useRef(new Map<number, number>());
  const queue = useRef(Promise.resolve());
  const toast = useToast();
  const latest = useRef(server);
  latest.current = server;

  // Ein neuer Stand vom Server ist maßgeblich für alles, was nicht mehr unterwegs ist –
  // auch wenn ein anderes Mitglied der Gruppe den Haken inzwischen wieder geändert hat
  const settle = (o: Record<number, boolean>, keepMismatch: boolean) => {
    const next = { ...o };
    for (const [key, value] of Object.entries(o)) {
      const i = Number(key);
      if (pending.current.get(i)) continue;
      if (!keepMismatch || latest.current.includes(i) === value) delete next[i];
    }
    return Object.keys(next).length === Object.keys(o).length ? o : next;
  };
  // Jeder neue Stand vom Server zählt – auch einer, der gleich aussieht wie vorher (ein anderes
  // Mitglied hat denselben Haken gesetzt und wieder aufgehoben)
  useEffect(() => {
    setOverrides((o) => settle(o, false));
  }, [view.serverTime]);

  const done = [
    ...new Set([
      ...server.filter((i) => overrides[i] !== false),
      ...Object.keys(overrides)
        .map(Number)
        .filter((i) => overrides[i]),
    ]),
  ].sort((a, b) => a - b);
  const toggle = (step: number) => {
    const value = !done.includes(step);
    setOverrides((o) => ({ ...o, [step]: value }));
    pending.current.set(step, (pending.current.get(step) ?? 0) + 1);
    queue.current = queue.current
      .then(() => api('/api/p/task-check', { body: { slideId, step, done: value }, participant: token }))
      .then(() => undefined)
      .catch((err) => {
        toast(errorMessage(err), 'error');
        setOverrides((o) => {
          const rest = { ...o };
          delete rest[step];
          return rest;
        });
      })
      .finally(() => {
        const left = (pending.current.get(step) ?? 1) - 1;
        if (left > 0) pending.current.set(step, left);
        else {
          pending.current.delete(step);
          // Schon bestätigt? Sonst bis zum nächsten Stand des Servers stehen lassen
          setOverrides((o) => settle(o, true));
        }
      });
  };
  return { done, toggle };
}

/** Status unter den Kästchen – immer an derselben Stelle, damit nichts springt */
export function TaskCheckStatus({ allDone, byGroup }: { allDone: boolean; byGroup: boolean }) {
  return (
    <p className={`task-status small ${allDone ? 'is-done' : 'faint'}`} aria-live="polite">
      {allDone ? (
        <>
          <Check aria-hidden />{' '}
          {byGroup
            ? 'Alles erledigt – die Moderation sieht, dass eure Gruppe fertig ist.'
            : 'Alles erledigt – die Moderation sieht, dass du fertig bist.'}
        </>
      ) : byGroup ? (
        'Hakt gemeinsam ab, was erledigt ist – alle in der Gruppe sehen denselben Stand.'
      ) : (
        'Hake ab, was erledigt ist.'
      )}
    </p>
  );
}

/**
 * „Wir brauchen Hilfe“ – mit Gruppe für die ganze Gruppe, sonst für sich. Erreicht nur die
 * Moderation; zurücknehmbar, bis sie es als erledigt markiert.
 */
export function TaskHelpButton({ view, slideId, token }: { view: ParticipantView; slideId: number; token: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const help = view.task?.help ?? false;
  const group = !!view.team;
  const toggle = async () => {
    setBusy(true);
    try {
      await api('/api/p/task-help', { body: { slideId, help: !help }, participant: token });
      toast(help ? 'Hilfe zurückgenommen.' : 'Die Moderation weiß Bescheid und kommt vorbei. Nochmal tippen nimmt es zurück.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      className={`btn btn-small task-help ${help ? 'btn-on' : ''}`}
      aria-pressed={help}
      aria-busy={busy}
      disabled={busy}
      title={help ? 'Die Moderation weiß Bescheid. Nochmal tippen nimmt es zurück.' : 'Nur die Moderation sieht das.'}
      onClick={() => void toggle()}
    >
      <LifeBuoy aria-hidden /> {help ? 'Hilfe angefragt' : group ? 'Wir brauchen Hilfe' : 'Ich brauche Hilfe'}
    </button>
  );
}
