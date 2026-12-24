import {
  finalLevels,
  levelLabel,
  levelOrigin,
  parseBoardKey,
  SLIDE_TYPE_LABELS,
  slideHeadline,
  teamLabel,
  type PostStatus,
  type QuizAnswer,
  type ResponsePayloads,
  type RunState,
  type Slide,
} from '@slides/shared';
import { json, one, query, type Db } from './db.ts';
import { boardSummary } from './board.ts';
import { computeResults, loadSlides } from './snapshot.ts';

/**
 * CSV-Export einer Durchführung: eine Zeile pro Antwort bzw. Beitrag.
 * Semikolon und BOM, damit Excel mit deutschen Einstellungen die Datei direkt öffnet.
 * Zeiten in deutscher Ortszeit, Zahlen mit Komma, Bezeichnungen wie in der Oberfläche.
 * Teilnehmende erscheinen als laufende Nummer, nicht mit ihrem internen Token.
 */
export async function exportCsv(db: Db, runId: number): Promise<{ name: string; csv: string } | null> {
  const run = await one<{ presentation_id: number; state: string; started_at: Date; title: string }>(
    db,
    'SELECT r.presentation_id, r.state, r.started_at, p.title FROM runs r JOIN presentations p ON p.id = r.presentation_id WHERE r.id = ?',
    [runId],
  );
  if (!run) return null;
  const slides = await loadSlides(db, run.presentation_id);
  const bySlide = new Map(slides.map((s, i) => [s.id, { slide: s, index: i + 1 }]));

  const participants = await query<{ id: number; name: string | null }>(
    db,
    'SELECT id, name FROM participants WHERE run_id = ? ORDER BY id',
    [runId],
  );
  const number = new Map(participants.map((p, i) => [p.id, i + 1]));
  const names = new Map(participants.map((p) => [p.id, p.name ?? '']));

  const rows: string[][] = [['Folie', 'Typ', 'Frage', 'Teilnehmer', 'Name', 'Runde', 'Antwort', 'Details', 'Zeitpunkt']];

  const responses = await query<{ slide_id: number; participant_id: number; round: number; payload: string; created_at: Date }>(
    db,
    'SELECT slide_id, participant_id, round, payload, created_at FROM responses WHERE run_id = ? ORDER BY slide_id, round, id',
    [runId],
  );
  const posts = await query<{
    id: number;
    slide_id: number;
    participant_id: number | null;
    author_name: string | null;
    text: string;
    column_index: number | null;
    status: PostStatus;
    votes: number;
    group_id: number | null;
    team: number | null;
    created_at: Date;
  }>(db, 'SELECT * FROM posts WHERE run_id = ? ORDER BY slide_id, id', [runId]);

  // Kartenwand: Gruppen und Kartentexte, um Punkte und Bewertungen lesbar zu machen
  const groups = await query<{ id: number; name: string }>(db, 'SELECT id, name FROM board_groups WHERE run_id = ?', [runId]);
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  const cardTexts = new Map(posts.map((p) => [p.id, p.text]));
  const label = (key: string) => {
    const parsed = parseBoardKey(key);
    if (!parsed) return key;
    const text = parsed.kind === 'group' ? groupNames.get(parsed.id) : cardTexts.get(parsed.id);
    return text ?? key;
  };

  const base = (slideId: number, participantId: number | null) => {
    const s = bySlide.get(slideId)!;
    return [
      String(s.index),
      SLIDE_TYPE_LABELS[s.slide.type],
      slideHeadline(s.slide),
      participantId === null ? '' : String(number.get(participantId) ?? ''),
      participantId === null ? 'Moderation' : (names.get(participantId) ?? ''),
    ];
  };

  for (const r of responses) {
    const s = bySlide.get(r.slide_id);
    if (!s) continue;
    const [answer, details] = describe(s.slide, json(r.payload), label);
    rows.push([...base(r.slide_id, r.participant_id), String(r.round), answer, details, localTime(r.created_at)]);
  }
  // Gruppen bilden: je Person eine Zeile mit ihrer Gruppe
  const teams = json<RunState>(run.state).teams ?? {};
  for (const [slideId, assigned] of Object.entries(teams)) {
    if (!bySlide.has(Number(slideId))) continue;
    assigned.forEach((ids, i) => {
      for (const id of ids) rows.push([...base(Number(slideId), id), '', `Gruppe ${i + 1}`, 'Gruppeneinteilung', '']);
    });
  }
  for (const p of posts) {
    const s = bySlide.get(p.slide_id);
    if (!s) continue;
    const details = [
      s.slide.type === 'pinboard' && p.column_index !== null
        ? `Spalte: ${s.slide.config.columns[p.column_index] ?? p.column_index + 1}`
        : '',
      s.slide.type === 'board' && p.column_index !== null
        ? `Kennzeichnung: ${s.slide.config.tags[p.column_index] ?? p.column_index + 1}`
        : '',
      p.team !== null ? `Arbeitsgruppe: ${teamLabel(p.team)}` : '',
      p.group_id !== null ? `Gruppe: ${groupNames.get(p.group_id) ?? p.group_id}` : '',
      p.votes > 0 ? count(p.votes, 'Stimme', 'Stimmen') : '',
      p.status === 'visible' ? '' : `Status: ${STATUS_LABELS[p.status]}`,
    ]
      .filter(Boolean)
      .join(', ');
    const row = base(p.slide_id, p.participant_id);
    if (p.author_name) row[4] = p.author_name;
    rows.push([...row, '', p.text, details, localTime(p.created_at)]);
  }
  // Einordnen: Festlegungen der Moderation
  const places = await query<{ slide_id: number; target: string; fields: string | null }>(
    db,
    'SELECT slide_id, target, fields FROM board_places WHERE run_id = ? AND fields IS NOT NULL ORDER BY slide_id, position, target',
    [runId],
  );
  for (const pl of places) {
    const s = bySlide.get(pl.slide_id);
    if (s?.slide.type !== 'board' || s.slide.config.mode !== 'choose') continue;
    const { choices } = s.slide.config;
    const list = json<string[]>(pl.fields!).map((i) => choices[Number(i)] ?? `#${Number(i) + 1}`);
    rows.push([...base(pl.slide_id, null), '', `${label(pl.target)}: ${list.join(', ')}`, 'Festlegung der Moderation', '']);
  }
  // Bewerten: endgültige Stufen je Eintrag mit Herkunft (Stimmen, Karten, Moderation, festgelegt)
  const origin = { fixed: 'festgelegt', votes: 'Stimmen', tags: 'Karten', host: 'Moderation' } as const;
  for (const slide of slides) {
    if (slide.type !== 'board' || slide.config.mode !== 'rate') continue;
    const config = slide.config;
    const { view } = await boardSummary(db, runId, slides, slide, config.rights);
    const results = computeResults(
      slide,
      responses.filter((r) => r.slide_id === slide.id && r.round === 1).map((r) => json(r.payload)),
    );
    for (const key of view.targets) {
      const levels = finalLevels(config, view, results?.type === 'board' ? results : null, key);
      if (levels.every((v) => v === null)) continue;
      const text = config.scales
        .map((sc, i) => {
          const v = levels[i] ?? null;
          return `${sc.label} ${levelLabel(sc.levels, v)}${v === null ? '' : ` (${origin[levelOrigin(config, view, key, i)]})`}`;
        })
        .join(', ');
      rows.push([...base(slide.id, null), '', `${label(key)}: ${text}`, 'Einschätzung (endgültig)', '']);
    }
  }
  // Protokollnotizen der Moderation
  const notes = await query<{ slide_id: number; text: string; updated_at: Date }>(
    db,
    'SELECT slide_id, text, updated_at FROM run_notes WHERE run_id = ?',
    [runId],
  );
  for (const n of notes) {
    if (!bySlide.has(n.slide_id)) continue;
    rows.push([...base(n.slide_id, null), '', n.text, 'Notiz der Moderation', localTime(n.updated_at)]);
  }

  return {
    name: csvName(run.title, run.started_at),
    csv: '\uFEFF' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n',
  };
}

/** Bezeichnungen wie im Steuerpult; sichtbare Beiträge bekommen keinen Status */
const STATUS_LABELS: Record<PostStatus, string> = {
  pending: 'wartet auf Freigabe',
  visible: 'sichtbar',
  hidden: 'ausgeblendet',
  answered: 'beantwortet',
};

const count = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;

const BERLIN = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function berlinParts(date: Date): Record<string, string> {
  return Object.fromEntries(BERLIN.formatToParts(date).map((p) => [p.type, p.value]));
}

/**
 * „24.12.2026 14:05:09“ in deutscher Ortszeit, unabhängig von der Zeitzone des Servers. Ohne das
 * Komma, das `toLocaleString` dazwischensetzt – sonst erkennt Excel kein Datum.
 */
export function localTime(date: Date): string {
  const p = berlinParts(date);
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}:${p.second}`;
}

/** „Ergebnisse <Titel> 2026-12-24.csv“ (Tag des Beginns) ohne Zeichen, die Betriebssysteme nicht mögen */
export function csvName(title: string, startedAt: Date): string {
  const p = berlinParts(startedAt);
  const safe = title
    .replace(/[\p{Cc}<>:"/\\|?*]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Nach Zeichen kürzen, nicht mitten in einem Ersatzpaar
  return ['Ergebnisse', [...safe].slice(0, 80).join('').trim(), `${p.year}-${p.month}-${p.day}`].filter(Boolean).join(' ') + '.csv';
}

function describe(slide: Slide, payload: unknown, label: (key: string) => string): [string, string] {
  switch (slide.type) {
    case 'choice': {
      const p = payload as ResponsePayloads['choice'];
      return [p.choices.map((i) => slide.config.options[i] ?? `#${i + 1}`).join(' | '), ''];
    }
    case 'scale':
      return [String((payload as ResponsePayloads['scale']).value), `von ${slide.config.max}`];
    case 'wordcloud':
      return [(payload as ResponsePayloads['wordcloud']).words.join(' | '), ''];
    case 'ranking':
      return [(payload as ResponsePayloads['ranking']).order.map((i) => slide.config.options[i] ?? `#${i + 1}`).join(' > '), ''];
    case 'quiz': {
      const p = payload as QuizAnswer;
      return [
        slide.config.options[p.choice] ?? `#${p.choice + 1}`,
        `${p.correct ? 'richtig' : 'falsch'}, ${count(p.points, 'Punkt', 'Punkte')}, ${(p.ms / 1000).toFixed(1).replace('.', ',')} s`,
      ];
    }
    case 'feedback': {
      const p = payload as ResponsePayloads['feedback'];
      return [count(p.rating, 'Stern', 'Sterne'), p.comment];
    }
    case 'sentence':
      return [(payload as ResponsePayloads['sentence']).word, ''];
    case 'board': {
      const p = payload as ResponsePayloads['board'];
      if (p.picks)
        return [
          Object.entries(p.picks)
            .map(([k, list]) => `${label(k)}: ${list.map((i) => slide.config.choices[i] ?? `#${i + 1}`).join(', ')}`)
            .join(' | '),
          'Einordnung',
        ];
      if (p.dots)
        return [
          Object.entries(p.dots)
            .map(([k, n]) => `${label(k)}: ${n}`)
            .join(' | '),
          'Punkte',
        ];
      const scales = slide.config.scales;
      return [
        Object.entries(p.ratings ?? {})
          .map(
            ([k, values]) =>
              `${label(k)}: ${values.map((v, i) => `${scales[i]?.label ?? i + 1} ${v === null ? '–' : (scales[i]?.levels[v] ?? v)}`).join(', ')}`,
          )
          .join(' | '),
        'Bewertung',
      ];
    }
    case 'tasks': {
      const done = (payload as ResponsePayloads['tasks']).done;
      const steps = slide.config.steps;
      // Haken auf später gelöschten Unteraufgaben zählen nicht zum Fertig-Sein
      const valid = new Set(done.filter((i) => i >= 0 && i < steps.length));
      return [done.map((i) => steps[i]?.label ?? `#${i + 1}`).join(' | ') || '–', valid.size >= steps.length ? 'Fertig' : 'Abgehakt'];
    }
    case 'teams': {
      const tag = (payload as ResponsePayloads['teams']).tag;
      return [tag === null ? '–' : (slide.config.tags[tag] ?? `#${tag + 1}`), slide.config.tagLabel || 'Kennzeichnung'];
    }
    default:
      return [JSON.stringify(payload), ''];
  }
}

/** CSV-Zelle quoten; führende =,+,-,@ entschärfen, damit Excel nichts als Formel ausführt. */
function cell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[;"\r\n]/.test(v) || v !== value ? `"${v.replace(/"/g, '""')}"` : v;
}
