import { BlockList, isIP } from 'node:net';

/** Für Fastifys `trustProxy`: Hop 0 = direkte Gegenstelle, danach X-Forwarded-For von rechts nach links. */
export type ProxyTrust = (address: string, hop: number) => boolean;

/** Lokale Entwicklung: Vite leitet über Loopback an die API weiter. */
export const DEV_TRUSTED_PROXIES = '127.0.0.1,::1';

const MAPPED_V4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

function invalid(entry: string): Error {
  return new Error(
    `TRUSTED_PROXIES ungültig: „${entry}“. Erlaubt sind IP-Adressen und Netze (z. B. 127.0.0.1,::1,172.16.0.0/12), durch Kommas getrennt, oder * für jede Adresse.`,
  );
}

function parseList(value: string): BlockList | '*' {
  const entries = value.split(',').map((e) => e.trim());
  if (entries.length === 1 && entries[0] === '*') return '*';
  const list = new BlockList();
  for (const entry of entries) {
    const [address, prefix, ...rest] = entry.split('/');
    const family = isIP(address ?? '');
    if (!family || rest.length > 0) throw invalid(entry);
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) {
      list.addAddress(address!, type);
      continue;
    }
    const bits = Number(prefix);
    if (!/^\d{1,3}$/.test(prefix) || bits > (family === 4 ? 32 : 128)) throw invalid(entry);
    list.addSubnet(address!, bits, type);
  }
  return list;
}

/**
 * Ein Hop gilt nur als Proxy, wenn er innerhalb der eingestellten Anzahl liegt *und* seine Adresse in
 * `trusted` steht. So kann ein Client, der den Port direkt erreicht, seine IP nicht per X-Forwarded-For wählen.
 * Wirft bei ungültigen Einträgen (Startabbruch).
 */
export function proxyTrust(hops: number, trusted: string | undefined): ProxyTrust {
  const list = trusted === undefined ? null : parseList(trusted);
  if (hops <= 0 || list === null) return () => false;
  if (list === '*') return (_address, hop) => hop < hops;
  return (address, hop) => {
    if (hop >= hops) return false;
    const family = isIP(address);
    if (family === 4) return list.check(address, 'ipv4');
    if (family !== 6) return false;
    const mapped = MAPPED_V4.exec(address);
    if (mapped && isIP(mapped[1]!) === 4 && list.check(mapped[1]!, 'ipv4')) return true;
    return list.check(address, 'ipv6');
  };
}
