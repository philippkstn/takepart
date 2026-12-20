import { isIP } from 'node:net';

/**
 * Schlüssel für Sperren je Adresse: IPv4 genau, IPv6 je /64 – ein Anschluss bekommt meist ein
 * ganzes /64 (oft mehr), einzelne IPv6-Adressen zu zählen hielte niemanden auf.
 */
export function addressKey(ip: string): string {
  const bare = ip.split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  if (mapped && isIP(mapped[1]) === 4) return mapped[1];
  if (isIP(bare) !== 6) return ip;
  const [head, tail] = bare.toLowerCase().split('::');
  const front = head ? head.split(':') : [];
  let groups = front;
  if (tail !== undefined) {
    const back = tail ? tail.split(':') : [];
    // Eingebettetes IPv4 am Ende belegt zwei Gruppen – für die ersten vier egal, nur die Länge zählt.
    const backLen = back.reduce((n, g) => n + (g.includes('.') ? 2 : 1), 0);
    groups = [...front, ...Array<string>(8 - front.length - backLen).fill('0'), ...back];
  }
  return `${groups
    .slice(0, 4)
    .map((g) => (Number.parseInt(g, 16) || 0).toString(16))
    .join(':')}::/64`;
}

/**
 * Gleitendes Zeitfenster aus `parts` Teilen: zählt Ereignisse der letzten `windowMs`
 * (auf einen Teil genau). Kein Timer – gerechnet wird beim Zählen.
 */
export class WindowCounter {
  private readonly parts: number;
  private readonly partMs: number;
  private readonly index: number[];
  private readonly counts: number[];
  private last = 0;

  constructor(windowMs: number, parts: number) {
    this.parts = parts;
    this.partMs = windowMs / parts;
    this.index = Array<number>(parts).fill(-Infinity);
    this.counts = Array<number>(parts).fill(0);
  }

  private part(now: number): number {
    // Uhr springt zurück: wie „jetzt“ behandeln, sonst fielen frische Einträge heraus.
    this.last = Math.max(this.last, now);
    return Math.floor(this.last / this.partMs);
  }

  add(now: number) {
    const idx = this.part(now);
    const slot = idx % this.parts;
    if (this.index[slot] !== idx) {
      this.index[slot] = idx;
      this.counts[slot] = 0;
    }
    this.counts[slot]++;
  }

  count(now: number): number {
    const idx = this.part(now);
    let sum = 0;
    for (let i = 0; i < this.parts; i++) if (this.index[i] > idx - this.parts) sum += this.counts[i];
    return sum;
  }
}

/**
 * Neue Teilnehmer-Einträge je Schlüssel (Durchführung + Netz) in einem gleitenden Fenster aus
 * `parts` Teilen. `take` nimmt einen Platz (0) oder nennt die Millisekunden, bis wieder einer
 * frei ist – Abgewiesene zählen nicht. Nur im Speicher, höchstens `maxKeys` Schlüssel: zuerst
 * fallen abgelaufene, sonst die am längsten unbenutzten heraus.
 */
export class NewEntryBudget {
  private readonly limit: number;
  private readonly parts: number;
  private readonly partMs: number;
  private readonly maxKeys: number;
  /** Einfügereihenfolge = zuletzt benutzt; je Schlüssel [Teil, Anzahl] aufsteigend */
  private readonly keys = new Map<string, [number, number][]>();
  private last = 0;

  constructor(opts: { limit: number; windowMs: number; parts: number; maxKeys: number }) {
    this.limit = opts.limit;
    this.parts = opts.parts;
    this.partMs = opts.windowMs / opts.parts;
    this.maxKeys = opts.maxKeys;
  }

  get size(): number {
    return this.keys.size;
  }

  take(key: string, now: number): number {
    this.last = Math.max(this.last, now);
    const part = Math.floor(this.last / this.partMs);
    const live = (this.keys.get(key) ?? []).filter(([p]) => p > part - this.parts);
    this.keys.delete(key);
    if (this.keys.size >= this.maxKeys) this.evict(part);
    this.keys.set(key, live);
    const used = live.reduce((n, [, c]) => n + c, 0);
    if (used >= this.limit) return Math.max(1, (live[0]![0] + this.parts) * this.partMs - this.last);
    const tail = live[live.length - 1];
    if (tail && tail[0] === part) tail[1]++;
    else live.push([part, 1]);
    return 0;
  }

  /** Vorn abgelaufene Schlüssel entfernen; ist der vorderste noch frisch, nur ihn */
  private evict(part: number) {
    for (const [key, entries] of this.keys) {
      const expired = entries.every(([p]) => p <= part - this.parts);
      this.keys.delete(key);
      if (!expired || this.keys.size < this.maxKeys) break;
    }
  }
}
