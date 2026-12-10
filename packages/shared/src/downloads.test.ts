import { describe, expect, it } from 'vitest';
import { contentDisposition, downloadMime, publicDownloadConfig, releaseOnShow, releasedDownloads } from './downloads.ts';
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
    expect(items[0]!.links).toEqual([{ label: 'Aufgaben', url: 'https://x.sharepoint.com/a' }]);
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
