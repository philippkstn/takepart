import {
  headlineSize,
  slideRatio,
  STAGE_RATIO,
  slideTask,
  SLIDE_TYPE_LABELS,
  type BoardOp,
  type DisplayView,
  type PostView,
  type PublicSlide,
  formatBytes,
  usesGroups,
  isCheckable,
  isInteractive,
} from '@slides/shared';
import { Check, ChevronUp, Download, EyeOff, FileText, Link2, MessageCircleQuestion, Trophy, Users, WifiOff } from 'lucide-react';
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { brandStyle } from '../lib/brand.ts';
import { useCountdown } from '../lib/live.ts';
import { AnimatedNumber, DEAL_SPREAD, EASE, dealIn } from '../lib/liveMotion.tsx';
import { useDecodedSlide, useSlideSrc } from '../lib/slideImage.ts';
import { BoardStage } from './board/BoardStage.tsx';
import { StageCallback } from './board/Breakout.tsx';
import { ScrollingResults } from '../lib/autoScroll.tsx';
import { counted } from '../lib/plural.ts';
import { BuildLayer } from './BuildLayer.tsx';
import { CountdownBadge } from './Countdown.tsx';
import { PauseScreen } from './PauseScreen.tsx';
import { PickOverlay } from './PickOverlay.tsx';
import { TurnsBadge, TurnsOverlay } from './TurnsOverlay.tsx';
import { FeedbackResults, SlideResultsView } from './Results.tsx';
import { SentenceStage } from './SentenceStage.tsx';
import { JoinWelcomeStage } from './JoinStage.tsx';
import { PodiumStage } from './PodiumStage.tsx';
import { StageText, useStageEdit } from './stageEdit.tsx';
import { TaskFinished, TaskSteps } from './TaskSteps.tsx';
import { groupTask, isGroupDone, openGroupsFirst } from '@slides/shared';
import { GroupTaskText, TaskPlace, useTaskStep } from './TaskGroupParts.tsx';
import { formatCode, joinHost, joinUrl, QrCode } from './ui.tsx';
import './stage.css';

/**
 * Die Bühne: zeigt eine Folie so, wie sie auf dem Beamer bzw. im geteilten
 * Bildschirm erscheint. Alle Maße in em, die Schriftgröße folgt der Fläche
 * (Container Query), damit die Vorschau im Steuerpult genauso aussieht.
 */
export function Stage({
  view,
  offset = 0,
  overlay,
  onBoard,
}: {
  view: DisplayView;
  offset?: number;
  overlay?: ReactNode;
  /** Nur im Steuerpult: Kartenwand per Drag & Drop ordnen */
  onBoard?: (op: BoardOp) => void;
}) {
  const slide = view.slide;
  // Importierte Folien laufen randlos, ohne Kopfzeile – wie in PowerPoint.
  const image = !view.leaderboard && slide?.type === 'image' ? slide : null;
  // Verdeckte Fenster bekommen keine Animationsframes – dort ohne Übergang
  // umschalten, damit eine Folie nie unsichtbar mitten im Einblenden hängt.
  const visible = usePageVisible();
  const slideKey = view.leaderboard ? 'leaderboard' : `slide-${slide?.id ?? 'none'}`;
  const content = view.leaderboard ? (
    <LeaderboardStage view={view} />
  ) : slide ? (
    <SlideStage view={view} slide={slide} offset={offset} onBoard={onBoard} />
  ) : (
    <div className="stage-empty">Noch keine Folie</div>
  );
  return (
    <MotionConfig reducedMotion="user">
      <div className="stage" style={brandStyle(view.run.brand)}>
        <div className="stage-inner">
          {image ? (
            <ImageStage key="image" slide={image} step={view.buildStep} animate={visible} />
          ) : (
            <>
              <header className="stage-top">
                {view.run.brand?.logoUrl && <img className="stage-logo" src={view.run.brand.logoUrl} alt={view.run.brand.name} />}
                <span className="stage-stats">
                  <TurnsBadge turns={view.turns} />
                  <CountdownBadge countdown={view.countdown} offset={offset} className="stage-countdown" />
                  {/* Personenzahl ↔ QR-Code zum Wiedereinstieg: erst aus-, dann ruhig einblenden (kein harter Tausch) */}
                  <AnimatePresence mode="wait" initial={false}>
                    {view.offline && slide && isInteractive(slide.type) ? (
                      // Offline-Modus: Frage bleibt stehen, abstimmen kann gerade niemand
                      <motion.span
                        key="offline"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.45, ease: EASE }}
                      >
                        <WifiOff /> Mitmachen gerade nicht möglich
                      </motion.span>
                    ) : view.rejoin && view.run.code && !view.showJoin ? (
                      // Einige haben die Verbindung verloren: Beitritt statt der Teilnehmerzahl – in der
                      // Statuszeile, damit die Folie selbst ihren vollen Platz behält
                      <motion.span
                        key="rejoin"
                        className="rejoin-badge"
                        initial={{ opacity: 0, scale: 0.92 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.92, transition: { duration: 0.2, ease: EASE } }}
                        transition={{ duration: 0.45, ease: EASE }}
                      >
                        <span className="rejoin-text">
                          <span className="rejoin-host">{joinHost()}</span>
                          <span className="rejoin-code tabular">{formatCode(view.run.code)}</span>
                        </span>
                        <QrCode text={joinUrl(view.run.code)} className="rejoin-qr" />
                      </motion.span>
                    ) : (
                      // Anonymer Beamer: keine Teilnehmerzahl; Gruppen bilden zeigt „n Personen“ schon groß neben dem Titel
                      !view.anonymous &&
                      slide?.type !== 'teams' && (
                        <motion.span
                          key="count"
                          title="Verbunden"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.2, ease: EASE }}
                        >
                          <Users /> <span className="tabular">{view.participants}</span>
                        </motion.span>
                      )
                    )}
                  </AnimatePresence>
                </span>
              </header>

              <main className="stage-main">
                {visible ? (
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={slideKey}
                      className="stage-slide"
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
                    >
                      {content}
                    </motion.div>
                  </AnimatePresence>
                ) : (
                  <div key={slideKey} className="stage-slide">
                    {content}
                  </div>
                )}
              </main>
            </>
          )}

          <AnimatePresence>
            {view.spotlight && (
              <motion.div
                className="spotlight"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
              >
                <motion.div
                  className="spotlight-card"
                  initial={{ scale: 0.94, y: 16 }}
                  animate={{ scale: 1, y: 0 }}
                  transition={{ duration: 0.32, ease: [0.2, 0.8, 0.2, 1] }}
                >
                  {view.spotlightQuestion && (
                    <span className="spotlight-kicker">
                      <MessageCircleQuestion /> Frage
                    </span>
                  )}
                  <FitText className="spotlight-text" text={view.spotlight.text} />
                  <div className="spotlight-meta">
                    {view.spotlight.authorName && <span>{view.spotlight.authorName}</span>}
                    {view.spotlight.votes > 0 && (
                      <span className="stage-pill">
                        <ChevronUp /> {view.spotlight.votes}
                      </span>
                    )}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* „Jetzt · Danach“ steht in der Statuszeile; Bildfolien haben keine – dort bewusst nichts, damit die Folie frei bleibt */}
          <TurnsOverlay turns={view.turns} />
          <PickOverlay name={view.picked} />

          <AnimatePresence>
            {/* Auf der Beitritts-Folie steht der Code schon groß – nicht doppelt */}
            {view.showJoin && view.run.code && view.slide?.type !== 'join' && (
              <motion.div className="join-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <JoinPanel code={view.run.code} />
              </motion.div>
            )}
          </AnimatePresence>
          {image && view.countdown && (
            <div className="stage-countdown-float">
              <CountdownBadge countdown={view.countdown} offset={offset} className="stage-countdown" />
            </div>
          )}
          <StageCallback callback={view.callback} offset={offset} />
          {overlay}
          <PauseScreen pause={view.pause} code={view.run.code} offset={offset} />
          <BlankScreen mode={view.blank} />
        </div>
      </div>
    </MotionConfig>
  );
}

/**
 * Importierte Folie: Bild im Seitenverhältnis der Folie, darüber die
 * Aufbau-Animationen; Folienwechsel als kurze Überblendung. Gewechselt wird erst,
 * wenn das neue Bild dekodiert ist – bis dahin bleibt die vorige Folie stehen.
 */
function ImageStage({ slide, step, animate }: { slide: Extract<PublicSlide, { type: 'image' }>; step: number; animate: boolean }) {
  const shown = useDecodedSlide(slide);
  const src = useSlideSrc(shown?.config.asset);
  if (!shown || !src) return <div className="stage-image" />;
  const alt = shown.config.title || 'Folie';
  // Die vorige Folie steht im Endzustand ihrer Animationen, bis die neue da ist.
  const shownStep = shown.id === slide.id ? step : (shown.config.builds?.steps ?? 0);
  const frame = (
    <>
      <img src={src} alt={alt} />
      {/* Die gehaltene vorige Folie springt in ihren Endzustand, statt Animationen nachzuspielen */}
      <BuildLayer builds={shown.config.builds} step={shownStep} image={src} animate={animate && shown.id === slide.id} slideId={shown.id} />
    </>
  );
  const ar = slideRatio(shown.config.width, shown.config.height);
  const ratio = { '--ar': String(ar) } as CSSProperties;
  // 16:9 füllt die Bühne exakt – ohne Rechnen über die Höhe, das um Bruchteile eines Pixels zu schmal gerät
  const frameClass = ar === STAGE_RATIO ? 'slide-frame is-full' : 'slide-frame';
  return (
    <div className="stage-image">
      {animate ? (
        <AnimatePresence initial={false}>
          {/* Die neue Folie (später im DOM, also oben) blendet über der alten ein; die alte
              bleibt bis zum Ende deckend darunter – sonst schiene der schwarze Grund durch. */}
          <motion.div
            key={shown.id}
            className={frameClass}
            style={ratio}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { delay: 0.2, duration: 0.01 } }}
            transition={{ duration: 0.2 }}
          >
            {frame}
          </motion.div>
        </AnimatePresence>
      ) : (
        <div key={shown.id} className={frameClass} style={ratio}>
          {frame}
        </div>
      )}
    </div>
  );
}

/**
 * Text, der sich verkleinert, bis er in seinen Platz passt (von 1 bis 0,45 der
 * Ausgangsgröße). Reicht auch das nicht, wird er unten weich abgeschnitten.
 */
function FitText({ text, className }: { text: string; className: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      let scale = 1;
      el.style.fontSize = '';
      const base = parseFloat(getComputedStyle(el).fontSize);
      while (el.scrollHeight > el.clientHeight + 1 && scale > 0.45) {
        scale -= 0.05;
        el.style.fontSize = `${base * scale}px`;
      }
      setClipped(el.scrollHeight > el.clientHeight + 1);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el.parentElement ?? el);
    return () => observer.disconnect();
  }, [text]);
  return (
    <p ref={ref} className={`${className} ${clipped ? 'is-clipped' : ''}`}>
      {text}
    </p>
  );
}

/** Schwarz- bzw. Weißbild (Taste B / W) – liegt über allem, auch über Zeichnungen. */
function BlankScreen({ mode }: { mode: DisplayView['blank'] }) {
  // Farbe beim Ausblenden behalten, sonst würde Weiß über Schwarz verblassen
  const last = useRef<'black' | 'white'>('black');
  if (mode) last.current = mode;
  return <div className={`stage-blank tone-${last.current}${mode ? ' is-on' : ''}`} aria-hidden={!mode} />;
}

/** Verdeckte Tabs zeichnen nicht – dort Aufbau-Schritte ohne Animation zeigen */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

function JoinPanel({ code }: { code: string }) {
  return (
    <div className="join-panel">
      <div className="join-qr">
        <QrCode text={joinUrl(code)} className="join-qr-svg" />
      </div>
      <div className="join-text">
        <span className="join-step">Gehe auf</span>
        <span className="join-host">{joinHost()}</span>
        <span className="join-step">und gib den Code ein</span>
        <span className="join-code tabular">{formatCode(code)}</span>
      </div>
    </div>
  );
}

function Headline({
  kicker,
  text,
  task = '',
  field = 'question',
}: {
  kicker: string;
  text: string;
  task?: string;
  /** Feld der Überschrift in `slide.config` (für das Bearbeiten im Editor) */
  field?: 'question' | 'title';
}) {
  return (
    <div className="stage-head">
      <span className="stage-kicker">{kicker}</span>
      <StageText
        as="h1"
        className={`stage-title ${headlineSize(text)}`}
        field={field}
        value={text}
        placeholder={field === 'title' ? 'Titel eingeben' : 'Frage eingeben'}
      />
      <StageText as="p" className="stage-task" field="task" value={task} multiline placeholder="Aufgabe (optional)" />
    </div>
  );
}

/** Dateien und Links: nur Namen (die Adressen bekommen die Handys erst mit der Freigabe) */
function DownloadStage({ view, slide }: { view: DisplayView; slide: Extract<PublicSlide, { type: 'download' }> }) {
  const released = view.downloadsReleased?.includes(slide.id) ?? false;
  const { files, links } = slide.config;
  return (
    <>
      <div className="row-between stage-head-row">
        <Headline kicker="Zum Herunterladen" text={slide.config.title} task={slideTask(slide)} field="title" />
        {released && (
          <span className="stage-pill">
            <Download aria-hidden /> Zum Herunterladen oben unter „Dateien“
          </span>
        )}
      </div>
      <ScrollingResults key={slide.id} className="stage-results download-stage">
        {files.length + links.length > 0 ? (
          <FileNames files={files} links={links} />
        ) : (
          <p className="stage-body faint">Noch keine Dateien oder Links</p>
        )}
      </ScrollingResults>
    </>
  );
}

/** Namen von Dateien und Links (ohne Adressen) */
function FileNames({ files, links }: { files: { name: string; size: number }[]; links: { label: string }[] }) {
  return (
    <ul className="download-stage-list">
      {files.map((f, i) => (
        <li key={`f${i}`}>
          <FileText aria-hidden />
          <span className="grow download-stage-name">{f.name}</span>
          <span className="download-stage-meta tabular">{formatBytes(f.size)}</span>
        </li>
      ))}
      {links.map((l, i) => (
        <li key={`l${i}`}>
          <Link2 aria-hidden />
          <span className="grow download-stage-name">{l.label}</span>
          <span className="download-stage-meta">Link</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Aufgaben auf dem Beamer – bewusst knapp: Titel mit Beschreibung, links groß die
 * Unteraufgaben (laufende hervorgehoben, Haken je Unteraufgabe), rechts schmal der
 * Fortschritt: wer fertig ist bzw. je Gruppe „2 von 4 fertig“ mit ihrer Aufgabe.
 * Unterlagen erscheinen nur auf den Handys.
 */
function TasksStage({ view, slide, offset }: { view: DisplayView; slide: Extract<PublicSlide, { type: 'tasks' }>; offset: number }) {
  const { title, body, steps } = slide.config;
  const groupTasks = usesGroups(slide.config) ? slide.config.groupTasks : [];
  const progress = view.taskProgress ?? null;
  // Ohne Einteilung davor: nur die Aufgaben „Gruppe 1 … n“ – die Gruppen finden sich im Raum
  const groups =
    view.taskGroups ??
    groupTasks.map((task, i) => ({
      name: `Gruppe ${i + 1}`,
      members: [],
      task,
      finished: 0,
      finishedNames: [] as string[],
      index: i,
      place: null,
    }));
  // Rotation: Die Station wechselt mit der Unteraufgabe (abgeleitet aus dem Countdown)
  const step = useTaskStep(slide.id, view.countdown, offset);
  const showGroups = groups.length > 0 && (groupTasks.length > 0 || view.taskGroups != null);
  // „Fertig“ erst, wenn jemand fertig ist – bis dahin gehört die Breite den Unteraufgaben
  const anyFinished = progress !== null && progress.finished.length + progress.finishedUnnamed > 0;
  const side = showGroups || anyFinished;
  return (
    <>
      <div className="row-between stage-head-row">
        <div className="stage-head">
          <span className="stage-kicker">Aufgabe</span>
          <StageText as="h1" className={`stage-title ${headlineSize(title)}`} field="title" value={title} placeholder="Titel eingeben" />
          <StageText as="p" className="stage-task" field="body" value={body} multiline placeholder="Beschreibung (optional)" />
        </div>
      </div>
      {/* Unteraufgaben stehen fest; nur die rechte Spalte (Gruppen, Namen) scrollt bei Überlänge */}
      <div className="stage-results tasks-stage">
        <div className={`tasks-stage-columns ${side ? '' : 'is-solo'}`}>
          <TaskSteps slideId={slide.id} steps={steps} countdown={view.countdown} offset={offset} counts={progress?.steps} follow />
          {side && (
            <ScrollingResults key={slide.id} className="tasks-stage-side">
              {showGroups ? (
                <ul className="task-groups">
                  {openGroupsFirst(groups).map((g) => (
                    <li key={g.name} className={isGroupDone(g) ? 'is-done' : undefined}>
                      <span className="row-between">
                        <span className="task-group-name">{g.name}</span>
                        {g.members.length > 0 && isCheckable(slide.config) && (
                          <span className={`task-group-done tabular ${g.finished === g.members.length ? 'is-all' : ''}`}>
                            {/* Gruppe meldet gemeinsam fertig: Unteraufgaben statt Personen */}
                            <Check aria-hidden />{' '}
                            {g.stepsDone !== undefined ? `${g.stepsDone}/${steps.length}` : `${g.finished}/${g.members.length}`}
                          </span>
                        )}
                      </span>
                      {g.task && (
                        <GroupTaskText
                          className="task-group-task"
                          lines={2}
                          text={g.index === undefined ? g.task : groupTask({ ...slide.config, groupTasks }, g.index, step)}
                        />
                      )}
                      {g.place && (
                        <span className="task-group-place">
                          <TaskPlace place={g.place} link={false} />
                        </span>
                      )}
                      {g.finishedNames.length > 0 && <span className="task-group-members">Fertig: {g.finishedNames.join(', ')}</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                progress && <TaskFinished progress={progress} limit={MAX_FINISHED_NAMES} />
              )}
            </ScrollingResults>
          )}
        </div>
      </div>
    </>
  );
}

/** „Fertig“ auf dem Beamer: so viele Namen passen verkleinert noch lesbar neben die Unteraufgaben, der Rest wird gezählt */
const MAX_FINISHED_NAMES = 24;

/** Gruppen bilden: erst die Namen der Beigetretenen, nach dem Einteilen die Gruppen */
function TeamsStage({ view, slide }: { view: DisplayView; slide: Extract<PublicSlide, { type: 'teams' }> }) {
  const teams = view.teams ?? { groups: [], unassigned: [], unnamed: 0 };
  const named = teams.unassigned.length + teams.groups.reduce((n, g) => n + g.members.length, 0);
  const tagOf = (tag: number | null) => (tag === null ? null : (slide.config.tags[tag] ?? null));
  // Kennung je Person aus Name + Vorkommen – der Beamer bekommt keine Teilnehmer-IDs.
  const seen = new Map<string, number>();
  const personKey = (name: string) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return `${name}#${n}`;
  };
  const groupOf = new Map<string, number>();
  teams.groups.forEach((g, gi) => g.members.forEach((m) => groupOf.set(personKey(m.name), gi)));
  teams.unassigned.forEach((m) => groupOf.set(personKey(m.name), -1));
  // Wechseln viele zugleich die Gruppe (Einteilen, Neu-Einteilen, Auflösen), beginnt eine neue
  // „Welle“: neue Kennungen, alle Namen erscheinen ruhig an ihrem Platz statt quer zu fliegen.
  // Einzelne Wechsel (Verschieben, Nachzügler) behalten die Kennung und gleiten.
  const deal = useRef<{ groups: Map<string, number>; wave: number }>({ groups: new Map(), wave: 0 });
  let changed = 0;
  for (const [k, gi] of groupOf) if (deal.current.groups.has(k) && deal.current.groups.get(k) !== gi) changed++;
  const wave = changed > 2 ? deal.current.wave + 1 : deal.current.wave;
  useLayoutEffect(() => {
    deal.current = { groups: groupOf, wave };
  });
  seen.clear();
  // Welle zeilenweise über alle Gruppen: erst die ersten Namen jeder Gruppe, dann die zweiten …
  const cols = Math.max(1, teams.groups.length);
  const step = Math.min(0.06, DEAL_SPREAD / Math.max(1, Math.ceil(named / cols)));
  const nameMotion = (name: string, row: number) => {
    const id = `team-${slide.id}-${wave}-${personKey(name)}`;
    return { layout: 'position' as const, layoutId: id, ...dealIn(0.2 + row * step) };
  };
  return (
    <LayoutGroup id={`teams-${slide.id}`}>
      <div className="row-between stage-head-row">
        <Headline kicker="Gruppen bilden" text={slide.config.title} task={slideTask(slide)} field="title" />
        <span className="stage-pill">
          <span className="tabular">{named}</span> {named === 1 ? 'Person' : 'Personen'}
        </span>
      </div>
      <ScrollingResults key={slide.id} className="stage-results teams-stage">
        {teams.groups.length > 0 ? (
          <div className="teams-grid">
            {teams.groups.map((g) => (
              <motion.section
                key={g.name}
                className="teams-group"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.3, ease: EASE }}
              >
                <h2 title={g.name}>
                  {g.name} <span className="faint tabular">{g.members.length}</span>
                </h2>
                <ul>
                  {g.members.map((m, row) => {
                    const move = nameMotion(m.name, row);
                    return (
                      <motion.li key={move.layoutId} {...move}>
                        {m.name}
                        {tagOf(m.tag) && <span className="teams-tag">{tagOf(m.tag)}</span>}
                      </motion.li>
                    );
                  })}
                </ul>
              </motion.section>
            ))}
          </div>
        ) : named === 0 ? (
          <div className="stage-waiting">
            <span>Gebt auf eurem Gerät euren Namen ein – gleich werden die Gruppen gebildet.</span>
          </div>
        ) : (
          <ul className="teams-names">
            {teams.unassigned.map((m, i) => {
              const move = nameMotion(m.name, Math.floor(i / 6));
              return (
                <motion.li key={move.layoutId} {...move}>
                  {m.name}
                </motion.li>
              );
            })}
          </ul>
        )}
      </ScrollingResults>
    </LayoutGroup>
  );
}

/** `people`: Folien mit Beiträgen – der Server zählt dort Personen, nicht die einzelnen Beiträge */
function HiddenResults({ answers, people = false }: { answers: number; people?: boolean }) {
  return (
    <div className="stage-waiting">
      <EyeOff />
      <span>
        <strong className="tabular">
          <AnimatedNumber value={answers} />
        </strong>{' '}
        {people ? (answers === 1 ? 'Person hat' : 'Personen haben') + ' mitgemacht' : answers === 1 ? 'Antwort' : 'Antworten'} – Ergebnisse
        folgen
      </span>
    </div>
  );
}

function AnswerCount({ answers, people = false }: { answers: number; people?: boolean }) {
  return (
    <span className="stage-pill">
      <AnimatedNumber className="tabular" value={answers} />{' '}
      {people ? (answers === 1 ? 'Person' : 'Personen') : answers === 1 ? 'Antwort' : 'Antworten'}
    </span>
  );
}

function SlideStage({
  view,
  slide,
  offset,
  onBoard,
}: {
  view: DisplayView;
  slide: PublicSlide;
  offset: number;
  onBoard?: (op: BoardOp) => void;
}) {
  const label = SLIDE_TYPE_LABELS[slide.type];
  const edit = useStageEdit();
  switch (slide.type) {
    case 'board':
      return <BoardStage view={view} slide={slide} onBoard={onBoard} />;

    case 'teams':
      return <TeamsStage view={view} slide={slide} />;

    case 'download':
      return <DownloadStage view={view} slide={slide} />;

    case 'tasks':
      return <TasksStage view={view} slide={slide} offset={offset} />;

    // Läuft die Pause, liegt die Pausenansicht darüber; sonst (vorher/nachher) die Folie selbst
    case 'pause':
      return (
        <div className="stage-content">
          <div className="stack-l">
            {edit ? (
              <StageText as="h1" className="stage-title stage-title-xl" field="title" value={slide.config.title} placeholder="Pause" />
            ) : (
              <h1 className="stage-title stage-title-xl">{slide.config.title || 'Pause'}</h1>
            )}
            <p className="stage-body">
              {view.pause ? '' : `${counted(slide.config.minutes, 'Minute', 'Minuten')} – gleich geht es weiter.`}
            </p>
          </div>
        </div>
      );

    case 'join':
      // Ohne Netz gestartet: Den Code vergibt erst der Server
      if (!view.run.code)
        return (
          <div className="stage-content">
            <div className="stack-l">
              <h1 className="stage-title stage-title-xl">{slide.config.title || 'Mach mit!'}</h1>
              {slide.config.body && <p className="stage-body">{slide.config.body}</p>}
            </div>
          </div>
        );
      return slide.config.style === 'welcome' ? (
        <JoinWelcomeStage
          slide={slide}
          code={view.run.code}
          participants={view.participants}
          faces={view.joinFaces}
          anonymous={!!view.anonymous}
        />
      ) : (
        <div className="stage-content with-join">
          <div className="stack-l">
            <StageText as="h1" className="stage-title stage-title-xl" field="title" value={slide.config.title} placeholder="Mach mit!" />
            <StageText as="p" className="stage-body" field="body" value={slide.config.body} multiline placeholder="Text (optional)" />
          </div>
          <JoinPanel code={view.run.code} />
        </div>
      );

    case 'podium':
      return <PodiumStage slide={slide} podium={view.podium} />;

    case 'content':
      return (
        <div className={`stage-content ${slide.config.showJoin && view.run.code ? 'with-join' : ''}`}>
          <div className="stack-l">
            <StageText
              as="h1"
              className="stage-title stage-title-xl"
              field="title"
              value={slide.config.title}
              placeholder="Titel eingeben"
            />
            <StageText as="p" className="stage-body" field="body" value={slide.config.body} multiline placeholder="Text eingeben" />
          </div>
          {slide.config.showJoin && view.run.code && <JoinPanel code={view.run.code} />}
        </div>
      );

    case 'feedback': {
      // Mit Kommentaren: Bewertung kompakt links, Kommentare rechts über die volle Höhe (scrollen bei Überlänge);
      // ohne Kommentare steht die Bewertung allein und groß
      const results = view.results?.type === 'feedback' ? view.results : null;
      const comments = results ? [...results.comments].reverse().slice(0, MAX_STAGE_POSTS) : [];
      return (
        <>
          <div className="row-between stage-head-row">
            <Headline kicker={label} text={slide.config.question} task={slideTask(slide)} />
            <AnswerCount answers={view.answers} />
          </div>
          {!results ? (
            <HiddenResults answers={view.answers} />
          ) : (
            <div className={`feedback-split ${comments.length > 0 ? 'has-comments' : ''}`}>
              <div className="stage-results feedback-split-top">
                <FeedbackResults results={results} />
              </div>
              {comments.length > 0 && (
                <section className="feedback-split-comments">
                  {slide.config.commentLabel && <h2 className="feedback-split-label">{slide.config.commentLabel}</h2>}
                  <ScrollingResults key={slide.id} className="stage-scroll">
                    <ul className="comment-list feedback-comments">
                      {comments.map((c, i) => (
                        <li key={comments.length - i}>{c}</li>
                      ))}
                    </ul>
                  </ScrollingResults>
                </section>
              )}
            </div>
          )}
        </>
      );
    }

    case 'sentence':
      return <SentenceStage slideId={slide.id} sentence={view.sentence!} answers={view.answers} />;

    case 'quiz':
      return <QuizStage view={view} slide={slide} offset={offset} />;

    case 'qa':
      return (
        <>
          <div className="row-between">
            <Headline kicker="Fragen & Antworten" text={slide.config.title} task={slideTask(slide)} field="title" />
          </div>
          {view.posts.length === 0 ? (
            <div className="stage-waiting">
              <MessageCircleQuestion /> <span>Noch keine Fragen – stellt sie gern über euer Gerät</span>
            </div>
          ) : (
            // Alle offenen Fragen (nach Stimmen); zu viele scrollen langsam durch
            <ScrollingResults key={slide.id} className="stage-scroll">
              <PostGrid posts={view.posts.filter((p) => p.status !== 'answered').slice(0, MAX_STAGE_POSTS)} layout="list" showVotes />
            </ScrollingResults>
          )}
        </>
      );

    case 'open':
    case 'brainstorm':
      return (
        <>
          <div className="row-between stage-head-row">
            <Headline kicker={label} text={slide.config.question} task={slideTask(slide)} />
            <AnswerCount people answers={view.answers} />
          </div>
          {!view.resultsVisible ? (
            <HiddenResults people answers={view.answers} />
          ) : (
            <ScrollingResults key={slide.id} className="stage-scroll">
              <PostGrid
                posts={view.posts.slice(0, MAX_STAGE_POSTS)}
                layout="cards"
                showVotes={slide.type === 'brainstorm' && slide.config.allowVotes}
              />
            </ScrollingResults>
          )}
        </>
      );

    case 'pinboard':
      return (
        <>
          <div className="row-between stage-head-row">
            <Headline kicker="Pinnwand" text={slide.config.title} task={slideTask(slide)} field="title" />
            <AnswerCount people answers={view.answers} />
          </div>
          {!view.resultsVisible ? (
            <HiddenResults people answers={view.answers} />
          ) : (
            <ScrollingResults key={slide.id} className="stage-scroll">
              <div className="pinboard" style={{ gridTemplateColumns: `repeat(${slide.config.columns.length}, minmax(0, 1fr))` }}>
                {slide.config.columns.map((c, i) => (
                  <section key={i} className="pinboard-col">
                    <h2 className="pinboard-title">{c}</h2>
                    <PostGrid posts={view.posts.filter((p) => (p.column ?? 0) === i)} layout="list" />
                  </section>
                ))}
              </div>
            </ScrollingResults>
          )}
        </>
      );

    default: {
      const question = 'question' in slide.config ? slide.config.question : '';
      return (
        <>
          <div className="row-between stage-head-row">
            <Headline kicker={label} text={question} task={slideTask(slide)} />
            <AnswerCount answers={view.answers} />
          </div>
          <ScrollingResults key={slide.id}>
            {view.results ? (
              <SlideResultsView slide={slide} results={view.results} maxComments={3} />
            ) : edit && (slide.type === 'choice' || slide.type === 'ranking') ? (
              // Nur im Editor: Optionen zum Bearbeiten (der Beamer zeigt sie erst mit den Ergebnissen)
              <ol className="quiz-options inline-options">
                {slide.config.options.map((o, i) => (
                  <li key={i}>
                    {slide.type === 'ranking' && <span className="quiz-letter">{i + 1}</span>}
                    <StageText as="span" field="options" index={i} value={o} placeholder="Option" />
                  </li>
                ))}
              </ol>
            ) : (
              <HiddenResults answers={view.answers} />
            )}
          </ScrollingResults>
        </>
      );
    }
  }
}

function QuizStage({ view, slide, offset }: { view: DisplayView; slide: Extract<PublicSlide, { type: 'quiz' }>; offset: number }) {
  const quiz = view.quiz!;
  const remaining = useCountdown(quiz.phase === 'open' ? quiz.closesAt : null, offset);
  const limit = slide.config.timeLimit * 1000;
  return (
    <>
      <div className="row-between stage-head-row">
        <Headline kicker="Quizfrage" text={slide.config.question} task={slideTask(slide)} />
        {quiz.phase === 'open' && remaining !== null ? (
          <div className="quiz-timer" style={{ ['--p' as string]: `${(remaining / limit) * 360}deg` }}>
            <span className="tabular">{Math.ceil(remaining / 1000)}</span>
          </div>
        ) : (
          <AnswerCount answers={view.answers} />
        )}
      </div>
      <ScrollingResults key={slide.id}>
        {view.results ? (
          <SlideResultsView slide={slide} results={view.results} />
        ) : (
          <ol className="quiz-options">
            {slide.config.options.map((o, i) => (
              <li key={i}>
                <span className="quiz-letter">{'ABCDEF'[i]}</span>
                <StageText as="span" field="options" index={i} value={o} placeholder="Antwort" />
              </li>
            ))}
          </ol>
        )}
      </ScrollingResults>
      {quiz.phase === 'open' && (
        <div className="stage-footer-note">
          <strong className="tabular">
            <AnimatedNumber value={view.answers} />
          </strong>{' '}
          {view.answers === 1 ? 'Antwort' : 'Antworten'}
        </div>
      )}
    </>
  );
}

/** Obergrenze für Karten auf der Bühne – mehr scrollt ohnehin niemand durch */
const MAX_STAGE_POSTS = 80;

function PostGrid({ posts, layout, showVotes = false }: { posts: PostView[]; layout: 'cards' | 'list'; showVotes?: boolean }) {
  return (
    <LayoutGroup>
      <ul className={layout === 'cards' ? 'post-cards' : 'post-rows'}>
        <AnimatePresence initial={false}>
          {posts.map((p) => (
            <motion.li
              key={p.id}
              layout
              className="stage-post"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.3, ease: [0.2, 0.8, 0.2, 1] }}
            >
              {/* Autor überall links direkt unter dem Text (Karten wie Listen), Stimmen rechts daneben */}
              <span className="stage-post-main">
                <span className="stage-post-text">{p.text}</span>
                {p.authorName && <span className="stage-post-author">{p.authorName}</span>}
              </span>
              {showVotes && p.votes > 0 && (
                <span className="stage-pill stage-post-votes">
                  <ChevronUp /> <span className="tabular">{p.votes}</span>
                </span>
              )}
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </LayoutGroup>
  );
}

function LeaderboardStage({ view }: { view: DisplayView }) {
  const board = view.leaderboard ?? [];
  const max = Math.max(1, ...board.map((e) => e.points));
  return (
    <>
      <Headline kicker="Quiz" text="Rangliste" />
      {board.length === 0 ? (
        <div className="stage-waiting">
          <Trophy /> <span>Noch keine Punkte</span>
        </div>
      ) : (
        <ScrollingResults key="leaderboard" className="stage-scroll">
          <ol className="leaderboard">
            {board.map((e) => (
              // Überholt jemand, gleitet die Zeile an ihren neuen Platz
              <motion.li
                key={e.participantId}
                layout="position"
                // Einblenden über motion statt CSS-Animation: deren `transform` bliebe sonst
                // stehen und überdeckte das Gleiten beim Überholen
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.32, ease: EASE, layout: { duration: 0.5, ease: EASE } }}
                className={e.rank === 1 ? 'is-first' : ''}
              >
                <span className="lb-rank tabular">{e.rank}</span>
                <span className="lb-name">{e.name}</span>
                <span className="lb-bar">
                  <span style={{ width: `${(e.points / max) * 100}%` }} />
                </span>
                <AnimatedNumber className="lb-points tabular" value={e.points} />
              </motion.li>
            ))}
          </ol>
        </ScrollingResults>
      )}
    </>
  );
}
