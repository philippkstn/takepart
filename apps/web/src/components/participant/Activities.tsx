import {
  assetUrl,
  headlineSize,
  isCheckable,
  looksLikeSentence,
  sameName,
  slideTask,
  type ParticipantView,
  type PostView,
  type PublicSlide,
  type ResponsePayloads,
  usesGroups,
} from '@slides/shared';
import { SlideTextLayer } from '../SlideTextLayer.tsx';
import { Check, ChevronUp, Clock, Download, Hourglass, Lock, RotateCcw, Send, Star, Trophy } from 'lucide-react';
import { useContext, useId, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { AdoptToken } from '../../lib/join.ts';
import { useCountdown, type InkState } from '../../lib/live.ts';
import { useDecodedSlide } from '../../lib/slideImage.ts';
import { attendees } from '../../lib/plural.ts';
import { BuildLayer } from '../BuildLayer.tsx';
import { InkOverlay } from '../Ink.tsx';
import { usePageVisible } from '../Stage.tsx';
import { BoardActivity } from './BoardActivity.tsx';
import { OmittedNote } from './OmittedNote.tsx';
import { SubmitRow } from './SubmitRow.tsx';
import { DownloadList } from './Downloads.tsx';
import { TaskSteps } from '../TaskSteps.tsx';
import { TaskCheckStatus, TaskHelpButton, useTaskChecks } from './TaskChecks.tsx';
import { TaskGroupCard } from '../TaskGroupParts.tsx';
import { useToast } from '../ui.tsx';

type Slide<T extends PublicSlide['type']> = Extract<PublicSlide, { type: T }>;
interface Props<T extends PublicSlide['type']> {
  view: ParticipantView;
  slide: Slide<T>;
  token: string;
}

const LETTERS = 'ABCDEFGHIJ';

/** Ruft die API als Teilnehmer*in auf und zeigt Fehler als Toast. */
function useSend(token: string) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const send = async (path: string, body: unknown): Promise<boolean> => {
    setBusy(true);
    try {
      await api(path, { body, participant: token });
      return true;
    } catch (err) {
      toast(errorMessage(err), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { send, busy };
}

function Done({ children, onChange }: { children: ReactNode; onChange?: () => void }) {
  return (
    <div className="done-box">
      <span className="check">
        <Check />
      </span>
      <div className="grow">{children}</div>
      {onChange && (
        <button className="btn btn-small" onClick={onChange}>
          Ändern
        </button>
      )}
    </div>
  );
}

function Info({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="info-box">
      {icon}
      <div>{children}</div>
    </div>
  );
}

/**
 * Kopf einer Mitmach-Folie auf dem Handy.
 * - `hint`: wie man antwortet („Eine Antwort wählen“, „Skala 1–5“) – steht immer über dem Titel.
 * - `fallback`: Art der Folie („Pinnwand“, „Feedback“) – nur ohne Titel, sonst wiederholte die
 *   Kennzeile meist nur die Überschrift („Gruppen bilden“ über „Gruppen bilden“).
 * - `aside`: kleiner Knopf oben rechts (z. B. Hilfe bei Aufgaben) – der Titel behält die volle Breite.
 */
function Question({
  hint,
  fallback,
  text,
  task = '',
  aside,
}: {
  hint?: string;
  fallback?: string;
  text: string;
  task?: string;
  aside?: ReactNode;
}) {
  const kicker = hint ?? (text ? null : fallback);
  const kickerEl = kicker ? <span className="p-kicker">{kicker}</span> : null;
  return (
    <div className="stack-s anim-rise">
      {aside ? (
        <div className="p-question-head">
          {kickerEl ?? <span />}
          {aside}
        </div>
      ) : (
        kickerEl
      )}
      {text && <h1 className={`p-question ${headlineSize(text)}`}>{text}</h1>}
      {task && <p className="p-task">{task}</p>}
    </div>
  );
}

/** Text je Folienart, wenn die Moderation die Antworten geschlossen hat (Kartenwand: `BoardActivity`) */
const LOCKED_TEXT = {
  choice: 'Die Abstimmung ist geschlossen.',
  ranking: 'Die Abstimmung ist geschlossen.',
  scale: 'Die Bewertung ist geschlossen.',
  wordcloud: 'Die Wortwolke ist geschlossen.',
  feedback: 'Das Feedback ist geschlossen.',
  sentence: 'Gerade werden keine Wörter angenommen.',
  open: 'Antworten sind gerade geschlossen.',
  brainstorm: 'Das Brainstorming ist geschlossen.',
  pinboard: 'Die Pinnwand ist geschlossen.',
  qa: 'Fragen sind gerade geschlossen.',
} satisfies Partial<Record<PublicSlide['type'], string>>;

function LockedNote({ type }: { type: keyof typeof LOCKED_TEXT }) {
  return <Info icon={<Lock size={20} />}>{LOCKED_TEXT[type]}</Info>;
}

/** Fragt einmalig den Namen ab (für Q&A und Quiz) – meist schon beim Beitritt erledigt (Welcome). */
export function NameGate({ view, token, reason, children }: { view: ParticipantView; token: string; reason: string; children: ReactNode }) {
  if (view.name) return <>{children}</>;
  return (
    <div className="card card-pad anim-rise">
      <NameForm token={token} reason={reason} />
    </div>
  );
}

/** Den Namen gibt es schon, und der Eintrag lässt sich von hier übernehmen */
interface NameTaken {
  name: string;
}

/**
 * Namensfeld mit Erklärung; gespeichert wird über `/api/p/name`, die neue Ansicht kommt per WebSocket.
 * Gibt es den Namen schon und lässt sich der Eintrag übernehmen (z. B. nach versehentlichem Abmelden),
 * fragt das Formular, ob die Person schon dabei war – „Ja, das bin ich“ übernimmt den alten Eintrag
 * samt Stimmen und Gruppe. Sonst vergibt der Server den nächsten freien Namen („Anna 2“), und das
 * Formular sagt kurz Bescheid.
 */
export function NameForm({ token, title = 'Wie heißt du?', reason }: { token: string; title?: string; reason?: ReactNode }) {
  const [name, setName] = useState('');
  const [taken, setTaken] = useState<NameTaken | null>(null);
  const [busy, setBusy] = useState<'save' | 'new' | 'existing' | null>(null);
  const toast = useToast();
  const adopt = useContext(AdoptToken);
  const save = async (as?: 'new' | 'existing') => {
    setBusy(as ?? 'save');
    try {
      const res = await api<{ name: string; token?: string }>('/api/p/name', {
        body: { name, ...(as && { as }) },
        participant: token,
      });
      if (res.token) adopt(res.token);
      else if (!sameName(res.name, name)) toast(`„${name.trim()}“ ist schon dabei – du bist jetzt „${res.name}“.`);
    } catch (err) {
      const conflict = err instanceof ApiError ? (err.data as { nameTaken?: NameTaken | null } | null)?.nameTaken : null;
      if (conflict) setTaken(conflict);
      else toast(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save();
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="stack-s">
        <h2>{title}</h2>
        {reason && <p className="muted">{reason}</p>}
      </div>
      <input
        className="input input-large"
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setTaken(null);
        }}
        maxLength={40}
        autoFocus
        autoComplete="given-name"
        enterKeyHint="go"
        placeholder="Dein Name"
        aria-label="Dein Name"
      />
      {taken ? (
        <div className="name-taken stack-s anim-rise" role="alert">
          <p>
            <strong>„{taken.name}“ ist schon dabei. Bist du das?</strong> Dann machst du mit deinen bisherigen Antworten und deiner Gruppe
            weiter.
          </p>
          <div className="name-taken-actions">
            <button type="button" className="btn btn-large" aria-busy={busy === 'new'} disabled={!!busy} onClick={() => void save('new')}>
              Nein, ich bin neu
            </button>
            <button
              type="button"
              className="btn btn-primary btn-large"
              aria-busy={busy === 'existing'}
              disabled={!!busy}
              onClick={() => void save('existing')}
            >
              Ja, das bin ich
            </button>
          </div>
        </div>
      ) : (
        <button className="btn btn-primary btn-large" aria-busy={busy === 'save'} disabled={!!busy || name.trim().length < 2}>
          Weiter
        </button>
      )}
    </form>
  );
}

/* ───────────── Aktivitäten ───────────── */

/** Importierte Folie zum Mitlesen; antippen öffnet sie groß zum Zoomen. */
function ImageSlide({ slide, step, ink }: { slide: Slide<'image'>; step: number; ink?: InkState }) {
  const visible = usePageVisible();
  // Bleibt über mehrere Bildfolien hinweg stehen (siehe ParticipantPage); das neue Bild
  // erscheint erst dekodiert, bis dahin bleibt die vorige Folie sichtbar.
  const shown = useDecodedSlide(slide.config.asset ? slide : null);
  // Ohne Bildkennung hat die Vortragende das Mitlesen ausgeschaltet.
  if (!slide.config.asset)
    return <Info icon={<Hourglass size={20} />}>Schau auf die Präsentation – sobald du mitmachen kannst, erscheint es hier.</Info>;
  const ratio = { '--slide-ratio': slide.config.width / slide.config.height } as CSSProperties;
  if (!shown) return <div className="p-slide is-loading anim-rise" style={ratio} aria-busy />;
  const src = assetUrl(shown.config.asset);
  // Die vorige Folie steht im Endzustand ihrer Animationen, bis die neue da ist.
  const shownStep = shown.id === slide.id ? step : (shown.config.builds?.steps ?? 0);
  // Aufbau-Animationen laufen wie auf dem Beamer mit; wer später dazukommt, sieht den aktuellen Stand
  return (
    <div className="p-slide anim-rise" style={{ '--slide-ratio': shown.config.width / shown.config.height } as CSSProperties}>
      <img src={src} alt={shown.config.title || 'Aktuelle Folie'} width={shown.config.width} height={shown.config.height} />
      <BuildLayer builds={shown.config.builds} step={shownStep} image={src} animate={visible && shown.id === slide.id} slideId={shown.id} />
      {/* Folientext markier- und kopierbar – erst, wenn alles aufgedeckt ist (sonst ließe sich noch Verdecktes kopieren) */}
      {shownStep >= (shown.config.builds?.steps ?? 0) && (
        <SlideTextLayer asset={shown.config.asset} width={shown.config.width} height={shown.config.height} />
      )}
      {/* Laserpointer und Zeichnungen der Moderation – erst, wenn die neue Folie wirklich steht */}
      {ink && shown.id === slide.id && <InkOverlay ink={ink} slide={shown.config} />}
    </div>
  );
}

function Content({ slide }: { slide: Slide<'content'> }) {
  return (
    <div className="stack anim-rise">
      {slide.config.title && <h1 className="p-question">{slide.config.title}</h1>}
      {slide.config.body && (
        <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>
          {slide.config.body}
        </p>
      )}
      <Info icon={<Hourglass size={20} />}>Sobald du mitmachen kannst, erscheint es hier.</Info>
    </div>
  );
}

function Choice({ view, slide, token }: Props<'choice'>) {
  const own = view.response as ResponsePayloads['choice'] | null;
  const [selected, setSelected] = useState<number[]>(own?.choices ?? []);
  const [editing, setEditing] = useState(!own);
  const { send, busy } = useSend(token);
  const { options, multiple } = slide.config;

  const toggle = (i: number) => setSelected((s) => (multiple ? (s.includes(i) ? s.filter((x) => x !== i) : [...s, i]) : [i]));
  const submit = async () => {
    if (await send('/api/p/respond', { slideId: slide.id, payload: { choices: selected } })) setEditing(false);
  };

  // Ändern verwerfen: zurück zur abgeschickten Antwort
  const cancel = () => {
    setSelected(own?.choices ?? []);
    setEditing(false);
  };
  return (
    <div className="stack">
      <Question
        hint={multiple ? 'Mehrere Antworten möglich' : 'Eine Antwort wählen'}
        text={slide.config.question}
        task={slideTask(slide)}
      />
      {own && (!editing || view.locked) ? (
        <Done onChange={view.locked ? undefined : () => setEditing(true)}>
          <strong>Danke!</strong>
          <div className="small muted">{own.choices.map((i) => options[i]).join(', ')}</div>
        </Done>
      ) : view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <>
          <div className="options" role={multiple ? 'group' : 'radiogroup'}>
            {options.map((option, i) => (
              <button
                key={i}
                className="option"
                role={multiple ? 'checkbox' : 'radio'}
                aria-checked={selected.includes(i)}
                onClick={() => toggle(i)}
              >
                <span className="option-key">{multiple && selected.includes(i) ? <Check size={16} /> : LETTERS[i]}</span>
                {option}
              </button>
            ))}
          </div>
          <SubmitRow onCancel={own ? cancel : undefined}>
            <button className="btn btn-primary btn-large" onClick={submit} aria-busy={busy} disabled={busy || selected.length === 0}>
              Abschicken <Send />
            </button>
          </SubmitRow>
        </>
      )}
    </div>
  );
}

/** Gruppen bilden: Name (und ggf. Kennzeichnung) angeben, dann erscheint die eigene Gruppe. */
function Teams({ view, slide, token }: Props<'teams'>) {
  const own = view.response as ResponsePayloads['teams'] | null;
  const { send, busy } = useSend(token);
  const { tags, tagLabel, title } = slide.config;
  const team = view.team?.slideId === slide.id ? view.team : null;
  return (
    <NameGate view={view} token={token} reason="Damit du in eine Gruppe kommst.">
      <div className="stack">
        <Question fallback="Gruppen bilden" text={title} task={slideTask(slide)} />
        {team ? (
          <TeamCard team={team} />
        ) : (
          <>
            {tags.length > 0 && !view.locked && (
              <div className="stack-s">
                <span className="label">{tagLabel}</span>
                <div className="options" role="radiogroup" aria-label={tagLabel}>
                  {tags.map((tag, i) => (
                    <button
                      key={i}
                      className="option"
                      role="radio"
                      aria-checked={own?.tag === i}
                      disabled={busy}
                      onClick={() => send('/api/p/respond', { slideId: slide.id, payload: { tag: own?.tag === i ? null : i } })}
                    >
                      <span className="option-key">{own?.tag === i ? <Check size={16} /> : LETTERS[i]}</span>
                      {tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <Info icon={<Hourglass size={20} />}>
              {tags.length > 0 && own?.tag == null
                ? 'Wähle aus, was auf dich zutrifft – gleich wirst du einer Gruppe zugeteilt.'
                : 'Gleich wirst du einer Gruppe zugeteilt.'}
            </Info>
          </>
        )}
      </div>
    </NameGate>
  );
}

/**
 * Aufgabe auf dem Handy: zuerst die eigene Gruppe (mit ihrer Aufgabe), dann Titel und
 * Beschreibung (Hilfe-Knopf oben rechts), die Unteraufgaben zum Abhaken (laufende hervorgehoben) und die Dateien.
 */
function Tasks({ view, slide, token }: Props<'tasks'>) {
  const [offset] = useState(() => view.serverTime - Date.now());
  const { title, body, steps, files, links } = slide.config;
  const groupTasks = usesGroups(slide.config) ? slide.config.groupTasks : [];
  const team = usesGroups(slide.config) ? view.team : null;
  const released = view.downloads.find((d) => d.slideId === slide.id);
  const hasFiles = files.length + links.length > 0;
  const { done, toggle } = useTaskChecks(view, slide.id, token);
  const allDone = done.filter((i) => i < steps.length).length >= steps.length;
  // „Nur anzeigen“: keine Kästchen, kein Status (Feld fehlt bei älteren Folien → an)
  const checkable = isCheckable(slide.config);
  return (
    <div className="stack">
      {team && <TaskGroupCard view={view} slideId={slide.id} config={{ ...slide.config, groupTasks }} team={team} offset={offset} />}
      <Question fallback="Aufgabe" text={title} task={body} aside={<TaskHelpButton view={view} slideId={slide.id} token={token} />} />
      {!team && <TaskGroupCard view={view} slideId={slide.id} config={{ ...slide.config, groupTasks }} team={null} offset={offset} />}
      <div className="stack-s">
        <TaskSteps
          slideId={slide.id}
          steps={steps}
          countdown={view.countdown}
          offset={offset}
          checked={checkable ? done : undefined}
          onToggle={checkable ? toggle : undefined}
          disabled={view.locked}
        />
        {checkable && <TaskCheckStatus allDone={allDone} byGroup={view.task?.byGroup ?? false} />}
      </div>
      {released ? (
        <div className="stack-s">
          <span className="p-kicker">Dateien</span>
          <DownloadList item={released} token={token} />
        </div>
      ) : (
        hasFiles && <Info icon={<Download size={20} />}>Die Dateien kommen gleich – hier und oben unter „Dateien“.</Info>
      )}
    </div>
  );
}

export function TeamCard({ team }: { team: NonNullable<ParticipantView['team']> }) {
  return (
    <div className="card card-pad stack-s team-card anim-rise">
      <strong className="team-card-name">Du bist in {team.name}</strong>
      <span className="muted">{team.members.length > 0 ? `mit ${team.members.join(', ')}` : 'Die anderen kommen gleich dazu.'}</span>
    </div>
  );
}

function Scale({ view, slide, token }: Props<'scale'>) {
  const own = view.response as ResponsePayloads['scale'] | null;
  const [value, setValue] = useState<number | null>(own?.value ?? null);
  const [editing, setEditing] = useState(!own);
  const { send, busy } = useSend(token);
  const { max, minLabel, maxLabel } = slide.config;
  const submit = async () => {
    if (await send('/api/p/respond', { slideId: slide.id, payload: { value } })) setEditing(false);
  };
  // Ändern verwerfen: zurück zur abgeschickten Antwort
  const cancel = () => {
    setValue(own?.value ?? null);
    setEditing(false);
  };
  return (
    <div className="stack">
      <Question hint={`Skala 1–${max}`} text={slide.config.question} task={slideTask(slide)} />
      {own && (!editing || view.locked) ? (
        <Done onChange={view.locked ? undefined : () => setEditing(true)}>
          <strong>Danke!</strong> <span className="muted">Deine Bewertung: {own.value}</span>
        </Done>
      ) : view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <>
          <div className="scale-buttons" style={{ gridTemplateColumns: `repeat(${max <= 5 ? max : Math.ceil(max / 2)}, 1fr)` }}>
            {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
              <button key={n} aria-pressed={value === n} onClick={() => setValue(n)}>
                {n}
              </button>
            ))}
          </div>
          <div className="row-between small faint">
            <span>1 = {minLabel}</span>
            <span>
              {max} = {maxLabel}
            </span>
          </div>
          <SubmitRow onCancel={own ? cancel : undefined}>
            <button className="btn btn-primary btn-large" onClick={submit} aria-busy={busy} disabled={busy || value === null}>
              Abschicken <Send />
            </button>
          </SubmitRow>
        </>
      )}
    </div>
  );
}

function Wordcloud({ view, slide, token }: Props<'wordcloud'>) {
  const own = view.response as ResponsePayloads['wordcloud'] | null;
  const n = slide.config.maxWords;
  const ownWords = () => Array.from({ length: n }, (_, i) => own?.words[i] ?? '');
  const [words, setWords] = useState<string[]>(ownWords);
  const [editing, setEditing] = useState(!own);
  const { send, busy } = useSend(token);
  const hintId = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await send('/api/p/respond', { slideId: slide.id, payload: { words: words.filter((w) => w.trim()) } })) setEditing(false);
  };
  // Ändern verwerfen: zurück zur abgeschickten Antwort
  const cancel = () => {
    setWords(ownWords());
    setEditing(false);
  };
  return (
    <div className="stack">
      <Question hint={n === 1 ? 'Ein Begriff' : `Bis zu ${n} Begriffe`} text={slide.config.question} task={slideTask(slide)} />
      {own && (!editing || view.locked) ? (
        <Done onChange={view.locked ? undefined : () => setEditing(true)}>
          <strong>Danke!</strong> <span className="muted">{own.words.join(', ')}</span>
        </Done>
      ) : view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <form className="compose" onSubmit={submit}>
          {words.map((w, i) => (
            <div key={i}>
              <input
                autoComplete="off"
                className="input input-large"
                value={w}
                maxLength={40}
                placeholder={n === 1 ? 'Dein Begriff' : `Begriff ${i + 1}`}
                onChange={(e) => setWords((ws) => ws.map((x, j) => (j === i ? e.target.value : x)))}
                autoFocus={i === 0}
                aria-label={n === 1 ? 'Dein Begriff' : `Begriff ${i + 1}`}
                aria-describedby={`${hintId}-${i}`}
              />
              {/* Live-Bereich bleibt stehen, nur der Text kommt und geht – sonst liest ihn nicht jeder Screenreader vor */}
              <div id={`${hintId}-${i}`} aria-live="polite">
                {looksLikeSentence(w) && <p className="term-hint">Ein Begriff, kein Satz – höchstens drei Wörter.</p>}
              </div>
            </div>
          ))}
          <SubmitRow onCancel={own ? cancel : undefined}>
            <button
              className="btn btn-primary btn-large"
              aria-busy={busy}
              disabled={busy || words.every((w) => !w.trim()) || words.some(looksLikeSentence)}
            >
              Abschicken <Send />
            </button>
          </SubmitRow>
        </form>
      )}
    </div>
  );
}

function Ranking({ view, slide, token }: Props<'ranking'>) {
  const own = view.response as ResponsePayloads['ranking'] | null;
  const [order, setOrder] = useState<number[]>(own?.order ?? []);
  const [editing, setEditing] = useState(!own);
  const { send, busy } = useSend(token);
  const { options } = slide.config;
  const toggle = (i: number) => setOrder((o) => (o.includes(i) ? o.filter((x) => x !== i) : [...o, i]));
  const submit = async () => {
    if (await send('/api/p/respond', { slideId: slide.id, payload: { order } })) setEditing(false);
  };
  // Ändern verwerfen: zurück zur abgeschickten Antwort
  const cancel = () => {
    setOrder(own?.order ?? []);
    setEditing(false);
  };
  return (
    <div className="stack">
      <Question hint="In Reihenfolge antippen – Wichtigstes zuerst" text={slide.config.question} task={slideTask(slide)} />
      {own && (!editing || view.locked) ? (
        <Done onChange={view.locked ? undefined : () => setEditing(true)}>
          <strong>Danke!</strong>
          <ol className="small muted" style={{ margin: '4px 0 0', paddingLeft: '1.2em' }}>
            {own.order.map((i) => (
              <li key={i}>{options[i]}</li>
            ))}
          </ol>
        </Done>
      ) : view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <>
          <div className="options">
            {options.map((option, i) => {
              const place = order.indexOf(i);
              return (
                <button key={i} className="option" aria-pressed={place >= 0} onClick={() => toggle(i)}>
                  <span className="option-key tabular">{place >= 0 ? place + 1 : ''}</span>
                  {option}
                </button>
              );
            })}
          </div>
          <div className="row">
            {own && (
              <button className="btn btn-ghost btn-large" onClick={cancel}>
                Abbrechen
              </button>
            )}
            <button className="btn btn-large" onClick={() => setOrder([])} disabled={order.length === 0} aria-label="Zurücksetzen">
              <RotateCcw />
            </button>
            <button
              className="btn btn-primary btn-large grow"
              onClick={submit}
              aria-busy={busy}
              disabled={busy || order.length !== options.length}
            >
              Abschicken <Send />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function Quiz({ view, slide, token }: Props<'quiz'>) {
  const quiz = view.quiz!;
  const own = view.response as { choice: number } | null;
  const { send, busy } = useSend(token);
  const [offset] = useState(() => view.serverTime - Date.now());
  const remaining = useCountdown(quiz.phase === 'open' ? quiz.closesAt : null, offset);
  const { options, timeLimit } = slide.config;
  const correct = slide.config.correct;

  const answer = (i: number) => send('/api/p/respond', { slideId: slide.id, payload: { choice: i } });

  return (
    <NameGate view={view} token={token} reason="Dein Name erscheint in der Rangliste.">
      <div className="stack">
        <Question hint="Eine Antwort – der erste Tipp zählt" text={slide.config.question} task={slideTask(slide)} />
        {quiz.phase === 'ready' && <Info icon={<Hourglass size={20} />}>Gleich geht’s los.</Info>}
        {quiz.phase === 'open' && remaining !== null && (
          <div className="countdown" aria-live="off">
            <div className="countdown-bar">
              <div style={{ width: `${(remaining / (timeLimit * 1000)) * 100}%` }} />
            </div>
            <span className="countdown-num tabular">{Math.ceil(remaining / 1000)}</span>
          </div>
        )}
        {(quiz.phase !== 'ready' || own) && (
          <div className="options">
            {options.map((option, i) => {
              const isCorrect = quiz.revealed && correct?.includes(i);
              return (
                <button
                  key={i}
                  className={`option ${isCorrect ? 'correct' : ''}`}
                  aria-pressed={own?.choice === i}
                  disabled={busy || !!own || quiz.phase !== 'open'}
                  onClick={() => answer(i)}
                >
                  <span className="option-key">{isCorrect ? <Check size={16} /> : LETTERS[i]}</span>
                  {option}
                </button>
              );
            })}
          </div>
        )}
        {own && !quiz.revealed && <Done>Gespeichert – gleich kommt die Auflösung.</Done>}
        {!own && quiz.phase === 'closed' && <Info icon={<Clock size={20} />}>Die Zeit ist abgelaufen.</Info>}
        {quiz.revealed && own && (
          <div className="big-result anim-pop">
            <span className="num tabular">+{view.quizPoints ?? 0}</span>
            <span className="muted">{(view.quizPoints ?? 0) > 0 ? 'Richtig!' : 'Leider falsch'}</span>
          </div>
        )}
      </div>
    </NameGate>
  );
}

function Feedback({ view, slide, token }: Props<'feedback'>) {
  const own = view.response as ResponsePayloads['feedback'] | null;
  const [rating, setRating] = useState(own?.rating ?? 0);
  const [comment, setComment] = useState(own?.comment ?? '');
  const [editing, setEditing] = useState(!own);
  const { send, busy } = useSend(token);
  const submit = async () => {
    if (await send('/api/p/respond', { slideId: slide.id, payload: { rating, comment } })) setEditing(false);
  };
  // Ändern verwerfen: zurück zur abgeschickten Antwort
  const cancel = () => {
    setRating(own?.rating ?? 0);
    setComment(own?.comment ?? '');
    setEditing(false);
  };
  return (
    <div className="stack">
      <Question fallback="Feedback" text={slide.config.question} task={slideTask(slide)} />
      {view.recall && view.recall.length > 0 && (
        <section className="recall-box stack-s" aria-label="Deine Erwartung vom Anfang">
          <span className="label">Deine Erwartung vom Anfang</span>
          <ul>
            {view.recall.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        </section>
      )}
      {own && (!editing || view.locked) ? (
        <Done onChange={view.locked ? undefined : () => setEditing(true)}>
          <strong>Danke für dein Feedback!</strong>
        </Done>
      ) : view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <>
          <div className="star-input" role="radiogroup" aria-label="Bewertung">
            {[1, 2, 3, 4, 5].map((i) => (
              <button
                key={i}
                role="radio"
                aria-checked={rating === i}
                aria-label={i === 1 ? '1 Stern' : `${i} Sterne`}
                className={rating >= i ? 'on' : ''}
                onClick={() => setRating(i)}
              >
                <Star />
              </button>
            ))}
          </div>
          {slide.config.withComment &&
            (slide.config.commentLabel ? (
              <label className="field">
                <span>{slide.config.commentLabel}</span>
                <textarea
                  autoComplete="off"
                  className="textarea"
                  placeholder="(optional)"
                  value={comment}
                  maxLength={500}
                  onChange={(e) => setComment(e.target.value)}
                />
              </label>
            ) : (
              <textarea
                autoComplete="off"
                className="textarea"
                placeholder="Was möchtest du noch loswerden? (optional)"
                aria-label="Was möchtest du noch loswerden?"
                value={comment}
                maxLength={500}
                onChange={(e) => setComment(e.target.value)}
              />
            ))}
          <SubmitRow onCancel={own ? cancel : undefined}>
            <button className="btn btn-primary btn-large" onClick={submit} aria-busy={busy} disabled={busy || rating === 0}>
              Abschicken <Send />
            </button>
          </SubmitRow>
        </>
      )}
    </div>
  );
}

function Sentence({ view, slide, token }: Props<'sentence'>) {
  const s = view.sentence!;
  const own = view.response as ResponsePayloads['sentence'] | null;
  const [word, setWord] = useState('');
  const { send, busy } = useSend(token);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await send('/api/p/respond', { slideId: slide.id, payload: { word } })) setWord('');
  };
  return (
    <div className="stack">
      <span className="p-kicker">{s.done ? 'Fertiger Satz' : `Runde ${s.round} · Welches Wort kommt als Nächstes?`}</span>
      <p className="sentence-text anim-rise">
        {s.text}
        {!s.done && <span className="gap">&nbsp;</span>}
      </p>
      {s.done ? (
        <Info icon={<Check size={20} />}>Fertig. Danke!</Info>
      ) : own ? (
        <Done>
          Dein Wort: <strong>{own.word}</strong>
          <div className="small muted">{s.revealed ? 'Wird ausgewertet …' : 'Gleich wird ausgewertet.'}</div>
        </Done>
      ) : s.revealed ? (
        <Info icon={<Hourglass size={20} />}>Die Runde wird gerade ausgewertet – gleich kommt das nächste Wort.</Info>
      ) : view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <form className="compose" onSubmit={submit}>
          <input
            autoComplete="off"
            className="input input-large"
            value={word}
            onChange={(e) => setWord(e.target.value.replace(/\s/g, ''))}
            placeholder="Ein Wort"
            aria-label="Ein Wort"
            maxLength={40}
            autoFocus
            autoCapitalize="off"
            enterKeyHint="send"
          />
          <button className="btn btn-primary btn-large" aria-busy={busy} disabled={busy || !word.trim()}>
            Wort abschicken <Send />
          </button>
        </form>
      )}
    </div>
  );
}

/* ───────────── Beiträge ───────────── */

export function PostItem({ post, token, votable }: { post: PostView; token: string; votable: boolean }) {
  const { send, busy } = useSend(token);
  return (
    <li className={`post ${post.status === 'answered' ? 'is-answered' : ''} ${post.status === 'pending' ? 'is-pending' : ''}`}>
      <div className="post-body">
        <span className="post-text">{post.text}</span>
        <span className="post-meta">
          {post.authorName && <span>{post.authorName}</span>}
          {post.mine && <span className="pill">Von dir</span>}
          {post.status === 'pending' && <span className="pill pill-warn">Wartet auf Freigabe</span>}
          {post.status === 'answered' && <span className="pill pill-good">Beantwortet</span>}
        </span>
      </div>
      {votable && post.status === 'visible' && (
        <button
          className="vote-btn"
          aria-pressed={!!post.voted}
          aria-label={post.voted ? 'Stimme zurücknehmen' : 'Hochvoten'}
          disabled={busy}
          onClick={() => send(`/api/p/posts/${post.id}/vote`, {})}
        >
          <ChevronUp />
          <span className="tabular">{post.votes}</span>
        </button>
      )}
      {votable && post.status !== 'visible' && post.votes > 0 && <span className="pill tabular">{post.votes}</span>}
    </li>
  );
}

export function Compose({
  slideId,
  done = 'Abgeschickt',
  token,
  placeholder,
  label = placeholder.replace(/ …$/, ''),
  maxLength,
  columns,
  cta,
}: {
  slideId: number;
  /** Hinweis nach dem Abschicken */
  done?: string;
  token: string;
  placeholder: string;
  /** Zugänglicher Name des Felds (sonst der Platzhalter) */
  label?: string;
  maxLength: number;
  columns?: string[];
  cta: string;
}) {
  const [text, setText] = useState('');
  // Mehrere Bereiche: bewusst wählen lassen – nichts vorauswählen, nach jedem Beitrag neu
  const choose = !!columns && columns.length > 1;
  const [column, setColumn] = useState<number | null>(choose ? null : 0);
  const missingColumn = choose && column === null;
  const { send, busy } = useSend(token);
  const toast = useToast();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (missingColumn) return;
    if (await send('/api/p/posts', { slideId, text, column: columns ? (column ?? 0) : undefined })) {
      setText('');
      if (choose) setColumn(null);
      toast(done);
    }
  };
  return (
    <form className="compose" onSubmit={submit}>
      {choose && <span className="label">Bereich wählen</span>}
      {choose && (
        <div className="segmented" role="group" aria-label="Bereich" style={{ flexWrap: 'wrap', justifySelf: 'start' }}>
          {columns.map((c, i) => (
            <button type="button" key={i} aria-pressed={column === i} onClick={() => setColumn(i)}>
              {c}
            </button>
          ))}
        </div>
      )}
      <textarea
        autoComplete="off"
        className="textarea"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        maxLength={maxLength}
        rows={3}
      />
      <div className="row-between">
        <span className="char-count tabular">
          {missingColumn && text.trim() ? 'Bitte zuerst einen Bereich wählen' : `${text.length}/${maxLength}`}
        </span>
        <button className="btn btn-primary" aria-busy={busy} disabled={busy || !text.trim() || missingColumn}>
          {cta} <Send />
        </button>
      </div>
    </form>
  );
}

function Open({ view, slide, token }: Props<'open'>) {
  return (
    <div className="stack">
      <Question fallback="Offene Frage" text={slide.config.question} task={slideTask(slide)} />
      {view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <Compose
          slideId={slide.id}
          token={token}
          placeholder="Schreib hier …"
          label="Deine Antwort"
          maxLength={slide.config.maxLength}
          cta="Abschicken"
        />
      )}
      {view.posts.length > 0 && (
        <div className="stack-s">
          <span className="label">Deine Antworten</span>
          <ul className="post-list">
            {view.posts.map((p) => (
              <PostItem key={p.id} post={p} token={token} votable={false} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Brainstorm({ view, slide, token }: Props<'brainstorm'>) {
  return (
    <div className="stack">
      <Question hint="So viele Ideen, wie du magst" text={slide.config.question} task={slideTask(slide)} />
      {view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <Compose slideId={slide.id} token={token} placeholder="Deine Idee …" maxLength={280} cta="Idee teilen" />
      )}
      {view.posts.length > 0 && (
        <ul className="post-list">
          {view.posts.map((p) => (
            <PostItem key={p.id} post={p} token={token} votable={slide.config.allowVotes && !view.locked} />
          ))}
        </ul>
      )}
      <OmittedNote view={view} />
    </div>
  );
}

function Pinboard({ view, slide, token }: Props<'pinboard'>) {
  const { columns } = slide.config;
  return (
    <div className="stack pinboard">
      <Question fallback="Pinnwand" text={slide.config.title} task={slideTask(slide)} />
      {view.locked ? (
        <LockedNote type={slide.type} />
      ) : (
        <Compose slideId={slide.id} token={token} placeholder="Deine Notiz …" maxLength={280} columns={columns} cta="Anpinnen" />
      )}
      <div className="pin-columns">
        {columns.map((c, i) => {
          const posts = view.posts.filter((p) => (p.column ?? 0) === i);
          if (posts.length === 0) return null;
          return (
            <section key={i} className="pin-column">
              <h3>{c}</h3>
              <ul className="post-list">
                {posts.map((p) => (
                  <PostItem key={p.id} post={p} token={token} votable={false} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <OmittedNote view={view} />
    </div>
  );
}

export const questionDone = (moderated: boolean) => (moderated ? 'Danke! Deine Frage erscheint nach der Freigabe.' : 'Abgeschickt');

function Qa({ view, slide, token }: Props<'qa'>) {
  return (
    <NameGate view={view} token={token} reason="Dein Name steht bei deiner Frage.">
      <div className="stack">
        <Question fallback="Fragen an die Vortragenden" text={slide.config.title} task={slideTask(slide)} />
        {view.locked ? (
          <LockedNote type={slide.type} />
        ) : (
          <Compose
            slideId={slide.id}
            done={questionDone(slide.config.moderated)}
            token={token}
            placeholder="Deine Frage …"
            maxLength={300}
            cta="Frage stellen"
          />
        )}
        {view.posts.length === 0 ? (
          <p className="small muted">Noch keine Fragen.{!view.locked && ' Trau dich!'}</p>
        ) : (
          <ul className="post-list">
            {view.posts.map((p) => (
              <PostItem key={p.id} post={p} token={token} votable={!view.locked} />
            ))}
          </ul>
        )}
        <OmittedNote view={view} what="Fragen" />
      </div>
    </NameGate>
  );
}

function Leaderboard({ view }: { view: ParticipantView }) {
  return (
    <div className="big-result anim-pop">
      <Trophy size={40} />
      {view.rank ? (
        <>
          <span className="num tabular">Platz {view.rank.rank}</span>
          <span className="muted">
            {view.rank.points.toLocaleString('de-DE')} {view.rank.points === 1 ? 'Punkt' : 'Punkte'} · {attendees(view.rank.of)}
          </span>
        </>
      ) : (
        <span className="muted">Die Rangliste wird gezeigt.</span>
      )}
    </div>
  );
}

/** Ein Satz zum eigenen Platz im Quiz-Finale – motivierend, nie herablassend */
function podiumMessage(rank: number, of: number): string {
  if (rank === 1) return 'Gewonnen – Platz 1!';
  if (rank <= 3) return 'Aufs Treppchen geschafft!';
  if (of >= 8 && rank <= Math.ceil(of / 4)) return 'Stark – im vorderen Viertel.';
  if (rank <= Math.ceil(of / 2)) return 'Vordere Hälfte – gut gemacht.';
  return 'Danke fürs Mitspielen!';
}

function Podium({ view }: { view: ParticipantView }) {
  const mine = view.podium;
  if (!mine) return <Info icon={<Trophy size={20} />}>Die Siegerehrung läuft vorne.</Info>;
  if ('pending' in mine)
    return (
      <div className="big-result anim-pop">
        <Trophy size={40} />
        <span className="num">Gleich wird’s spannend</span>
        <span className="muted">Schau nach vorn – die ersten Plätze werden aufgedeckt.</span>
      </div>
    );
  return (
    <div className="big-result anim-pop">
      <Trophy size={40} />
      <span className="num tabular">Platz {mine.rank}</span>
      <strong>{podiumMessage(mine.rank, mine.of)}</strong>
      <span className="muted">
        {mine.points.toLocaleString('de-DE')} {mine.points === 1 ? 'Punkt' : 'Punkte'} · {mine.of} {mine.of === 1 ? 'hat' : 'haben'}{' '}
        mitgespielt
      </span>
    </div>
  );
}

export function ParticipantActivity({ view, token, ink }: { view: ParticipantView; token: string; ink?: InkState }) {
  const slide = view.slide;
  if (view.leaderboard) return <Leaderboard view={view} />;
  if (!slide) return <Info icon={<Hourglass size={20} />}>Gleich geht’s los – alles erscheint hier von selbst.</Info>;
  switch (slide.type) {
    case 'content':
      return <Content slide={slide} />;
    case 'join':
      return (
        <div className="big-result anim-pop">
          <Check size={40} />
          <span className="num">{view.name ? `Du bist dabei, ${view.name}!` : 'Du bist dabei!'}</span>
          <span className="muted">Alles Weitere erscheint hier von selbst.</span>
        </div>
      );
    case 'podium':
      return <Podium view={view} />;
    case 'image':
      return <ImageSlide slide={slide} step={view.buildStep} ink={ink} />;
    case 'choice':
      return <Choice view={view} slide={slide} token={token} />;
    case 'scale':
      return <Scale view={view} slide={slide} token={token} />;
    case 'wordcloud':
      return <Wordcloud view={view} slide={slide} token={token} />;
    case 'ranking':
      return <Ranking view={view} slide={slide} token={token} />;
    case 'quiz':
      return <Quiz view={view} slide={slide} token={token} />;
    case 'feedback':
      return <Feedback view={view} slide={slide} token={token} />;
    case 'sentence':
      return <Sentence view={view} slide={slide} token={token} />;
    case 'open':
      return <Open view={view} slide={slide} token={token} />;
    case 'brainstorm':
      return <Brainstorm view={view} slide={slide} token={token} />;
    case 'pinboard':
      return <Pinboard view={view} slide={slide} token={token} />;
    case 'qa':
      return <Qa view={view} slide={slide} token={token} />;
    case 'board':
      if (slide.config.mode === 'collect' && slide.config.askName)
        return (
          <NameGate view={view} token={token} reason="Damit ihr reihum sprechen könnt.">
            <BoardActivity view={view} slide={slide} token={token} />
          </NameGate>
        );
      return <BoardActivity view={view} slide={slide} token={token} />;
    case 'teams':
      return <Teams view={view} slide={slide} token={token} />;
    case 'pause':
      // Während der Pause zeigt die Seite die Pausenansicht; hier nur der Stand davor/danach
      return <Info icon={<Hourglass size={20} />}>{slide.config.title || 'Pause'} – gleich geht es weiter.</Info>;
    case 'tasks':
      return <Tasks view={view} slide={slide} token={token} />;
    case 'download': {
      // Adressen gibt es erst mit der Freigabe – vorher nur die Namen
      const released = view.downloads.find((d) => d.slideId === slide.id);
      return (
        <div className="stack">
          <Question fallback="Dateien" text={slide.config.title} task={slideTask(slide)} />
          {released ? (
            <>
              <DownloadList item={released} token={token} />
              <p className="small faint">Auch später oben unter „Dateien“.</p>
            </>
          ) : (
            <Info icon={<Download size={20} />}>
              {slide.config.files.length + slide.config.links.length === 1 ? 'Die Datei kommt' : 'Die Dateien kommen'} gleich – hier und
              oben unter „Dateien“.
            </Info>
          )}
        </div>
      );
    }
  }
}
