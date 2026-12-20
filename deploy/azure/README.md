# Betrieb auf Azure Container Apps

Eine Instanz (`<prefix>-prod`, Standard `takepart-prod`) in Germany West Central (Frankfurt): Container App,
verwaltete MySQL-Datenbank, eigene Identität, Geheimnisse im Key Vault. Kein Server und kein Betriebssystem zu
pflegen: Updates von Plattform und Datenbank, Backups, Zertifikate und Neustarts übernimmt Azure. Der Betrieb auf
Uberspace ([docs/deployment.md](../../docs/deployment.md)) läuft unabhängig daneben weiter.

```
Browser ──HTTPS/WSS──▶ Container-Apps-Ingress (eigene Domain, Azure-Zertifikat) ──▶ App (genau 1 Replikat)
                                                                                    │
                                                                                    └─TLS─▶ MySQL 8.4 (nur im virtuellen Netz)
Key Vault ──(verwaltete Identität)──▶ DB-Passwort, Setup-Token      Container Registry ──▶ Image
```

- **Datenbank: MySQL 8.4 statt MariaDB.** Azure bietet kein verwaltetes MariaDB mehr an. TakePart läuft auf beiden
  (geprüft, siehe unten); neue SQL-Abfragen und Migrationen müssen auf MariaDB 10.11 **und** MySQL 8.4 laufen.
  Verbindung nur über TLS mit geprüftem Zertifikat (`DB_SSL=true`), kein öffentlicher Zugang, automatische Backups
  mit Wiederherstellung auf einen beliebigen Zeitpunkt der letzten 7 Tage. `max_allowed_packet` 256 MB (Folienbilder
  und Dateien liegen als Blob in der Datenbank).
- **Genau ein Replikat, kein Scale-to-Zero:** WebSocket-Hub, Run-Sperren, Passkey-Challenges und Hintergrundläufe
  liegen im Speicher des einen Prozesses. Beim Ausrollen laufen alte und neue Revision kurz nebeneinander, dann
  verbinden sich Beamer und Handys neu – wie auf Uberspace: **nicht während eines Vortrags ausrollen.**
- **Domain vor dem ersten Konto festlegen:** Passkeys hängen an `APP_ORIGIN`. Ein späterer Wechsel macht alle Passkeys
  ungültig; `setup.sh` verweigert ihn. Live-Verbindungen prüfen die Herkunft – unter der Azure-Standardadresse
  funktionieren Steuerpult und Beamer deshalb nicht, nur unter der eigenen Domain.
- **Client-IP:** vom Container-Apps-Ingress, `TRUST_PROXY_HOPS=1` (mit Cloudflare davor `2`), `TRUSTED_PROXIES=*` – den
  Container erreicht nur der Ingress. `ci-deploy.sh` ergänzt die Variable bei älteren Apps in derselben Revision.
- **Geheimnisse** (DB-Passwort, Setup-Token) entstehen bei der Einrichtung direkt im Key Vault und stehen nirgends im
  Repository, in Azure DevOps oder im Log.
- **Größe:** 1 vCPU, 2 GiB (Importe bis 200 MB, Datei-Zwischenspeicher bis 150 MB, ~300 Teilnehmende). Datenbank
  `Standard_B1ms` (1 vCore, 2 GiB); reicht sie bei großen Vorträgen nicht, `--db-sku Standard_B2s`.

> **Datenschutz:** Microsoft (Azure) wird Unterauftragnehmer. Datenschutzerklärung (`PRIVACY_URL`) vor dem Betrieb
> mit echten Teilnehmenden anpassen.

## Kosten (Schätzung, im Azure-Preisrechner prüfen)

| Posten | ca. pro Monat |
| --- | --- |
| Container App (1 vCPU, 2 GiB, dauerhaft 1 Replikat; außerhalb von Vorträgen meist zum günstigeren Leerlaufpreis) | 15–75 $ |
| MySQL Flexible Server B1ms + 32 GB Speicher + Backups | 15–25 $ |
| Container Registry Basic | ca. 5 $ |
| Log Analytics (30 Tage), Key Vault, privates DNS, verwaltetes Zertifikat | 2–10 $ |
| **Summe** | **ca. 40–115 $** |

## Voraussetzungen

- Abonnement und Ressourcengruppe (oder das Recht, eine anzulegen) mit **Contributor** und
  **Role Based Access Control Administrator** (die App-Identität braucht AcrPull und Key Vault Secrets User).
- Schreibrecht auf die DNS-Zone der Domain (CNAME und TXT).
- Auf dem eigenen Rechner: [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) (`az login`),
  Docker mit buildx (nur für das erste Image), `openssl`, `python3`, `curl`.
- Azure DevOps mit einem Projekt, in dem die Pipeline laufen soll.

## 1. Azure einrichten

**Erst prüfen** – liest nur, legt nichts an:

```bash
az login
bash deploy/azure/setup.sh --check --subscription <abo-id> --resource-group <gruppe>
```

Dann einrichten (beim ersten Mal 20–30 Minuten, wiederholbar, vorhandene Geheimnisse und das laufende Image bleiben):

```bash
bash deploy/azure/setup.sh --subscription <abo-id> --resource-group <gruppe> \
  --domain takepart.example.de --imprint-url https://… --privacy-url https://… --pipeline-identity
```

| Option | Bedeutung |
| --- | --- |
| `--domain` | Pflicht beim ersten Lauf (danach von der App gelesen) |
| `--prefix` | Präfix der Ressourcennamen, Standard `takepart` (3–10 Kleinbuchstaben/Ziffern) |
| `--location` | Region, Standard `germanywestcentral`; eine vorhandene Gruppe muss dort liegen |
| `--imprint-url`, `--privacy-url`, `--source-url` | Links in der Fußzeile; `--source-url` nur bei verändertem Code (AGPL § 13) |
| `--db-sku` | Größe der Datenbank, Standard `Standard_B1ms` |
| `--pipeline-identity` | Identität `<prefix>-pipeline` mit Contributor auf der Gruppe für Azure DevOps |
| `--cloudflare` | Abschnitt 3 |
| `--vnet`, `--apps-subnet`, `--db-subnet` | Adressraum, Standard `10.41.0.0/16`, `10.41.0.0/27`, `10.41.1.0/28` |

Ablauf: Ressourcenanbieter registrieren, gemeinsame Ressourcen ([`shared.bicep`](shared.bicep): Netz,
Container-Apps-Umgebung, Registry, Key Vault, Logs), Geheimnisse im Key Vault (`prod-db-password`,
`prod-setup-token`), erstes Image mit Docker bauen und in die Registry schieben (nur wenn es die App noch nicht gibt),
App und Datenbank ([`app.bicep`](app.bicep)). Am Ende stehen die Werte für Azure DevOps, die DNS-Einträge und die
Befehle zum Binden der Domain in der Ausgabe.

In den Befehlen ab hier: `RG=<gruppe>`, `APP=takepart-prod`.

## 2. Domain binden (einmal)

DNS-Einträge aus der Ausgabe von Schritt 1 anlegen:

| Typ | Name | Inhalt |
| --- | --- | --- |
| CNAME | `takepart` | `takepart-prod.<…>.germanywestcentral.azurecontainerapps.io` |
| TXT | `asuid.takepart` | Domain-Prüf-ID der Umgebung |

Lösen beide auf (`dig +short takepart.example.de CNAME`, `dig +short asuid.takepart.example.de TXT`), binden – Azure
stellt das Zertifikat aus und verlängert es selbst:

```bash
az containerapp hostname add  -g "$RG" -n "$APP" --hostname takepart.example.de
az containerapp hostname bind -g "$RG" -n "$APP" --hostname takepart.example.de --environment takepart-env --validation-method CNAME
```

Jeder weitere Lauf von `setup.sh` liest Domain und Zertifikat von der App und behält die Bindung.

## 3. Optional: Cloudflare

Domain bei Cloudflare, ein Origin-Zertifikat hochladen und statt Schritt 2 damit binden, dann `setup.sh` mit
`--cloudflare` ausführen: Die App nimmt dann nur Verbindungen aus den Adressbereichen von Cloudflare an
(`TRUST_PROXY_HOPS=2`). Eine App, die schon dahinter steht, bleibt es bei jedem weiteren Lauf.

```bash
PW="$(openssl rand -hex 16)"
openssl pkcs12 -export -out origin.pfx -inkey origin-key.pem -in origin.pem -passout pass:"$PW"
az containerapp env certificate upload -g "$RG" -n takepart-env \
  --certificate-file origin.pfx --password "$PW" --certificate-name cloudflare-origin
rm origin.pfx origin-key.pem; unset PW
az containerapp hostname add  -g "$RG" -n "$APP" --hostname takepart.example.de
az containerapp hostname bind -g "$RG" -n "$APP" --hostname takepart.example.de --environment takepart-env --certificate cloudflare-origin
```

Bei Cloudflare: CNAME erst „DNS only“, nach dem Binden „Proxied“; SSL/TLS **Full (strict)**, WebSockets an (Standard).
Cache-Regel: `/api/` → *Bypass cache*. Cloudflare (USA) wird weiterer Unterauftragnehmer. Ändern sich die
Adressbereiche, `setup.sh` erneut ausführen.

## 4. Erstes Konto

1. Setup-Token holen (gilt nur, solange es kein Konto gibt):
   `az keyvault secret show --vault-name "$(az keyvault list -g "$RG" --query '[0].name' -o tsv)" -n prod-setup-token --query value -o tsv`
2. `https://takepart.example.de/login` öffnen, Admin-Konto mit Passkey oder Passwort anlegen.
3. Prüfen: `curl -s https://takepart.example.de/api/health` meldet `{"status":"ok","release":"<commit>"}`; im Beamer
   und auf dem Handy eine Probe-Durchführung starten (WebSockets über den Ingress).

## 5. Azure DevOps

Die Pipeline [`azure-pipelines.yml`](../../azure-pipelines.yml) liest das GitHub-Repository direkt – kein Spiegel. Sie
rollt nach jedem Push auf `main` aus, der Code oder Image betrifft (nicht bei reiner Doku): Image mit Docker
(BuildKit) bauen, in die Registry schieben, Container App aktualisieren, warten bis die neue Revision bereit ist und
`/api/health` den Commit meldet ([`ci-deploy.sh`](ci-deploy.sh)). Prüfungen laufen wie bisher lokal im pre-push-Hook.

Einmal anlegen:

1. **Dienstverbindung `takepart-azure`** (Project settings → Service connections → Azure Resource Manager →
   *Workload identity federation (manual)*): Tenant, Abonnement, Bereich Ressourcengruppe, Client-ID der Identität
   `takepart-pipeline` (Ausgabe von `setup.sh --pipeline-identity`). Aussteller und Subject der Dienstverbindung dann
   eintragen:
   ```bash
   az identity federated-credential create -g "$RG" --identity-name takepart-pipeline -n azure-devops-takepart \
     --issuer <aussteller> --subject <subject> --audiences api://AzureADTokenExchange
   ```
2. **GitHub-Verbindung:** Pipelines → New pipeline → GitHub → Repository `takepart` → *Existing Azure Pipelines YAML
   file* → `/azure-pipelines.yml`. Azure DevOps installiert dabei die App „Azure Pipelines“ im GitHub-Konto (nur für
   dieses Repository freigeben).
3. **Variablengruppe `takepart`** (Pipelines → Library): `AZURE_RESOURCE_GROUP`, `AZURE_ACR_NAME`, `AZURE_PREFIX`
   (Ausgabe von `setup.sh`).
4. **Environment `takepart-prod`** (Pipelines → Environments); optional mit Freigabe (*Approvals and checks*), damit
   kein Push während eines Vortrags ausrollt.

Beim ersten Lauf die Nutzung von Dienstverbindung, Variablengruppe und Environment freigeben (*Permit*).

## Betrieb

| Aufgabe | Befehl |
| --- | --- |
| Status | `az containerapp show -g "$RG" -n "$APP" --query properties.runningStatus` |
| Logs | `az containerapp logs show -g "$RG" -n "$APP" --follow` |
| Version | `curl -s https://takepart.example.de/api/health` |
| Zurück auf eine frühere Version | `bash deploy/azure/ci-deploy.sh "$RG" "$APP" <registry>/takepart:<frühere Commit-ID>` |
| Von Hand ausrollen | Pipeline in Azure DevOps manuell starten (*Run pipeline*) |
| Datenbank wiederherstellen | Azure-Portal → MySQL-Server → *Wiederherstellen* (Zeitpunkt der letzten 7 Tage) auf einen neuen Server, dann `DB_HOST` der App darauf setzen |
| Daten von Uberspace übernehmen | Präsentationen einzeln als `.takepart` exportieren und importieren (enthält Durchführungen); Konten neu anlegen |

Migrationen laufen beim Start des Containers (`docker/entrypoint.sh`), vor dem Server.

## Geprüft und nicht geprüft

**Geprüft (lokal, Dezember 2026):** alle 26 Migrationen auf MySQL 8.4 mit dessen Standard-`sql_mode`
(`ONLY_FULL_GROUP_BY`, strikt) und mit `sql_require_primary_key`/`sql_generate_invisible_primary_key` (jede Tabelle
hat einen eigenen Primärschlüssel); Server gegen MySQL 8.4 mit Demo-Präsentation, Probelauf mit 42–50 simulierten
Teilnehmenden über alle Folientypen (Abstimmungen, Quiz mit Auflösen und Podium, Wand in allen Modi, Gruppen,
Aufgaben, Q&A, Feedback), Ergebnisse, CSV, Ende mit Fotoprotokoll, Duplizieren, Export/Import samt Bild und Datei (3 MB, Kennungen umgeschrieben), Datei-Upload,
Aufräumen verwaister Bilder und Dateien (benutzte bleiben), zweimaliges Speichern im Editor mit Basis (MySQL
sortiert JSON-Schlüssel um, der Vergleich ist davon unabhängig) – ohne einen Fehler im Log. `DB_SSL=true` lehnt ein
selbstsigniertes Zertifikat ab; die Wurzelzertifikate von Azure MySQL (DigiCert Global Root G2, Microsoft RSA Root
CA 2017) kennt Node. Bicep-Vorlagen kompilieren ohne Warnung; das Image baut mit BuildKit für linux/amd64, startet gegen MySQL 8.4 und
meldet in `/api/health` den Commit.

**Nicht geprüft:** ein echter Lauf von `setup.sh`, der Bicep-Vorlagen und der Pipeline in Azure; TLS gegen das echte
Zertifikat von Azure MySQL; Azure-eigene Serverparameter über die beiden oben hinaus; Last mit ~300 echten Teilnehmenden auf B1ms.
