import { describe, expect, it } from 'vitest';
import {
  contentDisposition,
  downloadItemKey,
  downloadMime,
  downloadStats,
  fileUrl,
  inlineDisposition,
  opensInBrowser,
  publicDownloadConfig,
  releaseOnShow,
  releasedDownloads,
  renamedFile,
} from './downloads.ts';
import { initialRunState } from './state.ts';
import { downloadConfig, type Slide } from './slides.ts';

const fid = (c: string) => c.repeat(32);
const download = (id: number, files: { id: string; name: string; size: number }[], extra: Record<string, unknown> = {}): Slide =>
  ({ id, type: 'download', position: id, config: { title: `Unterlagen ${id}`, files, releaseOnShow: false, task: '', ...extra } }) as Slide;
const content = (id: number): Slide => ({ id, type: 'content', position: id, config: { title: 'Text', body: '', showJoin: false } });

describe('publicDownloadConfig – Kennungen erreichen Beamer und Handys nie über die Folie', () => {
  it('entfernt die Kennung jeder Datei, Name und Größe bleiben', () => {
    const slide = download(1, [{ id: fid('a'), name: 'Skript.pdf', size: 1200 }]);
    const pub = publicDownloadConfig(slide.config as never);
    expect(pub.files).toEqual([{ name: 'Skript.pdf', size: 1200 }]);
    expect(JSON.stringify(pub)).not.toContain(fid('a'));
  });

  it('entfernt die Adresse jedes Links (Freigabelinks sind Zugriffsrechte), die Bezeichnung bleibt', () => {
    const slide = download(1, [], { links: [{ label: 'Ordner auf SharePoint', url: 'https://firma.sharepoint.com/s/abc?e=geheim' }] });
    const pub = publicDownloadConfig(slide.config as never);
    expect(pub.links).toEqual([{ label: 'Ordner auf SharePoint' }]);
    expect(JSON.stringify(pub)).not.toContain('geheim');
  });
});

describe('downloadConfig – Links', () => {
  it('nur http(s)-Adressen', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x.de/a', 'firma.sharepoint.com']) {
      expect(downloadConfig.safeParse({ links: [{ label: 'x', url }] }).success).toBe(false);
    }
    expect(downloadConfig.safeParse({ links: [{ label: 'x', url: 'https://onedrive.live.com/?id=1' }] }).success).toBe(true);
  });

  it('ohne Bezeichnung: nur der Hostname als Bezeichnung (Pfad bleibt bis zur Freigabe verborgen)', () => {
    const parsed = downloadConfig.parse({ links: [{ label: '', url: 'https://firma.sharepoint.com/s/abc' }] });
    expect(parsed.links[0]!.label).toBe('firma.sharepoint.com');
  });
});

describe('releasedDownloads – Unterlagen in der Kopfzeile der Teilnehmenden', () => {
  const slides = [
    download(1, [{ id: fid('a'), name: 'A.pdf', size: 1 }]),
    content(2),
    download(3, [{ id: fid('b'), name: 'B.docx', size: 2 }]),
  ];

  it('nur freigegebene Folien, in Folienreihenfolge (nicht in Reihenfolge der Freigabe)', () => {
    const items = releasedDownloads(slides, [3, 1]);
    expect(items.map((i) => i.slideId)).toEqual([1, 3]);
    expect(items[0]!.files[0]).toMatchObject({ name: 'A.pdf', size: 1 });
    expect(items[0]!.files[0]!.url).toContain(fid('a'));
  });

  it('Links kommen mit Adresse, auch auf Folien ganz ohne Dateien', () => {
    const onlyLinks = download(5, [], { links: [{ label: 'Aufgaben', url: 'https://x.sharepoint.com/a' }] });
    const items = releasedDownloads([onlyLinks], [5]);
    expect(items).toHaveLength(1);
    expect(items[0]!.links).toMatchObject([{ label: 'Aufgaben', url: 'https://x.sharepoint.com/a' }]);
    expect(items[0]!.files).toEqual([]);
  });

  it('nichts freigegeben: leer', () => {
    expect(releasedDownloads(slides, [])).toEqual([]);
    expect(releasedDownloads(slides, undefined)).toEqual([]);
  });

  it('übergeht gelöschte Folien, andere Folientypen und Folien ohne Dateien', () => {
    expect(releasedDownloads([...slides, download(4, [])], [2, 4, 99])).toEqual([]);
  });
});

describe('releaseOnShow – automatisch freigeben beim Zeigen', () => {
  it('gibt beim Erreichen frei, wenn die Folie es so eingestellt hat', () => {
    const s = initialRunState(1);
    releaseOnShow(s, download(1, [{ id: fid('a'), name: 'A.pdf', size: 1 }], { releaseOnShow: true }));
    expect(s.downloads).toEqual([1]);
  });

  it('nicht ohne Einstellung, nicht bei anderen Folien, nicht doppelt', () => {
    const s = initialRunState(1);
    releaseOnShow(s, download(1, [{ id: fid('a'), name: 'A.pdf', size: 1 }]));
    releaseOnShow(s, content(2));
    releaseOnShow(s, undefined);
    expect(s.downloads ?? []).toEqual([]);
    const auto = download(3, [{ id: fid('b'), name: 'B.pdf', size: 1 }], { releaseOnShow: true });
    releaseOnShow(s, auto);
    releaseOnShow(s, auto);
    expect(s.downloads).toEqual([3]);
  });
});

describe('contentDisposition – Dateiname im Header', () => {
  it('immer als Anhang, Umlaute über filename*, ASCII-Ersatz für alte Browser', () => {
    const h = contentDisposition('Übung für Größen.pdf');
    expect(h.startsWith('attachment;')).toBe(true);
    expect(h).toContain("filename*=UTF-8''%C3%9Cbung%20f%C3%BCr%20Gr%C3%B6%C3%9Fen.pdf");
    expect(h).toMatch(/filename="[\x20-\x7e]+"/);
  });

  it('keine Anführungszeichen, Backslashes, Zeilenumbrüche oder Pfade im Namen', () => {
    const h = contentDisposition('a"b\\c\r\nSet-Cookie: x/../d.pdf');
    expect(h).not.toMatch(/[\r\n]/);
    const ascii = /filename="([^"]*)"/.exec(h)![1]!;
    expect(ascii).not.toMatch(/["\\/]/);
  });

  it('leerer Name: Ersatzname', () => {
    expect(contentDisposition('   ')).toContain('filename="datei"');
  });
});

describe('downloadMime – nie etwas, das der Browser als Seite ausführt', () => {
  it('bekannte Dokumenttypen nach Endung', () => {
    expect(downloadMime('Skript.PDF')).toBe('application/pdf');
    expect(downloadMime('liste.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  it('HTML, SVG, XML, unbekannte und fehlende Endungen: application/octet-stream', () => {
    for (const name of ['seite.html', 'bild.svg', 'x.xhtml', 'feed.xml', 'datei.xyz', 'ohneendung']) {
      expect(downloadMime(name)).toBe('application/octet-stream');
    }
  });
});

describe('renamedFile – umbenennen, ohne dass die Datei auf dem Handy unbrauchbar wird', () => {
  it('ohne Endung: die ursprüngliche Endung kommt dazu', () => {
    expect(renamedFile('Übungsblatt Kapitel 3', 'scan_0001.pdf')).toBe('Übungsblatt Kapitel 3.pdf');
  });
  it('mit derselben Endung (Groß/klein egal): bleibt wie eingegeben', () => {
    expect(renamedFile('Übungsblatt.PDF', 'scan.pdf')).toBe('Übungsblatt.PDF');
  });
  it('fremde Endung oder Punkt im Namen: die echte Endung wird angehängt, nichts abgeschnitten', () => {
    expect(renamedFile('Lösung.docx', 'scan.pdf')).toBe('Lösung.docx.pdf');
    expect(renamedFile('Version 1.2', 'liste.xlsx')).toBe('Version 1.2.xlsx');
  });
  it('leer oder nur Leerzeichen: der bisherige Name', () => {
    expect(renamedFile('   ', 'scan.pdf')).toBe('scan.pdf');
  });
  it('Pfade und Steuerzeichen fliegen raus, Länge bleibt begrenzt (mit Endung)', () => {
    const name = renamedFile('../a/b\\c\r\nd', 'x.pdf');
    expect(name).not.toMatch(/[/\\\r\n]/);
    expect(name.endsWith('.pdf')).toBe(true);
    const long = renamedFile('x'.repeat(500), 'y.pdf');
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith('.pdf')).toBe(true);
  });
  it('Original ohne Endung: der neue Name wie eingegeben', () => {
    expect(renamedFile('Notizen', 'README')).toBe('Notizen');
  });
});

describe('fileUrl – der Name der Folie bestimmt den Dateinamen beim Herunterladen', () => {
  it('Name im Pfad, sicher kodiert', () => {
    expect(fileUrl(fid('a'), 'Übung 1/2.pdf')).toBe(`/api/files/${fid('a')}/${encodeURIComponent('Übung 1/2.pdf')}`);
  });
  it('freigegebene Dateien zeigen auf ihren (umbenannten) Namen', () => {
    const slide = download(1, [{ id: fid('a'), name: 'Übungsblatt.pdf', size: 10 }]);
    const [item] = releasedDownloads([slide], [1]);
    expect(item!.files[0]!.url).toBe(fileUrl(fid('a'), 'Übungsblatt.pdf', true));
  });
});

describe('downloadItemKey – Einträge bleiben zuordenbar, auch wenn davor etwas entfernt wird', () => {
  it('Dateien über ihre Kennung, Links über die Adresse – nicht über die Stelle', () => {
    expect(downloadItemKey({ id: fid('a') })).toBe(`f:${fid('a')}`);
    const a = downloadItemKey({ url: 'https://x.sharepoint.com/a' });
    expect(a).toMatch(/^l:[a-z0-9]{1,12}$/);
    expect(downloadItemKey({ url: 'https://x.sharepoint.com/a' })).toBe(a);
    expect(downloadItemKey({ url: 'https://x.sharepoint.com/b' })).not.toBe(a);
  });
  it('freigegebene Einträge tragen ihren Schlüssel (zum Melden „geöffnet“)', () => {
    const slide = download(1, [{ id: fid('a'), name: 'a.pdf', size: 1 }], { links: [{ label: 'L', url: 'https://x.de/l' }] });
    const [item] = releasedDownloads([slide], [1]);
    expect(item!.files[0]!.key).toBe(`f:${fid('a')}`);
    expect(item!.links[0]!.key).toBe(downloadItemKey({ url: 'https://x.de/l' }));
  });
});

describe('downloadStats – wer hat welche Unterlagen geöffnet (nur Steuerpult)', () => {
  const slide = download(
    1,
    [
      { id: fid('a'), name: 'a.pdf', size: 1 },
      { id: fid('b'), name: 'b.pdf', size: 1 },
    ],
    {
      links: [{ label: 'Ordner', url: 'https://x.de/o' }],
    },
  );
  const fa = `f:${fid('a')}`;
  const lo = downloadItemKey({ url: 'https://x.de/o' });
  const names = new Map([
    [10, 'Anna'],
    [11, 'Ben'],
  ]);

  it('zählt je Eintrag Personen, nicht Klicks; Namen mit Anzahl geöffneter Einträge', () => {
    const rows = [
      { participantId: 10, slideId: 1, item: fa },
      { participantId: 10, slideId: 1, item: lo },
      { participantId: 11, slideId: 1, item: fa },
      { participantId: 12, slideId: 1, item: fa },
    ];
    const [s] = downloadStats([slide], [1], rows, names);
    expect(s!.items.map((i) => [i.label, i.count])).toEqual([
      ['a.pdf', 3],
      ['b.pdf', 0],
      ['Ordner', 1],
    ]);
    expect(s!.people).toEqual([
      { name: 'Anna', items: 2 },
      { name: 'Ben', items: 1 },
    ]);
    expect(s!.unnamed).toBe(1);
    expect(s!.total).toBe(3);
  });

  it('Meldungen zu inzwischen entfernten Einträgen zählen nicht', () => {
    const rows = [{ participantId: 10, slideId: 1, item: `f:${fid('z')}` }];
    const [s] = downloadStats([slide], [1], rows, names);
    expect(s!.total).toBe(0);
    expect(s!.people).toEqual([]);
  });

  it('nur Datei-Folien, die freigegeben sind oder schon Meldungen haben – in Folienreihenfolge', () => {
    const other = download(2, [{ id: fid('c'), name: 'c.pdf', size: 1 }]);
    const third = download(3, [{ id: fid('d'), name: 'd.pdf', size: 1 }]);
    const rows = [{ participantId: 10, slideId: 3, item: `f:${fid('d')}` }];
    expect(downloadStats([content(0), slide, other, third], [1], rows, names).map((s) => s.slideId)).toEqual([1, 3]);
    expect(downloadStats([third, slide], [], [], names)).toEqual([]);
  });
});

/**
 * PDFs im Browser öffnen statt herunterladen (je Datei wählbar). Was schiefgehen kann:
 *  - eine HTML-, SVG- oder sonstige Datei wird im Browser geöffnet (liefe auf unserer Domain)
 *  - ein PDF öffnet nicht, obwohl nichts gewählt ist (Standard: im Browser)
 *  - die Wahl „Herunterladen“ wird ignoriert
 *  - ein umbenanntes PDF ohne Endung im Folien-Namen verliert die Möglichkeit
 *  - der Link auf dem Handy trägt die Wahl nicht (Server entscheidet nur über die Adresse)
 */
describe('Dateien im Browser öffnen', () => {
  it('PDFs öffnen ohne Wahl im Browser, mit „Herunterladen“ nicht', () => {
    expect(opensInBrowser({ name: 'Skript.pdf' })).toBe(true);
    expect(opensInBrowser({ name: 'Skript.PDF', open: true })).toBe(true);
    expect(opensInBrowser({ name: 'Skript.pdf', open: false })).toBe(false);
  });

  it('andere Dateitypen werden immer heruntergeladen, auch wenn „öffnen“ gesetzt ist', () => {
    for (const name of ['seite.html', 'bild.svg', 'daten.xml', 'tabelle.xlsx', 'text.txt', 'ohne-endung']) {
      expect(opensInBrowser({ name, open: true })).toBe(false);
    }
  });

  it('freigegebene Datei: Adresse und Angabe tragen die Wahl', () => {
    const slide = download(1, [
      { id: fid('a'), name: 'Skript.pdf', size: 1 },
      { id: fid('b'), name: 'Folien.pdf', size: 1, open: false } as never,
      { id: fid('c'), name: 'Liste.xlsx', size: 1 },
    ]);
    const [item] = releasedDownloads([slide], [1]);
    expect(item!.files.map((f) => f.open)).toEqual([true, false, false]);
    expect(item!.files[0]!.url).toBe(`${fileUrl(fid('a'), 'Skript.pdf')}?open=1`);
    expect(item!.files[1]!.url).toBe(fileUrl(fid('b'), 'Folien.pdf'));
  });

  it('der Server öffnet nur PDFs inline – nach dem hochgeladenen Namen, nicht nach dem in der Folie', () => {
    expect(inlineDisposition('Skript.pdf', 'Skript.pdf')).toMatch(/^inline;/);
    expect(inlineDisposition('Skript.pdf', 'Skript.html')).toMatch(/^attachment;/);
    expect(inlineDisposition('Skript.html', 'Skript.pdf')).toMatch(/^attachment;/);
  });
});
