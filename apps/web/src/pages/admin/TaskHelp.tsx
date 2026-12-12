import type { HostCommand, HostView } from '@slides/shared';
import { Check, LifeBuoy } from 'lucide-react';
import { useServerNow } from '../../lib/serverNow.ts';

type Cmd = (cmd: HostCommand) => Promise<void>;

/** „seit 3 Min.“ – grob genug, damit die Liste nicht im Sekundentakt flackert */
function since(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  return min < 1 ? 'gerade eben' : `seit ${min} Min.`;
}

/**
 * Aufgaben-Folie im Steuerpult: wer „Wir brauchen Hilfe“ gedrückt hat (Gruppe bzw. Person,
 * zuerst gerufen zuerst), mit „Erledigt“. Erreicht nie Beamer oder andere Teilnehmende.
 */
export function TaskHelpList({ view, slideId, command, offset }: { view: HostView; slideId: number; command: Cmd; offset: number }) {
  const entries = view.taskHelp ?? [];
  const now = useServerNow(offset, entries.length > 0, 15_000);
  if (entries.length === 0) return null;
  return (
    <section className="task-help-list" aria-live="polite">
      <h2 className="tasks-section-title">
        <LifeBuoy aria-hidden /> Braucht Hilfe <span className="tabular">{entries.length}</span>
      </h2>
      <ul>
        {entries.map((e) => (
          <li key={e.key}>
            <strong>{e.label}</strong>
            <span className="small faint grow">{since(e.since, now)}</span>
            <button className="btn btn-small" onClick={() => void command({ action: 'task-help-clear', slideId, key: e.key })}>
              <Check /> Erledigt
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
