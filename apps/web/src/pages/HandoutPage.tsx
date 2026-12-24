import { BOARD_MODE_LABELS, type HandoutData } from '@slides/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { LegalLinks } from '../components/LegalLinks.tsx';
import { PdfButton, pdfFileName } from '../components/PdfButton.tsx';
import { SlideResultsView } from '../components/Results.tsx';
import { TaskStepTable } from '../components/protocol/TaskProtocol.tsx';
import { BrandMark, FullScreenSpinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { brandStyle } from '../lib/brand.ts';
import './handout.css';
import './participant.css';

/**
 * Freigegebene Folien und Ergebnisse für Teilnehmende. Enthält nur Folien und
 * zusammengefasste Ergebnisse – keine Namen, Freitexte oder Fragen.
 */
export default function HandoutPage() {
  const { token = '' } = useParams();
  const data = useQuery({
    queryKey: ['handout', token],
    queryFn: () => api<HandoutData>(`/api/handout/${encodeURIComponent(token)}`),
    retry: false,
  });

  if (data.isLoading) return <FullScreenSpinner />;
  if (!data.data) {
    return (
      <div className="center-screen">
        <div className="card card-pad stack" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1>Nicht verfügbar</h1>
          <p className="muted">Diese Folien wurden nicht (mehr) freigegeben.</p>
        </div>
      </div>
    );
  }
  const h = data.data;

  return (
    <div className="handout" style={brandStyle(h.brand)}>
      <header className="handout-head">
        <span className="row">
          {h.brand?.logoUrl ? <img className="p-logo" src={h.brand.logoUrl} alt={h.brand.name} /> : <BrandMark size={28} />}
          <span>
            <h1>{h.title}</h1>
            <span className="small muted">{new Date(h.date).toLocaleDateString('de-DE', { dateStyle: 'long' })}</span>
          </span>
        </span>
        {/* Nur der PDF-Download – „Drucken“ bleibt über das Browsermenü möglich (Druckregeln in handout.css) */}
        <PdfButton
          className="btn btn-primary no-print"
          root=".handout"
          sections=":scope > .handout-slides > section"
          pack={{ alone: '.handout-cover' }}
          title={h.title}
          fileName={pdfFileName('Folien', h.title, h.date)}
          failHint="Das PDF ließ sich in diesem Browser nicht erzeugen – bitte über „Drucken“ im Menü des Browsers als PDF sichern."
        />
      </header>

      <main className="handout-slides">
        {/* Nur im heruntergeladenen PDF: Titelseite (die Kopfzeile ist keine eigene Seite) */}
        <section className="handout-cover pdf-only">
          <h1>{h.title}</h1>
          <p className="muted">{new Date(h.date).toLocaleDateString('de-DE', { dateStyle: 'long' })}</p>
        </section>
        {h.slides.map((s, i) => (
          <section key={i} className={`handout-slide handout-${s.type}`}>
            {/* Nicht lazy: „Als PDF speichern“ druckt sonst nicht geladene Folien als leere Seiten */}
            {s.type === 'image' && <img src={s.image} alt={s.title || `Folie ${i + 1}`} width={s.width} height={s.height} />}
            {s.type === 'content' && (
              <div className="handout-card">
                {s.title && <h2>{s.title}</h2>}
                {s.body && (
                  <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>
                    {s.body}
                  </p>
                )}
              </div>
            )}
            {s.type === 'sentence' && (
              <div className="handout-card">
                <span className="label">Gemeinsam geschriebener Satz</span>
                <p className="handout-sentence">{s.sentence}</p>
              </div>
            )}
            {s.type === 'board' && (
              <div className="handout-card">
                <span className="label">{BOARD_MODE_LABELS[s.mode]}</span>
                {s.headline && <h2>{s.headline}</h2>}
                <table className="protocol-table">
                  <thead>
                    <tr>
                      <th>Thema</th>
                      <th>Karten</th>
                      {s.entries.some((e) => e.place) && <th>Feld</th>}
                      {s.entries.some((e) => e.dots !== null) && <th>Punkte</th>}
                      {s.entries.some((e) => e.rating) && <th>Einschätzung</th>}
                      {s.entries.some((e) => e.choices) && <th>Kategorie</th>}
                      {s.entries.some((e) => e.tags) && <th>Kennzeichnung</th>}
                      {s.columns.map((c, j) => (
                        <th key={j}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {s.entries.map((e, j) => (
                      <tr key={j}>
                        <td>{e.label}</td>
                        <td className="tabular">{e.cards}</td>
                        {s.entries.some((x) => x.place) && <td>{e.place ?? '–'}</td>}
                        {s.entries.some((x) => x.dots !== null) && <td className="tabular">{e.dots ?? '–'}</td>}
                        {s.entries.some((x) => x.rating) && <td>{e.rating ?? '–'}</td>}
                        {s.entries.some((x) => x.choices) && <td>{e.choices ?? '–'}</td>}
                        {s.entries.some((x) => x.tags) && <td>{e.tags ?? '–'}</td>}
                        {s.columns.map((_, k) => (
                          <td key={k}>{e.fields[k] || '–'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {s.type === 'tasks' && (
              <div className="handout-card">
                <span className="label">
                  Aufgabe
                  {s.finished !== null &&
                    ` · ${s.finished} ${s.byGroup ? (s.finished === 1 ? 'Gruppe' : 'Gruppen') : s.finished === 1 ? 'Person' : 'Personen'} fertig`}
                </span>
                {s.title && <h2>{s.title}</h2>}
                {s.body && (
                  <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>
                    {s.body}
                  </p>
                )}
                <TaskStepTable steps={s.steps} byGroup={s.byGroup} />
              </div>
            )}
            {s.type === 'results' && (
              <div className="handout-card">
                <span className="label">
                  Ergebnis · {s.results.voters} {s.results.voters === 1 ? 'Antwort' : 'Antworten'}
                </span>
                {'question' in s.slide.config && s.slide.config.question && <h2>{s.slide.config.question}</h2>}
                <SlideResultsView slide={s.slide} results={s.results} showComments={false} />
              </div>
            )}
          </section>
        ))}
      </main>

      <footer className="p-footer no-print">
        <LegalLinks />
      </footer>
    </div>
  );
}
