import { counted } from '../../lib/plural.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { TYPED_NAMES_NOTE } from '../../lib/protocolText.ts';
import { useQueryClient } from '@tanstack/react-query';
import {
  canOpenInBrowser,
  fileUrl,
  formatBytes,
  activeAnnouncement,
  PRESENCE_LABELS,
  buildSteps,
  isInteractive,
  currentPhase,
  plannedTotal,
  slideStep,
  type SlideStep,
  stepSlide,
  topWords,
  type HostCommand,
  currentTaskStep,
  openGroupsFirst,
  type HostView,
  type Slide,
  groupTask,
  type TaskGroupView,
  usesGroups,
  isCheckable,
} from '@slides/shared';
import { FileOpenSelect } from '../../components/admin/FileOpenSelect.tsx';
import { GroupTaskText, TaskPlace } from '../../components/TaskGroupParts.tsx';
import {
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  Eraser,
  ExternalLink,
  Eye,
  Download,
  EyeOff,
  FileText,
  Link2,
  Lock,
  LockOpen,
  Maximize2,
  MessageSquareOff,
  MessageSquareShare,
  Monitor,
  MousePointer2,
  PenLine,
  Play,
  QrCode as QrIcon,
  RefreshCw,
  RotateCcw,
  Share2,
  SkipForward,
  Square,
  Timer,
  Trophy,
  Undo2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { SlideResultsView } from '../../components/Results.tsx';
import { SlideIcon } from '../../components/slideIcons.tsx';
import { InkInput, InkOverlay, type InkTool } from '../../components/Ink.tsx';
import { Stage } from '../../components/Stage.tsx';
import { BusyIcon, ConnectionBadge, formatCode, FullScreenSpinner, joinHost, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { useLive } from '../../lib/live.ts';
import { isBoolean, isNumber, usePref } from '../../lib/prefs.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';
import { usePresenterKeys } from '../../lib/presenterKeys.ts';
import { PresenterKeysHelp } from '../../components/PresenterKeysHelp.tsx';
import { useRequireHost } from './AdminLayout.tsx';
import { BoardPanel } from './BoardPanel.tsx';
import { CallbackControl, hasTeams } from '../../components/board/Breakout.tsx';
import { TeamsPanel } from './TeamsPanel.tsx';
import { TaskHelpList } from './TaskHelp.tsx';
import { HostToasts, PickerControl, PresenceButton, SignalsBar } from './ModerationTools.tsx';
import { AnnounceControl } from './AnnounceControl.tsx';
import { InboxButton } from './InboxButton.tsx';
import { ModItem } from './ModItem.tsx';
import { TurnsPanel } from './TurnsPanel.tsx';
import { PANEL_MAX, PANEL_MIN, PanelResizer, PresenterSidebar } from './PresenterSidebar.tsx';
import { LiveRunNote } from '../../components/protocol/RunNoteEditor.tsx';
import { CountdownBadge } from '../../components/Countdown.tsx';
import { PauseControl } from './PauseControl.tsx';
import { OfflineStatus } from './OfflineStatus.tsx';
import { useOfflineControl, type Blocked } from '../../lib/offlineControl.ts';
import { dropNote, parseLocal } from '../../lib/offlineStore.ts';
import { copyInvitation, DisplayStatus, EndRehearsalDialog, RehearsalBadge, RehearsalControls } from './RehearsalPanel.tsx';
import { ActionMenu, menuBelowRight } from '../../components/admin/ActionMenu.tsx';
import { PlanStatus, SlideCountdownButton } from './SchedulePanel.tsx';
import { TaskFinished, TaskSteps } from '../../components/TaskSteps.tsx';
import { useServerNow } from '../../lib/serverNow.ts';
import './admin.css';
import { askMinutes, useConfirm, usePrompt } from '../../components/ConfirmDialog.tsx';

/** Beschriftung von „Weiter“, solange es noch durch die Folie führt */
const STEP_LABELS: Record<SlideStep, string> = {
  'quiz-start': 'Frage starten',
  'quiz-close': 'Zeit stoppen',
  'quiz-reveal': 'Auflösen',
  results: 'Aufdecken',
  teams: 'Gruppen bilden',
  downloads: 'Dateien freigeben',
};

/** Rechte Leiste im Offline-Modus: was geht, und warum es trotz Netz noch nicht weitergeht */
function OfflineNotice({ unborn, blocked, onTakeOver }: { unborn: boolean; blocked: Blocked | null; onTakeOver: () => Promise<void> }) {
  if (blocked?.kind === 'busy')
    return (
      <div className="stack-s" role="status">
        <p className="muted">Von dieser Präsentation läuft schon eine Durchführung. Dein Vortrag geht hier ohne Mitmachen weiter.</p>
        <div>
          <button
            className="btn"
            onClick={() => void onTakeOver()}
            title="Die laufende Durchführung springt auf die Folie, die du gerade zeigst"
          >
            Dort weitermachen
          </button>
        </div>
      </div>
    );
  if (blocked?.kind === 'login')
    return (
      <p className="muted" role="status">
        Deine Anmeldung ist abgelaufen. Blättern geht weiter – für alles andere{' '}
        <a href="/login" target="_blank" rel="noopener">
          in einem neuen Tab anmelden
        </a>
        .
      </p>
    );
  if (blocked)
    return (
      <p className="muted" role="status">
        Der Server hat den Vortrag nicht übernommen: {blocked.message}. Blättern geht hier weiter.
      </p>
    );
  return (
    <p className="muted">
      {unborn
        ? 'Ohne Netz gestartet. Blättern und Schwarz-/Weißbild gehen, mitmachen können alle, sobald die Verbindung da ist.'
        : 'Keine Verbindung zum Server. Blättern und Schwarz-/Weißbild gehen weiter, alles andere wieder, sobald das Netz zurück ist.'}
    </p>
  );
}

export default function ControlPage() {
  const confirm = useConfirm();
  // Ohne Netz gestartet, steht statt der Nummer eine Kennung in der Adresse (`localParam`), bis es die Durchführung gibt
  const { runId: param = '' } = useParams();
  const runId = Number(param);
  const local = parseLocal(param);
  const { loading, loggedIn, offline: serverGone } = useRequireHost();
  const { view: live, status, offset, ink, sendInk, reconnect } = useLive<HostView>(loggedIn && !local ? `run=${runId}` : null);
  const [tool, setTool] = useState<InkTool>('none');
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [endingRehearsal, setEndingRehearsal] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  /** Durchführung wird gerade beendet bzw. gelöscht (Spinner am Beenden-Knopf) */
  const [ending, setEnding] = useState(false);
  /** Menü „Beamer & Link“ */
  const [linkMenu, setLinkMenu] = useState<{ x: number; y: number; above: number } | null>(null);
  // Folienübersicht: am Desktop ein-/ausklappbar (gemerkt), auf iPad/Handy eine Schublade
  const [slidesOpen, setSlidesOpen] = usePref('control-slides', true, isBoolean);
  const [drawer, setDrawer] = useState(false);
  const narrow = useMediaQuery('(max-width: 1199px)');
  const touch = useMediaQuery('(hover: none)');
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [tab, setTab] = usePref<ControlTab>('control-tab', 'beamer', (v): v is ControlTab => CONTROL_TABS.some((t) => t.id === v));
  const [panelWidth, setPanelWidth] = usePref('panel-width', 380, (v): v is number => isNumber(v) && v >= PANEL_MIN && v <= PANEL_MAX);

  // Netzausfall: weiterblättern ohne Server, danach die Position übernehmen lassen (lib/offlineControl.ts)
  const { view, offline, send, images, beamerHere, blocked, takeOver, missing } = useOfflineControl({
    param,
    live,
    offset,
    ended: status === 'ended' || !!live?.run.ended,
    reconnect,
    onError: (m) => toast(m, 'error'),
    onRun: (id) => void navigate(`/admin/live/${id}`, { replace: true }),
  });

  // Anmeldung im Ausfall abgelaufen: bemerken, sobald in einem anderen Tab wieder angemeldet ist
  const queryClient = useQueryClient();
  const expired = offline && !loading && !loggedIn;
  useEffect(() => {
    if (!expired) return;
    const timer = window.setInterval(() => void queryClient.invalidateQueries({ queryKey: ['auth'] }), 5000);
    return () => window.clearInterval(timer);
  }, [expired, queryClient]);

  const command = async (cmd: HostCommand) => {
    setBusy(true);
    await send(cmd);
    setBusy(false);
  };
  /**
   * Blättern (Knöpfe, Wischen, Tasten) sperrt nichts: Schritte sind relativ und der
   * Server führt sie der Reihe nach aus (`withRunLock`) – schnelles Klicken landet
   * genau so viele Folien weiter, statt auf jede Antwort zu warten.
   * `send` meldet `false`, wenn der Server ablehnt (Meldung als Toast).
   */
  const step = (delta: 1 | -1) => void send({ action: 'step', delta });

  // Tastatur und Presenter wie in PowerPoint, dazu Umschalter für Einblendungen (siehe presenterKeys.ts, Übersicht mit ?/H)
  const keys = usePresenterKeys(send, view?.display);

  // Folienübersicht folgt der gezeigten Folie: sie steht immer im oberen Drittel, Nachbarn bleiben sichtbar
  const slidesRef = useRef<HTMLElement>(null);
  const currentSlideId = view?.slide?.id;
  const hasView = !!view;
  useEffect(() => {
    const list = slidesRef.current;
    const item = list?.querySelector<HTMLElement>('.control-slide.is-current');
    if (!list || !item || list.scrollHeight <= list.clientHeight) return;
    const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    list.scrollTo({ top: Math.max(0, top - list.clientHeight / 3), behavior: smooth ? 'smooth' : 'auto' });
  }, [currentSlideId, drawer, slidesOpen, hasView]);

  if (loading) return <FullScreenSpinner />;
  // Läuft der Vortrag offline, nie wegspringen (z. B. Anmeldung inzwischen abgelaufen)
  if (!loggedIn && !offline) return <Navigate to="/login" replace />;
  if (status === 'rejected' && !offline) return <Navigate to="/admin" replace />;
  if (!view && missing && (local || serverGone))
    return (
      <div className="center-screen">
        <div className="card card-pad stack" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1>Keine Verbindung</h1>
          <p className="muted">Dieser Vortrag ist in diesem Browser nicht gespeichert.</p>
          <Link className="btn" to="/admin">
            Zu den Präsentationen
          </Link>
        </div>
      </div>
    );
  if (!view) return <FullScreenSpinner />;
  // Punkt am Reiter, wenn dort gerade etwas läuft
  const busyTabs: Record<ControlTab, boolean> = {
    beamer: !!view.blank || !!view.spotlight || view.showJoin || !!view.rejoin,
    time: !!view.countdown || !!view.state.pause,
    moderation: !!view.picker.shown || !!view.callback || !!activeAnnouncement(view.state.announcement, view.serverTime),
  };

  /** Noch nicht auf dem Server: kein Code, keine Teilnehmenden */
  const unborn = !view.run.code && !!local;
  const displayUrl = `${location.origin}/d/${unborn ? param : view.displayToken}`;
  const slide = view.slide;
  const build = view.display.buildStep;
  // Quiz-Finale: so viele Schritte wie Stufen auf dem Treppchen (wie `stepsWithPodium` auf dem Server)
  const builds =
    // Offline deckt das Quiz-Finale nichts auf (die Namen kennt nur der Server)
    offline && slide?.type === 'podium'
      ? 0
      : slide?.type === 'podium' && buildSteps(slide) > 0
        ? (view.display.podium?.places.length ?? 0)
        : slide
          ? buildSteps(slide)
          : 0;
  // Laufende Runde reihum: Weiter/Zurück wählen Personen (wie `stepRound` auf dem Server)
  const roundOnStage = view.turnsHost.shown || view.state.leaderboard || slide?.type !== 'image';
  const round =
    !offline && view.turnsHost.current !== null && view.turnsHost.order.length > 0 && !view.blank && !view.pause && roundOnStage
      ? view.turnsHost
      : null;
  const roundNext = round ? (round.order[round.current! + 1]?.name ?? null) : null;
  // „Weiter“ führt durch die Folie (wie `slideStep` auf dem Server): Frage starten/stoppen/auflösen,
  // aufdecken, Gruppen bilden, Dateien freigeben – dann erst blättern
  // (offline nicht: dort blättert „Weiter“ immer).
  // Serverzeit der Ansicht genügt: Beim Ablauf der Quizzeit schickt der Server eine neue (`scheduleQuizClose`).
  const pending = !offline && !round && slide && !view.blank && !view.pause ? slideStep(slide, view.state, 1, view.serverTime) : null;
  // Gruppen nur, wenn es jemanden zum Einteilen gibt (sonst blättert der Server normal)
  const nextStep = pending === 'teams' && (view.teams?.unassigned.length ?? 0) === 0 ? null : pending;
  const quizLabel = nextStep ? STEP_LABELS[nextStep] : null;
  const roundBack = !!round && round.current! > 0;
  const blank = view.display.blank;
  // Schwarz-/Weißbild: Was „Weiter“ dann tut (blättert sofort, ohne die Folie vorher wieder zu zeigen)
  const blankName = blank === 'black' ? 'Schwarzbild' : 'Weißbild';
  const blankNext = build < builds ? 'zur nächsten Animation' : canStep(view, 1) ? 'zur nächsten Folie' : null;
  const ended = view.run.ended;

  /** Probelauf: beenden und standardmäßig gleich löschen (Rückfrage im Dialog) */
  const endRehearsal = async (remove: boolean) => {
    setEndingRehearsal(false);
    setEnding(true);
    try {
      if (remove) {
        await api(`/api/runs/${runId}`, { method: 'DELETE' });
        window.setTimeout(() => dropNote(param));
        navigate(`/admin/p/${view.presentationId}${view.slide ? `?folie=${view.slide.id}` : ''}`);
      } else {
        await api(`/api/runs/${runId}/end`, { body: {} });
        navigate(`/admin/runs/${runId}`);
      }
    } catch (err) {
      toast(errorMessage(err), 'error');
      setEnding(false);
    }
  };

  /** Ohne Netz gestartet: Es gibt noch nichts zu archivieren */
  const endLocal = async () => {
    const ok = await confirm({
      title: 'Vortrag beenden?',
      text: 'Er wurde ohne Verbindung gestartet und wird nicht archiviert.',
      confirmLabel: 'Beenden',
    });
    if (!ok) return;
    navigate(`/admin/p/${view.presentationId}`);
    // Nach dem Verlassen – sonst schriebe das Steuerpult den Merkzettel gleich wieder
    window.setTimeout(() => dropNote(param));
  };
  const end = () => (unborn ? void endLocal() : view.rehearsal ? setEndingRehearsal(true) : setEndOpen(true));
  /** Beenden – auf Wunsch mit Fotoprotokoll ohne Namen für die Teilnehmenden (der Server teilt es vor dem Ende, so erreicht der Link sie noch) */
  const finish = async (protocol: boolean) => {
    setEnding(true);
    try {
      await api(`/api/runs/${runId}/end`, { body: { protocol } });
      navigate(`/admin/runs/${runId}`);
    } catch (err) {
      toast(errorMessage(err), 'error');
      setEnding(false);
    }
  };

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} kopiert`);
    } catch {
      toast('Kopieren nicht möglich', 'error');
    }
  };

  return (
    <div className="control">
      <ConnectionBadge status={status} offline={offline} />
      {keys.help && <PresenterKeysHelp onClose={keys.closeHelp} />}
      {endingRehearsal && <EndRehearsalDialog onClose={() => setEndingRehearsal(false)} onEnd={endRehearsal} />}
      {endOpen && <EndRunDialog ending={ending} onClose={() => !ending && setEndOpen(false)} onEnd={finish} />}
      <header className="control-head" ref={trackHeadHeight}>
        {/* Zurück in den Editor – mit der gerade gezeigten Folie ausgewählt */}
        <Link
          to={`/admin/p/${view.presentationId}${view.slide ? `?folie=${view.slide.id}` : ''}`}
          className="icon-btn"
          aria-label="Zur Präsentation"
        >
          <ArrowLeft />
        </Link>
        <button
          className="icon-btn"
          onClick={() => (narrow ? setDrawer(!drawer) : setSlidesOpen(!slidesOpen))}
          aria-pressed={narrow ? drawer : slidesOpen}
          aria-label="Folienübersicht ein- oder ausblenden"
          title="Folienübersicht"
        >
          {(narrow ? drawer : slidesOpen) ? <PanelLeftClose /> : <PanelLeftOpen />}
        </button>
        <div className="grow control-title">
          <div className="control-title-row">
            <strong title={unborn ? view.run.title : `${view.run.title} – ${joinHost()} · Code ${formatCode(view.run.code)}`}>
              {view.run.title}
            </strong>
            {!ended && <OfflineStatus images={images} beamerHere={beamerHere} displays={view.displays.connected} />}
          </div>
          {/* Adresse steht auf dem Beamer und im Tooltip – hier nur der Code, der nie abgeschnitten wird */}
          <span className="small muted">
            {unborn ? (
              'Ohne Netz gestartet'
            ) : (
              <>
                Code <strong className="tabular">{formatCode(view.run.code)}</strong>
              </>
            )}
          </span>
        </div>
        {view.rehearsal && <RehearsalBadge />}
        <PresenterClock view={view} offset={offset} onReset={() => command({ action: 'timer-reset' })} />
        <PlanStatus view={view} offset={offset} />
        <SignalsBar view={view} offset={offset} command={command} />
        <HostToasts view={view} />
        <InboxButton view={view} command={command} />
        <PresenceButton view={view} offset={offset} runId={runId} />
        <DisplayStatus displays={view.displays} />
        <div className="row control-head-actions">
          {/* Beamer öffnen, Links und Einladung in einem Menü – die Kopfzeile bleibt einzeilig */}
          <button
            title="Beamer öffnen, Links und Einladung kopieren"
            className="btn btn-small"
            aria-haspopup="menu"
            aria-expanded={!!linkMenu}
            onClick={(e) => setLinkMenu(menuBelowRight(e.currentTarget))}
          >
            <Monitor /> Beamer &amp; Link <ChevronDown size={14} />
          </button>
          {!ended && (
            <button
              className="icon-btn control-end"
              onClick={end}
              disabled={ending}
              title={view.rehearsal ? 'Probelauf beenden' : 'Durchführung beenden'}
              aria-label={view.rehearsal ? 'Probelauf beenden' : 'Durchführung beenden'}
            >
              <BusyIcon busy={ending}>
                <Square fill="currentColor" />
              </BusyIcon>
            </button>
          )}
        </div>
        {linkMenu && (
          <ActionMenu
            {...linkMenu}
            onClose={() => setLinkMenu(null)}
            items={[
              {
                label: 'Beamer öffnen',
                icon: <Maximize2 />,
                run: () => window.open(displayUrl, 'slides-display', 'noopener'),
              },
              { label: 'Anzeige-Link kopieren', icon: <Copy />, run: () => void copy(displayUrl, 'Anzeige-Link') },
              ...(!ended
                ? [
                    {
                      label: 'Einladung kopieren',
                      icon: <MessageSquareShare />,
                      run: async () => {
                        try {
                          await copyInvitation(view.run.code, view.run.title);
                          toast('Einladung kopiert – im Chat (Teams, Zoom …) einfügen');
                        } catch {
                          toast('Kopieren nicht möglich', 'error');
                        }
                      },
                    },
                  ]
                : []),
              ...(!view.rehearsal
                ? [
                    {
                      label: view.handoutUrl ? 'Freigabe der Folien zurückziehen' : 'Folien & Ergebnisse freigeben',
                      icon: <Share2 />,
                      run: async () => {
                        try {
                          await api(`/api/runs/${runId}/handout`, { body: { enabled: !view.handoutUrl } });
                          toast(view.handoutUrl ? 'Freigabe zurückgezogen' : 'Folien und Ergebnisse freigegeben');
                        } catch (err) {
                          toast(errorMessage(err), 'error');
                        }
                      },
                    },
                    ...(view.handoutUrl
                      ? [
                          {
                            label: 'Freigabe ansehen',
                            icon: <ExternalLink />,
                            run: () => window.open(view.handoutUrl!, '_blank', 'noopener'),
                          },
                        ]
                      : []),
                  ]
                : []),
              {
                label: 'Anzeige-Link erneuern',
                icon: <RefreshCw />,
                run: async () => {
                  const ok = await confirm({
                    title: 'Neuen Anzeige-Link erzeugen?',
                    text: 'Geöffnete Beamer-Fenster werden getrennt, der alte Link funktioniert nicht mehr.',
                    confirmLabel: 'Erneuern',
                  });
                  if (ok) await api(`/api/runs/${runId}/display-token`, { body: {} }).catch((err) => toast(errorMessage(err), 'error'));
                },
              },
            ].slice(0, unborn ? 1 : undefined)}
          />
        )}
      </header>

      <div
        className={`control-grid ${!narrow && !slidesOpen ? 'is-slides-collapsed' : ''} ${narrow && drawer ? 'is-drawer-open' : ''}`}
        style={{ '--panel-w': `${panelWidth}px` } as CSSProperties}
      >
        {narrow && drawer && <div className="control-drawer-backdrop" onClick={() => setDrawer(false)} />}
        <aside className="control-slides" ref={slidesRef}>
          <ol>
            {view.slides.flatMap((s, i) => [
              // Abschnitt der Folienliste als Zwischenüberschrift (nur hier und im Editor)
              s.section && (
                <li key={`section-${s.id}`} className="control-section">
                  <span className="grow">{s.section}</span>
                  {sectionMinutes(view.slides, i) > 0 && <span className="small faint tabular">{sectionMinutes(view.slides, i)} Min.</span>}
                </li>
              ),
              <li key={s.id}>
                <button
                  className={`control-slide ${s.id === slide?.id ? 'is-current' : ''} ${s.skipped ? 'is-skipped' : ''}`}
                  title={s.skipped ? 'Ausgeblendet – „Weiter“ überspringt sie, Klick zeigt sie trotzdem' : undefined}
                  onClick={() => {
                    void command({ action: 'goto', slideId: s.id });
                    if (narrow) setDrawer(false);
                  }}
                  disabled={busy || ended}
                >
                  <span className="slide-num tabular">{i + 1}</span>
                  {s.thumb ? <img className="slide-thumb" src={s.thumb} alt="" loading="lazy" /> : <SlideIcon type={s.type} />}
                  <span className="grow control-slide-title">{s.headline || <em className="faint">ohne Titel</em>}</span>
                  {s.skipped && <EyeOff className="control-slide-skipped" aria-label="ausgeblendet" />}
                  {s.responses > 0 && <span className="pill tabular">{s.responses}</span>}
                </button>
              </li>,
            ])}
          </ol>
        </aside>

        <section className="control-center">
          <div
            className="preview-frame"
            // Auf Touch-Geräten: über die Vorschau wischen blättert (nicht beim Zeigen/Zeichnen oder Ordnen der Wand)
            onTouchStart={(e) => {
              const t = e.touches[0];
              swipe.current = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
            }}
            onTouchEnd={(e) => {
              const start = swipe.current;
              const t = e.changedTouches[0];
              swipe.current = null;
              if (!start || !t || tool !== 'none' || slide?.type === 'board' || ended) return;
              const dx = t.clientX - start.x;
              if (Math.abs(dx) > 60 && Math.abs(t.clientY - start.y) < 40) step(dx < 0 ? 1 : -1);
            }}
          >
            <Stage
              // Du siehst die Folie weiter – nur der Beamer ist dunkel (Hinweis unten)
              view={blank ? { ...view.display, blank: null } : view.display}
              offset={offset}
              // Kartenwand direkt in der Vorschau ordnen (nicht, solange gezeigt oder gezeichnet wird)
              onBoard={
                slide?.type === 'board' && tool === 'none' && !ended
                  ? (op) => command({ action: 'board', slideId: slide.id, op })
                  : undefined
              }
              overlay={
                <>
                  <InkOverlay ink={ink} />
                  <InkInput tool={tool} send={sendInk} />
                  {blank && (
                    <button className={`blank-badge is-${blank}`} onClick={() => command({ action: 'blank', mode: null })}>
                      {/* Eigener Grund, damit der Hinweis über der durchscheinenden Folie lesbar bleibt */}
                      <span
                        style={{
                          padding: '10px 16px',
                          borderRadius: 'var(--radius-s)',
                          background: blank === 'black' ? '#000' : '#fff',
                        }}
                      >
                        {blank === 'black' ? 'Beamer schwarz' : 'Beamer weiß'}
                        <br />
                        <span className="small">
                          Folie wieder zeigen: {touch ? 'hier tippen' : `hier klicken, Taste ${blank === 'black' ? 'B' : 'W'} oder Esc`}
                          {blankNext && (
                            <>
                              <br />
                              „Weiter“ geht {blankNext}
                            </>
                          )}
                        </span>
                      </span>
                    </button>
                  )}
                  {view.rejoin && !blank && (
                    // Liegt über der Stelle, an der der Beamer den QR-Code zeigt (oben rechts) – ein Klick blendet ihn für diese Durchführung aus
                    <button
                      className="rejoin-hide"
                      onClick={() => command({ action: 'rejoin-hint', enabled: false })}
                      title={`${view.rejoinHint?.lost === 1 ? '1 Person hat' : `${view.rejoinHint?.lost ?? 0} Personen haben`} die Verbindung verloren – der Beamer zeigt den QR-Code zum Wiedereinstieg. Wieder einschalten im Reiter Beamer.`}
                    >
                      <EyeOff /> QR-Code ausblenden
                    </button>
                  )}
                </>
              }
            />
          </div>
          <div className="control-nav">
            <button
              className="btn btn-large"
              onClick={() => step(-1)}
              disabled={ended || (!roundBack && !canStep(view, -1) && build === 0)}
              aria-label={roundBack ? 'Vorige Person' : 'Zurück'}
              title={roundBack ? 'Vorige Person der Runde' : undefined}
            >
              <ChevronLeft />
            </button>
            <span className="control-pos">
              <span className="tabular muted">
                {view.slideIndex + 1} / {view.slideCount}
              </span>
              {builds > 0 && (
                <span className="small faint tabular" title="Aufgedeckte Animationsschritte dieser Folie">
                  Animation {build} / {builds}
                </span>
              )}
            </span>
            <button
              className="btn btn-large btn-ink control-next"
              onClick={() => step(1)}
              disabled={ended || (!round && !quizLabel && !canStep(view, 1) && build >= builds)}
              aria-label={
                round
                  ? roundNext
                    ? `Nächste Person: ${roundNext}`
                    : 'Runde beenden'
                  : (quizLabel ?? (build < builds ? 'Nächste Animation' : 'Nächste Folie'))
              }
              title={
                round
                  ? 'Runde reihum läuft – Weiter (auch Presenter und Pfeiltasten) ruft die nächste Person auf'
                  : quizLabel
                    ? 'Weiter (auch Presenter und Pfeiltasten) führt erst durch die Folie, dann zur nächsten'
                    : blank && blankNext
                      ? `Beendet das ${blankName} und geht ${blankNext}`
                      : undefined
              }
            >
              {round ? (
                roundNext ? (
                  <span className="control-next-name">Weiter: {roundNext}</span>
                ) : (
                  'Runde beenden'
                )
              ) : (
                (quizLabel ?? 'Weiter')
              )}{' '}
              <ChevronRight />
            </button>
          </div>
          {/* Steuerung nach Aufgaben gruppiert: Beamer, Folie, Zeigen, Timer, Teilen */}
          {/* Steuerung in Reitern, damit alles ohne Scrollen erreichbar bleibt */}
          <div className="control-tabs segmented" role="tablist" aria-label="Steuerung">
            {CONTROL_TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
                {t.label}
                {busyTabs[t.id] && <span className="control-tab-dot" aria-label="aktiv" />}
              </button>
            ))}
          </div>
          <div className="control-groups" role="tabpanel">
            {tab === 'beamer' && (
              <>
                <ControlGroup label="Beamer">
                  <button
                    title="Ergebnisse auf dem Beamer aus- oder einblenden (Taste E)"
                    className={`btn btn-small ${view.resultsVisible ? '' : 'btn-on'}`}
                    aria-pressed={!view.resultsVisible}
                    onClick={() => command({ action: 'results', visible: !view.resultsVisible })}
                  >
                    {view.resultsVisible ? <EyeOff /> : <Eye />} {view.resultsVisible ? 'Ergebnisse verbergen' : 'Ergebnisse zeigen'}
                  </button>
                  <button
                    title="QR-Code und Code groß auf dem Beamer (Taste J)"
                    className={`btn btn-small ${view.showJoin ? 'btn-on' : ''}`}
                    aria-pressed={view.showJoin}
                    onClick={() => command({ action: 'join', visible: !view.showJoin })}
                  >
                    <QrIcon /> {view.showJoin ? 'Beitritt ausblenden' : 'Beitritt zeigen'}
                  </button>
                  {view.rejoinHint && (
                    <button
                      className={`btn btn-small ${view.rejoinHint.enabled ? 'btn-on' : ''}`}
                      aria-pressed={view.rejoinHint.enabled}
                      onClick={() => command({ action: 'rejoin-hint', enabled: !view.rejoinHint!.enabled })}
                      title={
                        view.rejoinHint.enabled
                          ? 'Verlieren mehrere die Verbindung, zeigt der Beamer klein QR-Code und Code in der Ecke – klicken, um das für diese Durchführung abzuschalten'
                          : 'Für diese Durchführung aus – klicken, um den QR-Code bei Verbindungsabbrüchen wieder zu erlauben'
                      }
                    >
                      <QrIcon />{' '}
                      {view.rejoin
                        ? 'QR-Code in der Ecke ausblenden'
                        : view.rejoinHint.enabled
                          ? 'QR-Code bei Abbrüchen: an'
                          : 'QR-Code bei Abbrüchen: aus'}
                    </button>
                  )}
                  <button
                    className={`btn btn-small ${view.display.anonymous ? 'btn-on' : ''}`}
                    aria-pressed={!!view.display.anonymous}
                    onClick={() => command({ action: 'anonymous', enabled: !view.display.anonymous })}
                    title={
                      view.display.anonymous
                        ? 'Der Beamer zeigt keine Teilnehmerzahl und keine Namen (Platzhalter „Person n“) – klicken, um Namen wieder zu zeigen'
                        : 'Klicken, um auf dem Beamer Teilnehmerzahl und Namen auszublenden (nur diese Durchführung)'
                    }
                  >
                    <EyeOff /> {view.display.anonymous ? 'Anonym: an' : 'Anonym: aus'}
                  </button>
                  <span className="segmented" role="group" aria-label="Bildschirm abdunkeln">
                    <button
                      aria-pressed={blank === 'black'}
                      onClick={() => command({ action: 'blank', mode: blank === 'black' ? null : 'black' })}
                      title={blank === 'black' ? 'Folie wieder zeigen (Taste B oder Esc)' : 'Schwarzbild (Taste B oder .)'}
                    >
                      <Square size={15} fill="currentColor" /> Schwarz
                    </button>
                    <button
                      aria-pressed={blank === 'white'}
                      onClick={() => command({ action: 'blank', mode: blank === 'white' ? null : 'white' })}
                      title={blank === 'white' ? 'Folie wieder zeigen (Taste W oder Esc)' : 'Weißbild (Taste W oder ,)'}
                    >
                      <Square size={15} /> Weiß
                    </button>
                  </span>
                  {view.spotlight && (
                    <button className="btn btn-small btn-on" onClick={() => command({ action: 'spotlight', postId: null })}>
                      <X /> Großansicht beenden
                    </button>
                  )}
                </ControlGroup>
                {slide && isInteractive(slide.type) && (
                  <ControlGroup label="Folie">
                    <button
                      title={
                        view.locked ? 'Antworten wieder annehmen (Taste S)' : 'Keine weiteren Antworten auf dieser Folie annehmen (Taste S)'
                      }
                      className={`btn btn-small ${view.locked ? 'btn-on' : ''}`}
                      aria-pressed={view.locked}
                      onClick={() => command({ action: 'lock', slideId: slide.id, locked: !view.locked })}
                    >
                      {view.locked ? <LockOpen /> : <Lock />} {view.locked ? 'Antworten wieder öffnen' : 'Antworten schließen'}
                    </button>
                  </ControlGroup>
                )}
                <ControlGroup label="Zeigen">
                  <span className="segmented" role="group" aria-label="Zeigen und Zeichnen">
                    <button aria-pressed={tool === 'none'} onClick={() => setTool('none')} title="Normal">
                      <MousePointer2 size={15} /> Aus
                    </button>
                    <button aria-pressed={tool === 'pointer'} onClick={() => setTool('pointer')} title="Laserpointer auf dem Beamer">
                      <Crosshair size={15} /> Laser
                    </button>
                    <button aria-pressed={tool === 'pen'} onClick={() => setTool('pen')} title="Auf die Folie zeichnen">
                      <PenLine size={15} /> Stift
                    </button>
                  </span>
                  <button
                    className="icon-btn"
                    onClick={() => sendInk({ type: 'clear' })}
                    disabled={ink.strokes.length === 0}
                    title="Zeichnung löschen"
                    aria-label="Zeichnung löschen"
                  >
                    <Eraser />
                  </button>
                </ControlGroup>
              </>
            )}
            {tab === 'time' && (
              <>
                <ControlGroup label="Timer">
                  <CountdownControl view={view} offset={offset} command={command} />
                  <AutoCountdownToggle view={view} command={command} />
                </ControlGroup>
                <ControlGroup label="Pause">
                  <PauseControl view={view} offset={offset} command={command} />
                </ControlGroup>
              </>
            )}
            {tab === 'moderation' && (
              <>
                <ControlGroup label="Rundruf">
                  <AnnounceControl view={view} command={command} offset={offset} disabled={ended} />
                </ControlGroup>
                <PickerControl view={view} command={command} busy={busy || ended} />
                <TurnsPanel view={view} command={command} busy={busy || ended} />
                {hasTeams(view) && (
                  <ControlGroup label="Gruppen">
                    <CallbackControl view={view} command={command} offset={offset} />
                  </ControlGroup>
                )}
                {!hasTeams(view) && (
                  <p className="small faint">Der Sammelruf „Alle zurück ins Plenum“ erscheint, sobald Gruppen gebildet sind.</p>
                )}
                {view.rehearsal && !offline && !ended && (
                  <ControlGroup label="Probelauf">
                    <RehearsalControls runId={runId} view={view} />
                  </ControlGroup>
                )}
              </>
            )}
          </div>
        </section>

        {!narrow && <PanelResizer width={panelWidth} onWidth={setPanelWidth} />}
        <PresenterSidebar view={view} build={build} builds={builds}>
          {slide && !offline && <LiveRunNote runId={runId} slideId={slide.id} />}
          {/* Bietet die Folie einen Hauptschritt an (btn-primary), tritt „Weiter“ zurück – siehe .control-next */}
          {offline ? (
            <OfflineNotice unborn={unborn} blocked={blocked} onTakeOver={takeOver} />
          ) : slide ? (
            <div className="control-slide-actions">
              <Panel view={view} command={command} busy={busy} />
            </div>
          ) : (
            <p className="muted">Keine Folie ausgewählt.</p>
          )}
        </PresenterSidebar>
      </div>
    </div>
  );
}

type Cmd = (cmd: HostCommand) => Promise<void>;

function Panel({ view, command, busy }: { view: HostView; command: Cmd; busy: boolean }) {
  const confirm = useConfirm();
  const slide = view.slide!;
  const clear = () => {
    const question =
      slide.type === 'board'
        ? {
            collect: 'Alle Karten dieser Folie löschen?',
            cluster: 'Alle Gruppen dieser Wand auflösen? Die Karten kommen zurück in die Ablage.',
            place: 'Alle Zuordnungen dieser Folie zurücksetzen?',
            dots: 'Alle Punkte dieser Folie löschen?',
            rate: 'Alle Bewertungen dieser Folie löschen?',
            choose: 'Alle Stimmen und Festlegungen dieser Folie löschen?',
            table: 'Alle Zeilen der Tabelle löschen?',
          }[slide.config.mode]
        : slide.type === 'qa'
          ? 'Alle Fragen dieser Durchführung löschen? Sie verschwinden von allen Fragen-Folien.'
          : 'Alle Antworten dieser Folie in dieser Durchführung löschen?';
    void confirm({ title: question, confirmLabel: 'Löschen', danger: true }).then((ok) => {
      if (ok) void command({ action: 'clear-responses', slideId: slide.id });
    });
  };

  switch (slide.type) {
    case 'join':
      return (
        <div className="stack">
          <h3>Beitritt</h3>
          <p className="muted small">
            <span className="tabular">{view.participants}</span> {view.participants === 1 ? 'ist' : 'sind'} verbunden. Mit „Weiter“ geht es
            los.
          </p>
        </div>
      );

    case 'podium': {
      const places = view.display.podium?.places ?? [];
      const steps = slide.config.reveal ? places.length : 0;
      const shown = places.filter((p) => p !== null).length;
      return (
        <div className="stack">
          <h3>Quiz-Finale</h3>
          <p className="muted small">
            {view.leaderboard.length === 0
              ? 'Noch keine Punkte – die Rangliste entsteht aus den Quizfragen dieser Durchführung.'
              : steps === 0
                ? 'Alle Plätze stehen auf dem Beamer.'
                : shown >= steps
                  ? 'Alle Plätze aufgedeckt. „Weiter“ geht zur nächsten Folie.'
                  : `„Weiter“ deckt die nächste Stufe des Treppchens auf (${shown} von ${steps} aufgedeckt).`}
          </p>
          <Leaderboard view={view} />
        </div>
      );
    }

    case 'image':
    case 'content':
      return (
        <div className="stack">
          <h3>{slide.type === 'image' ? 'Folie' : 'Textfolie'}</h3>
          <p className="muted small">Hier gibt es nichts zu steuern. Mit „Weiter“ geht es zur nächsten Folie.</p>
        </div>
      );

    case 'sentence': {
      const s = view.sentence!;
      const words = s.words ?? [];
      const top = topWords(words);
      return (
        <div className="stack">
          <div className="row-between">
            <h3>Runde {s.round}</h3>
            <span className="pill tabular">{counted(view.answers, 'Wort', 'Wörter')}</span>
          </div>
          <p className="sentence-preview">{s.text}</p>
          {s.done ? (
            <button className="btn" onClick={() => command({ action: 'sentence-done', slideId: slide.id, done: false })}>
              <RotateCcw /> Weiterschreiben
            </button>
          ) : (
            <>
              <button
                className="btn"
                onClick={() => command({ action: 'sentence-reveal', slideId: slide.id, revealed: !s.revealed })}
                disabled={busy}
              >
                {s.revealed ? <EyeOff /> : <Eye />} {s.revealed ? 'Antworten ausblenden' : 'Antworten einblenden'}
              </button>
              {top.length > 0 && (
                <div className="stack-s">
                  <span className="label">{top.length > 1 ? 'Gleichstand – wähle ein Wort' : 'Häufigstes Wort'}</span>
                  <div className="row">
                    {top.map((w) => (
                      <button
                        key={w.key}
                        className="btn"
                        disabled={busy}
                        onClick={() => command({ action: 'sentence-append', slideId: slide.id, word: w.word })}
                      >
                        „{w.word}“ anhängen
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {words.length > 0 && (
                <ul className="word-table">
                  {words.slice(0, 30).map((w) => (
                    <li key={w.key}>
                      <span className="grow">{w.word}</span>
                      <span className="tabular faint">{w.count}×</span>
                      <button
                        className="btn btn-small btn-ghost"
                        disabled={busy}
                        onClick={() => command({ action: 'sentence-append', slideId: slide.id, word: w.word })}
                      >
                        anhängen
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <AppendOwn onAppend={(word) => command({ action: 'sentence-append', slideId: slide.id, word })} />
            </>
          )}
          <div className="row panel-footer">
            <button
              title="Zuletzt angehängtes Wort wieder entfernen"
              className="btn btn-small"
              disabled={busy || s.text === ''}
              onClick={() => command({ action: 'sentence-undo', slideId: slide.id })}
            >
              <Undo2 /> Letztes Wort zurück
            </button>
            {!s.done && (
              <button className="btn btn-small" onClick={() => command({ action: 'sentence-done', slideId: slide.id, done: true })}>
                <Check /> Satz fertig
              </button>
            )}
            <button
              className="btn btn-small btn-danger"
              onClick={async () =>
                (await confirm({ title: 'Satz auf den Anfang zurücksetzen?', confirmLabel: 'Zurücksetzen', danger: true })) &&
                command({ action: 'sentence-reset', slideId: slide.id })
              }
            >
              <RotateCcw /> Neu beginnen
            </button>
          </div>
        </div>
      );
    }

    case 'quiz': {
      const q = view.quiz!;
      return (
        <div className="stack">
          <div className="row-between">
            <h3>Quiz</h3>
            <span className="pill tabular">{counted(view.answers, 'Antwort', 'Antworten')}</span>
          </div>
          <div className="row">
            {q.phase === 'ready' && (
              <button className="btn btn-primary" onClick={() => command({ action: 'quiz-start', slideId: slide.id })} disabled={busy}>
                <Play /> Frage starten ({slide.config.timeLimit} s)
              </button>
            )}
            {q.phase === 'open' && (
              <button
                title="Frage sofort schließen – aufgelöst wird erst danach"
                className="btn btn-primary"
                onClick={() => command({ action: 'quiz-close', slideId: slide.id })}
                disabled={busy}
              >
                <Square /> Zeit stoppen
              </button>
            )}
            {q.phase === 'closed' && !q.revealed && (
              <button
                title="Richtige Antwort und Ergebnis zeigen"
                className="btn btn-primary"
                onClick={() => command({ action: 'quiz-reveal', slideId: slide.id })}
                disabled={busy}
              >
                <Check /> Auflösen
              </button>
            )}
            {q.revealed && (
              <button
                title="Rangliste auf dem Beamer (Taste R)"
                className={`btn ${view.state.leaderboard ? 'btn-on' : ''}`}
                aria-pressed={view.state.leaderboard}
                onClick={() => command({ action: 'leaderboard', visible: !view.state.leaderboard })}
              >
                <Trophy /> {view.state.leaderboard ? 'Rangliste ausblenden' : 'Rangliste zeigen'}
              </button>
            )}
          </div>
          {view.results && <SlideResultsView slide={slide} results={view.results} />}
          <Leaderboard view={view} />
          <div className="row panel-footer">
            <button
              className="btn btn-small btn-danger"
              onClick={async () =>
                (await confirm({
                  title: 'Quizfrage zurücksetzen?',
                  text: 'Alle Antworten dazu werden gelöscht.',
                  confirmLabel: 'Zurücksetzen',
                  danger: true,
                })) && command({ action: 'clear-responses', slideId: slide.id })
              }
            >
              <RotateCcw /> Frage zurücksetzen
            </button>
          </div>
        </div>
      );
    }

    case 'qa':
    case 'brainstorm':
    case 'pinboard':
    case 'open':
      return <PostPanel view={view} command={command} onClear={clear} />;

    case 'board':
      if (slide.config.mode === 'collect') return <PostPanel view={view} command={command} onClear={clear} />;
      return <BoardPanel view={view} command={command} busy={busy} onClear={clear} />;

    case 'teams':
      return <TeamsPanel key={slide.id} view={view} command={command} busy={busy} />;

    case 'download':
      return <DownloadRelease view={view} slide={slide} command={command} busy={busy} />;

    case 'tasks':
      return <TasksPanel view={view} slide={slide} command={command} busy={busy} />;

    case 'pause':
      return (
        <div className="stack">
          <h3>Pause</h3>
          <p className="small muted">
            {view.state.pause
              ? 'Läuft – verlängern oder beenden unten bei „Pause“. Weiterblättern beendet sie ebenfalls.'
              : `Beendet. Neu starten mit ${counted(slide.config.minutes, 'Minute', 'Minuten')}:`}
          </p>
          {!view.state.pause && (
            <button
              className="btn btn-small"
              onClick={() => command({ action: 'pause-start', seconds: slide.config.minutes * 60, question: slide.config.question })}
            >
              Pause erneut starten
            </button>
          )}
        </div>
      );

    default:
      return (
        <div className="stack">
          <div className="row-between">
            <h3>Ergebnisse</h3>
            <span className="pill tabular">{counted(view.answers, 'Antwort', 'Antworten')}</span>
          </div>
          {view.results && view.answers > 0 ? (
            <SlideResultsView slide={slide} results={view.results} />
          ) : (
            <p className="muted small">Noch keine Antworten.</p>
          )}
          <div className="row panel-footer">
            <button className="btn btn-small btn-danger" onClick={clear} disabled={view.answers === 0}>
              <MessageSquareOff /> Antworten löschen
            </button>
          </div>
        </div>
      );
  }
}

function AppendOwn({ onAppend }: { onAppend: (word: string) => void }) {
  const [word, setWord] = useState('');
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (word.trim()) {
          onAppend(word.trim());
          setWord('');
        }
      }}
    >
      <input
        className="input grow"
        placeholder="Eigenes Wort"
        aria-label="Eigenes Wort oder Satzzeichen"
        value={word}
        onChange={(e) => setWord(e.target.value)}
        maxLength={60}
      />
      <button className="btn" disabled={!word.trim()}>
        Anhängen
      </button>
    </form>
  );
}

function Leaderboard({ view }: { view: HostView }) {
  if (view.leaderboard.length === 0) return null;
  return (
    <div className="stack-s">
      <span className="label">Rangliste ({view.leaderboard.length})</span>
      <ol className="word-table">
        {view.leaderboard.slice(0, 10).map((e) => (
          <li key={e.participantId}>
            <span className="tabular faint" style={{ minWidth: '2ch' }}>
              {e.rank}.
            </span>
            <span className="grow">{e.name}</span>
            <span className="tabular">{e.points.toLocaleString('de-DE')}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function PostPanel({ view, command, onClear }: { view: HostView; command: Cmd; onClear: () => void }) {
  const slide = view.slide!;
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const pending = view.posts.filter((p) => p.status === 'pending');
  const visible = view.posts.filter((p) => p.status === 'visible');
  const rest = view.posts.filter((p) => p.status === 'answered' || p.status === 'hidden');
  const columns = slide.type === 'pinboard' ? slide.config.columns : slide.type === 'board' ? slide.config.tags : null;

  return (
    <div className="stack">
      <div className="row-between">
        <h3>{slide.type === 'qa' ? 'Fragen' : slide.type === 'board' ? 'Karten' : 'Beiträge'}</h3>
        <div className="segmented">
          <button aria-pressed={filter === 'open'} onClick={() => setFilter('open')}>
            Aktuell
          </button>
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
            Alle ({view.posts.length})
          </button>
        </div>
      </div>
      {view.posts.length === 0 && <p className="muted small">Noch keine Beiträge.</p>}

      {pending.length > 0 && (
        <div className="stack-s">
          <span className="label">Warten auf Freigabe ({pending.length})</span>
          <ul className="mod-list">
            {pending.map((p) => (
              <ModItem key={p.id} post={p} command={command} spotlight={view.state.spotlight} columns={columns} />
            ))}
          </ul>
        </div>
      )}
      {visible.length > 0 && (
        <div className="stack-s">
          <span className="label">Sichtbar ({visible.length})</span>
          <ul className="mod-list">
            {visible.map((p) => (
              <ModItem key={p.id} post={p} command={command} spotlight={view.state.spotlight} columns={columns} qa={slide.type === 'qa'} />
            ))}
          </ul>
        </div>
      )}
      {filter === 'all' && rest.length > 0 && (
        <div className="stack-s">
          <span className="label">Beantwortet & ausgeblendet ({rest.length})</span>
          <ul className="mod-list">
            {rest.map((p) => (
              <ModItem key={p.id} post={p} command={command} spotlight={view.state.spotlight} columns={columns} />
            ))}
          </ul>
        </div>
      )}
      <div className="row panel-footer">
        <button className="btn btn-small btn-danger" onClick={onClear} disabled={view.posts.length === 0}>
          <MessageSquareOff /> Alle löschen
        </button>
      </div>
    </div>
  );
}

/** Vortragsdauer, Ziel-Dauer und Uhrzeit für die Referentenansicht. */
function PresenterClock({ view, offset, onReset }: { view: HostView; offset: number; onReset: () => void }) {
  const confirm = useConfirm();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const start = view.state.timerStartedAt ?? view.startedAt;
  const elapsed = Math.max(0, now + offset - start);
  const minutes = Math.floor(elapsed / 60000);
  const seconds = Math.floor((elapsed % 60000) / 1000);
  const over = view.targetMinutes !== null && elapsed > view.targetMinutes * 60000;
  return (
    <span className={`presenter-clock ${over ? 'is-over' : ''}`}>
      <button
        className="clock-timer tabular"
        onClick={async () => (await confirm({ title: 'Vortragszeit auf 0 setzen?', confirmLabel: 'Zurücksetzen' })) && onReset()}
        title="Vortragszeit – klicken zum Zurücksetzen"
      >
        <Timer size={15} />
        {minutes}:{String(seconds).padStart(2, '0')}
        {view.targetMinutes !== null && <span className="faint"> / {view.targetMinutes}:00</span>}
      </button>
      <span className="clock-now tabular" title="Uhrzeit">
        {new Date(now).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
      </span>
    </span>
  );
}

/** Höchstens so viele Namen als Chips – darüber „+ n weitere“ */
const MAX_NAME_CHIPS = 24;

/**
 * Wer hat die Unterlagen dieser Folie geöffnet (Antippen auf dem Handy – nicht, ob der Download fertig wurde):
 * je Eintrag die Zahl, darunter Namen als Chips – geöffnet mit Haken, noch nicht (verbunden) blass.
 */
/** Unterlagen freigeben/zurücknehmen (Datei- und Aufgaben-Folie) mit „Wer hat geöffnet“ */
function DownloadRelease({
  view,
  slide,
  command,
  busy,
  primary = true,
}: {
  view: HostView;
  slide: Extract<Slide, { type: 'download' | 'tasks' }>;
  command: Cmd;
  busy: boolean;
  /** Freigeben als Hauptschritt der Folie (bei Aufgaben ist es „Phasen starten“) */
  primary?: boolean;
}) {
  const released = view.state.downloads?.includes(slide.id) ?? false;
  const count = slide.config.files.length + slide.config.links.length;
  const toggle = (next: boolean) => command({ action: 'downloads', slideId: slide.id, released: next });
  return (
    <div className="stack download-panel">
      <div className="row-between">
        <h3>Dateien</h3>
        {count > 0 && (
          <span className={`pill download-state ${released ? 'is-released' : ''}`}>
            {released ? (
              <>
                <Check aria-hidden /> freigegeben
              </>
            ) : (
              'nicht freigegeben'
            )}
          </span>
        )}
      </div>
      {count > 0 && (
        <ul className="download-open-list">
          {/* Die Moderation kommt immer an alle Dateien – auch vor der Freigabe */}
          {slide.config.files.map((f) => (
            <li key={f.id}>
              <a
                className="grow download-open-name"
                href={fileUrl(f.id, f.name, canOpenInBrowser(f.name))}
                target="_blank"
                rel="noreferrer"
                title={`${f.name} öffnen`}
              >
                {f.name}
              </a>
              <span className="small faint tabular">{formatBytes(f.size)}</span>
              {/* PDFs: bei den Teilnehmenden im Browser öffnen oder herunterladen (gilt sofort, auch nach der Freigabe) */}
              {canOpenInBrowser(f.name) && (
                <FileOpenSelect
                  file={f}
                  disabled={busy}
                  onChange={(open) => command({ action: 'file-open', slideId: slide.id, fileId: f.id, open })}
                />
              )}
              <a
                className="icon-btn"
                href={fileUrl(f.id, f.name)}
                download={f.name}
                aria-label={`${f.name} herunterladen`}
                title="Herunterladen"
              >
                <Download />
              </a>
            </li>
          ))}
          {slide.config.links.map((l, i) => (
            <li key={`${l.url}-${i}`}>
              <a className="grow download-open-name" href={l.url} target="_blank" rel="noreferrer" title={l.url}>
                {l.label}
              </a>
              <ExternalLink className="download-open-link" aria-hidden />
            </li>
          ))}
        </ul>
      )}
      {count === 0 ? (
        <p className="small muted">Diese Folie hat noch keine Dateien oder Links – im Editor hinzufügen.</p>
      ) : released ? (
        <>
          <p className="small muted">Bei allen Teilnehmenden oben unter „Dateien“ – auch auf den folgenden Folien.</p>
          <div className="row">
            <button
              className="btn btn-small btn-ghost"
              disabled={busy}
              title="Blendet „Dateien“ bei den Teilnehmenden aus – schon geladene Dateien und weitergegebene Links bleiben nutzbar"
              onClick={() => toggle(false)}
            >
              <Undo2 /> Freigabe zurücknehmen
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="small muted">
            {count === 1 ? 'Ein Eintrag' : `${count} Einträge`} – nach der Freigabe bei allen Teilnehmenden oben unter „Dateien“.
          </p>
          <button
            title="Zeigt die Dateien bei allen Teilnehmenden"
            className={`btn ${primary ? 'btn-primary' : ''}`}
            disabled={busy}
            onClick={() => toggle(true)}
          >
            <Download /> Freigeben
          </button>
        </>
      )}
      <DownloadOpened view={view} slideId={slide.id} />
    </div>
  );
}

/**
 * Aufgaben: Unteraufgaben mit der laufenden hervorgehoben, Phasen starten bzw. weiterschalten,
 * Gruppen mit ihrer Aufgabe und die Freigabe der Unterlagen.
 */
function TasksPanel({
  view,
  slide,
  command,
  busy,
}: {
  view: HostView;
  slide: Extract<Slide, { type: 'tasks' }>;
  command: Cmd;
  busy: boolean;
}) {
  const [offset] = useState(() => view.serverTime - Date.now());
  const now = useServerNow(offset, view.countdown?.slideId === slide.id);
  // Abgelaufen zählt nicht als laufend – dann lässt sich neu starten
  const step = currentTaskStep(slide.id, view.countdown, now);
  const running = !!step && !step.done;
  const groups = view.taskGroups ?? null;
  const { files, links } = slide.config;
  const groupTasks = usesGroups(slide.config) ? slide.config.groupTasks : [];
  return (
    <div className="stack">
      <div className="row-between">
        <h3>Unteraufgaben</h3>
        {running ? (
          <button
            title="Laufende Unteraufgabe beenden, die nächste beginnt sofort"
            className="btn btn-small"
            disabled={busy}
            onClick={() => command({ action: 'countdown-skip' })}
          >
            <SkipForward /> Nächste Unteraufgabe
          </button>
        ) : (
          <button
            title="Countdown durch alle Unteraufgaben starten (Taste T)"
            className="btn btn-primary btn-small"
            disabled={busy}
            onClick={() => command({ action: 'countdown-slide', slideId: slide.id })}
          >
            <Play /> Phasen starten
          </button>
        )}
      </div>
      <TaskSteps
        slideId={slide.id}
        steps={slide.config.steps}
        countdown={view.countdown}
        offset={offset}
        counts={view.taskProgress?.steps}
      />
      <TaskHelpList view={view} slideId={slide.id} command={command} offset={offset} />
      {view.taskProgress && <TaskFinished progress={view.taskProgress} />}
      {view.taskOpen && view.taskOpen.length > 0 && (
        <section className="task-finished">
          <h2 className="tasks-section-title">
            Noch nicht fertig <span className="tabular">{view.taskOpen.length}</span>
          </h2>
          <ul className="task-open-names">
            {view.taskOpen.map((p, i) => (
              <li key={`${p.name}-${i}`}>
                {p.name}{' '}
                <span className="faint tabular">
                  {p.done}/{slide.config.steps.length}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(groupTasks.length > 0 || groups?.some((g) => g.place || g.memberRoles?.some((r) => r.length > 0))) &&
        (groups ? (
          <div className="stack-s">
            <span className="label">{groupTasks.length > 0 ? 'Aufgaben der Gruppen' : 'Gruppen'}</span>
            <ul className="task-groups">
              {openGroupsFirst(groups).map((g) => (
                <li key={g.name}>
                  <span className="task-group-name">
                    {g.name}
                    {g.task ? ':' : ''}
                  </span>{' '}
                  {g.task && (
                    <GroupTaskText
                      lines={3}
                      text={g.index === undefined ? g.task : groupTask({ ...slide.config, groupTasks }, g.index, step?.index ?? 0)}
                    />
                  )}
                  {g.place && (
                    <span className="task-group-place">
                      <TaskPlace place={g.place} />
                    </span>
                  )}
                  <span className="task-group-members">
                    {g.members.length === 0
                      ? 'noch niemand'
                      : !isCheckable(slide.config)
                        ? withRoles(g)
                        : g.stepsDone !== undefined
                          ? `${g.stepsDone} von ${slide.config.steps.length} Unteraufgaben · ${withRoles(g)}`
                          : `${g.finished} von ${g.members.length} fertig${g.finishedNames.length > 0 ? `: ${g.finishedNames.join(', ')}` : ''} · ${withRoles(g)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="stack-s">
            <span className="label">Aufgaben der Gruppen</span>
            <ul className="task-groups">
              {groupTasks.map((_, i) => (
                <li key={i}>
                  <span className="task-group-name">Gruppe {i + 1}:</span>{' '}
                  <GroupTaskText lines={3} text={groupTask({ ...slide.config, groupTasks }, i, step?.index ?? 0)} />
                </li>
              ))}
            </ul>
            <p className="small muted">Ohne Einteilung davor sehen alle diese Liste – die Gruppen finden sich im Raum.</p>
          </div>
        ))}
      {files.length + links.length > 0 && <DownloadRelease view={view} slide={slide} command={command} busy={busy} primary={false} />}
      {usesGroups(slide.config) && hasTeams(view) && (
        <div className="stack-s">
          <span className="label">Sammelruf</span>
          <CallbackControl view={view} command={command} offset={offset} />
        </div>
      )}
    </div>
  );
}

/** Mitglieder mit ihren Rollen: „Anna (Moderation), Ben“ */
const withRoles = (g: TaskGroupView) =>
  g.members.map((m, i) => (g.memberRoles?.[i]?.length ? `${m} (${g.memberRoles[i]!.join(', ')})` : m)).join(', ');

/** Ziel einer Unterlage der Aufgaben-Folie, kurz: „G2 · ab Unteraufgabe 3“ */
function targetLabel(item: { group: number | null; step: number | null }): string | null {
  const parts = [item.group !== null && `G${item.group + 1}`, item.step !== null && `ab Unteraufgabe ${item.step + 1}`].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function DownloadOpened({ view, slideId }: { view: HostView; slideId: number }) {
  const stats = view.downloads.find((d) => d.slideId === slideId);
  if (!stats) return null;
  const openedBy = new Set(stats.people.map((p) => p.name));
  const missing = view.presence.people.filter((p) => p.status !== 'offline' && !openedBy.has(p.name));
  const chips = [
    ...stats.people.map((p) => ({ name: p.name, opened: true, title: `${p.items} von ${stats.items.length} geöffnet` })),
    ...missing.map((p) => ({ name: p.name, opened: false, title: `Noch nichts geöffnet (${PRESENCE_LABELS[p.status]})` })),
  ];
  const shown = chips.slice(0, MAX_NAME_CHIPS);
  return (
    <section className="download-opened" aria-label="Geöffnet">
      <div className="row-between">
        <span
          className="control-group-label"
          title="Gezählt wird das Antippen bzw. Anklicken bei den Teilnehmenden, nicht ob der Download fertig wurde"
        >
          Geöffnet
        </span>
        <span className="small muted">
          <strong className="tabular">{stats.total}</strong> {stats.total === 1 ? 'Person' : 'Personen'}
        </span>
      </div>
      <ul className="download-opened-items">
        {stats.items.map((item, i) => (
          <li key={i}>
            {item.kind === 'file' ? <FileText aria-hidden /> : <Link2 aria-hidden />}
            <span className="grow" title={item.label}>
              {item.label}
              {targetLabel(item) && <span className="small faint"> · {targetLabel(item)}</span>}
            </span>
            <span className="tabular">{item.count}</span>
          </li>
        ))}
      </ul>
      {(chips.length > 0 || stats.unnamed > 0) && (
        <ul className="name-chips" aria-label="Personen">
          {shown.map((c, i) => (
            <li key={`${c.name}-${i}`} className={c.opened ? 'is-done' : ''} title={c.title}>
              {c.opened && <Check aria-hidden />}
              {c.name}
            </li>
          ))}
          {chips.length > shown.length && <li className="is-more">+ {chips.length - shown.length} weitere</li>}
          {stats.unnamed > 0 && (
            <li className="is-more">
              + {stats.unnamed} ohne Namen <Check aria-hidden />
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

const CONTROL_TABS = [
  { id: 'beamer', label: 'Beamer' },
  { id: 'time', label: 'Zeit' },
  { id: 'moderation', label: 'Moderation' },
] as const;
type ControlTab = (typeof CONTROL_TABS)[number]['id'];

function ControlGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="control-group" role="group" aria-label={label}>
      <span className="control-group-label">{label}</span>
      <div className="control-group-items">{children}</div>
    </div>
  );
}

/**
 * Automatischer Start von Phasen/Soll-Dauer beim Öffnen einer Folie – nur sichtbar,
 * wenn die Präsentation solche Folien hat. Gilt für diese Durchführung; je Folie
 * stellt man es im Editor ein.
 */
function AutoCountdownToggle({ view, command }: { view: HostView; command: Cmd }) {
  const autoSlides = view.slides.filter((s) => s.autoCountdown).length;
  if (autoSlides === 0) return null;
  const enabled = !view.state.autoCountdownOff;
  return (
    <label
      className="row small countdown-auto"
      title={`${autoSlides} ${autoSlides === 1 ? 'Folie startet' : 'Folien starten'} ihren Countdown beim Öffnen von selbst (Einstellung im Editor)`}
    >
      <input type="checkbox" checked={enabled} onChange={(e) => void command({ action: 'countdown-auto', enabled: e.target.checked })} />
      Phasen automatisch starten
    </label>
  );
}

/** Countdown für Arbeitsphasen und Pausen – erscheint auf Beamer und Handys. */
function CountdownControl({ view, offset, command }: { view: HostView; offset: number; command: Cmd }) {
  const prompt = usePrompt();
  const running = view.countdown;
  const start = (seconds: number) => void command({ action: 'countdown', seconds });
  const phase = currentPhase(running, Date.now() + offset);
  const phases = !!phase && !phase.done;
  const lastPhase = !!phase && phase.index === phase.count - 1;
  if (running) {
    return (
      <span className="row countdown-control">
        <CountdownBadge countdown={running} offset={offset} className="pill" />
        {phases && (
          <button
            className="btn btn-small"
            onClick={() => void command({ action: 'countdown-skip' })}
            title="Aktuelle Phase beenden und mit der nächsten weitermachen – auf dem Beamer und bei den Teilnehmenden"
          >
            <SkipForward /> {lastPhase ? 'Phase beenden' : 'Nächste Phase'}
          </button>
        )}
        {!phase?.open && (
          <button
            className="btn btn-small"
            onClick={() => void command({ action: 'countdown-extend', seconds: 60 })}
            title={running.phases?.length ? 'Eine Minute mehr für die aktuelle Phase' : 'Eine Minute mehr'}
          >
            +1 Min.
          </button>
        )}
        <button
          title="Countdown auf dem Beamer und bei den Teilnehmenden beenden"
          className="btn btn-small"
          onClick={() => void command({ action: 'countdown', seconds: null })}
        >
          <X /> Timer aus
        </button>
      </span>
    );
  }
  return (
    <span className="row countdown-control">
      <SlideCountdownButton view={view} command={command} />
      <label className="row countdown-control" title="Countdown auf dem Beamer und bei den Teilnehmenden">
        <select
          className="select select-small"
          value=""
          aria-label="Countdown starten"
          onChange={async (e) => {
            const v = e.target.value;
            if (v === 'custom') {
              const minutes = await askMinutes(prompt, 'Countdown – wie viele Minuten?', 240);
              if (minutes !== null) start(Math.round(minutes * 60));
            } else if (v) start(Number(v) * 60);
          }}
        >
          <option value="">Countdown starten</option>
          {[1, 2, 3, 5, 10, 15, 20, 30, 45].map((m) => (
            <option key={m} value={m}>
              {m} Minuten
            </option>
          ))}
          <option value="custom">Eigene Dauer</option>
        </select>
      </label>
    </span>
  );
}

/** Höhe der (umbrechenden) Kopfzeile für die Fenster darin – `--control-head-h` in moderation.css */
function trackHeadHeight(head: HTMLElement | null) {
  if (!head) return;
  const observer = new ResizeObserver(() => head.style.setProperty('--control-head-h', `${head.offsetHeight}px`));
  observer.observe(head);
  return () => observer.disconnect();
}

/** Durchführung beenden – mit der Möglichkeit, Folien und Ergebnisse gleich freizugeben */
function EndRunDialog({ ending, onClose, onEnd }: { ending: boolean; onClose: () => void; onEnd: (protocol: boolean) => void }) {
  const [protocol, setProtocol] = useState(true);
  const dialog = useDialog(ending ? null : onClose);
  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="end-run-title" onClick={onClose}>
      <div className="dialog card card-pad stack" onClick={(e) => e.stopPropagation()}>
        <h2 id="end-run-title">Durchführung beenden?</h2>
        <p className="muted">Teilnehmende können danach nicht mehr antworten. Die Ergebnisse bleiben gespeichert.</p>
        <label className="switch small">
          <input type="checkbox" checked={protocol} disabled={ending} onChange={(e) => setProtocol(e.target.checked)} />
          <span>
            Fotoprotokoll mit den Teilnehmenden teilen
            <span className="faint" style={{ display: 'block' }}>
              Alle Folien, Ergebnisse, Beiträge und freigegebenen Dateien – ohne Namen. Die Teilnehmenden sehen nach dem Ende einen Link;
              zurückziehen im Archiv. {TYPED_NAMES_NOTE}
            </span>
          </span>
        </label>
        <div className="actions">
          <button className="btn btn-ghost" autoFocus onClick={onClose} disabled={ending}>
            Abbrechen
          </button>
          <button className="btn btn-danger-solid" onClick={() => onEnd(protocol)} disabled={ending}>
            <BusyIcon busy={ending}>
              <Square fill="currentColor" />
            </BusyIcon>{' '}
            {ending ? 'Beende …' : 'Beenden'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Geplante Minuten des Abschnitts, der bei Folie `start` beginnt (bis zum nächsten Abschnitt) */
function sectionMinutes(slides: HostView['slides'], start: number): number {
  const end = slides.findIndex((s, i) => i > start && s.section);
  return plannedTotal(slides.slice(start, end < 0 ? undefined : end).map((s) => (s.skipped ? null : (s.plannedMinutes ?? null))));
}

/** Gibt es in der Richtung noch eine Folie, die „Weiter“/„Zurück“ zeigt (ausgeblendete übersprungen)? */
function canStep(view: HostView, delta: 1 | -1): boolean {
  const ids = view.slides.map((s) => s.id);
  const current = view.slide?.id ?? null;
  const skipped = new Set(view.slides.filter((s) => s.skipped).map((s) => s.id));
  return stepSlide(ids, current, delta, skipped) !== current;
}
