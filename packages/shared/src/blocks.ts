import { z } from 'zod';
import { plannedMinutes, schedulePhases, type SlideSchedule } from './schedule.ts';
import { CREATABLE_SLIDE_TYPES, type SlideType } from './slides.ts';

/**
 * Übungsbausteine: vordefinierte Folienfolgen, die der Editor mit einem Klick
 * hinter der gewählten Folie einfügt. Bausteine sind reine Daten – der Server
 * kennt sie nicht, er nimmt nur eine Liste von Folien entgegen
 * (`POST /api/presentations/:id/slides/batch`) und prüft jede mit `parseConfig`.
 * Soll-Dauer und Phasen liegen nicht im `config`, sondern optional in `schedule`
 * (eigene Spalten an `slides`, siehe Ablaufplan).
 */

export type CreatableSlideType = Exclude<SlideType, 'image'>;

export interface BlockSlide {
  type: CreatableSlideType;
  config: Record<string, unknown>;
  notes?: string;
  /** Ablaufplan der Folie (Soll-Dauer, Phasen, Auto-Start) */
  schedule?: Partial<SlideSchedule>;
}

/** Was der Editor beim Einfügen über die Präsentation weiß */
export interface BlockContext {
  /** Vorhandene Wand-Namen in Folienreihenfolge */
  boards: string[];
}

export interface SlideBlock {
  id: string;
  name: string;
  description: string;
  /** Vorschlag für den Namen der Kartenwand – nur bei Bausteinen mit Kartenwand */
  board?: string;
  /**
   * Folien des Bausteins; `board` ist der (eindeutig gemachte) Wand-Name. Weitere
   * Wände (z. B. ein Parkplatz) macht der Baustein mit `context.boards` selbst eindeutig.
   */
  slides: (board: string, context: BlockContext) => BlockSlide[];
}

/** Höchstzahl Folien je Präsentation (Server prüft beim Einfügen, Import, Wiederherstellen) */
export const MAX_SLIDES_PER_PRESENTATION = 1000;
/** Höchstens so viele Bytes Folien-Konfiguration plus Sprechernotizen je Präsentation (ohne Bilder und Dateien) */
export const MAX_PRESENTATION_CONTENT_BYTES = 20 * 1024 * 1024;

/** Höchstzahl Folien, die auf einmal eingefügt werden */
export const MAX_BATCH_SLIDES = 30;

/** Eine Folie für das gesammelte Einfügen (Bausteine, eigene Bausteine) */
export const batchSchedule = z.object({
  plannedMinutes: plannedMinutes.default(null),
  phases: schedulePhases.default([]),
  autoCountdown: z.boolean().default(false),
});
export const batchSlide = z.object({
  type: z.enum(CREATABLE_SLIDE_TYPES),
  config: z.unknown().optional(),
  notes: z.string().max(20000).default(''),
  /** Optionaler Ablaufplan – eigene Spalten, nicht im config */
  schedule: batchSchedule.optional(),
});
export type BatchSlide = z.infer<typeof batchSlide>;
export const batchSlides = z
  .array(batchSlide)
  .min(1, 'Keine Folien')
  .max(MAX_BATCH_SLIDES, `Höchstens ${MAX_BATCH_SLIDES} Folien auf einmal`);

/** Eigener Baustein eines Kontos (gespeicherte Folienfolge) */
export const customBlockInput = z.object({
  name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(100),
  slides: batchSlides,
});
export type CustomBlockInput = z.infer<typeof customBlockInput>;
export interface CustomBlock {
  id: number;
  name: string;
  slides: BatchSlide[];
}

/**
 * Wand-Namen eindeutig machen, damit ein zweiter Baustein nicht mit den Karten
 * eines ersten zusammenfällt: „Hindernisse“, „Hindernisse 2“, …
 */
export function uniqueBoardName(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  const clean = base.trim().slice(0, 55) || 'Karten';
  if (!used.has(clean.toLowerCase())) return clean;
  for (let i = 2; ; i++) {
    const name = `${clean} ${i}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** Wand der Erwartungsrunde – die Feedbackrunde blickt darauf zurück */
export const EXPECTATIONS_BOARD = 'Erwartungen';

/**
 * Wand für den Rückblick der Feedbackrunde: die letzte vorhandene Erwartungswand
 * („Erwartungen“, „Erwartungen 2“ …), sonst der Standardname – dann passt der
 * Rückblick, sobald die Erwartungsrunde später eingefügt wird.
 */
export function expectationsBoard(boards: string[]): string {
  const pattern = new RegExp(`^${EXPECTATIONS_BOARD}( \\d+)?$`, 'i');
  return (
    [...boards]
      .reverse()
      .find((b) => pattern.test(b.trim()))
      ?.trim() ?? EXPECTATIONS_BOARD
  );
}

/** Phasen der Paarinterviews (Hindernisse v3): zwei Runden mit Rollentausch, 45 Minuten */
export const PAIR_INTERVIEW_PHASES = [
  { label: 'Runde 1: A fragt, B erzählt', minutes: 12 },
  { label: 'B schreibt Karten', minutes: 5 },
  { label: 'B schätzt den Nutzen (S–XL)', minutes: 3 },
  { label: 'Runde 2: B fragt, A erzählt', minutes: 12 },
  { label: 'A schreibt Karten', minutes: 5 },
  { label: 'A schätzt den Nutzen (S–XL)', minutes: 3 },
];

/** Risiko-Matrix: erstes Kriterium senkrecht, zweites waagerecht; Felder oben links, oben rechts, unten links, unten rechts */
const RISK_SCALES = [
  { label: 'Auswirkung', levels: ['gering', 'mittel', 'hoch'] },
  { label: 'Wahrscheinlichkeit', levels: ['gering', 'mittel', 'hoch'] },
];
const RISK_QUADRANTS = ['Notfallplan bereithalten', 'Sofort angehen', 'Hinnehmen', 'Im Alltag abfangen'];

/** Antworten des Konsenschecks – erste und zweite Runde gleich, damit sie sich vergleichen lassen */
const CONSENT_OPTIONS = ['Volle Zustimmung', 'Zustimmung mit Bedenken', 'Enthaltung', 'Schwerwiegender Einwand'];

/** Zeitfenster je Thema beim Lean Coffee */
const LEAN_COFFEE_PHASES = [1, 2, 3, 4, 5].map((n) => ({ label: `Thema ${n}`, minutes: 8 }));

export const BUILTIN_BLOCKS: SlideBlock[] = [
  {
    id: 'checkin',
    name: 'Check-in',
    description: 'Wortwolke zum Ankommen',
    slides: () => [
      {
        type: 'wordcloud',
        config: { question: 'Mit welchem Wort kommst du heute an?', maxWords: 1 },
        notes:
          'Kurz warten, bis die ersten Begriffe da sind, dann zwei oder drei große Wörter aufgreifen – und ruhig auch ein kleines, ungewöhnliches. Nicht bewerten, nur wahrnehmen.',
        schedule: { plannedMinutes: 3 },
      },
    ],
  },
  {
    id: 'expectations',
    name: 'Erwartungsrunde',
    description: 'Kartenwand: Was muss heute passieren? Einordnen, was heute drin ist – die Feedbackrunde zeigt die Karten am Ende wieder',
    board: EXPECTATIONS_BOARD,
    slides: (board) => [
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was muss heute passieren, damit sich der Workshop für dich gelohnt hat?',
          task: 'Eine Erwartung pro Karte, höchstens zwei.',
          maxCards: 2,
          askName: true,
        },
        notes:
          'Reihum: Jede Person nennt ihre Erwartung und tippt sie selbst ein. Wer kein Gerät dabei hat, dem legt die Moderation die Karte im Steuerpult an („Karte ergänzen“). Die Feedbackrunde am Ende zeigt jeder Person ihre eigenen Karten wieder.',
        schedule: { plannedMinutes: 10 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'place',
          prompt: 'Was davon schaffen wir heute?',
          lanes: [{ title: '', cells: ['Heute', 'Später', 'Parkplatz'] }],
          rights: 'host',
        },
        notes:
          'Die Moderation ordnet die Karten ein und sagt dazu, warum. Ehrlich benennen, was heute nicht drin ist – das entlastet mehr als ein vages „schauen wir mal“.',
        schedule: { plannedMinutes: 5 },
      },
    ],
  },
  {
    id: 'obstacles',
    name: 'Hindernisse → Themen → Top 3',
    description: 'Kartenwand: sammeln, clustern, punkten, bewerten, Ergebnistabelle',
    board: 'Hindernisse',
    slides: (board) => [
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was hindert uns heute daran, erfolgreicher zu sein?',
          task: 'Ein Hindernis pro Karte, so konkret wie möglich. Höchstens fünf.',
          maxCards: 5,
          startHidden: true,
        },
        notes:
          'Erst still schreiben – die Karten bleiben auf dem Beamer verborgen, damit niemand abschreibt. Dann aufdecken und reihum vorlesen lassen: nur Verständnisfragen, noch keine Lösungen.',
        schedule: {
          phases: [
            { label: 'Still schreiben', minutes: 7 },
            { label: 'Reihum vorlesen', minutes: 8 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: { board, mode: 'cluster', prompt: 'Ähnliche Hindernisse zu Themen bündeln', rights: 'own', showUnsorted: true },
        notes:
          'Jede Person ordnet ihre eigenen Karten einem Thema zu oder legt ein neues an. Danach die Themen gemeinsam benennen. Bei großen Gruppen im Steuerpult auf „Nur Moderation“ umschalten.',
        schedule: { plannedMinutes: 15 },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Wo wäre der Nutzen am größten, wenn das Hindernis weg wäre?', dots: 3, targets: 'cards' },
        notes:
          'Drei Klebepunkte pro Person auf einzelne Hindernisse, auch mehrere auf dasselbe. Die Karten stehen nach Themen gruppiert, jedes Thema zeigt die Summe. Im Editor auf „Gruppen“ umstellbar – dann auch Bewerten und Tabelle umstellen.',
        schedule: { plannedMinutes: 4 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'rate',
          prompt: 'Wie groß ist der Nutzen?',
          top: 5,
          targets: 'cards',
          scales: [{ label: 'Nutzen', levels: ['S', 'M', 'L', 'XL'] }],
        },
        notes:
          'Nur die fünf Hindernisse mit den meisten Punkten werden eingeschätzt. Bei großer Streuung nachfragen, wer warum hoch oder niedrig liegt.',
        schedule: { plannedMinutes: 6 },
      },
      {
        type: 'board',
        config: { board, mode: 'table', prompt: 'Unsere Top 3', targets: 'cards' },
        notes:
          'Im Steuerpult „Top 3 nach Punkten übernehmen“ und die Felder gemeinsam ausfüllen: je Hindernis eine Lösungsrichtung, genau eine verantwortliche Person und ein Datum.',
        schedule: { plannedMinutes: 15 },
      },
    ],
  },
  {
    id: 'obstacles-v3',
    name: 'Hindernisse v3: Paarinterviews → Top 3',
    description: 'Paare bilden mit Phasen-Countdown, Karten S–XL, Parkplatz, clustern, punkten, Art des Nutzens, Ergebnistabelle',
    board: 'Hindernisse',
    slides: (board, { boards }) => [
      {
        type: 'teams',
        config: {
          title: 'Paare bilden',
          tagLabel: 'Deine Rolle',
          tags: ['Innendienst', 'Außendienst', 'Key Account', 'Führung'],
          groupSize: 2,
        },
        notes:
          'Rollen im Editor an die Gruppe anpassen. Paare mit gemischten Rollen sind voreingestellt, im Steuerpult nur noch einteilen – bei ungerader Zahl entsteht ein Dreierteam. Die Paare gehen in Breakout-Räume. Der Phasen-Countdown startet erst auf der Sammel-Folie.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was hindert uns heute?',
          task: 'Im Zweiergespräch – A fragt, B erzählt:\n• Was hindert uns heute daran, erfolgreicher zu sein?\n• Was hindert dich persönlich in deiner täglichen Arbeit?\n• Und was noch? Was steckt dahinter?\nDanach schreibt B eigene Karten: ein Hindernis pro Karte, Nutzen S–XL wählen.',
          maxCards: 5,
          tags: ['S', 'M', 'L', 'XL'],
          startHidden: true,
        },
        notes:
          'Der Phasen-Countdown (Interview, Karten schreiben, Nutzen schätzen – zwei Runden) startet beim Öffnen dieser Folie und erscheint bei allen Teilnehmenden. Die Ergebnisse bleiben auf dem Beamer verborgen, bis du sie aufdeckst. Wer erzählt, schreibt danach seine eigenen Karten (höchstens fünf, je 300 Zeichen).',
        schedule: { phases: PAIR_INTERVIEW_PHASES, autoCountdown: true },
      },
      {
        type: 'board',
        config: {
          board: uniqueBoardName('Parkplatz', [...boards, board]),
          mode: 'collect',
          prompt: 'Parkplatz: Was nicht zum Thema passt, aber nicht verloren gehen soll',
          maxCards: 10,
          anytime: true,
        },
        notes:
          'Der Parkplatz nimmt während des ganzen Workshops Karten an – von jeder Folie aus. Kurz zeigen und am Ende gemeinsam durchgehen.',
        schedule: { plannedMinutes: 1 },
      },
      {
        type: 'board',
        config: { board, mode: 'cluster', prompt: 'Ähnliche Hindernisse zu Themen bündeln', rights: 'own', showUnsorted: true },
        notes:
          'Jede Person ordnet ihre eigenen Karten selbst einem Thema zu oder legt ein neues an – reihum, während sie vorliest. Die Moderation hilft und benennt die Themen; im Steuerpult lassen sich die Rechte jederzeit auf „Nur Moderation“ umschalten.',
        schedule: { plannedMinutes: 20 },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Wo wäre der Nutzen am größten, wenn das Hindernis weg wäre?', dots: 3, targets: 'cards' },
        notes:
          'Drei Klebepunkte pro Person auf einzelne Hindernisse, auch mehrere auf dasselbe. Die Karten stehen nach Themen gruppiert, jedes Thema zeigt die Summe seiner Punkte.',
        schedule: { plannedMinutes: 5 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'choose',
          prompt: 'Welche Art von Nutzen bringt es, wenn das Hindernis weg ist?',
          top: 5,
          targets: 'cards',
          choices: ['Zeit', 'Qualität', 'Umsatz', 'Kunde'],
          multi: true,
        },
        notes: 'Nur die fünf Hindernisse mit den meisten Punkten. Mehrere Kategorien je Hindernis sind erlaubt.',
        schedule: { plannedMinutes: 8 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'table',
          prompt: 'Unsere Top 3',
          targets: 'cards',
          columns: ['Lösungsrichtung', 'Verantwortlich', 'Nächster Schritt', 'Bis'],
        },
        notes: 'Im Steuerpult „Top 3 nach Punkten übernehmen“ und die Felder gemeinsam ausfüllen.',
        schedule: { plannedMinutes: 20 },
      },
    ],
  },
  {
    id: 'groupwork',
    name: 'Gruppen bilden + Gruppenarbeit',
    description: 'Zufällige Gruppen, jede hält ihre Ergebnisse für sich fest, danach Vorstellung im Plenum',
    board: 'Gruppenarbeit',
    slides: (board) => [
      {
        type: 'teams',
        config: { title: 'Gruppen bilden', groupSize: 4 },
        notes:
          'Alle geben ihren Namen ein, dann im Steuerpult einteilen (voreingestellt: Gruppen zu viert, im Editor änderbar). Online gehen die Gruppen danach in Breakout-Räume.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Haltet die Ergebnisse eurer Gruppe fest',
          task: 'Ein Ergebnis pro Karte. Jede Gruppe sieht nur ihre eigenen Karten.',
          maxCards: 10,
          perTeam: true,
        },
        notes:
          'Aufgabe im Editor konkret formulieren. Der Countdown startet beim Öffnen der Folie und erscheint bei allen Teilnehmenden. Fertige Gruppen melden sich selbst; der „Sammelruf“ im Steuerpult holt alle zurück. Danach stellt jede Gruppe ihre Karten vor – die Herkunft steht als „G1“, „G2“ … an jeder Karte.',
        schedule: {
          phases: [
            { label: 'In der Gruppe arbeiten', minutes: 15 },
            { label: 'Ergebnisse vorstellen', minutes: 10 },
          ],
          autoCountdown: true,
        },
      },
    ],
  },
  {
    id: 'assignment',
    name: 'Gruppenarbeit mit Arbeitsauftrag',
    description:
      'Gruppen bilden, Arbeitsauftrag mit Unteraufgaben als Phasen und Abhaken durch die Teilnehmenden, danach Ergebnisse je Gruppe festhalten',
    board: 'Ergebnisse',
    slides: (board) => [
      {
        type: 'teams',
        config: { title: 'Gruppen bilden', groupSize: 4 },
        notes: 'Alle geben ihren Namen ein, dann im Steuerpult einteilen (voreingestellt: Gruppen zu viert, im Editor änderbar).',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'tasks',
        config: {
          title: 'Arbeitsauftrag',
          body: 'Was ist das Ziel der Gruppenarbeit, und was soll am Ende vorliegen?',
          steps: [
            { label: 'Allein lesen und Notizen machen', minutes: 5 },
            { label: 'In der Gruppe austauschen', minutes: 12 },
            { label: 'Ergebnis festhalten', minutes: 5 },
          ],
        },
        notes:
          'Beschreibung, Unteraufgaben und ggf. „Aufgabe je Gruppe“ im Editor anpassen, Dateien anhängen. Die Phasen starten beim Öffnen der Folie, die laufende Unteraufgabe ist überall hervorgehoben. Teilnehmende haken auf ihrem Gerät ab – Beamer und Steuerpult zeigen, wer fertig ist.',
        schedule: { autoCountdown: true },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was hat eure Gruppe herausgefunden?',
          task: 'Ein Ergebnis pro Karte. Jede Gruppe sieht nur ihre eigenen Karten.',
          maxCards: 6,
          perTeam: true,
        },
        notes: 'Jede Gruppe stellt ihre Karten vor – die Herkunft steht als „G1“, „G2“ … an jeder Karte.',
        schedule: { phases: [{ label: 'Ergebnisse vorstellen', minutes: 10 }] },
      },
    ],
  },
  {
    id: 'think-pair-share',
    name: 'Think-Pair-Share',
    description: 'Erst allein überlegen, dann zu zweit austauschen, dann im Plenum teilen – mit Paaren und Phasen',
    slides: () => [
      {
        type: 'teams',
        config: { title: 'Paare bilden', groupSize: 2 },
        notes:
          'Alle geben ihren Namen ein, dann im Steuerpult in Paare einteilen – bei ungerader Zahl entsteht eine Dreiergruppe. Im Raum genügt auch „mit der Nachbarin, dem Nachbarn“.',
        schedule: { plannedMinutes: 2 },
      },
      {
        type: 'tasks',
        config: {
          title: 'Think – Pair – Share',
          body: 'Wie könnten wir …? Erst jede Person für sich, dann zu zweit, zum Schluss teilen wir im Plenum.',
          steps: [
            { label: 'Think: allein überlegen und Stichpunkte notieren', minutes: 3 },
            { label: 'Pair: zu zweit austauschen und eine Idee auswählen', minutes: 5 },
            { label: 'Share: im Plenum teilen', minutes: 10 },
          ],
          checkable: false,
        },
        notes:
          'Frage in der Beschreibung konkret formulieren. Die Phasen starten beim Öffnen der Folie, Handys vibrieren bei jedem Wechsel. Im Share-Teil nur einige Paare reihum vorstellen lassen – die Zufallsauswahl im Steuerpult hilft.',
        schedule: { autoCountdown: true },
      },
    ],
  },
  {
    id: 'case-work',
    name: 'Fallarbeit in Gruppen',
    description: 'Jede Gruppe bearbeitet einen eigenen Fall mit festen Rollen, hält ihre Lösung fest und stellt sie vor',
    board: 'Fallarbeit',
    slides: (board) => [
      {
        type: 'teams',
        config: { title: 'Gruppen bilden', groupSize: 4 },
        notes: 'Alle geben ihren Namen ein, dann im Steuerpult in Vierergruppen einteilen – vier Rollen, vier Personen.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'tasks',
        config: {
          title: 'Fallarbeit',
          body: 'Lest euren Fall, findet den Kern des Problems und erarbeitet eine Lösung. Am Ende stellt ihr sie in drei Minuten vor.',
          steps: [
            { label: 'Fall lesen', minutes: 5 },
            { label: 'Problem benennen: Worum geht es wirklich?', minutes: 10 },
            { label: 'Lösung erarbeiten', minutes: 15 },
            { label: 'Vorstellung vorbereiten', minutes: 5 },
          ],
          groupTasks: ['Fall 1', 'Fall 2', 'Fall 3'],
          roles: ['Moderation', 'Zeit', 'Protokoll', 'Präsentation'],
        },
        notes:
          'Die Fälle unter „Aufgabe je Gruppe“ kurz benennen und als Dateien anhängen. Die Rollen werden in jeder Gruppe verteilt: Moderation hält das Gespräch am Laufen, Zeit achtet auf die Phasen, Protokoll schreibt mit, Präsentation stellt vor.',
        schedule: { autoCountdown: true },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Eure Lösung in Stichpunkten',
          task: 'Die Protokoll-Rolle hält die Lösung fest, ein Punkt pro Karte.',
          maxCards: 5,
          perTeam: true,
        },
        notes:
          'Danach stellt jede Gruppe ihren Fall und ihre Lösung vor – die Präsentations-Rolle spricht. Die Herkunft steht als „G1“, „G2“ … an jeder Karte.',
        schedule: {
          phases: [
            { label: 'Lösung festhalten', minutes: 5 },
            { label: 'Ergebnisse vorstellen', minutes: 15 },
          ],
        },
      },
    ],
  },
  {
    id: 'stations',
    name: 'Stationen / World Café',
    description: 'Gruppen wandern von Station zu Station, jede Runde eine neue Frage – danach sammeln alle ihre Erkenntnisse',
    board: 'Stationen',
    slides: (board) => [
      {
        type: 'teams',
        config: { title: 'Gruppen für die Stationen', splitBy: 'count', groupCount: 3 },
        notes:
          'Alle geben ihren Namen ein, dann im Steuerpult einteilen – voreingestellt sind drei Gruppen, so viele wie Stationen (im Editor änderbar). Jede Station bekommt einen Tisch oder ein Flipchart, online einen eigenen Breakout-Raum.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'tasks',
        config: {
          title: 'Stationen',
          body: 'Jede Gruppe beginnt an ihrer Station und wechselt mit jeder Runde zur nächsten. Lest, was die Gruppen vor euch notiert haben, und baut darauf auf.',
          steps: [
            { label: 'Runde 1', minutes: 10 },
            { label: 'Runde 2', minutes: 10 },
            { label: 'Runde 3', minutes: 10 },
          ],
          groupTasks: ['Was läuft gut?', 'Was hindert uns?', 'Was probieren wir aus?'],
          rotate: true,
          checkable: false,
        },
        notes:
          'Fragen der Stationen unter „Aufgabe je Gruppe“ anpassen – genauso viele Runden wie Stationen. Jede Gruppe sieht auf ihren Geräten, wo sie gerade dran ist; mit jeder Phase wechselt die Station. Optional bleibt je Station eine Person als Gastgeberin und fasst für die nächste Gruppe zusammen.',
        schedule: { autoCountdown: true },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was nehmt ihr aus den Stationen mit?',
          task: 'Eine Erkenntnis pro Karte.',
          maxCards: 3,
        },
        notes: 'Zurück im Plenum: Jede Person schreibt bis zu drei Erkenntnisse. Karten gemeinsam durchgehen, Muster benennen.',
        schedule: { plannedMinutes: 10 },
      },
    ],
  },
  {
    id: 'reflection',
    name: 'Einzelreflexion',
    description: 'Jede Person beantwortet still für sich ein paar Leitfragen und hakt sie ab – ohne Gruppen',
    slides: () => [
      {
        type: 'tasks',
        config: {
          title: 'Einzelreflexion',
          body: 'Nimm dir ein paar Minuten für dich und schreib deine Gedanken auf – auf Papier oder in dein Notizbuch. Niemand sammelt sie ein.',
          steps: [
            { label: 'Was habe ich heute gelernt?', minutes: 3 },
            { label: 'Was hat mich überrascht?', minutes: 2 },
            { label: 'Was probiere ich als Erstes aus?', minutes: 3 },
          ],
          groups: false,
        },
        notes:
          'Ruhe lassen, nicht kommentieren. Die Antworten bleiben bei den Teilnehmenden – das Abhaken zeigt nur, wer schon durch ist. Danach können zwei, drei Freiwillige einen Gedanken teilen.',
        schedule: { autoCountdown: true },
      },
    ],
  },
  {
    id: 'self-study',
    name: 'Selbstlernphase',
    description: 'Unterlagen im eigenen Tempo durcharbeiten und abhaken, was erledigt ist – auch als Hausaufgabe',
    slides: () => [
      {
        type: 'tasks',
        config: {
          title: 'Selbstlernphase',
          body: 'Arbeite die Unterlagen in deinem Tempo durch und hake ab, was du erledigt hast. Fragen notierst du für die gemeinsame Runde danach.',
          steps: [
            { label: 'Unterlagen lesen', minutes: 15 },
            { label: 'Übung bearbeiten', minutes: 20 },
            { label: 'Offene Fragen notieren', minutes: 0 },
          ],
          groups: false,
          checkable: true,
          doneBy: 'person',
          releaseOnShow: true,
        },
        notes:
          'Dateien oder Links im Editor anhängen – sie werden beim Erreichen der Folie freigegeben. Die letzte Unteraufgabe hat keine feste Zeit: weiterschalten, wenn die meisten fertig sind. Das Steuerpult zeigt, wer noch arbeitet. Als Hausaufgabe: Folie am Ende zeigen, abgehakt wird bis zum nächsten Termin.',
        schedule: { autoCountdown: true },
      },
    ],
  },
  {
    id: 'retro',
    name: 'Retro',
    description: 'Schneller Rückblick: Pinnwand Gut / Verbessern / Ideen, daraus Maßnahmen ableiten, punkten und festhalten',
    board: 'Retro',
    slides: (board) => [
      {
        type: 'pinboard',
        config: {
          title: 'Wie lief es?',
          task: 'Eine Notiz pro Gedanke. Wähle die passende Spalte.',
          columns: ['Gut', 'Verbessern', 'Ideen'],
        },
        notes:
          'Den Zeitraum klar benennen, auf den wir zurückblicken. Erst schreiben lassen, dann Spalte für Spalte durchgehen – nur Verständnisfragen, noch keine Lösungen.',
        schedule: {
          phases: [
            { label: 'Schreiben', minutes: 5 },
            { label: 'Spalten durchgehen', minutes: 10 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was wollen wir als Nächstes anders machen?',
          task: 'Eine konkrete Maßnahme pro Karte – gern mit Blick auf die Pinnwand. Höchstens drei.',
          maxCards: 3,
        },
        notes: 'Aus „Verbessern“ und „Ideen“ werden Maßnahmen: klein, überprüfbar, im eigenen Einfluss. Kurz vorlesen lassen.',
        schedule: { plannedMinutes: 5 },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Was ist am wichtigsten?', dots: 3, targets: 'cards' },
        notes: 'Drei Punkte pro Person, auch mehrere auf dieselbe Maßnahme.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'board',
        config: { board, mode: 'table', prompt: 'Unsere Maßnahmen', targets: 'cards', columns: ['Verantwortlich', 'Bis'] },
        notes:
          'Im Steuerpult „Top 3 nach Punkten übernehmen“. Je Maßnahme genau eine verantwortliche Person – lieber zwei erledigte als fünf offene.',
        schedule: { plannedMinutes: 10 },
      },
    ],
  },
  {
    id: 'stop-keep-start',
    name: 'Stop, Keep, Start',
    description: 'Kartenwand: Was lassen wir, was behalten wir, was fangen wir an? Bündeln, punkten, Vereinbarungen festhalten',
    board: 'Stop Keep Start',
    slides: (board) => [
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was sollten wir lassen, was beibehalten, was neu anfangen?',
          task: 'Eine Sache pro Karte, als Verhalten formuliert. Wähle für jede Karte:\n• Stop – damit hören wir auf\n• Keep – das behalten wir bei\n• Start – damit fangen wir an',
          maxCards: 6,
          tags: ['Stop', 'Keep', 'Start'],
          startHidden: true,
        },
        notes:
          'Anders als die Retro schaut Stop, Keep, Start nach vorn: Es geht um Gewohnheiten und Vereinbarungen, nicht um den Rückblick. Erst still schreiben – die Karten bleiben verborgen. Dann aufdecken und reihum vorlesen, zuerst alle Stop-, dann Keep-, dann Start-Karten.',
        schedule: {
          phases: [
            { label: 'Still schreiben', minutes: 7 },
            { label: 'Reihum vorlesen', minutes: 10 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: { board, mode: 'cluster', prompt: 'Ähnliche Karten zu Themen bündeln', rights: 'own', showUnsorted: true },
        notes:
          'Stop, Keep und Start möglichst nicht im selben Thema mischen – jede Gruppe zeigt, wie sich ihre Karten verteilen. Ein Thema mit Stop und Start zugleich ist ein Konflikt, den es sich zu besprechen lohnt. Jede Karte braucht ein Thema, auch allein – Punkte und Tabelle sehen danach nur noch Themen.',
        schedule: { plannedMinutes: 12 },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Was wollen wir verbindlich vereinbaren?', dots: 3 },
        notes:
          'Drei Punkte pro Person, auch mehrere auf dasselbe Thema. Keep-Themen ruhig mitnehmen – was gut läuft, verdient eine bewusste Vereinbarung.',
        schedule: { plannedMinutes: 4 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'table',
          prompt: 'Unsere Vereinbarungen',
          columns: ['Vereinbarung', 'Verantwortlich', 'Ab wann', 'Überprüfen am'],
        },
        notes:
          'Im Steuerpult „Top 3 nach Punkten übernehmen“. Jedes Thema in einen Satz fassen, den alle unterschreiben würden („Wir …“). „Überprüfen am“ ist der Termin, an dem wir schauen, ob es gehalten hat.',
        schedule: { plannedMinutes: 15 },
      },
    ],
  },
  {
    id: 'impact-effort',
    name: 'Nutzen-Aufwand-Matrix',
    description: 'Kartenwand: Maßnahmen sammeln, bündeln und gemeinsam in die Matrix Nutzen × Aufwand legen, Quick Wins festhalten',
    board: 'Maßnahmen',
    slides: (board) => [
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Welche Maßnahmen schlägst du vor?',
          task: 'Eine Maßnahme pro Karte, als Tätigkeit formuliert („Wöchentliches Kurz-Update einführen“). Höchstens drei.',
          maxCards: 3,
          startHidden: true,
        },
        notes:
          'Bereits bekannte Maßnahmen kann die Moderation im Steuerpult vorab als Karten ergänzen. Erst still schreiben, dann aufdecken und kurz vorstellen lassen.',
        schedule: {
          phases: [
            { label: 'Still schreiben', minutes: 5 },
            { label: 'Vorstellen', minutes: 8 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: { board, mode: 'cluster', prompt: 'Doppelte und ähnliche Maßnahmen zusammenfassen', rights: 'host' },
        notes:
          'Die Moderation fasst Doppeltes zusammen, die Gruppe bestätigt. Jede Gruppe ist danach eine klar benannte Maßnahme – auch einzelne Karten brauchen eine eigene Gruppe, sonst fehlen sie in der Matrix.',
        schedule: { plannedMinutes: 8 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'place',
          prompt: 'Wo liegt jede Maßnahme?',
          lanes: [
            { title: 'hoch', cells: ['Quick Wins', 'Strategisch'] },
            { title: 'gering', cells: ['Mitnehmen', 'Zurückstellen'] },
          ],
          xLabel: 'Aufwand: gering → hoch',
          yLabel: 'Nutzen',
          rights: 'host',
          showUnsorted: true,
        },
        notes:
          'Maßnahme für Maßnahme: kurz diskutieren, dann legt die Moderation sie ins Feld. Bei Uneinigkeit nicht lange streiten – Handzeichen „eher links oder eher rechts?“ und weiter. Wer mitschieben soll, schaltet im Steuerpult auf „Alle bearbeiten gemeinsam“.',
        schedule: { plannedMinutes: 20 },
      },
      {
        type: 'board',
        config: { board, mode: 'table', prompt: 'Quick Wins und nächste Schritte', columns: ['Erster Schritt', 'Verantwortlich', 'Bis'] },
        notes:
          'Im Steuerpult die Quick Wins und die wichtigsten strategischen Maßnahmen einzeln über „Zeile hinzufügen“ übernehmen. Bewusst sagen, was zurückgestellt wird.',
        schedule: { plannedMinutes: 15 },
      },
    ],
  },
  {
    id: 'one-two-four-all',
    name: '1-2-4-All',
    description:
      'Erst allein, dann zu zweit, dann zu viert nachdenken – jede Vierergruppe hält ihre stärksten Ideen fest, danach alle zusammen',
    board: 'Ideen 1-2-4',
    slides: (board) => [
      {
        type: 'teams',
        config: { title: 'Vierergruppen bilden', groupSize: 4 },
        notes:
          'Im Steuerpult in Vierergruppen einteilen – bei Rest entstehen einzelne Dreier- oder Fünfergruppen. In jeder Gruppe finden sich gleich zwei Paare. Online gehen die Gruppen in Breakout-Räume, die Paare bilden sich dort.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Was könnten wir tun, um …?',
          task: '1 – Allein: still eigene Gedanken notieren, auf Papier.\n2 – Zu zweit: austauschen und auf den Ideen der anderen Person aufbauen.\n4 – Zu viert: die stärksten Ideen auswählen; jede Person hält eine davon als Karte fest.',
          maxCards: 1,
          perTeam: true,
          startHidden: true,
        },
        notes:
          'Frage im Editor konkret formulieren. Der Phasen-Countdown startet beim Öffnen der Folie und führt durch alle drei Runden – die Zeiten sind bewusst knapp. Karten schreiben erst die Vierergruppen; jede Gruppe sieht nur ihre eigenen.',
        schedule: {
          phases: [
            { label: '1 – Allein nachdenken', minutes: 2 },
            { label: '2 – Zu zweit', minutes: 4 },
            { label: '4 – Zu viert, Karten schreiben', minutes: 8 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: { board, mode: 'cluster', prompt: 'Alle: Was sticht heraus?', rights: 'host', showUnsorted: true },
        notes:
          'Reihum stellt jede Gruppe die eine Idee vor, die am meisten heraussticht – nicht alle. Die Herkunft steht als „G1“, „G2“ … an jeder Karte. Die Moderation bündelt Ähnliches; auch einzelne Karten bekommen ein eigenes Thema, sonst fehlen sie bei den Punkten.',
        schedule: { plannedMinutes: 15 },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Welche Ideen sollten wir weiterverfolgen?', dots: 3 },
        notes: 'Drei Punkte pro Person, auch mehrere auf dasselbe Thema. Die zwei, drei Themen vorn kurz besprechen: Wer nimmt sie mit?',
        schedule: { plannedMinutes: 5 },
      },
    ],
  },
  {
    id: 'pre-mortem',
    name: 'Pre-Mortem',
    description:
      'Vorhaben ist gescheitert – warum? Ursachen sammeln, bündeln, nach Auswirkung und Wahrscheinlichkeit einschätzen, Gegenmaßnahmen',
    board: 'Pre-Mortem',
    slides: (board) => [
      {
        type: 'content',
        config: {
          title: 'Stell dir vor: Das Vorhaben ist gescheitert.',
          body: 'Es ist ein Jahr später. Alles, was schiefgehen konnte, ist schiefgegangen.\n\nWas ist passiert?',
        },
        notes:
          'Langsam vorlesen und kurz Stille lassen. Das Scheitern als feststehende Tatsache setzen – so fällt es leichter, Bedenken auszusprechen, die sonst als Schwarzmalerei gelten.',
        schedule: { plannedMinutes: 2 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Warum ist das Vorhaben gescheitert?',
          task: 'Ein Grund pro Karte, so konkret wie möglich – auch Unbequemes. Höchstens fünf.',
          maxCards: 5,
          startHidden: true,
        },
        notes:
          'Erst still schreiben – die Karten bleiben verborgen, damit niemand sich an anderen ausrichtet. Dann aufdecken und reihum vorlesen. Keine Diskussion, ob etwas „wirklich passieren würde“.',
        schedule: {
          phases: [
            { label: 'Still schreiben', minutes: 7 },
            { label: 'Reihum vorlesen', minutes: 10 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: { board, mode: 'cluster', prompt: 'Ähnliche Ursachen zu Themen bündeln', rights: 'own', showUnsorted: true },
        notes:
          'Alle ordnen ihre eigenen Karten zu, die Moderation benennt die Themen mit der Gruppe – möglichst als Ursache („Keine klare Zuständigkeit“), nicht als Folge. Jede Karte braucht ein Thema, auch allein – Punkte und Einschätzung sehen danach nur noch Themen.',
        schedule: { plannedMinutes: 12 },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Welche Ursachen sollten wir ernst nehmen?', dots: 3 },
        notes:
          'Drei Punkte pro Person, auch mehrere auf dasselbe Thema. Nur die Themen mit den meisten Punkten werden gleich eingeschätzt.',
        schedule: { plannedMinutes: 4 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'rate',
          prompt: 'Wie schwer wiegen die Ursachen?',
          top: 5,
          scales: RISK_SCALES,
          quadrants: RISK_QUADRANTS,
        },
        notes:
          'Alle schätzen die fünf Themen mit den meisten Punkten nach Auswirkung und Wahrscheinlichkeit ein. Oben rechts liegt, was wir sofort angehen; oben links braucht einen Notfallplan.',
        schedule: { plannedMinutes: 8 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'table',
          prompt: 'Gegenmaßnahmen',
          columns: ['Gegenmaßnahme', 'Frühwarnzeichen', 'Verantwortlich', 'Bis'],
        },
        notes:
          'Im Steuerpult „Top 3 nach Punkten übernehmen“, mit der Matrix abgleichen und je Ursache eine Gegenmaßnahme festlegen. Das Frühwarnzeichen sagt, woran wir merken, dass es gerade passiert.',
        schedule: { plannedMinutes: 15 },
      },
    ],
  },
  {
    id: 'lean-coffee',
    name: 'Lean Coffee',
    description: 'Themen sammeln, punkten und der Reihe nach in festen Zeitfenstern besprechen – Agenda entsteht im Raum',
    board: 'Lean Coffee',
    slides: (board) => [
      {
        type: 'board',
        config: {
          board,
          mode: 'collect',
          prompt: 'Worüber möchtest du heute sprechen?',
          task: 'Ein Thema pro Karte, in wenigen Worten. Höchstens zwei.',
          maxCards: 2,
          askName: true,
        },
        notes: 'Jede Person stellt ihre Themen danach in einem Satz vor – noch nicht diskutieren. Doppelte im Steuerpult ausblenden.',
        schedule: {
          phases: [
            { label: 'Themen schreiben', minutes: 4 },
            { label: 'In einem Satz vorstellen', minutes: 6 },
          ],
          autoCountdown: true,
        },
      },
      {
        type: 'board',
        config: { board, mode: 'dots', prompt: 'Worüber wollen wir zuerst sprechen?', dots: 3, targets: 'cards' },
        notes: 'Drei Punkte pro Person, auch mehrere auf dasselbe Thema. Die Reihenfolge der Punkte ist die Agenda.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'place',
          prompt: 'Ein Thema nach dem anderen',
          lanes: [{ title: '', cells: ['Als Nächstes', 'Im Gespräch', 'Besprochen'] }],
          targets: 'cards',
          top: 8,
          rights: 'host',
          showUnsorted: true,
        },
        notes:
          'Thema mit den meisten Punkten nach „Im Gespräch“ ziehen und „Phasen starten“ – acht Minuten je Thema. Ist die Zeit um: Daumen hoch heißt weiter („+1 Min.“, gern mehrmals), Daumen runter heißt nächstes Thema („Nächste Phase“). Besprochenes nach rechts.',
        schedule: { phases: LEAN_COFFEE_PHASES, autoCountdown: false },
      },
      {
        type: 'board',
        config: {
          board,
          mode: 'table',
          prompt: 'Was nehmen wir mit?',
          targets: 'cards',
          columns: ['Erkenntnis', 'Nächster Schritt', 'Verantwortlich'],
        },
        notes:
          'Im Steuerpult die besprochenen Themen nach Punkten übernehmen (z. B. Top 5) und je Thema festhalten, was wir mitnehmen. Nicht jedes Thema braucht einen nächsten Schritt.',
        schedule: { plannedMinutes: 10 },
      },
    ],
  },
  {
    id: 'consent',
    name: 'Konsenscheck',
    description: 'Vorschlag vorstellen, Zustimmung abfragen, Einwände einarbeiten und erneut prüfen',
    slides: () => [
      {
        type: 'content',
        config: {
          title: 'Der Vorschlag',
          body: 'Was wir entscheiden – und was nicht\nWas sich dadurch ändert\nAb wann es gilt und wann wir es überprüfen',
        },
        notes: 'Vorschlag im Editor eintragen und vorstellen. Danach nur Verständnisfragen – Meinungen kommen gleich.',
        schedule: { plannedMinutes: 5 },
      },
      {
        type: 'choice',
        config: {
          question: 'Kannst du den Vorschlag mittragen?',
          task: 'Ein schwerwiegender Einwand heißt: Der Vorschlag schadet uns oder unserem Ziel – nicht nur „ich hätte es anders gemacht“.',
          options: CONSENT_OPTIONS,
          startHidden: true,
        },
        notes:
          'Das Ergebnis bleibt verborgen, bis alle abgestimmt haben – so richtet sich niemand nach den anderen. Gibt es keinen schwerwiegenden Einwand, ist der Vorschlag angenommen; die nächsten beiden Folien dann überspringen.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'open',
        config: {
          question: 'Was müsste sich ändern, damit du zustimmen kannst?',
          task: 'Nenne deinen Einwand oder deine Bedenken – und wie der Vorschlag besser würde.',
        },
        notes:
          'Einwände sind Hinweise, keine Blockade. Mit der Gruppe prüfen: Welche Änderung nimmt den Einwand auf, ohne das Ziel zu verfehlen? Den geänderten Vorschlag laut zusammenfassen.',
        schedule: {
          phases: [
            { label: 'Schreiben', minutes: 3 },
            { label: 'Einwände einarbeiten', minutes: 10 },
          ],
        },
      },
      {
        type: 'choice',
        config: {
          question: 'Und mit den Änderungen – kannst du ihn jetzt mittragen?',
          options: CONSENT_OPTIONS,
          startHidden: true,
        },
        notes:
          'Mit der ersten Runde vergleichen. Bleibt ein schwerwiegender Einwand, die Entscheidung vertagen und festhalten, was bis dahin geklärt werden muss.',
        schedule: { plannedMinutes: 3 },
      },
    ],
  },
  {
    id: 'feedback',
    name: 'Feedbackrunde',
    description: 'Erwartung erfüllt? Mit Rückblick auf die eigenen Erwartungen, Mitnehmen und anders machen',
    slides: (_board, { boards }) => [
      {
        type: 'feedback',
        config: {
          question: 'Wurden deine Erwartungen erfüllt?',
          withComment: true,
          commentLabel: 'Was nimmst du mit?',
          recall: expectationsBoard(boards),
        },
        notes:
          'Alle sehen auf ihrem Gerät die eigenen Karten aus der Erwartungsrunde. Reihum in derselben Reihenfolge wie am Anfang: Sterne, dann ein Satz, was man mitnimmt.',
        schedule: { plannedMinutes: 8 },
      },
      {
        type: 'open',
        config: { question: 'Was würdest du beim nächsten Mal anders machen?' },
        notes:
          'Mehrere Antworten pro Person sind möglich. Nicht kommentieren oder rechtfertigen – bedanken und in die Vorbereitung des nächsten Termins mitnehmen.',
        schedule: { plannedMinutes: 4 },
      },
    ],
  },
  {
    id: 'closing',
    name: 'Abschluss mit Q&A',
    description: 'Fragen mit Upvotes, Feedback und Dank',
    slides: () => [
      {
        type: 'qa',
        config: { title: 'Eure Fragen', moderated: true },
        notes:
          'Fragen erscheinen erst nach deiner Freigabe. Die mit den meisten Stimmen zuerst; was offen bleibt, schriftlich nachreichen.',
        schedule: { plannedMinutes: 10 },
      },
      {
        type: 'feedback',
        config: { question: 'Wie hat dir der Termin gefallen?', withComment: true },
        notes: 'Kurz Zeit geben, die Kommentare nicht vorlesen – sie stehen im Archiv.',
        schedule: { plannedMinutes: 3 },
      },
      {
        type: 'content',
        config: { title: 'Danke!', body: 'Schön, dass du dabei warst.' },
        notes: 'Kurz sagen, wie es weitergeht – Fotoprotokoll, nächster Termin, Ansprechperson.',
        schedule: { plannedMinutes: 1 },
      },
    ],
  },
];

/** Folien eines Bausteins mit eindeutigem Wand-Namen. */
export function blockSlides(block: SlideBlock, board?: string, context: BlockContext = { boards: [] }): BlockSlide[] {
  return block.slides((board ?? block.board ?? 'Karten').trim().slice(0, 60) || 'Karten', context);
}

/** Wand für Fragen und Themen, die jederzeit vom Handy aus abgelegt werden können */
export const PARKING_BOARD = 'Parkplatz';

/** Beitritt zu Beginn (Startfolien und Vorlagen): Code, QR-Code und wer schon da ist */
export const JOIN_SLIDE: BlockSlide = {
  type: 'join',
  config: { title: 'Gleich geht’s los.', body: 'Mach schon mal mit – auf dem Handy oder im Browser.', style: 'welcome' },
  notes:
    'Läuft, während alle ankommen. Unten erscheint für jede Person, die beitritt, ein Kreis. Wer schon dabei ist, ist bei den ersten Fragen gleich mit.',
  schedule: { plannedMinutes: 5 },
};

/**
 * Startfolien einer neuen Präsentation („Mit Startfolien“): das Gerüst eines
 * Workshops – Ankommen, Parkplatz, wer ist da, Erwartungen; am Ende Vorsatz,
 * Vorher-Nachher-Vergleich, offene Punkte, Fragen und Feedback mit Rückblick auf
 * die eigenen Erwartungen. Dazwischen kommt der Inhalt (Import, Bausteine).
 * Zugleich die Vorlage „Workshop-Gerüst“ (`templates.ts`).
 */
export const STARTER_SLIDES: BlockSlide[] = [
  JOIN_SLIDE,
  {
    type: 'board',
    config: {
      board: PARKING_BOARD,
      mode: 'collect',
      prompt: 'Parkplatz: Fragen und Themen für später',
      task: 'Was dir zwischendurch einfällt, kannst du jederzeit hier ablegen – auf jeder Folie.',
      maxCards: 10,
      anytime: true,
    },
    notes: 'Kurz zeigen, dass der Parkplatz den ganzen Termin über offen ist. Am Ende schauen wir gemeinsam darauf.',
    schedule: { plannedMinutes: 2 },
  },
  {
    type: 'wordcloud',
    config: { question: 'Aus welchem Bereich kommst du?', maxWords: 1 },
    notes: 'Zeigt, wer im Raum ist. Zwei oder drei große Begriffe aufgreifen.',
    schedule: { plannedMinutes: 3 },
  },
  {
    type: 'choice',
    config: {
      question: 'Wie viel hast du mit dem Thema heute schon zu tun?',
      options: ['Täglich', 'Mehrmals pro Woche', 'Ab und zu', 'Noch gar nicht'],
    },
    notes: 'Hilft, das Niveau einzuschätzen. Ergebnis kurz kommentieren und den Inhalt danach ausrichten.',
    schedule: { plannedMinutes: 2 },
  },
  {
    type: 'scale',
    config: { question: 'Wie sicher fühlst du dich heute mit dem Thema?', max: 5, minLabel: 'unsicher', maxLabel: 'sehr sicher' },
    notes: 'Dieselbe Frage kommt am Ende noch einmal – so wird der Unterschied sichtbar.',
    schedule: { plannedMinutes: 2 },
  },
  {
    type: 'board',
    config: {
      board: EXPECTATIONS_BOARD,
      mode: 'collect',
      prompt: 'Was erhoffst du dir von diesem Termin?',
      maxCards: 2,
      askName: true,
    },
    notes:
      'Reihum: Jede Person nennt ihre Erwartung und tippt sie selbst ein. Die Feedbackrunde am Ende zeigt jeder Person ihre eigenen Karten wieder.',
    schedule: { plannedMinutes: 10 },
  },
  {
    type: 'board',
    config: {
      board: EXPECTATIONS_BOARD,
      mode: 'place',
      prompt: 'Was davon schaffen wir heute?',
      lanes: [{ title: '', cells: ['Heute', 'Später', 'Parkplatz'] }],
    },
    notes: 'Gemeinsam einordnen – ehrlich sagen, was heute nicht drin ist.',
    schedule: { plannedMinutes: 5 },
  },
  {
    type: 'board',
    config: { board: 'Vorsatz', mode: 'collect', prompt: 'Was probierst du als Erstes aus?', maxCards: 2 },
    notes: 'Möglichst konkret: was, wann, mit wem.',
    schedule: { plannedMinutes: 5 },
  },
  {
    type: 'scale',
    config: { question: 'Wie sicher fühlst du dich jetzt mit dem Thema?', max: 5, minLabel: 'unsicher', maxLabel: 'sehr sicher' },
    notes: 'Mit dem Anfang vergleichen.',
    schedule: { plannedMinutes: 2 },
  },
  {
    type: 'board',
    config: { board: PARKING_BOARD, mode: 'collect', prompt: 'Parkplatz: Was ist offen geblieben?', maxCards: 10 },
    notes: 'Hier liegen alle Karten vom Parkplatz. Durchgehen: beantworten, mitnehmen oder bewusst streichen.',
    schedule: { plannedMinutes: 10 },
  },
  {
    type: 'qa',
    config: { title: 'Eure Fragen' },
    notes: 'Fragen mit den meisten Stimmen zuerst. Was offen bleibt, schriftlich nachreichen.',
    schedule: { plannedMinutes: 10 },
  },
  {
    type: 'feedback',
    config: {
      question: 'Wie hat es dir gefallen?',
      withComment: true,
      commentLabel: 'Was nimmst du mit?',
      recall: EXPECTATIONS_BOARD,
    },
    notes: 'Alle sehen auf ihrem Gerät die eigenen Erwartungen vom Anfang.',
    schedule: { plannedMinutes: 5 },
  },
  {
    type: 'content',
    config: { title: 'Danke!', body: 'Schön, dass du dabei warst.' },
    notes: 'Kurz sagen, wie es weitergeht – Fotoprotokoll, nächster Termin.',
    schedule: { plannedMinutes: 1 },
  },
];
