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
