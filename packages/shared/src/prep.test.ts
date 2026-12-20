import { describe, expect, it } from 'vitest';
import {
  batchSlides,
  blockSlides,
  EXPECTATIONS_BOARD,
  type BlockSlide,
  BUILTIN_BLOCKS,
  expectationsBoard,
  MAX_BATCH_SLIDES,
  PAIR_INTERVIEW_PHASES,
  PARKING_BOARD,
  STARTER_SLIDES,
  uniqueBoardName,
} from './blocks.ts';
import { schedulePhases, slidePlannedMinutes } from './schedule.ts';
import { taskSchedule } from './tasks.ts';
import { BLANK_TEMPLATE_ID, DEFAULT_TEMPLATE_ID, resolveTemplate, templateSlides, TEMPLATES } from './templates.ts';
import { fakePostText, fakeResponse } from './rehearsal.ts';
import { isResponseType, validateResponse } from './responses.ts';
import { CREATABLE_SLIDE_TYPES, defaultConfig, parseConfig, slideConfigSchemas, type SlideConfigs, type SlideType } from './slides.ts';

/**
 * Jede Folie ist vorbereitet: Moderationshinweis, Soll-Dauer, und keine Angabe im
 * config, die das Schema stillschweigend verwirft (z. B. `question` statt `prompt`
 * auf einer Kartenwand – die Folie stünde dann leer da).
 */
function expectPrepared(slides: BlockSlide[], name: string) {
  const parsed = batchSlides.parse(slides);
  for (const [i, s] of slides.entries()) {
    const where = `${name} #${i}`;
    const config = parseConfig(s.type, s.config) as Record<string, unknown>;
    for (const key of Object.keys(s.config)) expect(key in config, `${where}: ${s.type} kennt „${key}“ nicht`).toBe(true);
    expect(s.notes?.trim(), `${where}: Moderationshinweis fehlt`).toBeTruthy();
    // Aufgaben-Folie: Die Unteraufgaben sind der Ablaufplan
    const schedule = s.type === 'tasks' ? taskSchedule(config as SlideConfigs['tasks'], parsed[i]!.schedule) : parsed[i]!.schedule;
    expect(slidePlannedMinutes(schedule), `${where}: Soll-Dauer fehlt`).toBeGreaterThan(0);
  }
}

/**
 * Aufgaben-Folien mit Gruppenarbeit haben eine Einteilung davor, Stationen so viele Runden wie Stationen.
 * Wände hängen zusammen: jeder Schritt hat vorher Karten, Top N und „nach Punkten
 * übernehmen“ vorher Punkte – auf derselben Art Einträge (Karten oder Gruppen), sonst
 * zählen keine Punkte –, Rückblicke eine Sammelwand. `elsewhere`: Wände außerhalb der
 * Folienliste (der Rückblick eines Bausteins zeigt auf eine früher eingefügte Wand).
 */
function expectChained(slides: BlockSlide[], name: string, elsewhere: string[] = []) {
  const seen: { type: string; config: Record<string, unknown> }[] = [];
  const dotsOn = new Map<unknown, string>();
  for (const [i, s] of slides.entries()) {
    const config = parseConfig(s.type, s.config) as Record<string, unknown>;
    const where = `${name} #${i}`;
    const earlier = (mode: string, board: unknown) =>
      seen.some((p) => p.type === 'board' && p.config.mode === mode && p.config.board === board);
    if (s.type === 'board') {
      const board = config.board;
      if (config.mode !== 'collect') expect(earlier('collect', board), `${where}: keine Karten`).toBe(true);
      const fromDots = (config.top as number) > 0 || (config.mode === 'table' && /nach Punkten/i.test(s.notes ?? ''));
      if (fromDots) expect(earlier('dots', board), `${where}: Top N ohne Punkte`).toBe(true);
      if (config.targets === 'table') expect(earlier('table', board), `${where}: keine Tabelle`).toBe(true);
      if (config.perTeam)
        expect(
          seen.some((p) => p.type === 'teams'),
          `${where}: keine Gruppen`,
        ).toBe(true);
      if (config.targets !== 'table') {
        const kind = config.targets === 'auto' ? (earlier('cluster', board) ? 'groups' : 'cards') : (config.targets as string);
        if (config.mode === 'dots' && !dotsOn.has(board)) dotsOn.set(board, kind);
        else if (fromDots) expect(kind, `${where}: Punkte liegen auf anderen Einträgen`).toBe(dotsOn.get(board));
      }
    }
    if (s.type === 'tasks') {
      // Aufgaben je Gruppe, Stationen und Rollen brauchen eine Einteilung davor
      const perGroup =
        config.groups !== false &&
        ((config.groupTasks as unknown[]).length > 0 || !!config.rotate || (config.roles as unknown[]).length > 0);
      if (perGroup)
        expect(
          seen.some((p) => p.type === 'teams'),
          `${where}: Gruppenaufgaben ohne Gruppen`,
        ).toBe(true);
      // Stationen: jede Gruppe kommt genau einmal an jede Station
      if (config.rotate)
        expect((config.steps as unknown[]).length, `${where}: Runden ≠ Stationen`).toBe((config.groupTasks as unknown[]).length);
    }
    if (s.type === 'feedback' && config.recall && !elsewhere.includes(config.recall as string))
      expect(earlier('collect', config.recall), `${where}: Rückblick ins Leere`).toBe(true);
    seen.push({ type: s.type, config });
  }
}

/** Reproduzierbarer Zufall für die Tests */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe('Übungsbausteine', () => {
  it('haben eindeutige Kennungen und gültige Folien (parseConfig, Batch-Schema)', () => {
    expect(new Set(BUILTIN_BLOCKS.map((b) => b.id)).size).toBe(BUILTIN_BLOCKS.length);
    for (const block of BUILTIN_BLOCKS) {
      const slides = blockSlides(block);
      expect(slides.length).toBeGreaterThan(0);
      expect(slides.length).toBeLessThanOrEqual(MAX_BATCH_SLIDES);
      expect(batchSlides.safeParse(slides).success).toBe(true);
      for (const s of slides) {
        expect(CREATABLE_SLIDE_TYPES).toContain(s.type);
        expect(() => parseConfig(s.type, s.config)).not.toThrow();
      }
    }
  });

  it('jede Folie hat Moderationshinweis, Soll-Dauer und nur bekannte Angaben', () => {
    for (const block of BUILTIN_BLOCKS) {
      expect(block.name.trim() && block.description.trim(), block.id).toBeTruthy();
      expectPrepared(blockSlides(block), block.id);
    }
  });

  it('Wände hängen zusammen (auch mit eigenem Wand-Namen)', () => {
    for (const block of BUILTIN_BLOCKS) {
      expectChained(blockSlides(block), block.id, [EXPECTATIONS_BOARD]);
      expectChained(blockSlides(block, 'Mein Workshop', { boards: ['Parkplatz', 'Erwartungen'] }), block.id, [EXPECTATIONS_BOARD]);
    }
  });

  it('Bausteine mit Kartenwand fragen nach ihrem Namen', () => {
    for (const block of BUILTIN_BLOCKS) {
      const hasBoard = blockSlides(block).some((s) => s.type === 'board');
      expect(!!block.board, block.id).toBe(hasBoard);
    }
  });

  it('Kartenwand-Bausteine nutzen durchgehend den gewählten Wand-Namen (Parkplatz als eigene Wand)', () => {
    for (const block of BUILTIN_BLOCKS.filter((b) => b.board)) {
      const configs = blockSlides(block, 'Mein Workshop')
        .filter((s) => s.type === 'board')
        .map((s) => parseConfig('board', s.config));
      const main = configs.filter((c) => !c.anytime);
      expect(main.length).toBeGreaterThan(0);
      expect(new Set(main.map((c) => c.board))).toEqual(new Set(['Mein Workshop']));
      for (const c of configs.filter((c) => c.anytime)) expect(c.board).not.toBe('Mein Workshop');
    }
  });

  it('Zusatzwände werden gegen vorhandene Wände eindeutig gemacht', () => {
    const block = BUILTIN_BLOCKS.find((b) => b.id === 'obstacles-v3')!;
    const parking = blockSlides(block, 'Parkplatz', { boards: ['Parkplatz 2'] })
      .map((s) => (s.type === 'board' ? parseConfig('board', s.config) : null))
      .find((c) => c?.anytime)!;
    expect(parking.board).toBe('Parkplatz 3');
    // Kein Baustein fällt mit einer Zusatzwand auf Karten, die es schon gibt
    const boardsOf = (slides: BlockSlide[]) => slides.flatMap((s) => (s.type === 'board' ? [parseConfig('board', s.config).board] : []));
    for (const b of BUILTIN_BLOCKS.filter((b) => b.board)) {
      const taken = [...boardsOf(blockSlides(b)), PARKING_BOARD, 'Ideen', 'Retro'];
      for (const name of boardsOf(blockSlides(b, 'Neue Wand', { boards: taken })))
        if (name !== 'Neue Wand')
          expect(
            taken.map((t) => t.toLowerCase()),
            b.id,
          ).not.toContain(name.toLowerCase());
    }
  });

  it('„Hindernisse v3“: Paare mit Phasen, Sammeln S–XL, Parkplatz, Clustern, Punkte, Einordnen, Tabelle', () => {
    const block = BUILTIN_BLOCKS.find((b) => b.id === 'obstacles-v3')!;
    const slides = blockSlides(block);
    expect(slides.map((s) => s.type)).toEqual(['teams', 'board', 'board', 'board', 'board', 'board', 'board']);
    const teams = slides[0]!;
    // Die Phasen starten erst auf der Sammel-Folie
    expect(teams.schedule?.phases ?? []).toEqual([]);
    expect(teams.schedule?.autoCountdown ?? false).toBe(false);
    expect(slides[1]!.schedule?.autoCountdown).toBe(true);
    expect(slides[1]!.schedule?.phases?.map((p) => p.minutes)).toEqual([12, 5, 3, 12, 5, 3]);
    expect(schedulePhases.safeParse(PAIR_INTERVIEW_PHASES).success).toBe(true);
    expect(parseConfig('teams', teams.config).tags.length).toBeGreaterThan(1);
    const [collect, parking, cluster, dots, choose, table] = slides.slice(1).map((s) => parseConfig('board', s.config));
    expect(collect).toMatchObject({ mode: 'collect', maxCards: 5, tags: ['S', 'M', 'L', 'XL'], startHidden: true, anytime: false });
    expect(parking).toMatchObject({ mode: 'collect', anytime: true, board: 'Parkplatz' });
    expect(cluster).toMatchObject({ mode: 'cluster', rights: 'own', showUnsorted: true });
    expect(dots).toMatchObject({ mode: 'dots', dots: 3, targets: 'cards' });
    expect(choose).toMatchObject({
      mode: 'choose',
      top: 5,
      targets: 'cards',
      multi: true,
      choices: ['Zeit', 'Qualität', 'Umsatz', 'Kunde'],
    });
    expect(table).toMatchObject({
      mode: 'table',
      targets: 'cards',
      columns: ['Lösungsrichtung', 'Verantwortlich', 'Nächster Schritt', 'Bis'],
    });
  });

  it('Feedbackrunde blickt auf die (ggf. umbenannte) Erwartungswand zurück', () => {
    expect(expectationsBoard([])).toBe('Erwartungen');
    expect(expectationsBoard(['Hindernisse', 'erwartungen', 'Erwartungen 2', 'Parkplatz'])).toBe('Erwartungen 2');
    expect(expectationsBoard(['Erwartungshaltung'])).toBe('Erwartungen');
    const block = BUILTIN_BLOCKS.find((b) => b.id === 'feedback')!;
    const [feedback, open] = blockSlides(block, undefined, { boards: ['Erwartungen 2'] });
    expect(parseConfig('feedback', feedback!.config)).toMatchObject({
      recall: 'Erwartungen 2',
      withComment: true,
      commentLabel: 'Was nimmst du mit?',
    });
    expect(open!.type).toBe('open');
    // Die Erwartungsrunde legt genau diese Wand an
    const expectations = BUILTIN_BLOCKS.find((b) => b.id === 'expectations')!;
    expect(expectations.board).toBe('Erwartungen');
    expect(parseConfig('board', blockSlides(expectations)[0]!.config)).toMatchObject({ mode: 'collect', board: 'Erwartungen' });
  });

  it('das Batch-Schema nimmt einen optionalen Ablaufplan an', () => {
    const parsed = batchSlides.parse([{ type: 'content', schedule: { phases: [{ label: 'A', minutes: 5 }], autoCountdown: true } }]);
    expect(parsed[0]!.schedule).toEqual({ plannedMinutes: null, phases: [{ label: 'A', minutes: 5 }], autoCountdown: true });
    expect(batchSlides.parse([{ type: 'content' }])[0]!.schedule).toBeUndefined();
    expect(batchSlides.safeParse([{ type: 'content', schedule: { phases: [{ label: 'A', minutes: 0 }] } }]).success).toBe(false);
  });

  it('„Hindernisse → Themen → Top 3“ deckt Sammeln, Clustern, Punkte, Bewerten und Tabelle ab', () => {
    const block = BUILTIN_BLOCKS.find((b) => b.id === 'obstacles')!;
    const configs = blockSlides(block).map((s) => parseConfig('board', s.config));
    expect(configs.map((c) => c.mode)).toEqual(['collect', 'cluster', 'dots', 'rate', 'table']);
    expect(configs[1]!.rights).toBe('own');
    expect(configs[2]!.dots).toBe(3);
    expect(configs[3]!.top).toBe(5);
    expect(configs[3]!.scales).toEqual([{ label: 'Nutzen', levels: ['S', 'M', 'L', 'XL'], source: 'votes' }]);
  });

  it('Wand-Namen werden eindeutig gemacht', () => {
    expect(uniqueBoardName('Hindernisse', [])).toBe('Hindernisse');
    expect(uniqueBoardName('Hindernisse', ['hindernisse'])).toBe('Hindernisse 2');
    expect(uniqueBoardName('Hindernisse', ['Hindernisse', 'Hindernisse 2'])).toBe('Hindernisse 3');
    expect(uniqueBoardName('  ', [])).toBe('Karten');
  });

  it('das Batch-Schema lehnt importierte Bild-Folien und zu viele Folien ab', () => {
    expect(batchSlides.safeParse([{ type: 'image', config: {} }]).success).toBe(false);
    expect(batchSlides.safeParse([]).success).toBe(false);
    expect(batchSlides.safeParse(Array.from({ length: MAX_BATCH_SLIDES + 1 }, () => ({ type: 'content' }))).success).toBe(false);
  });
});

describe('Probelauf: Zufallsantworten', () => {
  const variants: { type: SlideType; config: unknown }[] = [
    ...CREATABLE_SLIDE_TYPES.map((type) => ({ type, config: {} })),
    { type: 'choice', config: { options: ['A', 'B', 'C', 'D'], multiple: true } },
    { type: 'scale', config: { max: 7 } },
    { type: 'scale', config: { max: 10 } },
    { type: 'wordcloud', config: { maxWords: 3 } },
    { type: 'quiz', config: { options: ['A', 'B', 'C'], correct: [1, 2] } },
    { type: 'feedback', config: { withComment: false } },
    { type: 'teams', config: { tags: ['Vertrieb', 'Technik'] } },
    { type: 'board', config: { mode: 'dots', dots: 3 } },
    { type: 'board', config: { mode: 'dots', dots: 5, stack: false } },
    { type: 'board', config: { mode: 'dots', dots: 5, stack: false, targets: 'cards' } },
    { type: 'board', config: { mode: 'rate' } },
    {
      type: 'board',
      config: {
        mode: 'rate',
        scales: [
          { label: 'Nutzen', levels: ['S', 'M', 'L', 'XL'] },
          { label: 'Aufwand', levels: ['gering', 'hoch'] },
        ],
      },
    },
    {
      type: 'board',
      config: {
        mode: 'rate',
        scales: [
          { label: 'Nutzen', levels: ['S', 'M', 'L', 'XL'], source: 'tags' },
          { label: 'Aufwand', levels: ['S', 'M', 'L', 'XL'], source: 'votes' },
        ],
      },
    },
  ];
  const targets = ['c1', 'c2', 'g3'];

  it('bestehen validateResponse für jeden Folientyp mit Antworten', () => {
    const random = seeded(42);
    for (const v of variants) {
      if (!isResponseType(v.type)) continue;
      const config = parseConfig(v.type, v.config) as SlideConfigs[typeof v.type];
      const isBoardAnswer = v.type !== 'board' || ['dots', 'rate'].includes((config as SlideConfigs['board']).mode);
      for (let i = 0; i < 200; i++) {
        const payload = fakeResponse(v.type, config as never, random, targets);
        if (!isBoardAnswer) {
          expect(payload).toBeNull();
          continue;
        }
        expect(payload, `${v.type} ${JSON.stringify(v.config)}`).not.toBeNull();
        const result = validateResponse(v.type, config as never, payload);
        expect(result.ok, `${v.type} ${JSON.stringify(payload)}`).toBe(true);
      }
    }
  });

  it('Kartenwand ohne Einträge liefert keine Antwort', () => {
    expect(fakeResponse('board', parseConfig('board', { mode: 'dots' }), seeded(1), [])).toBeNull();
  });

  it('Beispieltexte passen in jede Karte', () => {
    const random = seeded(7);
    for (const type of Object.keys(slideConfigSchemas) as SlideType[]) {
      const text = fakePostText(type, random);
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(Math.min(300, defaultConfig('open').maxLength));
    }
  });
});

describe('Startfolien einer neuen Präsentation', () => {
  it('sind gültig und hängen über die Wand-Namen zusammen', () => {
    expect(batchSlides.safeParse(STARTER_SLIDES).success).toBe(true);
    const parsed = STARTER_SLIDES.map((s) => ({ type: s.type, config: parseConfig(s.type, s.config) as Record<string, unknown> }));
    const boards = parsed.filter((s) => s.type === 'board').map((s) => s.config);
    // Parkplatz von jeder Folie aus, am Ende derselbe Parkplatz zum Durchgehen
    expect(boards.filter((b) => b.board === PARKING_BOARD).map((b) => b.anytime)).toEqual([true, false]);
    // Feedback blickt auf die gesammelten Erwartungen zurück
    const feedback = parsed.find((s) => s.type === 'feedback')!.config;
    expect(boards.some((b) => b.board === feedback.recall && b.mode === 'collect')).toBe(true);
  });
});

describe('Vorlagen für neue Präsentationen', () => {
  it('haben eindeutige Kennungen, Texte und gültige Folien mit Notizen und Ablaufplan', () => {
    const ids = TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(BLANK_TEMPLATE_ID);
    for (const t of TEMPLATES) {
      expect(t.name.trim() && t.description.trim() && t.audience.trim(), t.id).toBeTruthy();
      expect(t.slides.length, t.id).toBeGreaterThan(0);
      expect(t.slides.length, t.id).toBeLessThanOrEqual(MAX_BATCH_SLIDES);
      expect(batchSlides.safeParse(t.slides).success, t.id).toBe(true);
      expectPrepared(t.slides, t.id);
    }
  });

  it('Wände hängen zusammen: jeder Schritt hat vorher Karten, Top N vorher Punkte, Rückblicke eine Sammelwand', () => {
    for (const t of TEMPLATES) expectChained(t.slides, t.id);
  });

  /*
   * Fehlerfälle:
   * - Vorlage ohne Beitritts-Folie – der Beamer zeigt nirgends groß Code und QR-Code
   * - Beitritt nur als Textfolie mit „Beitritt anzeigen“ (alte Form) statt Folientyp `join`
   * - Beitritt zusätzlich zu einer solchen Textfolie (doppelt) oder zwei Beitritts-Folien
   * - Beitritt erst mitten im Ablauf (nach den ersten zwei Folien), wenn die ersten Fragen schon laufen
   * - Vorlage ohne Feedback-Folie oder Feedback nur in der ersten Hälfte
   */
  it('beginnen mit genau einem Beitritt und enden mit Feedback', () => {
    for (const t of TEMPLATES) {
      const types = t.slides.map((s) => s.type);
      const joins = types.flatMap((type, i) => (type === 'join' ? [i] : []));
      expect(joins.length, `${t.id}: Beitritts-Folien`).toBe(1);
      expect(joins[0], `${t.id}: Beitritt am Anfang`).toBeLessThan(2);
      const oldJoins = t.slides.filter((s) => s.type === 'content' && parseConfig('content', s.config).showJoin);
      expect(oldJoins.length, `${t.id}: Textfolie mit Beitritt`).toBe(0);
      const lastFeedback = types.lastIndexOf('feedback');
      expect(lastFeedback, `${t.id}: Feedback in der zweiten Hälfte`).toBeGreaterThanOrEqual(types.length / 2);
    }
  });

  it('„Mit Startfolien“ (alt) ist das Workshop-Gerüst, „Leer beginnen“ hat keine Folien, Unbekanntes wird abgelehnt', () => {
    expect(resolveTemplate({ template: true })?.id).toBe(DEFAULT_TEMPLATE_ID);
    expect(resolveTemplate({})?.id).toBe(DEFAULT_TEMPLATE_ID);
    expect(resolveTemplate({ template: false })).toBeNull();
    expect(resolveTemplate({ templateId: BLANK_TEMPLATE_ID, template: true })).toBeNull();
    expect(resolveTemplate({ templateId: 'retro', template: false })?.id).toBe('retro');
    expect(resolveTemplate({ templateId: 'gibt-es-nicht' })).toBeUndefined();
    expect(templateSlides(resolveTemplate({})!).map((s) => s.type)).toEqual(STARTER_SLIDES.map((s) => s.type));
  });
});
