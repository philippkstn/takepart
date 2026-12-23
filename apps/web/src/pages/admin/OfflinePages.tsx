import { slideHeadline, type OfflinePack } from '@slides/shared';
import { ArrowLeft, CloudOff, EyeOff, FlaskConical, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { SlideIcon } from '../../components/slideIcons.tsx';
import { Stage } from '../../components/Stage.tsx';
import { FullScreenSpinner, useToast } from '../../components/ui.tsx';
import { allNotes, getPack, startLocal, useOfflinePacks } from '../../lib/offlineStore.ts';

/** Ohne Verbindung: was dieser Browser gespeichert hat – ansehen und starten, nichts bearbeiten */

const day = (ms: number) => new Date(ms).toLocaleString('de-DE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function useStartLocal() {
  const navigate = useNavigate();
  const toast = useToast();
  return (presentationId: number, rehearsal: boolean, slideId?: number) =>
    void startLocal({ presentationId, rehearsal, slideId, key: crypto.randomUUID() }).then((path) =>
      path ? navigate(path) : toast('Diese Präsentation ist in diesem Browser nicht gespeichert', 'error'),
    );
}

/** Noch offener Vortrag dieser Präsentation (ohne Netz gestartet oder vor dem Ausfall gelaufen) */
const openRun = (presentationId: number) =>
  allNotes().find((n) => n.note.presentationId === presentationId && !n.note.rehearsal)?.param ?? null;

function StartButtons({ pack, slideId, primary = false }: { pack: OfflinePack; slideId?: number; primary?: boolean }) {
  const start = useStartLocal();
  const running = openRun(pack.presentationId);
  const empty = pack.deck.slides.length === 0;
  return (
    <>
      <button
        className="icon-btn"
        onClick={() => start(pack.presentationId, true, slideId)}
        disabled={empty}
        aria-label="Probelauf starten"
        title="Probelauf starten – wird nicht archiviert"
      >
        <FlaskConical />
      </button>
      {running ? (
        <Link className={`btn ${primary ? 'btn-primary' : ''}`} to={`/admin/live/${running}`}>
          <span className="dot dot-live dot-ink" /> Fortsetzen
        </Link>
      ) : (
        <button
          className={`btn ${primary ? 'btn-primary' : ''}`}
          onClick={() => start(pack.presentationId, false, slideId)}
          disabled={empty}
          title="Ohne Netz starten – sobald die Verbindung zurück ist, können alle mitmachen"
        >
          <Play /> Live starten
        </button>
      )}
    </>
  );
}

export function OfflineHome() {
  const packs = useOfflinePacks();
  if (!packs) return <FullScreenSpinner />;
  return (
    <main className="page stack">
      <h1>Präsentationen</h1>
      <p className="muted row" role="status">
        <CloudOff size={18} aria-hidden /> Keine Verbindung. Diese Präsentationen sind in diesem Browser gespeichert.
      </p>
      {packs.length === 0 ? (
        <p className="empty">Noch nichts gespeichert. Mit Verbindung geöffnete Präsentationen stehen danach auch ohne Netz hier.</p>
      ) : (
        <ul className="pres-list">
          {packs.map(({ id, pack, savedAt, complete }) => (
            <li key={id} className="card pres-item">
              <Link to={`/admin/p/${id}`} className="pres-main">
                <span className="pres-title">{pack.title}</span>
                <span className="pres-meta small faint">
                  <span>
                    {pack.deck.slides.length} {pack.deck.slides.length === 1 ? 'Folie' : 'Folien'}
                  </span>
                  <span>Stand {day(savedAt)}</span>
                  {!complete && <span>einige Bilder fehlen</span>}
                </span>
              </Link>
              <div className="row">
                <StartButtons pack={pack} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

export function OfflinePresentation({ id }: { id: number }) {
  const [pack, setPack] = useState<OfflinePack | null | undefined>(undefined);
  const [selected, setSelected] = useState<number | null>(null);
  const incomplete = useOfflinePacks()?.some((e) => e.id === id && !e.complete);
  useEffect(() => {
    void getPack(id).then((p) => {
      setPack(p);
      setSelected(p?.view.slide?.id ?? null);
    });
  }, [id]);
  if (pack === undefined) return <FullScreenSpinner />;
  if (pack === null)
    return (
      <main className="page stack">
        <h1>Keine Verbindung</h1>
        <p className="muted">Diese Präsentation ist in diesem Browser nicht gespeichert.</p>
        <div>
          <Link className="btn" to="/admin">
            <ArrowLeft /> Gespeicherte Präsentationen
          </Link>
        </div>
      </main>
    );
  const { slides } = pack.deck;
  const index = slides.findIndex((s) => s.slide.id === selected);
  const current = slides[index];
  return (
    <main className="page stack offline-pres">
      <div className="row-between">
        <div className="row">
          <Link to="/admin" className="icon-btn" aria-label="Zurück">
            <ArrowLeft />
          </Link>
          <h1>{pack.title}</h1>
        </div>
        <div className="actions">
          <StartButtons pack={pack} slideId={selected ?? undefined} primary />
        </div>
      </div>
      <p className="muted row" role="status">
        <CloudOff size={18} aria-hidden />
        {incomplete
          ? 'Keine Verbindung. Einige Bilder fehlen, weil das Netz weg war, bevor alles gespeichert war.'
          : 'Keine Verbindung. Du kannst die Folien ansehen und starten, bearbeiten geht erst wieder mit Netz.'}
      </p>
      <div className="offline-pres-grid">
        <ol className="offline-pres-list">
          {slides.map(({ slide, skipped }, i) => (
            <li key={slide.id}>
              <button
                className={`control-slide ${slide.id === selected ? 'is-current' : ''} ${skipped ? 'is-skipped' : ''}`}
                aria-current={slide.id === selected}
                onClick={() => setSelected(slide.id)}
              >
                <span className="slide-num tabular">{i + 1}</span>
                {pack.view.slides[i]?.thumb ? (
                  <img className="slide-thumb" src={pack.view.slides[i].thumb!} alt="" loading="lazy" />
                ) : (
                  <SlideIcon type={slide.type} />
                )}
                <span className="grow control-slide-title">{slideHeadline(slide) || <em className="faint">ohne Titel</em>}</span>
                {skipped && <EyeOff className="control-slide-skipped" aria-label="ausgeblendet" />}
              </button>
            </li>
          ))}
        </ol>
        {current && (
          <section className="stack">
            <div className="preview-frame">
              <Stage view={{ ...current.display, buildStep: current.steps }} offset={0} />
            </div>
            {current.notes && <p className="offline-pres-notes">{current.notes}</p>}
          </section>
        )}
      </div>
    </main>
  );
}
