import {
  BOARD_MODE_HINTS,
  BOARD_MODE_LABELS,
  BOARD_MODES,
  BOARD_RIGHTS,
  BOARD_RIGHTS_LABELS,
  RATING_SOURCES,
  RATING_SOURCE_LABELS,
  type RatingSource,
  type BoardMode,
  defaultConfig,
  DEFAULT_TASK_ROLES,
  downloadItemKey,
  downloadLink,
  fileUrl,
  formatBytes,
  MAX_DOWNLOAD_FILES,
  MAX_TASK_ROLES,
  MAX_TASK_STEPS,
  pruneTaskTargets,
  renamedFile,
  type Slide,
  type SlideConfigs,
  type SlideType,
  usesGroups,
  isCheckable,
  MAX_GROUP_TASK,
} from '@slides/shared';
import { FileOpenSelect } from './FileOpenSelect.tsx';
import { Check, Download, FileText, GripVertical, Link2, Plus, TimerOff, Upload, X } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../../lib/api.ts';
import { uploadFile } from '../../lib/uploadPage.ts';
import { counted } from '../../lib/plural.ts';
import { BusyIcon } from '../ui.tsx';
import { MoreOptions, type SummaryPart } from './MoreOptions.tsx';

/*
 * Formulare für die Folienkonfiguration. Kontrolliert: `value` kommt vom Editor,
 * `onChange` liefert die komplette neue Konfiguration (gespeichert wird gebündelt).
 */

type ValueProps<T extends Slide['type']> = { value: SlideConfigs[T]; onChange: (v: SlideConfigs[T]) => void };
/**
 * Selten gebrauchte Einstellungen gehen an `more` – der Bereich „Mehr Optionen“
 * am Ende des Formulars (mit dem Ablaufplan). `summary` nennt, was davon vom
 * Standard abweicht; jedes Formular ruft `more` genau einmal auf.
 */
type More = (extras: ReactNode, summary: SummaryPart[]) => ReactNode;
type FormProps<T extends Slide['type']> = ValueProps<T> & { more: More };

/** Weicht ein Feld vom Standard des Folientyps ab? */
function changed<T extends SlideType>(type: T, value: SlideConfigs[T], key: keyof SlideConfigs[T]): boolean {
  return JSON.stringify(value[key]) !== JSON.stringify(defaultConfig(type)[key]);
}

function Text({
  label,
  value,
  onChange,
  max,
  placeholder,
  multiline,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  placeholder?: string;
  multiline?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {multiline ? (
        <textarea className="textarea" value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input
          className="input"
          value={value}
          maxLength={max}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          autoFocus={autoFocus}
        />
      )}
    </label>
  );
}

/** Aufgabenbeschreibung für Folien mit Beteiligung – klein unter der Frage auf Beamer und Handys */
function TaskField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span>
        Aufgabenbeschreibung <span className="faint">(optional)</span>
      </span>
      <textarea
        className="textarea"
        rows={3}
        value={value}
        maxLength={600}
        placeholder="Was genau sollen die Teilnehmenden tun? Erscheint klein unter der Frage, auf dem Beamer und bei den Teilnehmenden."
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** Zusammenfassung für Aufgabe und „Erst aufdecken“ */
function basics(value: { task: string; startHidden?: boolean }): SummaryPart[] {
  return [value.startHidden && 'Erst aufdecken', value.task.trim() !== '' && 'Aufgabe'];
}

/** Ergebnisse dieser Folie auf dem Beamer erst nach dem Aufdecken im Steuerpult zeigen */
function RevealToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Toggle
      label="Antworten auf dem Beamer erst nach dem Aufdecken zeigen"
      hint="Beim Betreten der Folie sind die Ergebnisse verborgen. Du deckst sie im Steuerpult auf, wenn alle geantwortet haben."
      checked={value}
      onChange={onChange}
    />
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && (
          <span className="small faint" style={{ display: 'block' }}>
            {hint}
          </span>
        )}
      </span>
    </label>
  );
}

function OptionList({
  label,
  options,
  onChange,
  min,
  max,
  marker,
  placeholder = 'Option',
  maxLength = 120,
  multiline = false,
}: {
  label: string;
  options: string[];
  /** `removed`: Index der entfernten Option; `order`: nach Verschieben je neuer Stelle der alte Index */
  onChange: (v: string[], removed?: number, order?: number[]) => void;
  min: number;
  max: number;
  marker?: (i: number) => ReactNode;
  placeholder?: string;
  maxLength?: number;
  /** Mehrzeilig (z. B. Prompts je Gruppe): Textfeld, Enter macht eine neue Zeile */
  multiline?: boolean;
}) {
  const move = (i: number, d: number) => {
    const order = options.map((_, j) => j);
    const [from] = order.splice(i, 1);
    order.splice(i + d, 0, from!);
    onChange(
      order.map((j) => options[j]!),
      undefined,
      order,
    );
  };

  /** Ziehen am Griff (Maus, Stift, Touch): die übrigen Zeilen weichen aus, Loslassen verschiebt, Escape bricht ab */
  const listRef = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; dy: number; shift: number } | null>(null);
  const startDrag = (e: ReactPointerEvent<HTMLElement>, from: number) => {
    if (e.button !== 0 || options.length < 2 || !listRef.current) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const rects = [...listRef.current.children].map((row) => row.getBoundingClientRect());
    const own = rects[from]!;
    const gap = rects.length > 1 ? rects[1]!.top - rects[0]!.bottom : 0;
    const shift = own.height + gap;
    const mids = rects.map((r) => r.top + r.height / 2);
    const startY = e.clientY;
    let state = { from, to: from, dy: 0, shift };
    setDrag(state);
    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      const center = mids[from]! + dy;
      const to = mids.filter((m, j) => j !== from && m < center).length;
      state = { from, to, dy, shift };
      setDrag(state);
    };
    const finish = (apply: boolean) => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      setDrag(null);
      if (apply && state.to !== state.from) move(state.from, state.to - state.from);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };
  /** Versatz einer Zeile während des Ziehens */
  const offset = (j: number) => {
    if (!drag) return undefined;
    if (j === drag.from) return drag.dy;
    if (drag.from < drag.to && j > drag.from && j <= drag.to) return -drag.shift;
    if (drag.to < drag.from && j >= drag.to && j < drag.from) return drag.shift;
    return 0;
  };

  return (
    <div className="field">
      <span>{label}</span>
      <ul className={`option-edit${drag ? ' is-dragging' : ''}`} ref={listRef}>
        {options.map((o, i) => (
          <li
            key={i}
            className={drag?.from === i ? 'is-dragged' : undefined}
            style={drag ? { transform: `translateY(${offset(i)}px)` } : undefined}
          >
            {options.length > 1 && (
              <span
                className="option-grip"
                onPointerDown={(e) => startDrag(e, i)}
                title="Ziehen zum Verschieben (oder Alt+↑/↓ im Feld)"
                aria-hidden
              >
                <GripVertical size={16} />
              </span>
            )}
            {marker?.(i)}
            {(() => {
              const props = {
                value: o,
                maxLength,
                placeholder: `${placeholder} ${i + 1}`,
                'aria-label': `${placeholder} ${i + 1}`,
                onChange: (e: { target: { value: string } }) => onChange(options.map((x, j) => (j === i ? e.target.value : x))),
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.altKey && e.key === 'ArrowUp' && i > 0) move(i, -1);
                  if (e.altKey && e.key === 'ArrowDown' && i < options.length - 1) move(i, 1);
                },
              };
              return multiline ? (
                <textarea className="textarea option-edit-multiline" rows={Math.min(8, Math.max(2, o.split('\n').length))} {...props} />
              ) : (
                <input className="input" {...props} />
              );
            })()}
            <button
              type="button"
              className="icon-btn"
              aria-label="Option entfernen"
              disabled={options.length <= min}
              onClick={() =>
                onChange(
                  options.filter((_, j) => j !== i),
                  i,
                )
              }
            >
              <X />
            </button>
          </li>
        ))}
      </ul>
      {options.length < max && (
        <button
          type="button"
          className="btn btn-small btn-ghost"
          style={{ justifySelf: 'start' }}
          onClick={() => onChange([...options, ''])}
        >
          <Plus /> {placeholder} hinzufügen
        </button>
      )}
    </div>
  );
}

function ContentForm({ value, onChange, more }: FormProps<'content'>) {
  return (
    <>
      <Text label="Titel" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <Text label="Text" value={value.body} max={2000} multiline onChange={(body) => onChange({ ...value, body })} />
      <Toggle
        label="Beitritts-Code und QR-Code zeigen"
        checked={value.showJoin}
        onChange={(showJoin) => onChange({ ...value, showJoin })}
      />
      {more(null, [])}
    </>
  );
}

function JoinForm({ value, onChange, more }: FormProps<'join'>) {
  return (
    <>
      <Text label="Titel" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <Text label="Untertitel" value={value.body} max={300} multiline onChange={(body) => onChange({ ...value, body })} />
      <div className="field">
        <span>Gestaltung</span>
        <div className="segmented" style={{ justifySelf: 'start' }}>
          {(
            [
              ['welcome', 'Willkommen'],
              ['classic', 'Schlicht'],
            ] as const
          ).map(([style, label]) => (
            <button type="button" key={style} aria-pressed={value.style === style} onClick={() => onChange({ ...value, style })}>
              {label}
            </button>
          ))}
        </div>
        <span className="small faint">
          {value.style === 'welcome'
            ? 'Code und QR-Code groß, unten erscheint jede Person, die beitritt. Der Name steht dabei, sobald sie ihn eingegeben hat.'
            : 'Titel und Text links, QR-Code und Code im Kasten rechts.'}
        </span>
      </div>
      {more(null, [])}
    </>
  );
}

function PodiumForm({ value, onChange, more }: FormProps<'podium'>) {
  return (
    <>
      <Text label="Titel" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <Toggle
        label="Platz 3, 2 und 1 nacheinander aufdecken"
        hint="Jedes „Weiter“ deckt eine Stufe des Treppchens auf, danach geht es zur nächsten Folie. Aus: alle Plätze stehen sofort da."
        checked={value.reveal}
        onChange={(reveal) => onChange({ ...value, reveal })}
      />
      <p className="small faint">
        Die Rangliste zählt alle Quizfragen dieser Durchführung bis hierher. Auf den Geräten sieht jede Person ihren eigenen Platz.
      </p>
      {more(null, [])}
    </>
  );
}

function ChoiceForm({ value, onChange, more }: FormProps<'choice'>) {
  return (
    <>
      <Text label="Frage" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      <OptionList
        label="Antwortmöglichkeiten"
        options={value.options}
        min={2}
        max={10}
        onChange={(options) => onChange({ ...value, options })}
      />
      <Toggle label="Mehrfachauswahl erlauben" checked={value.multiple} onChange={(multiple) => onChange({ ...value, multiple })} />
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        basics(value),
      )}
    </>
  );
}

function OpenForm({ value, onChange, more }: FormProps<'open'>) {
  return (
    <>
      <Text label="Frage" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
          <label className="field">
            <span>Höchstlänge pro Antwort</span>
            <select className="select" value={value.maxLength} onChange={(e) => onChange({ ...value, maxLength: Number(e.target.value) })}>
              {[100, 200, 280, 500].map((n) => (
                <option key={n} value={n}>
                  {n} Zeichen
                </option>
              ))}
            </select>
          </label>
        </>,
        [...basics(value), changed('open', value, 'maxLength') && `bis ${value.maxLength} Zeichen`],
      )}
    </>
  );
}

function ScaleForm({ value, onChange, more }: FormProps<'scale'>) {
  return (
    <>
      <Text
        label="Aussage oder Frage"
        value={value.question}
        max={300}
        onChange={(question) => onChange({ ...value, question })}
        autoFocus
      />
      <div className="field">
        <span>Skala</span>
        <div className="segmented" style={{ justifySelf: 'start' }}>
          {([5, 7, 10] as const).map((n) => (
            <button type="button" key={n} aria-pressed={value.max === n} onClick={() => onChange({ ...value, max: n })}>
              1 bis {n}
            </button>
          ))}
        </div>
      </div>
      <div className="form-2col">
        <Text label="Beschriftung 1" value={value.minLabel} max={40} onChange={(minLabel) => onChange({ ...value, minLabel })} />
        <Text
          label={`Beschriftung ${value.max}`}
          value={value.maxLabel}
          max={40}
          onChange={(maxLabel) => onChange({ ...value, maxLabel })}
        />
      </div>
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        basics(value),
      )}
    </>
  );
}

function WordcloudForm({ value, onChange, more }: FormProps<'wordcloud'>) {
  return (
    <>
      <Text label="Frage" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      <div className="field">
        <span>Begriffe pro Person</span>
        <div className="segmented" style={{ justifySelf: 'start' }}>
          {[1, 2, 3].map((n) => (
            <button type="button" key={n} aria-pressed={value.maxWords === n} onClick={() => onChange({ ...value, maxWords: n })}>
              {n}
            </button>
          ))}
        </div>
      </div>
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        basics(value),
      )}
    </>
  );
}

function RankingForm({ value, onChange, more }: FormProps<'ranking'>) {
  return (
    <>
      <Text label="Frage" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      <OptionList
        label="Optionen (2 bis 8)"
        options={value.options}
        min={2}
        max={8}
        onChange={(options) => onChange({ ...value, options })}
      />
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        basics(value),
      )}
    </>
  );
}

function QuizForm({ value, onChange, more }: FormProps<'quiz'>) {
  const toggleCorrect = (i: number) => {
    const correct = value.correct.includes(i) ? value.correct.filter((x) => x !== i) : [...value.correct, i].sort((a, b) => a - b);
    if (correct.length > 0) onChange({ ...value, correct });
  };
  return (
    <>
      <Text label="Frage" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      <OptionList
        label="Antworten (Haken = richtig)"
        options={value.options}
        min={2}
        max={6}
        placeholder="Antwort"
        onChange={(options, removed, order) => {
          let correct = value.correct;
          if (removed !== undefined) correct = correct.filter((c) => c !== removed).map((c) => (c > removed ? c - 1 : c));
          // Verschoben: Haken wandern mit ihrer Antwort
          if (order) correct = order.flatMap((old, j) => (correct.includes(old) ? [j] : []));
          onChange({ ...value, options, correct: correct.length ? correct : [0] });
        }}
        marker={(i) => (
          <button
            type="button"
            className={`correct-toggle ${value.correct.includes(i) ? 'on' : ''}`}
            aria-pressed={value.correct.includes(i)}
            aria-label={value.correct.includes(i) ? 'Richtige Antwort' : 'Als richtig markieren'}
            onClick={() => toggleCorrect(i)}
          >
            <Check size={14} />
          </button>
        )}
      />
      <label className="field">
        <span>Zeitlimit</span>
        <select className="select" value={value.timeLimit} onChange={(e) => onChange({ ...value, timeLimit: Number(e.target.value) })}>
          {[10, 15, 20, 30, 45, 60, 90, 120].map((n) => (
            <option key={n} value={n}>
              {n} Sekunden
            </option>
          ))}
        </select>
      </label>
      <p className="small faint">
        Richtig: 500 Punkte plus bis zu 500 für Schnelligkeit. Für die Rangliste geben Teilnehmende einen Namen an.
      </p>
      {more(<TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />, basics(value))}
    </>
  );
}

function BrainstormForm({ value, onChange, more }: FormProps<'brainstorm'>) {
  return (
    <>
      <Text label="Frage oder Thema" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      <Toggle
        label="Publikum darf Ideen hochvoten"
        checked={value.allowVotes}
        onChange={(allowVotes) => onChange({ ...value, allowVotes })}
      />
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        basics(value),
      )}
    </>
  );
}

function PinboardForm({ value, onChange, more }: FormProps<'pinboard'>) {
  return (
    <>
      <Text label="Titel" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <OptionList
        label="Spalten (1 bis 5)"
        options={value.columns}
        min={1}
        max={5}
        placeholder="Spalte"
        onChange={(columns) => onChange({ ...value, columns })}
      />
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        basics(value),
      )}
    </>
  );
}

function FeedbackForm({ value, onChange, more, boards = [] }: FormProps<'feedback'> & { boards?: string[] }) {
  return (
    <>
      <Text label="Frage" value={value.question} max={300} onChange={(question) => onChange({ ...value, question })} autoFocus />
      <Toggle label="Kommentar erlauben" checked={value.withComment} onChange={(withComment) => onChange({ ...value, withComment })} />
      {value.withComment && (
        <Text
          label="Frage zum Kommentar"
          value={value.commentLabel}
          max={120}
          placeholder="z. B. Was nimmst du mit?"
          onChange={(commentLabel) => onChange({ ...value, commentLabel })}
        />
      )}
      {more(
        <>
          <RevealToggle value={value.startHidden} onChange={(startHidden) => onChange({ ...value, startHidden })} />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
          <label className="field">
            <span>Rückblick auf Kartenwand</span>
            <input
              className="input"
              list="feedback-recall-boards"
              value={value.recall}
              maxLength={60}
              placeholder="leer = kein Rückblick"
              onChange={(e) => onChange({ ...value, recall: e.target.value })}
            />
            <datalist id="feedback-recall-boards">
              {[...new Set(boards)].map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </label>
          <p className="small faint">
            Jede Person sieht über dem Formular ihre eigenen Karten dieser Wand, z. B. die Erwartungen vom Anfang. Beamer und Steuerpult
            zeigen nichts davon.
          </p>
        </>,
        [...basics(value), value.recall.trim() !== '' && `Rückblick: ${value.recall.trim()}`],
      )}
    </>
  );
}

function PauseForm({ value, onChange, more }: FormProps<'pause'>) {
  return (
    <>
      <Text label="Überschrift" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <label className="field">
        <span>Dauer</span>
        <select className="select" value={value.minutes} onChange={(e) => onChange({ ...value, minutes: Number(e.target.value) })}>
          {[...new Set([5, 10, 15, 20, 30, 45, 60, value.minutes])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {m} Minuten
              </option>
            ))}
        </select>
      </label>
      <Toggle
        label="Energie-Frage an die Teilnehmenden"
        hint="„Wie ist deine Energie?“ (1 bis 5). Das Ergebnis siehst du im Steuerpult."
        checked={value.question}
        onChange={(question) => onChange({ ...value, question })}
      />
      <p className="small faint">
        Beim Erreichen der Folie startet die Pause automatisch: Countdown, „Weiter um … Uhr“ und „Ich bin wieder da“ bei den Teilnehmenden.
        Weiterblättern beendet sie; im Steuerpult lässt sie sich verlängern.
      </p>
      {more(null, [])}
    </>
  );
}

/**
 * Dateiname zum Umbenennen: übernimmt beim Verlassen oder mit Enter, Escape verwirft.
 * Die Endung bleibt immer (fehlt sie, kommt sie dazu) – so öffnet sich die Datei auf dem Handy.
 */
function FileNameInput({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [text, setText] = useState(name);
  const [prev, setPrev] = useState(name);
  // Neuer Name von außen (gespeichert, andere Person): übernehmen
  if (name !== prev) {
    setPrev(name);
    setText(name);
  }
  const commit = () => {
    const next = renamedFile(text, name);
    setText(next);
    if (next !== name) onRename(next);
  };
  return (
    <input
      className="download-edit-name"
      value={text}
      maxLength={200}
      aria-label={`Name der Datei ${name}, so heißt sie beim Herunterladen`}
      title="Umbenennen: So heißt die Datei beim Herunterladen"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setText(name);
        }
      }}
    />
  );
}

/**
 * Dateien und Links zum Herunterladen. Dateien gehen sofort hoch (eigene Kennung je Datei),
 * die Folie verweist nur darauf; Entfernen nimmt sie aus der Folie, den Rest räumt der Server ab.
 */
function FilesFields<T extends Pick<SlideConfigs['download'], 'files' | 'links'>>({
  value,
  onChange,
  presentationId,
  target,
}: {
  value: T;
  onChange: (v: T) => void;
  presentationId: number;
  /** Aufgaben-Folie: Auswahl „für wen / ab wann“ je Eintrag (Schlüssel = `downloadItemKey`) */
  target?: (key: string) => ReactNode;
}) {
  // Immer der neueste Stand – Hochladen dauert, in der Zwischenzeit kann sich die Überschrift ändern
  const latest = useRef(value);
  latest.current = value;
  const [uploading, setUploading] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const room = MAX_DOWNLOAD_FILES - value.files.length;

  const upload = async (list: File[]) => {
    if (list.length === 0 || uploading) return;
    setError(null);
    const files = list.slice(0, room);
    if (list.length > room) setError(`Höchstens ${MAX_DOWNLOAD_FILES} Dateien je Folie, ${list.length - room} nicht übernommen.`);
    setUploading({ done: 0, total: files.length });
    try {
      for (const [i, file] of files.entries()) {
        const uploaded = await uploadFile(presentationId, file);
        // Jede Datei gleich in die Folie – bricht eine spätere ab, bleiben die früheren
        onChange({ ...latest.current, files: [...latest.current.files, uploaded] });
        setUploading({ done: i + 1, total: files.length });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setUploading(null);
    }
  };

  const addLink = () => {
    const parsed = downloadLink.safeParse({ label, url });
    if (!parsed.success) return setLinkError(parsed.error.issues[0]?.message ?? 'Ungültiger Link');
    onChange({ ...value, links: [...value.links, parsed.data] });
    setLabel('');
    setUrl('');
    setLinkError(null);
  };

  return (
    <>
      <div className="field">
        <span>Dateien</span>
        {value.files.length > 0 && (
          <ul className="download-edit-list">
            {value.files.map((f) => (
              <li key={f.id} className={target ? 'has-target' : undefined}>
                <FileText aria-hidden />
                <FileNameInput
                  name={f.name}
                  onRename={(name) =>
                    onChange({ ...latest.current, files: latest.current.files.map((x) => (x.id === f.id ? { ...x, name } : x)) })
                  }
                />
                <span className="small faint tabular">{formatBytes(f.size)}</span>
                <FileOpenSelect
                  file={f}
                  onChange={(open) =>
                    onChange({ ...latest.current, files: latest.current.files.map((x) => (x.id === f.id ? { ...x, open } : x)) })
                  }
                />
                <a
                  className="icon-btn"
                  href={fileUrl(f.id, f.name)}
                  download={f.name}
                  aria-label={`${f.name} herunterladen`}
                  title="Herunterladen"
                >
                  <Download />
                </a>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`${f.name} entfernen`}
                  onClick={() => onChange({ ...value, files: value.files.filter((x) => x.id !== f.id) })}
                >
                  <X />
                </button>
                {target?.(downloadItemKey(f))}
              </li>
            ))}
          </ul>
        )}
        {value.files.length > 0 && (
          <p className="small faint">
            Namen anklicken zum Umbenennen. So heißen die Dateien beim Herunterladen. PDFs öffnen auf Wunsch im Browser.
          </p>
        )}
        {room > 0 && (
          <label
            className={`file-drop ${over ? 'is-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              // Nur ansehen: Das Formular steht in einem gesperrten fieldset, Ziehen ginge sonst trotzdem
              if (e.currentTarget.closest('fieldset:disabled')) return;
              void upload([...e.dataTransfer.files]);
            }}
          >
            <BusyIcon busy={!!uploading}>
              <Upload />
            </BusyIcon>
            <span className="grow">
              <strong>{uploading ? `Lade hoch … ${uploading.done} von ${uploading.total}` : 'Dateien hinzufügen'}</strong>
              <span className="small faint" style={{ display: 'block' }}>
                PDF, Word, Excel, PowerPoint, Bilder …, bis 15 MB je Datei, oder hierher ziehen
              </span>
            </span>
            <input
              type="file"
              multiple
              className="visually-hidden"
              disabled={!!uploading}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void upload(files);
              }}
            />
          </label>
        )}
        {error && <div className="error-box">{error}</div>}
      </div>

      <div className="field">
        <span>Links (SharePoint, OneDrive, Teams …)</span>
        {value.links.length > 0 && (
          <ul className="download-edit-list">
            {value.links.map((l, i) => (
              <li key={`${l.url}-${i}`} className={target ? 'has-target' : undefined}>
                <Link2 aria-hidden />
                <span className="grow download-edit-name" title={l.url}>
                  {l.label}
                  <span className="small faint download-edit-url">{l.url}</span>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`${l.label} entfernen`}
                  onClick={() => onChange({ ...value, links: value.links.filter((_, j) => j !== i) })}
                >
                  <X />
                </button>
                {target?.(downloadItemKey(l))}
              </li>
            ))}
          </ul>
        )}
        {value.links.length < MAX_DOWNLOAD_FILES && (
          <div className="download-link-add">
            <input
              className="input"
              placeholder="Bezeichnung (optional)"
              aria-label="Bezeichnung des Links (optional)"
              value={label}
              maxLength={120}
              onChange={(e) => setLabel(e.target.value)}
            />
            <input
              className="input"
              placeholder="https://…"
              aria-label="Adresse des Links"
              inputMode="url"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setLinkError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addLink();
                }
              }}
            />
            <button type="button" className="btn" onClick={addLink} disabled={!url.trim()}>
              <Plus /> Link hinzufügen
            </button>
          </div>
        )}
        {linkError && <div className="error-box">{linkError}</div>}
        <p className="small faint">Damit es ohne Anmeldung klappt, den Link in SharePoint/OneDrive für „Jeder mit dem Link“ freigeben.</p>
      </div>
    </>
  );
}

/**
 * Dateien und Links zum Herunterladen. Dateien gehen sofort hoch (eigene Kennung je Datei),
 * die Folie verweist nur darauf; Entfernen nimmt sie aus der Folie, den Rest räumt der Server ab.
 */
function DownloadForm({ value, onChange, more, presentationId }: FormProps<'download'> & { presentationId: number }) {
  return (
    <>
      <Text label="Überschrift" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <FilesFields value={value} onChange={onChange} presentationId={presentationId} />
      <p className="small faint">
        Erst nach der Freigabe im Steuerpult erscheinen Dateien und Links bei den Teilnehmenden, oben unter „Dateien“, auf jeder Folie. Der
        Beamer zeigt nur die Namen.
      </p>
      {more(
        <>
          <Toggle
            label="Beim Zeigen der Folie freigeben"
            hint="Sonst gibst du sie im Steuerpult frei."
            checked={value.releaseOnShow}
            onChange={(releaseOnShow) => onChange({ ...value, releaseOnShow })}
          />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        [value.releaseOnShow && 'automatisch freigeben', value.task && 'Aufgabe'],
      )}
    </>
  );
}

/** Unteraufgaben mit Minuten – zugleich die Phasen der Folie */
function StepList({ value, onChange }: { value: SlideConfigs['tasks']['steps']; onChange: (v: SlideConfigs['tasks']['steps']) => void }) {
  const total = value.reduce((sum, s) => sum + (Number.isFinite(s.minutes) ? s.minutes : 0), 0);
  const move = (i: number, d: number) => {
    const next = [...value];
    const [item] = next.splice(i, 1);
    next.splice(i + d, 0, item!);
    onChange(next);
  };
  return (
    <div className="field">
      <span>Unteraufgaben</span>
      <ol className="phase-edit">
        {value.map((step, i) => (
          <li key={i}>
            <span className="faint tabular small">{i + 1}.</span>
            <input
              className="input"
              value={step.label}
              maxLength={120}
              placeholder={`Unteraufgabe ${i + 1}`}
              aria-label={`Unteraufgabe ${i + 1}`}
              onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              onKeyDown={(e) => {
                if (e.altKey && e.key === 'ArrowUp' && i > 0) move(i, -1);
                if (e.altKey && e.key === 'ArrowDown' && i < value.length - 1) move(i, 1);
              }}
            />
            {step.minutes === 0 ? (
              <span className="small muted step-open">ohne feste Zeit</span>
            ) : (
              <>
                <input
                  className="input minutes-input"
                  type="number"
                  min={1}
                  max={120}
                  step={1}
                  inputMode="numeric"
                  value={Number.isFinite(step.minutes) ? step.minutes : ''}
                  aria-label={`Minuten Unteraufgabe ${i + 1}`}
                  onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, minutes: e.target.valueAsNumber } : x)))}
                />
                <span className="small muted">Min.</span>
              </>
            )}
            {/* Offen: läuft im Countdown, bis die Moderation „Nächste Unteraufgabe“ drückt */}
            <button
              type="button"
              className={`icon-btn ${step.minutes === 0 ? 'btn-on' : ''}`}
              aria-pressed={step.minutes === 0}
              aria-label={`Unteraufgabe ${i + 1} ohne feste Zeit`}
              title="Ohne feste Zeit: läuft, bis du im Steuerpult weiterschaltest"
              onClick={() => onChange(value.map((x, j) => (j === i ? { ...x, minutes: x.minutes === 0 ? 5 : 0 } : x)))}
            >
              <TimerOff />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Unteraufgabe ${i + 1} entfernen`}
              disabled={value.length <= 1}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
            >
              <X />
            </button>
          </li>
        ))}
      </ol>
      <div className="row small muted" style={{ gap: 10 }}>
        {value.length < MAX_TASK_STEPS && (
          <button type="button" className="btn btn-small" onClick={() => onChange([...value, { label: '', minutes: 5 }])}>
            <Plus /> Unteraufgabe
          </button>
        )}
        <span>
          Zusammen {total} Min.{value.some((x) => x.minutes === 0) && ' plus offene Zeit'}, laufen als Phasen im Countdown nacheinander ab,
          die aktuelle ist hervorgehoben.
        </span>
      </div>
    </div>
  );
}

/** Aufgaben-Folie mit Gruppen: Rotation, Rollen, Treffpunkte (Felder fehlen bei älteren Folien) */
function TaskGroupFields({ value, onChange }: { value: SlideConfigs['tasks']; onChange: (v: SlideConfigs['tasks']) => void }) {
  const roles = value.roles ?? [];
  const places = value.places ?? [];
  return (
    <>
      {value.groupTasks.length >= 2 && (
        <Toggle
          label="Aufgaben rotieren (Stationen)"
          hint="Mit jeder Unteraufgabe wechselt jede Gruppe zur nächsten Aufgabe."
          checked={value.rotate === true}
          onChange={(rotate) => onChange({ ...value, rotate })}
        />
      )}
      <OptionList
        label="Rollen in der Gruppe (optional)"
        options={roles}
        min={0}
        max={MAX_TASK_ROLES}
        maxLength={40}
        placeholder="Rolle"
        onChange={(next) => onChange({ ...value, roles: next })}
      />
      {roles.length === 0 && (
        <button
          type="button"
          className="btn btn-small btn-ghost"
          style={{ justifySelf: 'start' }}
          onClick={() => onChange({ ...value, roles: [...DEFAULT_TASK_ROLES] })}
        >
          Standardrollen vorschlagen
        </button>
      )}
      {roles.length > 0 && (
        <p className="small faint">
          Jede Gruppe verteilt die Rollen automatisch, auf jeder Folie anders. Kleine Gruppen übernehmen mehrere.
        </p>
      )}
      <OptionList
        label="Treffpunkt je Gruppe (optional)"
        options={places}
        min={0}
        max={12}
        maxLength={300}
        placeholder="Treffpunkt"
        marker={(i) => <span className="faint tabular small">G{i + 1}</span>}
        onChange={(next) => onChange({ ...value, places: next })}
      />
      {places.length > 0 && (
        <p className="small faint">
          Einen Teams- oder Zoom-Link sieht nur die eigene Gruppe auf ihren Geräten, der Beamer zeigt nur Räume.
        </p>
      )}
    </>
  );
}

/** Für wen und ab wann eine Unterlage der Aufgaben-Folie gilt – klein unter dem Eintrag */
function TaskTargetSelects({
  value,
  itemKey,
  onChange,
}: {
  value: SlideConfigs['tasks'];
  itemKey: string;
  onChange: (v: SlideConfigs['tasks']) => void;
}) {
  const targets = value.targets ?? [];
  const current = targets.find((t) => t.key === itemKey);
  const groupCount = Math.min(12, Math.max(6, value.groupTasks.length, (value.places ?? []).length, (current?.group ?? -1) + 1));
  const set = (group: number | null, step: number | null) =>
    onChange({
      ...value,
      targets: pruneTaskTargets({ ...value, targets: [...targets.filter((t) => t.key !== itemKey), { key: itemKey, group, step }] }),
    });
  const num = (v: string) => (v === '' ? null : Number(v));
  return (
    <span className="download-target">
      {usesGroups(value) && (
        <select
          className="select"
          aria-label="Für wen"
          value={current?.group ?? ''}
          onChange={(e) => set(num(e.target.value), current?.step ?? null)}
        >
          <option value="">Für alle</option>
          {Array.from({ length: groupCount }, (_, i) => (
            <option key={i} value={i}>
              Nur Gruppe {i + 1}
            </option>
          ))}
        </select>
      )}
      <select
        className="select"
        aria-label="Ab wann"
        value={current?.step == null ? '' : Math.min(current.step, value.steps.length - 1)}
        onChange={(e) => set(current?.group ?? null, num(e.target.value))}
      >
        <option value="">Sofort</option>
        {value.steps.map((_, i) => (
          <option key={i} value={i}>
            Ab Unteraufgabe {i + 1}
          </option>
        ))}
      </select>
    </span>
  );
}

function TasksForm({ value, onChange, more, presentationId }: FormProps<'tasks'> & { presentationId: number }) {
  return (
    <>
      <Text label="Titel" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <Text
        label="Beschreibung"
        value={value.body}
        max={2000}
        multiline
        placeholder="Worum geht es, was soll am Ende herauskommen?"
        onChange={(body) => onChange({ ...value, body })}
      />
      <StepList value={value.steps} onChange={(steps) => onChange({ ...value, steps })} />
      <TaskCheckFields value={value} onChange={onChange} />
      <Toggle
        label="Gruppeneinteilung nutzen"
        hint={
          usesGroups(value)
            ? 'Teilnehmende und Beamer sehen die Gruppen aus der letzten „Gruppen bilden“-Folie davor.'
            : 'Keine Gruppen bei den Teilnehmenden und auf dem Beamer. Alle arbeiten für sich an derselben Aufgabe.'
        }
        checked={usesGroups(value)}
        onChange={(groups) => onChange({ ...value, groups })}
      />
      {usesGroups(value) && (
        <>
          <OptionList
            label="Aufgabe je Gruppe (optional)"
            options={value.groupTasks}
            min={0}
            max={12}
            placeholder="Gruppe"
            maxLength={MAX_GROUP_TASK}
            multiline
            marker={(i) => <span className="faint tabular small">G{i + 1}</span>}
            onChange={(groupTasks) => onChange({ ...value, groupTasks })}
          />
          <p className="small faint">
            Gruppe 1 bekommt die erste Aufgabe, Gruppe 2 die zweite. Gibt es mehr Gruppen als Aufgaben, geht es reihum weiter. Leer: alle
            haben dieselbe Aufgabe. Auch ausführlich, z. B. ein Prompt je Gruppe: Bei den Teilnehmenden steht er vollständig mit „Kopieren“,
            auf dem Beamer nur der Anfang.
          </p>
          <TaskGroupFields value={value} onChange={onChange} />
        </>
      )}
      <FilesFields
        value={value}
        onChange={(v) => onChange({ ...v, targets: pruneTaskTargets(v) })}
        presentationId={presentationId}
        target={(key) => <TaskTargetSelects value={value} itemKey={key} onChange={onChange} />}
      />
      {more(
        <Toggle
          label="Dateien beim Zeigen der Folie freigeben"
          hint="Sonst gibst du sie im Steuerpult frei."
          checked={value.releaseOnShow}
          onChange={(releaseOnShow) => onChange({ ...value, releaseOnShow })}
        />,
        [value.releaseOnShow && 'Dateien automatisch freigeben'],
      )}
    </>
  );
}

/**
 * Abhaken an/aus und wer fertig meldet. Felder fehlen bei älteren Folien (Configs kommen
 * ungeparst) – deshalb mit Rückfall lesen: an, jede Person.
 */
function TaskCheckFields({ value, onChange }: { value: SlideConfigs['tasks']; onChange: (v: SlideConfigs['tasks']) => void }) {
  const checkable = isCheckable(value);
  const doneBy = value.doneBy ?? 'person';
  return (
    <>
      <Toggle
        label="Unteraufgaben abhaken lassen"
        hint={
          checkable
            ? 'Beamer und Steuerpult zeigen, wer fertig ist.'
            : 'Nur anzeigen: Aufgabe, Zeitleiste und Dateien, ohne Kästchen und ohne Fertig-Zählung.'
        }
        checked={checkable}
        onChange={(on) => onChange({ ...value, checkable: on })}
      />
      {checkable && usesGroups(value) && (
        <div className="field">
          <span>Fertig meldet</span>
          <div className="segmented" style={{ justifySelf: 'start' }}>
            {(
              [
                ['person', 'jede Person'],
                ['group', 'die Gruppe'],
              ] as const
            ).map(([v, label]) => (
              <button type="button" key={v} aria-pressed={doneBy === v} onClick={() => onChange({ ...value, doneBy: v })}>
                {label}
              </button>
            ))}
          </div>
          <span className="small faint">
            {doneBy === 'group'
              ? 'Ein Haken gilt für die ganze Gruppe. Alle sehen denselben Stand. Ohne Einteilung davor hakt jede Person für sich ab.'
              : 'Jede Person hakt für sich ab.'}
          </span>
        </div>
      )}
    </>
  );
}

function TeamsForm({ value, onChange, more }: FormProps<'teams'>) {
  return (
    <>
      <Text label="Überschrift" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <div className="field">
        <span>Einteilen in</span>
        <div className="row">
          <div className="segmented" role="group" aria-label="Einteilen nach">
            <button type="button" aria-pressed={value.splitBy === 'size'} onClick={() => onChange({ ...value, splitBy: 'size' })}>
              Gruppengröße
            </button>
            <button type="button" aria-pressed={value.splitBy === 'count'} onClick={() => onChange({ ...value, splitBy: 'count' })}>
              Anzahl Gruppen
            </button>
          </div>
          {value.splitBy === 'size' ? (
            <select
              className="select select-small"
              aria-label="Personen je Gruppe"
              value={value.groupSize}
              onChange={(e) => onChange({ ...value, groupSize: Number(e.target.value) })}
            >
              {Array.from({ length: 9 }, (_, i) => i + 2).map((v) => (
                <option key={v} value={v}>
                  {v === 2 ? 'Paare' : `je ${v} Personen`}
                </option>
              ))}
            </select>
          ) : (
            <select
              className="select select-small"
              aria-label="Anzahl Gruppen"
              value={value.groupCount}
              onChange={(e) => onChange({ ...value, groupCount: Number(e.target.value) })}
            >
              {Array.from({ length: 19 }, (_, i) => i + 2).map((v) => (
                <option key={v} value={v}>
                  {v} Gruppen
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <p className="small faint">
        Alle geben auf ihrem Gerät ihren Namen ein, im Steuerpult teilst du mit einem Klick ein (dort lässt sich die Einteilung noch
        ändern).
        {value.splitBy === 'size' && ' Bleibt jemand übrig, wird eine Gruppe größer.'}
      </p>
      {more(
        <>
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
          <OptionList
            label="Kennzeichnung zum Mischen (optional, z. B. Rollen oder Abteilungen)"
            options={value.tags}
            min={0}
            max={8}
            placeholder="Kennzeichnung"
            onChange={(tags) => onChange({ ...value, tags })}
          />
          {value.tags.length > 0 && (
            <>
              <Text label="Frage dazu" value={value.tagLabel} max={60} onChange={(tagLabel) => onChange({ ...value, tagLabel })} />
              <label className="field">
                <span>Zusammensetzung</span>
                <select
                  className="select"
                  value={value.compose}
                  onChange={(e) => onChange({ ...value, compose: e.target.value as typeof value.compose })}
                >
                  <option value="mix">Gemischt: Kennzeichnungen verteilen</option>
                  <option value="same">Getrennt: je Kennzeichnung eigene Gruppen</option>
                  <option value="random">Zufällig: Kennzeichnungen egal</option>
                </select>
              </label>
            </>
          )}
        </>,
        [
          ...basics(value),
          value.tags.length > 0 && `${value.tags.length} ${value.tags.length === 1 ? 'Kennzeichnung' : 'Kennzeichnungen'}`,
          value.tags.length > 0 && value.compose === 'same' && 'getrennt',
          value.tags.length > 0 && value.compose === 'random' && 'zufällig',
        ],
      )}
    </>
  );
}

function QaForm({ value, onChange, more }: FormProps<'qa'>) {
  return (
    <>
      <Text label="Überschrift" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} autoFocus />
      <Toggle
        label="Jederzeit Fragen annehmen"
        hint="Teilnehmende können von jeder Folie aus Fragen stellen. Neue Fragen meldet das Steuerpult und sammelt sie oben in der Kopfzeile."
        checked={value.anytime}
        onChange={(anytime) => onChange({ ...value, anytime })}
      />
      <p className="small faint">Teilnehmende geben für Fragen ihren Namen an.</p>
      {more(
        <>
          <Toggle
            label="Fragen erst nach Freigabe zeigen"
            hint="Neue Fragen siehst zuerst nur du im Steuerpult."
            checked={value.moderated}
            onChange={(moderated) => onChange({ ...value, moderated })}
          />
          <TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />
        </>,
        [...basics(value), !value.moderated && 'ohne Freigabe'],
      )}
    </>
  );
}

function ImageForm({ value, onChange, more }: FormProps<'image'>) {
  return (
    <>
      <Text label="Titel (für Folienlisten)" value={value.title} max={200} onChange={(title) => onChange({ ...value, title })} />
      <p className="small faint">
        Importierte Folie, {value.width} × {value.height} px. Inhalt ändern: Folie in PowerPoint anpassen und neu importieren.
      </p>
      {value.builds && value.builds.regions.length > 0 && (
        <label className="switch small">
          <input
            type="checkbox"
            checked={value.builds.enabled}
            onChange={(e) => onChange({ ...value, builds: { ...value.builds!, enabled: e.target.checked } })}
          />
          <span>
            Animationen abspielen
            <span className="faint" style={{ display: 'block' }}>
              {counted(value.builds.regions.length, 'Element', 'Elemente')},{' '}
              {value.builds.steps === 0 ? 'ohne Klick' : counted(value.builds.steps, 'Klick', 'Klicks')}. Bleibt beim Aufdecken eine falsche
              Fläche stehen (überlappende Elemente), hier abschalten.
            </span>
          </span>
        </label>
      )}
      {more(null, [])}
    </>
  );
}

function SentenceForm({ value, onChange, more }: FormProps<'sentence'>) {
  return (
    <>
      <Text
        label="Satzanfang"
        value={value.start}
        max={300}
        multiline
        placeholder="Ein Admin öffnet die Tür des Serverraums und sieht, dass"
        onChange={(start) => onChange({ ...value, start })}
        autoFocus
      />
      <p className="small faint">
        Alle tippen das Wort, das am wahrscheinlichsten als Nächstes kommt. Du blendest die Antworten ein und hängst das häufigste an, Runde
        für Runde.
      </p>
      {more(<TaskField value={value.task} onChange={(task) => onChange({ ...value, task })} />, basics(value))}
    </>
  );
}

/* ───────────── Kartenwand ───────────── */

const LANE_PRESETS: { label: string; lanes: SlideConfigs['board']['lanes']; xLabel: string; yLabel: string }[] = [
  { label: 'Spalten', lanes: [{ title: '', cells: ['Spalte 1', 'Spalte 2', 'Spalte 3'] }], xLabel: '', yLabel: '' },
  {
    label: 'Prozess mit zwei Bahnen',
    lanes: [
      { title: 'Neukunden', cells: ['Marketing', 'Lead', 'Opportunity', 'Angebot', 'Unterschrift'] },
      {
        title: 'Bestandskunden',
        cells: ['Zielkunden identifizieren', 'Potenzial bewerten', 'Ansprache vorbereiten', 'Qualifizieren', 'Übergabe'],
      },
    ],
    xLabel: '',
    yLabel: '',
  },
  {
    label: 'Matrix Nutzen × Aufwand',
    lanes: [
      { title: 'hoch', cells: ['Quick Wins', 'Strategisch'] },
      { title: 'gering', cells: ['Mitnehmen', 'Zurückstellen'] },
    ],
    xLabel: 'Aufwand: gering → hoch',
    yLabel: 'Nutzen',
  },
];

const SCALE_PRESETS = [
  { label: 'S bis XL', levels: ['S', 'M', 'L', 'XL'] },
  { label: '1 bis 5', levels: ['1', '2', '3', '4', '5'] },
  { label: 'gering / mittel / hoch', levels: ['gering', 'mittel', 'hoch'] },
];

function TargetsField({ value, onChange, table = true }: ValueProps<'board'> & { table?: boolean }) {
  const fromTable = table && value.targets === 'table';
  return (
    <div className="form-2col">
      <label className="field">
        <span>Bezieht sich auf</span>
        <select
          className="select"
          value={value.targets}
          onChange={(e) => onChange({ ...value, targets: e.target.value as typeof value.targets })}
        >
          <option value="auto">Gruppen, sonst Karten</option>
          <option value="groups">Gruppen (Cluster)</option>
          <option value="cards">Einzelne Karten</option>
          {table && <option value="table">Zeilen der Ergebnistabelle davor</option>}
        </select>
      </label>
      {fromTable ? (
        <p className="small faint">
          Es zählen die Zeilen der letzten Ergebnistabelle dieser Wand vor dieser Folie, z. B. die bestätigten Top 3, in ihrer Reihenfolge.
        </p>
      ) : (
        <label className="field">
          <span>Auswahl</span>
          <select className="select" value={value.top} onChange={(e) => onChange({ ...value, top: Number(e.target.value) })}>
            <option value={0}>Alle Einträge</option>
            {[3, 5, 7, 10].map((n) => (
              <option key={n} value={n}>
                Top {n} nach Punkten
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

function RightsField({ value, onChange }: ValueProps<'board'>) {
  return (
    <>
      <label className="field">
        <span>Teilnehmende dürfen</span>
        <select
          className="select"
          value={value.rights}
          onChange={(e) => onChange({ ...value, rights: e.target.value as typeof value.rights })}
        >
          {BOARD_RIGHTS.map((r) => (
            <option key={r} value={r}>
              {BOARD_RIGHTS_LABELS[r]}
            </option>
          ))}
        </select>
      </label>
      <p className="small faint">
        „Alle bearbeiten gemeinsam“ erlaubt allen, jede Karte zu verschieben und zu ändern sowie Gruppen anzulegen und umzubenennen. Im
        Steuerpult jederzeit umschaltbar.
      </p>
      <Toggle
        label="Noch nicht eingeordnete Karten auf dem Beamer zeigen"
        hint="Aus: Karten erscheinen erst an der Wand, wenn sie eingeordnet sind, wie beim reihum Aufhängen."
        checked={value.showUnsorted}
        onChange={(showUnsorted) => onChange({ ...value, showUnsorted })}
      />
    </>
  );
}

function BoardForm({ value, onChange, more, boards = [] }: FormProps<'board'> & { boards?: string[] }) {
  const set = (patch: Partial<SlideConfigs['board']>) => onChange({ ...value, ...patch });
  return (
    <>
      <div className="form-2col">
        <label className="field">
          <span>Kartenwand</span>
          <input className="input" list="board-names" value={value.board} maxLength={60} onChange={(e) => set({ board: e.target.value })} />
          <datalist id="board-names">
            {boards.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </label>
        <label className="field">
          <span>Schritt</span>
          <select className="select" value={value.mode} onChange={(e) => set({ mode: e.target.value as BoardMode })}>
            {BOARD_MODES.map((m) => (
              <option key={m} value={m}>
                {BOARD_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="small faint">
        {BOARD_MODE_HINTS[value.mode]}. Folien mit demselben Wand-Namen arbeiten mit denselben Karten und Gruppen.
      </p>
      <Text label="Aufgabe oder Frage" value={value.prompt} max={300} onChange={(prompt) => set({ prompt })} autoFocus />

      {value.mode === 'collect' && (
        <>
          <label className="field">
            <span>Karten pro Person</span>
            <select className="select" value={value.maxCards} onChange={(e) => set({ maxCards: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 8, 10, 15, 20].map((n) => (
                <option key={n} value={n}>
                  höchstens {n}
                </option>
              ))}
            </select>
          </label>
          <Toggle
            label="Jederzeit offen (Parkplatz)"
            hint="Teilnehmende können von jeder Folie aus Karten hinzufügen, z. B. Lösungsideen, die später drankommen. Das Steuerpult meldet neue Karten und zeigt sie jederzeit oben in der Kopfzeile."
            checked={value.anytime}
            onChange={(anytime) => set({ anytime })}
          />
        </>
      )}

      {value.mode === 'cluster' && (
        <>
          <div className="field">
            <span>Darstellung</span>
            <div className="segmented" style={{ justifySelf: 'start' }}>
              <button type="button" aria-pressed={value.layout === 'wall'} onClick={() => set({ layout: 'wall' })}>
                Wand
              </button>
              <button type="button" aria-pressed={value.layout === 'mindmap'} onClick={() => set({ layout: 'mindmap' })}>
                Mindmap
              </button>
            </div>
          </div>
        </>
      )}

      {value.mode === 'place' && (
        <>
          <div className="field">
            <span>Vorlage</span>
            <div className="row">
              {LANE_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="btn btn-small"
                  onClick={() => set({ lanes: p.lanes, xLabel: p.xLabel, yLabel: p.yLabel })}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          {value.lanes.map((lane, l) => (
            <div key={l} className="lane-edit stack-s">
              <div className="row">
                <input
                  className="input grow"
                  value={lane.title}
                  maxLength={60}
                  placeholder={value.lanes.length > 1 ? `Bahn ${l + 1} (Zeile)` : 'Zeilenbeschriftung (optional)'}
                  aria-label={value.lanes.length > 1 ? `Bahn ${l + 1} (Zeile)` : 'Zeilenbeschriftung (optional)'}
                  onChange={(e) => set({ lanes: value.lanes.map((x, i) => (i === l ? { ...x, title: e.target.value } : x)) })}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Bahn entfernen"
                  disabled={value.lanes.length <= 1}
                  onClick={() => set({ lanes: value.lanes.filter((_, i) => i !== l) })}
                >
                  <X />
                </button>
              </div>
              <OptionList
                label="Felder"
                options={lane.cells}
                min={1}
                max={8}
                placeholder="Feld"
                onChange={(cells) => set({ lanes: value.lanes.map((x, i) => (i === l ? { ...x, cells } : x)) })}
              />
            </div>
          ))}
          {value.lanes.length < 4 && (
            <button
              type="button"
              className="btn btn-small btn-ghost"
              style={{ justifySelf: 'start' }}
              onClick={() => set({ lanes: [...value.lanes, { title: '', cells: ['Feld 1', 'Feld 2'] }] })}
            >
              <Plus /> Bahn hinzufügen
            </button>
          )}
          <div className="form-2col">
            <Text label="Achse senkrecht (optional)" value={value.yLabel} max={60} onChange={(yLabel) => set({ yLabel })} />
            <Text label="Achse waagerecht (optional)" value={value.xLabel} max={60} onChange={(xLabel) => set({ xLabel })} />
          </div>
          <TargetsField value={value} onChange={onChange} />
        </>
      )}

      {value.mode === 'dots' && (
        <>
          <TargetsField value={value} onChange={onChange} />
          <label className="field">
            <span>Punkte pro Person</span>
            <select className="select" value={value.dots} onChange={(e) => set({ dots: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </>
      )}

      {value.mode === 'rate' && (
        <>
          <TargetsField value={value} onChange={onChange} />
          {value.scales.map((scale, i) => (
            <div key={i} className="lane-edit stack-s">
              <div className="row">
                <input
                  className="input grow"
                  value={scale.label}
                  maxLength={40}
                  placeholder="z. B. Nutzen"
                  aria-label={`Kriterium ${i + 1}`}
                  onChange={(e) => set({ scales: value.scales.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Kriterium entfernen"
                  disabled={value.scales.length <= 1}
                  onClick={() => set({ scales: value.scales.filter((_, j) => j !== i) })}
                >
                  <X />
                </button>
              </div>
              <label className="field">
                <span>Wer schätzt?</span>
                <select
                  className="select"
                  value={scale.source}
                  onChange={(e) =>
                    set({ scales: value.scales.map((x, j) => (j === i ? { ...x, source: e.target.value as RatingSource } : x)) })
                  }
                >
                  {RATING_SOURCES.map((src) => (
                    <option key={src} value={src}>
                      {RATING_SOURCE_LABELS[src]}
                    </option>
                  ))}
                </select>
              </label>
              {scale.source === 'tags' && (
                <p className="small faint">
                  Die Stufen sollten den Kennzeichnungen der Sammel-Folie entsprechen (erste Kennzeichnung = erste Stufe, z. B. S bis XL).
                  Bei Gruppen zählt der Durchschnitt ihrer Karten.
                </p>
              )}
              {scale.source === 'host' && <p className="small faint">Die Moderation trägt die Stufe je Eintrag im Steuerpult ein.</p>}
              <div className="row">
                {SCALE_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className="btn btn-small btn-ghost"
                    onClick={() => set({ scales: value.scales.map((x, j) => (j === i ? { ...x, levels: p.levels } : x)) })}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <OptionList
                label="Stufen (von gering nach hoch)"
                options={scale.levels}
                min={2}
                max={7}
                placeholder="Stufe"
                onChange={(levels) => set({ scales: value.scales.map((x, j) => (j === i ? { ...x, levels } : x)) })}
              />
            </div>
          ))}
          {value.scales.length < 2 && (
            <button
              type="button"
              className="btn btn-small btn-ghost"
              style={{ justifySelf: 'start' }}
              onClick={() => set({ scales: [...value.scales, { label: 'Aufwand', levels: ['S', 'M', 'L', 'XL'], source: 'votes' }] })}
            >
              <Plus /> Zweites Kriterium (ergibt eine Matrix)
            </button>
          )}
          {value.scales.length === 2 && (
            <div className="field">
              <span>Felder der Matrix: erstes Kriterium senkrecht, zweites waagerecht</span>
              <div className="form-2col">
                {['oben links', 'oben rechts', 'unten links', 'unten rechts'].map((pos, i) => (
                  <input
                    key={i}
                    className="input"
                    value={value.quadrants[i] ?? ''}
                    maxLength={40}
                    placeholder={pos}
                    aria-label={pos}
                    onChange={(e) => set({ quadrants: value.quadrants.map((q, j) => (j === i ? e.target.value : q)) })}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {value.mode === 'choose' && (
        <>
          <TargetsField value={value} onChange={onChange} />
          <OptionList
            label="Kategorien"
            options={value.choices}
            min={2}
            max={8}
            placeholder="Kategorie"
            onChange={(choices) => set({ choices })}
          />
          <p className="small faint">Teilnehmende stimmen ab; im Steuerpult kannst du die Kategorie je Eintrag zusätzlich festlegen.</p>
        </>
      )}

      {value.mode === 'table' && (
        <>
          <OptionList
            label="Spalten"
            options={value.columns}
            min={1}
            max={5}
            placeholder="Spalte"
            onChange={(columns) => set({ columns })}
          />
          <TargetsField value={value} onChange={onChange} table={false} />
          <p className="small faint">
            Zeilen übernimmst du live im Steuerpult, zum Beispiel die Top 3 nach Punkten, und füllst sie gemeinsam aus.
          </p>
        </>
      )}

      {/* Genau ein Bereich für alle Schritte – sonst baut ein Wechsel des Schritts den Ablaufplan neu auf */}
      {more(
        <>
          <TaskField value={value.task} onChange={(task) => set({ task })} />
          {value.mode === 'collect' && (
            <>
              <OptionList
                label="Kennzeichnung je Karte (optional, z. B. Rollen)"
                options={value.tags}
                min={0}
                max={5}
                placeholder="Kennzeichnung"
                onChange={(tags) => set({ tags })}
              />
              <Toggle
                label="Karten auf dem Beamer erst nach dem Aufdecken zeigen"
                hint="Beim Betreten der Folie sind die Ergebnisse verborgen. Du deckst sie im Steuerpult auf, wenn alle fertig sind."
                checked={value.startHidden}
                onChange={(startHidden) => set({ startHidden })}
              />
              <Toggle
                label="Namen abfragen"
                hint="Vor der ersten Karte werden die Teilnehmenden nach ihrem Namen gefragt, nötig für eine Runde reihum (Reihenfolge im Steuerpult unter „Moderation“)."
                checked={value.askName}
                onChange={(askName) => set({ askName })}
              />
              <Toggle
                label="Jede Gruppe sammelt für sich"
                hint="Braucht eine „Gruppen bilden“-Folie davor. Alle sehen die Karten ihrer Gruppe und melden sich fertig; Beamer und Steuerpult zeigen die Karten nach Gruppen."
                checked={value.perTeam}
                onChange={(perTeam) => set({ perTeam })}
              />
            </>
          )}
          {(value.mode === 'cluster' || value.mode === 'place') && <RightsField value={value} onChange={onChange} />}
          {value.mode === 'dots' && (
            <Toggle label="Mehrere Punkte auf denselben Eintrag erlaubt" checked={value.stack} onChange={(stack) => set({ stack })} />
          )}
          {value.mode === 'choose' && (
            <Toggle
              label="Mehrere Kategorien je Eintrag erlaubt"
              hint="Aus: Jede Person wählt je Eintrag genau eine Kategorie."
              checked={value.multi}
              onChange={(multi) => set({ multi })}
            />
          )}
        </>,
        boardSummary(value),
      )}
    </>
  );
}

/** Was im Bereich „Mehr Optionen“ der Kartenwand vom Standard abweicht – nur Felder, die der Schritt dort zeigt */
function boardSummary(value: SlideConfigs['board']): SummaryPart[] {
  const parts: SummaryPart[] = [value.task.trim() !== '' && 'Aufgabe'];
  if (value.mode === 'collect')
    parts.push(
      value.tags.length > 0 && `${value.tags.length} ${value.tags.length === 1 ? 'Kennzeichnung' : 'Kennzeichnungen'}`,
      value.startHidden && 'Erst aufdecken',
      value.askName && 'Namen abfragen',
      value.perTeam && 'je Gruppe',
    );
  if (value.mode === 'cluster' || value.mode === 'place')
    parts.push(
      changed('board', value, 'rights') && BOARD_RIGHTS_LABELS[value.rights],
      changed('board', value, 'showUnsorted') && (value.showUnsorted ? 'Unsortierte sichtbar' : 'Unsortierte verborgen'),
    );
  if (value.mode === 'dots') parts.push(changed('board', value, 'stack') && (value.stack ? 'Punkte stapelbar' : 'ein Punkt je Eintrag'));
  if (value.mode === 'choose') parts.push(changed('board', value, 'multi') && (value.multi ? 'mehrere Kategorien' : 'eine Kategorie'));
  return parts;
}

export function SlideForm({
  slide,
  value,
  onChange,
  boards,
  schedule,
  scheduleSummary = [],
  presentationId,
}: {
  /** Für das Hochladen von Dateien (Datei-Folie) */
  presentationId: number;
  slide: Slide;
  value: Slide['config'];
  onChange: (v: Slide['config']) => void;
  /** Namen der Kartenwände dieser Präsentation – zur Auswahl */
  boards?: string[];
  /** Ablaufplan der Folie – steht unter „Mehr Optionen“ */
  schedule?: ReactNode;
  /** Zusammenfassung des Ablaufplans für die eingeklappte Zeile */
  scheduleSummary?: SummaryPart[];
}) {
  const more: More = (extras, summary) => (
    <MoreOptions summary={[...summary, ...scheduleSummary]}>
      {extras}
      {schedule}
    </MoreOptions>
  );
  // Der Folientyp bestimmt die Form der Konfiguration; der Editor hält beides zusammen.
  const v = value as never;
  const props = { value: v, onChange, more };
  switch (slide.type) {
    case 'content':
      return <ContentForm {...props} />;
    case 'choice':
      return <ChoiceForm {...props} />;
    case 'open':
      return <OpenForm {...props} />;
    case 'scale':
      return <ScaleForm {...props} />;
    case 'wordcloud':
      return <WordcloudForm {...props} />;
    case 'ranking':
      return <RankingForm {...props} />;
    case 'quiz':
      return <QuizForm {...props} />;
    case 'brainstorm':
      return <BrainstormForm {...props} />;
    case 'pinboard':
      return <PinboardForm {...props} />;
    case 'feedback':
      return <FeedbackForm {...props} boards={boards} />;
    case 'qa':
      return <QaForm {...props} />;
    case 'sentence':
      return <SentenceForm {...props} />;
    case 'image':
      return <ImageForm {...props} />;
    case 'board':
      return <BoardForm {...props} boards={boards} />;
    case 'teams':
      return <TeamsForm {...props} />;
    case 'pause':
      return <PauseForm {...props} />;
    case 'download':
      return <DownloadForm {...props} presentationId={presentationId} />;
    case 'tasks':
      return <TasksForm {...props} presentationId={presentationId} />;
    case 'join':
      return <JoinForm {...props} />;
    case 'podium':
      return <PodiumForm {...props} />;
  }
}
