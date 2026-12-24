import type { ParticipantView } from '@slides/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LegalLinks } from '../components/LegalLinks.tsx';
import { Link } from 'react-router';
import { ParticipantActivity } from '../components/participant/Activities.tsx';
import { AnnouncementPopup } from '../components/participant/AnnouncementPopup.tsx';
import { AnytimeButtons } from '../components/participant/AnytimeButtons.tsx';
import { DownloadsButton } from '../components/participant/Downloads.tsx';
import { CountdownAlert } from '../components/participant/CountdownAlert.tsx';
import { PauseActivity, PauseAlert } from '../components/participant/PauseActivity.tsx';
import { PickedAlert, SignalButton } from '../components/participant/SignalBar.tsx';
import { CallbackNotice } from '../components/participant/Breakout.tsx';
import { CountdownBadge } from '../components/Countdown.tsx';
import { PhaseBanner } from '../components/participant/PhaseBanner.tsx';
import { TurnStrip } from '../components/participant/TurnStrip.tsx';
import { JoinedNotice, WelcomeName } from '../components/participant/Welcome.tsx';
import { BrandMark, ConnectionBadge, FullScreenSpinner } from '../components/ui.tsx';
import { ApiError, errorMessage } from '../lib/api.ts';
import { AdoptToken, joinRun, readToken, writeToken } from '../lib/join.ts';
import { brandStyle } from '../lib/brand.ts';
import { useLive } from '../lib/live.ts';
import { useHeaderFit } from '../lib/headerFit.ts';
import { UsersRound } from 'lucide-react';
import { usePreload } from '../lib/slideImage.ts';
import './participant.css';

/** Breite auf dem Desktop: Kartenwand, Pinnwand und freigegebene Folien nutzen den Platz, Sammeln etwas schmaler */
function mainWidth(view: ParticipantView): string {
  const slide = view.slide;
  if (!slide || view.leaderboard) return '';
  if (slide.type === 'pinboard') return 'is-wide';
  if (slide.type === 'image' && slide.config.asset) return 'is-slide';
  // Sammeln: erst mit eigenen Karten breiter (Formular und Karten nebeneinander), vorher schmal und mittig
  if (slide.type === 'board') return slide.config.mode !== 'collect' ? 'is-wide' : view.posts.length > 0 ? 'is-medium' : '';
  return '';
}

/**
 * Neu aufbauen bei jeder Folie (und Runde beim Satz-Spiel) – außer zwischen
 * Bildfolien: Die bleiben stehen, damit das nächste Bild ohne schwarzen
 * Zwischenstand und ohne erneutes Hereingleiten wechselt.
 */
function activityKey(view: ParticipantView): string {
  if (view.slide?.type === 'image' && view.slide.config.asset && !view.leaderboard) return 'image';
  return `${view.slide?.id ?? 'none'}-${view.sentence?.round ?? 0}`;
}

/**
 * Beim Wechsel der Folie oben beginnen – wer weit unten war, sähe die neue sonst mittendrin. Nur wenn
 * sich die Folie wirklich ändert (nicht bei Antworten, Runden, Rangliste, Neuverbinden) und nicht
 * zwischen Bildfolien: Die Ansicht bleibt dort stehen, das nächste Bild erscheint an derselben Stelle.
 */
function useScrollTopOnSlide(view: ParticipantView | null) {
  const shown = useRef<{ id: number | null; image: boolean } | null>(null);
  const id = view?.slide?.id ?? null;
  const image = view ? activityKey(view) === 'image' : false;
  const ready = !!view;
  useLayoutEffect(() => {
    if (!ready) return;
    const before = shown.current;
    shown.current = { id, image };
    if (before && before.id !== id && !(before.image && image)) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [ready, id, image]);
}

export default function ParticipantPage({ code }: { code: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  // Frisch beigetretenes Token: bis die Verbindung dafür startet, steht `status` noch auf „rejected“
  const [awaiting, setAwaiting] = useState<string | null>(null);

  const join = useCallback(async () => {
    setJoinError(null);
    try {
      const next = await joinRun(code);
      setAwaiting(next);
      setToken(next);
    } catch (err) {
      // Code beendet, aber dieses Gerät war dabei: mit dem gemerkten Token verbinden – der Server
      // antwortet mit „beendet“ und den Links zum Nachlesen (Fotoprotokoll, Freigabe)
      const stored = readToken(code);
      if (err instanceof ApiError && err.status === 404 && stored) return setToken(stored);
      setJoinError(errorMessage(err));
    }
  }, [code]);

  useEffect(() => {
    void join();
  }, [join]);
  const adopt = useCallback(
    (next: string) => {
      writeToken(code, next);
      setToken(next);
    },
    [code],
  );

  const { view, status, offset, ink, send, ended } = useLive<ParticipantView>(token ? `token=${encodeURIComponent(token)}` : null);
  // Sichtbarkeit melden: Verdeckte Tabs bekommen keine Zeichnungen, beim Zurückkehren den Stand
  const open = status === 'open';
  useEffect(() => {
    if (!open) return;
    const report = () => send({ type: 'visibility', hidden: document.visibilityState === 'hidden' });
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
  }, [open, send]);
  // Abgelehnt (4xxx) heißt: Token unbekannt – beendete Durchführungen schicken stattdessen „ended“.
  // Die Moderation kann Einträge ohne Namen und ohne Beiträge entfernen („Unbekannte entfernen“),
  // auch von Handys im Standby: dann einmal je Token neu beitreten statt „beendet“ zu zeigen.
  const [tried, setTried] = useState<ReadonlySet<string>>(() => new Set());
  const [rejoinPending, setRejoinPending] = useState(false);
  useEffect(() => {
    if (status !== 'rejected') setAwaiting(null);
  }, [status]);
  const canRejoin = status === 'rejected' && !!token && token !== awaiting && !rejoinPending && !tried.has(token) && tried.size < 3;
  const rejoining = status === 'rejected' && (canRejoin || rejoinPending || (!!token && token === awaiting));
  useEffect(() => {
    if (!canRejoin || !token) return;
    setTried((prev) => new Set(prev).add(token));
    setRejoinPending(true);
    joinRun(code).then(
      (next) => {
        setRejoinPending(false);
        setAwaiting(next);
        setToken(next);
      },
      (err: unknown) => {
        setRejoinPending(false);
        // Code gibt es nicht mehr: „beendet“; sonst (voll, zu viele) mit „Nochmal versuchen“
        if (!(err instanceof ApiError && err.status === 404)) setJoinError(errorMessage(err));
      },
    );
  }, [canRejoin, token, code]);
  const handoutUrl = ended.handoutUrl ?? view?.handoutUrl ?? null;
  const headerRef = useHeaderFit<HTMLElement>();
  usePreload(view?.preload ?? []);
  useScrollTopOnSlide(view);
  // Tab-Titel = Präsentation, damit man den Tab unter vielen wiederfindet
  const runTitle = view?.run.title;
  useEffect(() => {
    if (!runTitle) return;
    const previous = document.title;
    document.title = `${runTitle} – TakePart`;
    return () => {
      document.title = previous;
    };
  }, [runTitle]);

  if (joinError) {
    return (
      <div className="p-shell takepart-scope">
        <main className="p-main home">
          <div className="card card-pad stack anim-rise">
            <h1>Das hat nicht geklappt</h1>
            <p className="muted">{joinError}</p>
            <div className="actions">
              <Link className="btn" to="/">
                Anderen Code eingeben
              </Link>
              <button className="btn btn-primary" onClick={join}>
                Nochmal versuchen
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (rejoining) return <FullScreenSpinner />;
  if (status === 'ended' || status === 'rejected' || view?.run.ended) {
    return (
      <div className="p-shell takepart-scope">
        <main className="p-main home">
          <div className="card card-pad stack anim-rise" style={{ textAlign: 'center' }}>
            <h1>Danke fürs Mitmachen!</h1>
            <p className="muted">Diese Präsentation ist beendet.</p>
            {/* Fotoprotokoll (alle Folien und Beiträge, ohne Namen) zuerst; die knappe Freigabe nur ohne es */}
            {ended.protocolUrl ? (
              <>
                <p className="small muted">Alle Folien, Ergebnisse und Beiträge zum Nachlesen – ohne Namen.</p>
                <Link className="btn btn-primary" to={ended.protocolUrl}>
                  Fotoprotokoll ansehen
                </Link>
              </>
            ) : (
              handoutUrl && (
                <Link className="btn btn-primary" to={handoutUrl}>
                  Folien &amp; Ergebnisse ansehen
                </Link>
              )
            )}
            <Link className="btn" to="/">
              Zur Startseite
            </Link>
          </div>
        </main>
      </div>
    );
  }

  if (!view || !token) return <FullScreenSpinner />;
  // Name gleich beim Beitritt, wenn ihn die Präsentation irgendwo braucht – nicht erst mitten im Vortrag
  const welcome = !view.name && view.nameUses.length > 0;

  return (
    <AdoptToken value={adopt}>
      <div className="p-shell takepart-scope" style={brandStyle(view.run.brand)}>
        <div className="p-top">
          <header className="p-header" ref={headerRef}>
            <span className="p-brand">
              {view.run.brand?.logoUrl ? (
                <img className="p-logo" src={view.run.brand.logoUrl} alt={view.run.brand.name} />
              ) : (
                <BrandMark size={24} />
              )}
              <span className="p-title">{view.run.title}</span>
            </span>
            <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              {/* Eigene Gruppe auch auf späteren Folien im Blick – nicht, wo sie ohnehin groß steht */}
              {view.team && view.slide?.type !== 'teams' && view.slide?.type !== 'tasks' && (
                <span
                  className="pill team-pill"
                  title={view.team.members.length > 0 ? `${view.team.name} mit ${view.team.members.join(', ')}` : view.team.name}
                >
                  <UsersRound aria-hidden />
                  <span className="team-label">{view.team.name}</span>
                  <span className="team-label-short tabular">{view.team.index + 1}</span>
                </span>
              )}
              <DownloadsButton view={view} token={token} />
              <AnytimeButtons view={view} token={token} />
              <SignalButton signals={view.signals} offset={offset} token={token} />
              {/* Phasen stehen groß darunter (PhaseBanner) */}
              {!view.countdown?.phases?.length && (
                <CountdownBadge countdown={view.countdown} offset={offset} className="pill p-countdown" />
              )}
              {handoutUrl && (
                <Link className="pill" to={handoutUrl} target="_blank">
                  Folien
                </Link>
              )}
              {/* Bei nur einer Folie sagt „1 / 1“ nichts */}
              {view.slideCount > 1 && view.slideIndex >= 0 && (
                <span className="pill tabular p-slide-count">
                  {view.slideIndex + 1} / {view.slideCount}
                </span>
              )}
            </span>
          </header>
          {/* In der Pause zählt nur die Pausenzeit */}
          {!view.pause && <PhaseBanner countdown={view.countdown} offset={offset} />}
          {!view.pause && <TurnStrip turn={view.myTurn} />}
        </div>
        <ConnectionBadge status={status} />
        {/* Hinweise oben stapeln, statt sich zu überdecken */}
        <div className="p-alerts">
          <CountdownAlert countdown={view.countdown} offset={offset} />
          <PauseAlert pause={view.pause} offset={offset} />
          <PickedAlert picked={view.picked} />
          <JoinedNotice code={code} name={view.name} ready={!welcome} />
        </div>
        <AnnouncementPopup announcement={view.announcement} />
        {/* Kartenwand: auf dem Desktop breiter, damit Gruppen und Felder nebeneinander passen */}
        <main className={`p-main ${view.pause || welcome ? '' : mainWidth(view)}`}>
          {welcome && <WelcomeName view={view} token={token} />}
          <CallbackNotice callback={view.callback} offset={offset} />
          {view.pause && !welcome && (
            <PauseActivity pause={view.pause} token={token} offset={offset} parking={view.parking.some((p) => p.kind === 'board')} />
          )}
          {/* Während der Pause nur versteckt, damit angefangene Eingaben (z. B. eine Karte) erhalten bleiben */}
          <div className="p-activity" hidden={!!view.pause || welcome}>
            <ParticipantActivity key={activityKey(view)} view={view} token={token} ink={ink} />
          </div>
        </main>
        <footer className="p-footer">
          <LegalLinks imprint={false} />
        </footer>
      </div>
    </AdoptToken>
  );
}
