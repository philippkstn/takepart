/**
 * Kurzbeschreibung von TakePart für Suchmaschinen und KI-Suchen.
 * Eine Quelle für Startseite (sichtbare Abschnitte), ausgeliefertes HTML
 * (Meta-Angaben, JSON-LD, Inhalt vor dem Laden von React) und `llms.txt`.
 * Nur beschreiben, was ausgeliefert und geprüft ist.
 */

/** Abschnitte der Funktionsliste auf der Startseite */
export type AboutGroup = 'talk' | 'workshop' | 'prep';

export interface AboutFeature {
  /** Kennung für das Icon auf der Startseite */
  id:
    | 'vote'
    | 'qa'
    | 'quiz'
    | 'slides'
    | 'sync'
    | 'join'
    | 'board'
    | 'teams'
    | 'tasks'
    | 'files'
    | 'pause'
    | 'moderation'
    | 'templates'
    | 'rehearsal'
    | 'collab'
    | 'protocol'
    | 'handout'
    | 'export';
  group: AboutGroup;
  title: string;
  text: string;
}

export const ABOUT = {
  name: 'TakePart',
  title: 'TakePart – interaktive Vorträge und Workshops, Open Source',
  tagline: 'Interaktive Vorträge und Workshops',
  /** Ausführlich: JSON-LD, llms.txt und lesbarer Text im ausgelieferten HTML */
  description:
    'TakePart ist eine kostenlose Open-Source-App für interaktive Vorträge und Workshops: Abstimmungen, Fragen, Quiz, Kartenwand und Gruppenarbeit live – Teilnehmende machen mit Code oder QR-Code auf dem Handy oder Laptop mit, ohne Konto und ohne App. Selbst hostbar per Docker.',
  /** Kurz (≤ 160 Zeichen): `<meta name="description">` und Link-Vorschauen */
  summary:
    'Kostenlose Open-Source-App für interaktive Vorträge und Workshops: Abstimmungen, Q&A, Quiz, Kartenwand – mitmachen per Code, ohne Konto und App.',
  /** Unterzeile der Startseite unter der Tagline */
  lead: 'Abstimmen, Fragen stellen, Ideen sammeln, in Gruppen arbeiten – direkt vom Handy oder Laptop, ohne Konto und ohne App.',
  /** Ablauf aus Sicht des Publikums */
  steps: [
    { title: 'Code ablesen', text: 'Die Präsentation zeigt einen sechsstelligen Code und einen QR-Code.' },
    { title: 'Mitmachen', text: 'Auf dem Handy oder Laptop: Code eingeben oder QR-Code scannen. Kein Konto, keine App.' },
    { title: 'Ergebnis sehen', text: 'Jede Antwort erscheint sofort auf dem Beamer.' },
  ],
  groups: [
    { id: 'talk', title: 'Im Vortrag' },
    { id: 'workshop', title: 'Im Workshop' },
    { id: 'prep', title: 'Vorbereiten und auswerten' },
  ] satisfies readonly { id: AboutGroup; title: string }[],
  features: [
    {
      id: 'vote',
      group: 'talk',
      title: 'Abstimmen',
      text: 'Umfragen, Skalen, Wortwolken und Rangfolgen – das Ergebnis wächst live mit, auf Wunsch erst nach dem Aufdecken.',
    },
    {
      id: 'qa',
      group: 'talk',
      title: 'Fragen aus dem Publikum',
      text: 'Fragen stellen und abstimmen, die wichtigsten stehen oben – auf Wunsch jederzeit im Vortrag und erst nach Freigabe.',
    },
    {
      id: 'quiz',
      group: 'talk',
      title: 'Quiz',
      text: 'Fragen mit Timer und Punkten, Rangliste zwischendurch und am Ende ein Treppchen für die ersten drei.',
    },
    {
      id: 'slides',
      group: 'talk',
      title: 'Eigene Folien',
      text: 'PDF oder PowerPoint importieren – mit Sprechernotizen, Animationen, Referentenansicht, Laserpointer und Zeichnen. Fällt das Netz aus, blätterst du einfach weiter.',
    },
    {
      id: 'sync',
      group: 'talk',
      title: 'Google Slides und PowerPoint',
      text: 'Folien bleiben mit der Quelle verknüpft und lassen sich abgleichen. Das PowerPoint-Add-in schickt Änderungen und fügt Live-Folien direkt in PowerPoint ein.',
    },
    {
      id: 'join',
      group: 'talk',
      title: 'Beitritt',
      text: 'Code und QR-Code groß auf dem Beamer, mit Zähler. Wer die Verbindung verliert, kommt über einen QR-Code in der Ecke zurück.',
    },
    {
      id: 'board',
      group: 'workshop',
      title: 'Kartenwand',
      text: 'Ideen sammeln, clustern, mit Punkten gewichten, bewerten, in eine Matrix einordnen und als Top-Liste mit Verantwortlichen festhalten.',
    },
    {
      id: 'teams',
      group: 'workshop',
      title: 'Gruppen und Breakout',
      text: 'Gruppen gemischt oder nach Merkmal einteilen, jede Gruppe sammelt für sich, ein Sammelruf holt alle zurück ins Plenum.',
    },
    {
      id: 'tasks',
      group: 'workshop',
      title: 'Arbeitsaufträge',
      text: 'Unteraufgaben mit Zeiten als Countdown, Rollen, Stationen und eigene Aufgaben je Gruppe. Abhaken und „Wir brauchen Hilfe“ auf dem Gerät.',
    },
    {
      id: 'files',
      group: 'workshop',
      title: 'Dateien',
      text: 'Unterlagen und Links im richtigen Moment freigeben – die Moderation sieht, wer sie schon geöffnet hat.',
    },
    {
      id: 'pause',
      group: 'workshop',
      title: 'Pausen',
      text: 'Countdown auf dem Beamer, das Publikum meldet sich bereit und sagt, wie viel Energie noch da ist.',
    },
    {
      id: 'moderation',
      group: 'workshop',
      title: 'Moderation',
      text: 'Handzeichen, Zufallsauswahl, feste Redereihenfolge und Rundrufe an alle Geräte.',
    },
    {
      id: 'templates',
      group: 'prep',
      title: 'Vorlagen und Bausteine',
      text: 'Workshop-Gerüst, Retro, Kick-off, Schulung und fertige Übungen wie Think-Pair-Share – mit Ablaufplan und Sprechernotizen.',
    },
    {
      id: 'rehearsal',
      group: 'prep',
      title: 'Probelauf',
      text: 'Ein simuliertes Publikum antwortet nach und nach. So zeigt sich vorher, wie die Ergebnisse auf dem Beamer wirken.',
    },
    {
      id: 'collab',
      group: 'prep',
      title: 'Gemeinsam bearbeiten',
      text: 'Präsentationen zum Ansehen, Bearbeiten oder Moderieren teilen, gleichzeitig daran arbeiten und frühere Versionen wiederherstellen.',
    },
    {
      id: 'protocol',
      group: 'prep',
      title: 'Fotoprotokoll',
      text: 'Ergebnisse, Karten, Gruppen und Notizen als druckfertiges PDF oder als Link – auf Wunsch ohne Namen, mit den Dateien oder mehrere Durchführungen in einem Link.',
    },
    {
      id: 'handout',
      group: 'prep',
      title: 'Folien teilen',
      text: 'Folien und zusammengefasste Ergebnisse nach dem Vortrag als Link und PDF für alle.',
    },
    {
      id: 'export',
      group: 'prep',
      title: 'Export',
      text: 'Ergebnisse als CSV, ganze Präsentationen samt Durchführungen als Datei sichern oder auf eine andere Installation umziehen.',
    },
  ] satisfies readonly AboutFeature[],
  /** Häufige Fragen – stehen sichtbar auf der Startseite (und als FAQPage im JSON-LD) */
  faq: [
    {
      q: 'Brauchen Teilnehmende ein Konto oder eine App?',
      a: 'Nein. Sie scannen den QR-Code oder geben den sechsstelligen Code im Browser ein – auf Handy, Tablet oder Laptop. Einen Namen geben sie nur an, wo eine Folie ihn braucht, etwa beim Quiz oder in Gruppen.',
    },
    {
      q: 'Wie viele Personen können mitmachen?',
      a: 'TakePart ist für Gruppen bis rund 300 Personen gleichzeitig ausgelegt.',
    },
    {
      q: 'Kann ich meine PowerPoint- oder Google-Slides-Folien verwenden?',
      a: 'Ja. PowerPoint als PDF importieren (mit der PPTX dazu kommen Sprechernotizen und Animationen mit) oder Google Slides per Freigabelink verknüpfen. Spätere Änderungen lassen sich abgleichen, ohne Ergebnisse zu verlieren.',
    },
    {
      q: 'Was kostet TakePart?',
      a: 'Nichts. TakePart ist Open Source (AGPL-3.0) und lässt sich mit Docker selbst betreiben.',
    },
    {
      q: 'Wie bekomme ich ein Konto für Vortragende?',
      a: 'Konten vergibt, wer die Installation betreibt. Wer TakePart selbst hostet, legt beim ersten Start ein Admin-Konto an und danach Konten für weitere Personen.',
    },
    {
      q: 'Wo liegen die Daten?',
      a: 'In der Datenbank der jeweiligen Installation. Es gibt kein Tracking und keine Werbung.',
    },
  ],
  /** Für Vortragende: Größe, Ergebnisse, Betrieb */
  presenters:
    'Präsentationen im Browser erstellen und vom Laptop aus steuern, mit Passkey oder Passwort anmelden. Für Gruppen bis rund 300 Personen.',
  selfHosting: 'Open Source (AGPL-3.0), selbst hostbar mit Docker und MariaDB.',
} as const;

/** Eine Funktion als ganzer Satz (llms.txt, JSON-LD) */
export const featureLine = (f: { title: string; text: string }) => `${f.title}: ${f.text}`;

/** Funktionen je Abschnitt in der Reihenfolge der Startseite */
export const featureGroups = () =>
  ABOUT.groups.map((g) => ({ ...g, features: ABOUT.features.filter((f) => f.group === g.id) }));
