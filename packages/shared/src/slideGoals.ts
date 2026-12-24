import { BUILTIN_BLOCKS, type CreatableSlideType, type SlideBlock } from './blocks.ts';
import {
  BOARD_MODE_HINTS,
  BOARD_MODE_LABELS,
  BOARD_MODES,
  CREATABLE_SLIDE_TYPES,
  SLIDE_TYPE_HINTS,
  SLIDE_TYPE_LABELS,
  type BoardMode,
} from './slides.ts';

/**
 * Folientypen nach Ziel statt nach Technik: Der Einfügen-Dialog im Editor zeigt
 * zuerst diese Ziele, danach die passenden Folientypen (ein Typ darf unter
 * mehreren Zielen stehen) und Bausteine (`BUILTIN_BLOCKS`, über ihre `id`).
 * Kartenwand-Schritte stehen als eigene Einträge mit ihrem `mode`.
 */

export type GoalItem = { type: Exclude<CreatableSlideType, 'board'> } | { type: 'board'; mode: BoardMode };

export interface SlideGoal {
  id: string;
  label: string;
  description: string;
  items: GoalItem[];
  /** Kennungen passender Bausteine aus `BUILTIN_BLOCKS` */
  blocks: string[];
}

const t = (type: Exclude<CreatableSlideType, 'board'>): GoalItem => ({ type });
const b = (mode: BoardMode): GoalItem => ({ type: 'board', mode });

export const SLIDE_GOALS: SlideGoal[] = [
  {
    id: 'arrive',
    label: 'Ankommen & Stimmung',
    description: 'Beitritt zeigen, Stimmung und Vorwissen abfragen, das Eis brechen',
    items: [t('join'), t('content'), t('wordcloud'), t('scale'), t('choice'), t('sentence')],
    blocks: ['checkin', 'expectations'],
  },
  {
    id: 'collect',
    label: 'Ideen & Beiträge sammeln',
    description: 'Alle schreiben mit: Ideen, Begriffe, Freitext, Notizen in Spalten',
    items: [t('brainstorm'), t('pinboard'), t('open'), t('wordcloud'), b('collect')],
    blocks: ['stop-keep-start', 'one-two-four-all', 'retro', 'expectations'],
  },
  {
    id: 'quiz',
    label: 'Wissen prüfen',
    description: 'Quizfragen mit Punkten und Rangliste oder eine schnelle Verständnisfrage',
    items: [t('quiz'), t('podium'), t('choice'), t('ranking'), t('open')],
    blocks: [],
  },
  {
    id: 'decide',
    label: 'Abstimmen & entscheiden',
    description: 'Meinungen einholen, Optionen gewichten, Prioritäten setzen',
    items: [t('choice'), t('ranking'), t('scale'), b('dots'), b('rate'), b('choose')],
    blocks: ['consent', 'impact-effort', 'obstacles', 'retro'],
  },
  {
    id: 'questions',
    label: 'Fragen & Feedback',
    description: 'Fragen aus dem Publikum sammeln und beantworten, Rückmeldung einholen',
    items: [t('qa'), t('feedback'), t('open'), t('scale')],
    blocks: ['closing', 'feedback', 'lean-coffee', 'reflection'],
  },
  {
    id: 'workshop',
    label: 'Gruppenarbeit & Workshop',
    description: 'Gruppen bilden, Karten sammeln, clustern, punkten und Ergebnisse festhalten',
    items: [
      t('teams'),
      b('collect'),
      b('cluster'),
      b('place'),
      b('dots'),
      b('rate'),
      b('choose'),
      b('table'),
      t('tasks'),
      t('download'),
      t('pause'),
    ],
    blocks: [
      'groupwork',
      'assignment',
      'think-pair-share',
      'case-work',
      'stations',
      'reflection',
      'self-study',
      'one-two-four-all',
      'obstacles',
      'obstacles-v3',
      'stop-keep-start',
      'impact-effort',
      'pre-mortem',
      'lean-coffee',
      'retro',
      'expectations',
    ],
  },
  {
    id: 'show',
    label: 'Inhalt zeigen',
    description: 'Text, Beitritts-Code, Dateien zum Herunterladen oder eine Pause – ohne Beteiligung',
    items: [t('content'), t('join'), t('download'), t('pause')],
    blocks: ['closing', 'self-study'],
  },
];

/** Eindeutiger Schlüssel eines Eintrags: Typ bzw. `board:<mode>` */
export const goalItemKey = (item: GoalItem): string => (item.type === 'board' ? `board:${item.mode}` : item.type);

export const goalItemLabel = (item: GoalItem): string =>
  item.type === 'board' ? BOARD_MODE_LABELS[item.mode] : SLIDE_TYPE_LABELS[item.type];

export const goalItemHint = (item: GoalItem): string => (item.type === 'board' ? BOARD_MODE_HINTS[item.mode] : SLIDE_TYPE_HINTS[item.type]);

/** Vollständige Liste für „Alle Folientypen“ – in der bisherigen Reihenfolge, Kartenwand-Schritte am Ende */
export const ALL_GOAL_ITEMS: GoalItem[] = [
  ...CREATABLE_SLIDE_TYPES.flatMap((type) => (type === 'board' ? [] : [t(type)])),
  ...BOARD_MODES.map(b),
];

/** Kleinschreibung, Umlaute wie „ue“, damit „pruefen“ auch „prüfen“ findet; übrige Akzente entfallen („Café“ → „cafe“) */
const normalize = (s: string) =>
  s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '');

/** Wörter, unter denen Leute einen Typ suchen, auch wenn er bei uns anders heißt */
const SEARCH_ALIASES: Partial<Record<string, string>> = {
  choice: 'Abstimmung Umfrage Poll Multiple Choice Mehrfachauswahl Einfachauswahl',
  wordcloud: 'Word Cloud Begriffe',
  qa: 'Fragerunde Fragen Publikumsfragen',
  quiz: 'Test Wissenstest Prüfung',
  scale: 'Bewertung Rating Zustimmung',
  open: 'Freitext Textantwort',
  teams: 'Gruppenarbeit Gruppeneinteilung Breakout',
  download: 'Unterlagen Downloads Links Material',
  ranking: 'Reihenfolge Priorisierung',
  feedback: 'Rückmeldung Sterne',
  pause: 'Kaffeepause Break',
  tasks: 'Arbeitsauftrag Gruppenarbeit',
};

const haystacks = new Map(
  ALL_GOAL_ITEMS.map((item) => {
    const key = goalItemKey(item);
    const goals = SLIDE_GOALS.filter((g) => g.items.some((i) => goalItemKey(i) === key));
    const words = [
      goalItemLabel(item),
      goalItemHint(item),
      item.type === 'board' ? SLIDE_TYPE_LABELS.board : '',
      ...goals.map((g) => g.label),
      SEARCH_ALIASES[key] ?? '',
    ];
    return [key, normalize(words.join(' '))];
  }),
);

/** Suche über die mitgelieferten Bausteine: jedes Wort muss in Name, Beschreibung oder Ziel vorkommen */
export function searchBlocks(query: string): SlideBlock[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return BUILTIN_BLOCKS.filter((block) => {
    const goals = SLIDE_GOALS.filter((g) => g.blocks.includes(block.id)).map((g) => g.label);
    const hay = normalize(['Baustein', block.name, block.description, ...goals].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

/** Suche über alle Folientypen: jedes Wort der Eingabe muss in Name, Beschreibung oder Ziel vorkommen */
export function searchGoalItems(query: string): GoalItem[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return ALL_GOAL_ITEMS.filter((item) => {
    const hay = haystacks.get(goalItemKey(item)) ?? '';
    return words.every((w) => hay.includes(w));
  });
}
