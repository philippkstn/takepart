import {
  activeSignals,
  PRESENCE_LABELS,
  type PresenceStatus,
  SIGNAL_KINDS,
  SIGNAL_LABELS,
  type HostCommand,
  type HostView,
  type SignalEntry,
  type SignalKind,
} from '@slides/shared';
import { Check, Dices, Download, Eye, EyeOff, RotateCcw, UserMinus, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../components/ConfirmDialog.tsx';
import { BusyIcon, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { useServerNow } from '../../lib/serverNow.ts';
import './moderation.css';

type Cmd = (cmd: HostCommand) => Promise<void>;

/**
 * Handzeichen im Kopf des Steuerpults: Zähler je Art. Aktive Arten sind
 * hervorgehoben (Rahmen, Schrift, Häkchen – nicht nur Farbe) und lassen sich mit
 * einem Klick quittieren. Signale erlöschen nach drei Minuten; gezählt wird
 * anhand der Ablaufzeitpunkte, damit das auch ohne neue Ansicht passiert.
 */
export function SignalsBar({ view, offset, command }: { view: HostView; offset: number; command: Cmd }) {
  const any = SIGNAL_KINDS.some((k) => view.signals[k].length > 0);
  const now = useServerNow(offset, any, 1000);
  return (
    <span className="signals-bar" role="group" aria-label="Handzeichen aus dem Publikum">
      {SIGNAL_KINDS.map((kind) => (
        <SignalChip key={kind} kind={kind} entries={activeSignals(view.signals[kind], now)} now={now} command={command} />
      ))}
    </span>
  );
}

/**
 * Stille Hinweise (ohne Ton) im Steuerpult, damit nichts übersehen wird: neue
 * Handzeichen, neue Fragen im Q&A, Hilferufe auf Aufgaben-Folien und Gruppen, die sich fertig melden. Was beim
 * Öffnen des Steuerpults oder einer Folie schon da ist, zählt nicht als neu.
 */
export function HostToasts({ view }: { view: HostView }) {
  const toast = useToast();

  // Handzeichen: erneutes Setzen durch dieselbe Person zählt (neuer Zeitpunkt)
  const signals = SIGNAL_KINDS.flatMap((kind) => view.signals[kind].map((e) => ({ key: `${kind}:${e.id}:${e.at}`, kind, e })));
  useFresh('signals', signals, (fresh) => {
    for (const kind of SIGNAL_KINDS) {
      const entries = fresh.filter((f) => f.kind === kind).map((f) => f.e);
      if (entries.length === 0) continue;
      const who = entries.length === 1 ? (entries[0]!.name ?? 'ohne Namen') : `${entries.length} neue Handzeichen`;
      toast(`${SIGNAL_LABELS[kind]}: ${who}`);
    }
  });

  const slide = view.slide;
  const questions = slide?.type === 'qa' ? view.posts.map((p) => ({ key: String(p.id), p })) : [];
  useFresh(`qa:${slide?.id ?? ''}`, questions, (fresh) => {
    if (fresh.length > 1) return toast(`${fresh.length} neue Fragen`);
    const p = fresh[0]!.p;
    toast(`${p.status === 'pending' ? 'Neue Frage zur Freigabe' : 'Neue Frage'} (${p.authorName ?? 'ohne Namen'})`);
  });

  // Parkplatz und jederzeit offene Fragen: gleichbleibender Bereich, damit beim Blättern nichts
  // als neu gilt; still, solange die Folie ohnehin gezeigt wird (dort meldet das Q&A selbst)
  const inbox = view.inbox.flatMap((box) => box.posts.map((p) => ({ key: `${box.slideId}:${p.id}`, box, p })));
  useFresh('inbox', inbox, (fresh) => {
    const quiet = fresh.filter((f) => !f.box.here);
    if (quiet.length === 0) return;
    if (quiet.length > 1) return toast(`${quiet.length} neue Einträge im Eingang`);
    const { box, p } = quiet[0]!;
    const what = box.kind === 'qa' ? (p.status === 'pending' ? 'Neue Frage zur Freigabe' : 'Neue Frage') : 'Neu auf dem Parkplatz';
    toast(`${what} (${p.authorName ?? 'ohne Namen'}): ${p.text.length > 60 ? `${p.text.slice(0, 57)} …` : p.text}`);
  });

  // Aufgaben-Folie: „Wir brauchen Hilfe“ – erneutes Rufen nach „Erledigt“ zählt (neuer Zeitpunkt)
  const help = (view.taskHelp ?? []).map((e) => ({ key: `${e.key}:${e.since}`, e }));
  useFresh(`help:${slide?.id ?? ''}`, help, (fresh) => {
    toast(fresh.length === 1 ? `Braucht Hilfe: ${fresh[0]!.e.label}` : `${fresh.length} brauchen Hilfe`);
  });

  const teams = (view.board?.breakout?.teams ?? []).filter((t) => t.done).map((t) => ({ key: String(t.index), t }));
  useFresh(`teams:${slide?.id ?? ''}`, teams, (fresh) => {
    toast(fresh.length === 1 ? `Gruppe fertig: ${fresh[0]!.t.name}` : `${fresh.length} Gruppen fertig`);
  });
  return null;
}

/**
 * Meldet Einträge, die seit dem letzten Stand dazugekommen sind. Wechselt der
 * Bereich (z. B. die Folie), gilt der erste Stand als Ausgangslage, nicht als neu.
 */
function useFresh<T extends { key: string }>(scope: string, items: T[], onNew: (fresh: T[]) => void) {
  const seen = useRef<{ scope: string; keys: Set<string> } | null>(null);
  const report = useRef(onNew);
  report.current = onNew;
  const keys = items.map((i) => i.key).join('|');
  useEffect(() => {
    const prev = seen.current?.scope === scope ? seen.current.keys : null;
    seen.current = { scope, keys: new Set(items.map((i) => i.key)) };
    const fresh = prev ? items.filter((i) => !prev.has(i.key)) : [];
    if (fresh.length > 0) report.current(fresh);
  }, [scope, keys]);
}

/** Ein Handzeichen-Zähler; Klick zeigt, wer es gegeben hat, und quittiert auf Wunsch */
/** Kurze Namen für die Kopfzeile des Steuerpults (das Handy zeigt die ausführlichen) */
const SIGNAL_SHORT: Record<SignalKind, string> = { fast: 'Langsamer', question: 'Frage', break: 'Pause' };

function SignalChip({ kind, entries, now, command }: { kind: SignalKind; entries: SignalEntry[]; now: number; command: Cmd }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const label = SIGNAL_LABELS[kind];
  const short = SIGNAL_SHORT[kind];
  const n = entries.length;
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  useEffect(() => {
    if (n === 0) setOpen(false);
  }, [n]);

  if (n === 0) {
    return (
      <span className="signal-count" title={`${label}: keine Handzeichen`} tabIndex={0} data-tip="tap">
        <span>{short}</span>
        <span className="tabular">0</span>
      </span>
    );
  }
  const ago = (at: number) => {
    const min = Math.floor((now - at) / 60000);
    return min < 1 ? 'gerade eben' : `vor ${min} Min.`;
  };
  return (
    <span className="presence" ref={ref}>
      <button
        className="signal-count is-active"
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`${label}: ${n} (Klick zeigt, von wem)`}
        onClick={() => setOpen(!open)}
      >
        <span>{short}</span>
        <strong className="tabular">{n}</strong>
      </button>
      {open && (
        <div className="presence-panel card" role="dialog" aria-label={label}>
          <div className="presence-summary small muted">
            <strong>{label}</strong>
            <span className="tabular">{n}</span>
          </div>
          <ul className="presence-list">
            {entries.map((e) => (
              <li key={e.id}>
                {/* Klick auf eine Person quittiert nur ihr Handzeichen */}
                <button
                  className="signal-person"
                  title="Nur dieses Handzeichen zurücksetzen"
                  onClick={() => void command({ action: 'signals-clear', kind, participantId: e.id })}
                >
                  <span className="grow">{e.name ?? <em className="faint">ohne Namen</em>}</span>
                  <span className="small faint">{ago(e.at)}</span>
                  <Check aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <button
            className="btn btn-small"
            onClick={() => {
              void command({ action: 'signals-clear', kind, participantId: null });
              setOpen(false);
            }}
          >
            <Check /> {n > 1 ? 'Alle gesehen, zurücksetzen' : 'Gesehen, zurücksetzen'}
          </button>
        </div>
      )}
    </span>
  );
}

/** „seit 3 Min.“ bzw. „seit 14:05“ – grob genug, damit die Liste nicht im Sekundentakt flackert */
function sinceLabel(since: number | null, now: number): string {
  if (since === null) return '';
  const min = Math.floor((now - since) / 60_000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `seit ${min} Min.`;
  return `seit ${new Date(since).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
}

const STATUS_HINT: Record<PresenceStatus, string> = {
  active: 'Verbunden, die Seite ist offen',
  idle: 'Verbunden, aber App/Tab im Hintergrund oder Bildschirm aus',
  offline: 'Keine Verbindung',
};

/**
 * Teilnehmende mit aktiv/inaktiv/getrennt, filter- und durchsuchbar. Gibt es freigegebene
 * Unterlagen, steht bei jeder Person, wie viele Einträge sie geöffnet hat.
 */
/**
 * „Unbekannte entfernen“: Einträge ohne Namen, ohne Beiträge und ohne Verbindung löschen – etwa
 * massenhaft per Skript angelegte. Echte Geräte treten beim nächsten Verbinden von selbst neu bei.
 */
function RemoveUnknown({ runId, count }: { runId: number; count: number }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    const ok = await confirm({
      title: `${count} unbekannte ${count === 1 ? 'Eintrag' : 'Einträge'} entfernen?`,
      text: 'Gelöscht werden nur Einträge ohne Namen, ohne Antworten oder Beiträge und ohne Verbindung. Wer doch noch dabei ist, tritt beim nächsten Verbinden von selbst neu bei.',
      confirmLabel: 'Entfernen',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await api<{ removed?: number }>(`/api/runs/${runId}/command`, {
        body: { action: 'unknown-remove' } satisfies HostCommand,
      });
      const n = res.removed ?? 0;
      toast(n === 1 ? '1 Eintrag entfernt' : `${n} Einträge entfernt`);
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      className="btn btn-small"
      onClick={remove}
      disabled={busy}
      title="Einträge ohne Namen, ohne Beiträge und ohne Verbindung löschen"
    >
      <BusyIcon busy={busy}>
        <UserMinus />
      </BusyIcon>{' '}
      {busy ? 'Entferne …' : 'Unbekannte entfernen'} <span className="tabular">{count}</span>
    </button>
  );
}

export function ParticipantList({
  view,
  offset,
  compact = false,
  runId,
}: {
  view: HostView;
  offset: number;
  compact?: boolean;
  /** Mit Durchführung: Knopf „Unbekannte entfernen“ */
  runId?: number;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<PresenceStatus | null>(null);
  const now = useServerNow(offset, true, 30_000);
  const { people, unnamed, simulated, removable } = view.presence;
  const counts: Record<PresenceStatus, number> = { active: 0, idle: 0, offline: 0 };
  for (const p of people) counts[p.status]++;

  // Unterlagen: geöffnete Einträge je Name über alle Datei-Folien
  const itemTotal = view.downloads.reduce((n, d) => n + d.items.length, 0);
  const opened = new Map<string, number>();
  for (const d of view.downloads) for (const p of d.people) opened.set(p.name, (opened.get(p.name) ?? 0) + p.items);

  const term = search.trim().toLocaleLowerCase('de');
  const shown = people.filter((p) => (!filter || p.status === filter) && (!term || p.name.toLocaleLowerCase('de').includes(term)));
  const unnamedTotal = unnamed.active + unnamed.idle + unnamed.offline;

  return (
    <div className={`participant-list ${compact ? 'is-compact' : ''}`}>
      <div className="participant-filters" role="group" aria-label="Nach Zustand filtern">
        {(['active', 'idle', 'offline'] as const).map((st) => (
          <button
            key={st}
            className={`btn btn-small ${filter === st ? 'btn-on' : ''}`}
            aria-pressed={filter === st}
            title={STATUS_HINT[st]}
            onClick={() => setFilter(filter === st ? null : st)}
          >
            <span className={`presence-dot is-${st}`} aria-hidden /> {PRESENCE_LABELS[st]}{' '}
            <span className="tabular">{counts[st] + unnamed[st]}</span>
          </button>
        ))}
      </div>
      {people.length > (compact ? 20 : 8) && (
        <input
          className="input input-small"
          type="search"
          placeholder="Name suchen …"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Name suchen"
          autoFocus={compact}
        />
      )}
      {people.length === 0 ? (
        <p className="small faint">Noch niemand hat einen Namen eingegeben. Namen erscheinen, sobald eine Folie danach fragt.</p>
      ) : (
        <ul className="presence-list">
          {shown.map((p, i) => (
            <li key={`${p.name}-${i}`} className={`is-${p.status}`}>
              <span className={`presence-dot is-${p.status}`} aria-hidden />
              <span className="grow presence-name">{p.name}</span>
              {itemTotal > 0 && (
                <span
                  className={`small tabular presence-downloads ${opened.get(p.name) ? '' : 'faint'}`}
                  title={`${opened.get(p.name) ?? 0} von ${itemTotal} Dateien und Links geöffnet`}
                >
                  <Download aria-hidden /> {opened.get(p.name) ?? 0}/{itemTotal}
                </span>
              )}
              <span className="small faint presence-status" title={STATUS_HINT[p.status]}>
                {PRESENCE_LABELS[p.status]}
                {p.status !== 'active' && p.since !== null && ` · ${sinceLabel(p.since, now)}`}
              </span>
            </li>
          ))}
          {shown.length === 0 && <li className="small faint">Kein Treffer</li>}
        </ul>
      )}
      {(unnamedTotal > 0 || simulated > 0) && (
        <p className="small muted">
          {unnamedTotal > 0 && (
            <>
              Ohne Namen: <span className="tabular">{unnamed.active}</span> aktiv · <span className="tabular">{unnamed.idle}</span> inaktiv
              · <span className="tabular">{unnamed.offline}</span> getrennt
            </>
          )}
          {unnamedTotal > 0 && simulated > 0 && <br />}
          {simulated > 0 && (
            <>
              Dazu <span className="tabular">{simulated}</span> simulierte Testteilnehmende
            </>
          )}
        </p>
      )}
      {runId !== undefined && removable > 0 && (
        <div className="actions">
          <RemoveUnknown runId={runId} count={removable} />
        </div>
      )}
    </div>
  );
}

/** Teilnehmerzahl mit aufklappbarer Anwesenheitsliste (die ausführliche steht im Reiter „Teilnehmende“) */
export function PresenceButton({ view, offset, runId }: { view: HostView; offset: number; runId: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      // Rückfrage aus der Liste („Unbekannte entfernen“) schließt sie nicht
      if (e.target instanceof Element && e.target.closest('.confirm-backdrop')) return;
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);

  return (
    <span className="presence" ref={ref}>
      <button
        className="pill presence-pill"
        title="Verbundene Teilnehmende (Klick zeigt, wer da ist)"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
      >
        <Users /> <span className="tabular">{view.participants}</span>
      </button>
      {open && (
        <div className="presence-panel card" role="dialog" aria-label="Anwesenheit">
          <ParticipantList view={view} offset={offset} compact runId={runId} />
        </div>
      )}
    </span>
  );
}

/** Zufallsauswahl („Wer startet?“): ziehen ohne Wiederholung, optional aus einer Gruppe, auf Wunsch auf dem Beamer */
export function PickerControl({ view, command, busy }: { view: HostView; command: Cmd; busy: boolean }) {
  const picker = view.picker;
  const [team, setTeam] = useState<number | null>(null);
  // Einteilung hat sich geändert: Auswahl zurücksetzen
  const group = team !== null ? picker.groups[team] : undefined;
  useEffect(() => {
    if (team !== null && team >= picker.groups.length) setTeam(null);
  }, [team, picker.groups.length]);
  const remaining = group ? group.remaining : picker.remaining;

  return (
    <div className="control-group" role="group" aria-label="Zufallsauswahl">
      <span className="control-group-label">Zufall</span>
      <div className="control-group-items picker-items">
        {picker.groups.length > 0 && (
          <select
            className="select select-small"
            value={team ?? ''}
            onChange={(e) => setTeam(e.target.value === '' ? null : Number(e.target.value))}
            aria-label="Aus welcher Gruppe ziehen"
          >
            <option value="">Alle</option>
            {picker.groups.map((g, i) => (
              <option key={g.name} value={i}>
                {g.name}
              </option>
            ))}
          </select>
        )}
        <button
          className="btn btn-small"
          onClick={() => command({ action: 'pick-draw', team })}
          disabled={busy || remaining === 0}
          title={`Zufällig eine Person mit Namen ziehen (noch ${remaining})`}
        >
          <Dices /> Ziehen
        </button>
        {picker.current && (
          <>
            <strong className="picker-name" title={picker.current}>
              {picker.current}
            </strong>
            <button
              title={picker.shown ? 'Namen auf dem Beamer ausblenden' : 'Gezogenen Namen groß auf dem Beamer zeigen'}
              className={`btn btn-small ${picker.shown ? 'btn-on' : ''}`}
              onClick={() => command({ action: picker.shown ? 'pick-hide' : 'pick-show' })}
              disabled={busy}
            >
              {picker.shown ? <EyeOff /> : <Eye />} {picker.shown ? 'Ausblenden' : 'Auf Beamer'}
            </button>
          </>
        )}
        {picker.drawn > 0 && (
          <button
            className="icon-btn"
            onClick={() => command({ action: 'pick-reset' })}
            disabled={busy}
            title={`Neu starten: ${picker.drawn} bereits gezogen, alle wieder im Topf`}
            aria-label="Zufallsauswahl neu starten"
          >
            <RotateCcw />
          </button>
        )}
      </div>
      <span className="small faint tabular">
        {remaining === 0 && picker.drawn > 0 ? 'Alle gezogen, neu starten' : `noch ${remaining} im Topf`}
      </span>
    </div>
  );
}
