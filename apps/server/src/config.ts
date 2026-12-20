import { z } from 'zod';
import { DEV_TRUSTED_PROXIES, proxyTrust, type ProxyTrust } from './proxy.ts';

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(3000),
  /** Uberspace-Web-Backends erreichen den Prozess nur über 0.0.0.0 */
  HOST: z.string().default('0.0.0.0'),
  APP_ORIGIN: z.url().default('http://localhost:5180'),
  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_USER: z.string(),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string(),
  /**
   * Verbindung zur Datenbank nur über TLS mit geprüftem Zertifikat (Zertifizierungsstellen von Node).
   * Nötig für Azure Database for MySQL; lokal, auf Uberspace und in Docker Compose aus.
   */
  DB_SSL: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /** Einmal-Token für den ersten Passkey. Fehlt er, erzeugt der Server beim ersten Start selbst einen und schreibt ihn ins Log. */
  SETUP_TOKEN: z.string().optional(),
  /** Rechtliche Links in der Fußzeile (leer = nicht anzeigen) */
  IMPRINT_URL: z.url().optional(),
  PRIVACY_URL: z.url().optional(),
  /** Quellcode-Link (AGPL § 13). Wer TakePart verändert betreibt, verlinkt hier den eigenen Code. */
  SOURCE_URL: z.url().default('https://github.com/philippkstn/takepart'),
  /** Gebaute Web-App; in der Entwicklung liefert Vite sie aus */
  STATIC_DIR: z.string().optional(),
  RELEASE: z.string().default('dev'),
  /**
   * Anzahl vertrauenswürdiger Proxys vor der App. Uberspace allein: 1.
   * Mit Cloudflare davor: 2 (Client → Cloudflare → Uberspace → App).
   * Bestimmt, welche IP aus X-Forwarded-For gilt – zu hoch erlaubt gefälschte IPs.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /**
   * Adressen der Proxys, denen X-Forwarded-For geglaubt wird: IPs/Netze mit Komma (`127.0.0.1,::1,172.16.0.0/12`,
   * IPv4 gilt auch für IPv4-gemappte IPv6-Adressen) oder `*` für jede (nur, wenn der Port sonst niemandem offensteht).
   * Pflicht in Produktion, sobald TRUST_PROXY_HOPS > 0; in der Entwicklung ohne Angabe nur Loopback.
   */
  TRUSTED_PROXIES: z.string().optional(),
});

export type Config = z.infer<typeof schema> & { rpId: string; secureCookies: boolean; trustProxy: ProxyTrust };

const MISSING_PROXIES = (hops: number) =>
  `TRUST_PROXY_HOPS=${hops}, aber TRUSTED_PROXIES fehlt. Ohne diese Angabe könnte jeder, der den Port direkt erreicht, ` +
  'per X-Forwarded-For eine beliebige IP vortäuschen und so die Sperren bei Anmeldung und Beitrittscodes umgehen. ' +
  'Setze TRUSTED_PROXIES auf die Adressen deines Reverse-Proxys (z. B. 127.0.0.1,::1 oder im Docker-Netz ' +
  '172.16.0.0/12,192.168.0.0/16) – oder auf *, wenn nur der Proxy den Port erreicht. Ohne Proxy davor: TRUST_PROXY_HOPS=0.';

/** `proxies: false` für die Migrationen – sie nehmen keine Anfragen an. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, { proxies = true } = {}): Config {
  // Leere Werte (z. B. `PRIVACY_URL=` in Docker Compose) gelten als nicht gesetzt.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Konfiguration unvollständig oder ungültig: ${fields}`);
  }
  const origin = new URL(parsed.data.APP_ORIGIN);
  const { TRUST_PROXY_HOPS: hops, NODE_ENV } = parsed.data;
  let trusted = parsed.data.TRUSTED_PROXIES;
  if (proxies && hops > 0 && trusted === undefined) {
    if (NODE_ENV === 'production') throw new Error(MISSING_PROXIES(hops));
    trusted = DEV_TRUSTED_PROXIES;
  }
  const trustProxy = proxies ? proxyTrust(hops, trusted) : () => false;
  return { ...parsed.data, rpId: origin.hostname, secureCookies: origin.protocol === 'https:', trustProxy };
}
