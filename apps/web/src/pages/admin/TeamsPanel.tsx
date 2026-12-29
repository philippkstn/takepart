import type { HostCommand, HostView, TeamMember } from '@slides/shared';
import { Shuffle, UserPlus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useConfirm } from '../../components/ConfirmDialog.tsx';

type Cmd = (cmd: HostCommand) => Promise<void>;
type TeamsSlide = Extract<NonNullable<HostView['slide']>, { type: 'teams' }>;

/**
 * Gruppen bilden im Steuerpult: Anzahl oder Größe wählen, auf Wunsch nach
 * Kennzeichnung mischen, Nachzügler verteilen und einzelne Personen verschieben.
 */
export function TeamsPanel({ view, command, busy }: { view: HostView; command: Cmd; busy: boolean }) {
  const confirm = useConfirm();
  const slide = view.slide as TeamsSlide;
  const teams = view.teams ?? { groups: [], unassigned: [], unnamed: 0 };
  const { tags } = slide.config;
  // Startwerte aus der Folie (Editor), hier für diese Durchführung änderbar
  const [mode, setMode] = useState<'count' | 'size'>(slide.config.splitBy ?? 'size');
  const [sizes, setSizes] = useState({ size: slide.config.groupSize ?? 4, count: slide.config.groupCount ?? 4 });
  const n = sizes[mode];
  const setN = (v: number) => setSizes({ ...sizes, [mode]: v });
  // Zusammensetzung: zufällig, gemischt, je Kennzeichnung getrennt oder eigene Töpfe
  const [strategy, setStrategy] = useState<'random' | 'mix' | 'same' | 'custom'>(
    tags.length > 0 ? (slide.config.compose ?? 'mix') : 'random',
  );
  const [custom, setCustom] = useState<Record<string, number>>({});
  const poolKeys = [...tags.map((_, i) => String(i)), 'none'];
  const [guest, setGuest] = useState('');
  const [guestTag, setGuestTag] = useState<number | null>(null);
  const named = teams.unassigned.length + teams.groups.reduce((sum, g) => sum + g.members.length, 0);
  const made = teams.groups.length > 0;
  const tagOf = (m: TeamMember) => (m.tag === null ? null : (tags[m.tag] ?? null));

  const make = async () => {
    if (
      made &&
      !(await confirm({ title: 'Gruppen neu mischen?', text: 'Die bisherige Einteilung geht verloren.', confirmLabel: 'Neu mischen' }))
    )
      return;
    const pools =
      strategy === 'same'
        ? Object.fromEntries(poolKeys.map((k, i) => [k, i]))
        : strategy === 'custom'
          ? Object.fromEntries(poolKeys.map((k) => [k, custom[k] ?? 0]))
          : undefined;
    void command({ action: 'teams-make', slideId: slide.id, mode, n, mix: strategy === 'mix' || strategy === 'custom', pools });
  };
  const addGuest = async (e: FormEvent) => {
    e.preventDefault();
    if (guest.trim().length < 2) return;
    await command({ action: 'teams-add', slideId: slide.id, name: guest.trim(), tag: guestTag });
    setGuest('');
  };
  const move = (m: TeamMember, team: number | null) =>
    m.id !== undefined && void command({ action: 'teams-move', slideId: slide.id, participantId: m.id, team });

  const person = (m: TeamMember, current: number | null) => (
    <li key={m.id} className="mod-item">
      <div className="mod-text">
        <span>
          {m.name}
          {tagOf(m) && <span className="faint"> · {tagOf(m)}</span>}
        </span>
      </div>
      {made && (
        <select
          className="select select-small"
          aria-label={`${m.name} verschieben`}
          value={current ?? ''}
          disabled={busy}
          onChange={(e) => move(m, e.target.value === '' ? null : Number(e.target.value))}
        >
          <option value="">ohne Gruppe</option>
          {teams.groups.map((g, i) => (
            <option key={i} value={i}>
              {g.name}
            </option>
          ))}
        </select>
      )}
    </li>
  );

  return (
    <div className="stack">
      <div className="row-between">
        <h3>Gruppen bilden</h3>
        <span className="pill tabular">
          {named} mit Namen{teams.unnamed > 0 && ` · ${teams.unnamed} ohne`}
        </span>
      </div>

      <div className="stack-s">
        <div className="row">
          <div className="segmented" role="group" aria-label="Einteilen nach">
            <button aria-pressed={mode === 'size'} onClick={() => setMode('size')}>
              Gruppengröße
            </button>
            <button aria-pressed={mode === 'count'} onClick={() => setMode('count')}>
              Anzahl Gruppen
            </button>
          </div>
          <select className="select select-small" value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="Zahl">
            {Array.from({ length: mode === 'size' ? 9 : 19 }, (_, i) => i + 2).map((v) => (
              <option key={v} value={v}>
                {mode === 'size' ? `je ${v} Personen` : `${v} Gruppen`}
              </option>
            ))}
          </select>
        </div>
        {tags.length > 0 && (
          <div className="stack-s">
            <select
              className="select select-small"
              value={strategy}
              aria-label="Zusammensetzung"
              onChange={(e) => setStrategy(e.target.value as typeof strategy)}
            >
              <option value="mix">Gemischt: Kennzeichnungen verteilen ({tags.join(', ')})</option>
              <option value="same">Getrennt: je Kennzeichnung eigene Gruppen</option>
              <option value="custom">Eigene Töpfe: Kennzeichnungen gezielt zusammenlegen</option>
              <option value="random">Zufällig: Kennzeichnungen egal</option>
            </select>
            {strategy === 'custom' && (
              <div className="team-pools">
                {poolKeys.map((k) => (
                  <label key={k} className="row small" style={{ gap: 6 }}>
                    <span className="grow">{k === 'none' ? 'ohne Angabe' : tags[Number(k)]}</span>
                    <select
                      className="select select-small"
                      value={custom[k] ?? 0}
                      onChange={(e) => setCustom({ ...custom, [k]: Number(e.target.value) })}
                    >
                      {['A', 'B', 'C', 'D'].map((name, i) => (
                        <option key={name} value={i}>
                          Topf {name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <p className="small faint">Gruppen entstehen nur innerhalb eines Topfes, darin werden die Kennzeichnungen gemischt.</p>
              </div>
            )}
          </div>
        )}
        <div className="row">
          {made && teams.unassigned.length > 0 && (
            <button className="btn btn-small" disabled={busy} onClick={() => command({ action: 'teams-fill', slideId: slide.id })}>
              <UserPlus /> {teams.unassigned.length} Nachzügler verteilen
            </button>
          )}
          <button className={`btn btn-small ${made ? '' : 'btn-primary'}`} disabled={busy || named === 0} onClick={make}>
            <Shuffle /> {made ? 'Neu mischen' : 'Gruppen bilden'}
          </button>
        </div>
        {mode === 'size' && <p className="small faint">Bleibt jemand übrig, wird eine Gruppe größer. Niemand bleibt allein.</p>}
        {teams.unnamed > 0 && (
          <p className="small faint">
            {teams.unnamed} {teams.unnamed === 1 ? 'Person hat' : 'Personen haben'} noch keinen Namen eingegeben und wird erst danach
            eingeteilt.
          </p>
        )}
      </div>

      <form className="stack-s" onSubmit={addGuest}>
        <span className="label">Person ohne Gerät hinzufügen</span>
        <div className="row">
          <input
            className="input input-small grow"
            value={guest}
            maxLength={40}
            placeholder="Name"
            onChange={(e) => setGuest(e.target.value)}
            aria-label="Name der Person ohne Gerät"
          />
          {tags.length > 0 && (
            <select
              className="select select-small"
              value={guestTag ?? ''}
              aria-label="Kennzeichnung"
              onChange={(e) => setGuestTag(e.target.value === '' ? null : Number(e.target.value))}
            >
              <option value="">ohne Angabe</option>
              {tags.map((t, i) => (
                <option key={i} value={i}>
                  {t}
                </option>
              ))}
            </select>
          )}
          <button className="btn btn-small" disabled={busy || guest.trim().length < 2}>
            <UserPlus /> Hinzufügen
          </button>
        </div>
        {made && <p className="small faint">Kommt in die kleinste Gruppe, danach bei Bedarf verschieben.</p>}
      </form>

      {teams.groups.map((g, i) => (
        <div key={i} className="stack-s">
          <span className="label">
            {g.name} ({g.members.length})
          </span>
          <ul className="mod-list">{g.members.map((m) => person(m, i))}</ul>
        </div>
      ))}

      {teams.unassigned.length > 0 && (
        <div className="stack-s">
          <span className="label">{made ? `Ohne Gruppe (${teams.unassigned.length})` : `Mit Namen (${teams.unassigned.length})`}</span>
          <ul className="mod-list">{teams.unassigned.map((m) => person(m, null))}</ul>
        </div>
      )}

      {made && (
        <div className="row panel-footer">
          <button
            className="btn btn-small btn-danger"
            disabled={busy}
            onClick={async () =>
              (await confirm({ title: 'Einteilung verwerfen?', confirmLabel: 'Verwerfen', danger: true })) &&
              command({ action: 'teams-clear', slideId: slide.id })
            }
          >
            <X /> Einteilung verwerfen
          </button>
        </div>
      )}
    </div>
  );
}
