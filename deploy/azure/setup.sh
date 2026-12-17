#!/usr/bin/env bash
# TakePart – Einrichtung auf Azure Container Apps (einmalig, wiederholbar), siehe README.md.
# Läuft mit der Azure CLI (az login) und Docker (Image bauen). Rechte auf der Ressourcengruppe: „Contributor“ und
# zusätzlich das Recht, Rollen zu vergeben („Role Based Access Control Administrator“, „User Access Administrator“
# oder „Owner“) – die App-Identität bekommt AcrPull und Key Vault Secrets User, die einrichtende Person Key Vault
# Secrets Officer.
#
#   Erst prüfen (liest nur, legt nichts an):
#   bash deploy/azure/setup.sh --check --subscription <abo-id> --resource-group <gruppe>
#
#   Einrichten:
#   bash deploy/azure/setup.sh --subscription <abo-id> --resource-group <gruppe> \
#     --domain takepart.example.de [--imprint-url …] [--privacy-url …] [--pipeline-identity]
#
#   --domain ist Pflicht: Passkeys hängen an der Domain (APP_ORIGIN). Ein späterer Wechsel macht alle Passkeys
#     ungültig. Die Bindung (DNS + Zertifikat) entsteht beim ersten Mal per az containerapp hostname add/bind
#     (Befehle stehen in der Ausgabe); jeder weitere Lauf liest sie von der App und behält sie.
#   --cloudflare: Die App steht hinter Cloudflare (nur dessen Adressbereiche, TRUST_PROXY_HOPS=2).
#   --pipeline-identity: verwaltete Identität <prefix>-pipeline mit Contributor auf der Gruppe (Dienstverbindung
#     aus Azure DevOps, Workload Identity Federation).
#
# Legt an bzw. aktualisiert (Geheimnisse werden nie überschrieben, eine laufende App behält ihr Image):
#   shared.bicep (Netz, Container-Apps-Umgebung, Registry, Key Vault, Logs), Geheimnisse im Key Vault,
#   erstes Image (nur wenn die App noch nicht existiert), app.bicep (Datenbank, Identität, Container App).
set -euo pipefail

LOCATION=germanywestcentral
PREFIX=takepart
INSTANCE=prod
DOMAIN=""
CHECK_ONLY=""
SKIP_ROLE_CHECK=""
CLOUDFLARE=""
PIPELINE_IDENTITY=""
IMPRINT_URL=""
PRIVACY_URL=""
SOURCE_URL=""
DB_SKU=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK_ONLY=1; shift ;;
    --skip-role-check) SKIP_ROLE_CHECK=1; shift ;;
    --cloudflare) CLOUDFLARE=1; shift ;;
    --pipeline-identity) PIPELINE_IDENTITY=1; shift ;;
    --location) LOCATION="$2"; shift 2 ;;
    --subscription) SUBSCRIPTION="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --resource-group) RG="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --imprint-url) IMPRINT_URL="$2"; shift 2 ;;
    --privacy-url) PRIVACY_URL="$2"; shift 2 ;;
    --source-url) SOURCE_URL="$2"; shift 2 ;;
    --db-sku) DB_SKU="$2"; shift 2 ;;
    --vnet) VNET_PREFIX="$2"; shift 2 ;;
    --apps-subnet) APPS_SUBNET="$2"; shift 2 ;;
    --db-subnet) DB_SUBNET_PREFIX="$2"; shift 2 ;;
    --admin-principal-id) ME="$2"; shift 2 ;;
    *) echo "Unbekannte Option $1" >&2; exit 1 ;;
  esac
done
: "${SUBSCRIPTION:?--subscription fehlt}"
command -v az >/dev/null || { echo "Azure CLI fehlt: https://learn.microsoft.com/cli/azure/install-azure-cli" >&2; exit 1; }
case "$PREFIX" in *[!a-z0-9]* | ?? | ? | ???????????*) echo "--prefix: 3–10 Kleinbuchstaben/Ziffern" >&2; exit 1 ;; esac

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RG="${RG:-$PREFIX-rg}"
APP="$PREFIX-$INSTANCE"
az account set --subscription "$SUBSCRIPTION"
TENANT="$(az account show --query tenantId -o tsv)"
# Wer Geheimnisse im Key Vault setzt: angemeldete Person, oder per --admin-principal-id (z. B. Gruppe/Dienstkonto)
ME="${ME:-$(az ad signed-in-user show --query id -o tsv)}"

PROVIDERS="Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforMySQL Microsoft.KeyVault Microsoft.OperationalInsights Microsoft.Network Microsoft.ManagedIdentity"
ROLE_ADMIN_ROLES="Owner|User Access Administrator|Role Based Access Control Administrator"

rg_location() { az group show -n "$RG" --query location -o tsv 2>/dev/null || true; }
missing_providers() {
  for ns in $PROVIDERS; do
    [ "$(az provider show -n "$ns" --query registrationState -o tsv 2>/dev/null)" = Registered ] || printf '%s ' "$ns"
  done
}
my_roles() {
  az role assignment list --assignee "$ME" --scope "/subscriptions/$SUBSCRIPTION/resourceGroups/$RG" \
    --include-inherited --include-groups --query '[].roleDefinitionName' -o tsv 2>/dev/null | sort -u || true
}

if [ -n "$CHECK_ONLY" ]; then
  echo "Prüfung (liest nur) – Abonnement $SUBSCRIPTION, Ressourcengruppe $RG"
  loc="$(rg_location)"
  if [ -z "$loc" ]; then echo "  – Ressourcengruppe nicht vorhanden (wird in $LOCATION angelegt) oder nicht lesbar"
  elif [ "$loc" = "$LOCATION" ]; then echo "  ✓ Ressourcengruppe vorhanden, Region $loc"
  else echo "  ✗ Ressourcengruppe liegt in $loc, erwartet $LOCATION (--location)"; fi
  miss="$(missing_providers)"
  if [ -z "$miss" ]; then echo "  ✓ Ressourcenanbieter registriert"
  else echo "  ✗ Nicht registriert: $miss"; fi
  roles="$(my_roles)"
  echo "  Rollen auf der Gruppe: $(printf '%s' "${roles:-(keine lesbar)}" | tr '\n' ',' | sed 's/,$//')"
  if printf '%s' "$roles" | grep -Eq "^($ROLE_ADMIN_ROLES)$"; then echo "  ✓ darf Rollen vergeben"
  else echo "  ✗ keine Rolle gefunden, die Rollen vergeben darf ($ROLE_ADMIN_ROLES)"; fi
  if printf '%s' "$roles" | grep -Eq "^(Owner|Contributor)$"; then echo "  ✓ darf Ressourcen anlegen"
  else echo "  ✗ weder Owner noch Contributor gefunden"; fi
  if command -v docker >/dev/null && docker buildx version >/dev/null 2>&1; then echo "  ✓ Docker mit buildx"
  else echo "  ✗ Docker mit buildx fehlt (nur für das erste Image nötig)"; fi
  exit 0
fi

echo "• Ressourcenanbieter prüfen …"
for ns in $(missing_providers); do
  echo "  registriere $ns …"
  az provider register --namespace "$ns" --wait >/dev/null || {
    echo "Ressourcenanbieter $ns darf von diesem Konto nicht registriert werden: $(missing_providers)" >&2
    exit 1
  }
done

loc="$(rg_location)"
if [ -n "$loc" ]; then
  [ "$loc" = "$LOCATION" ] || { echo "Ressourcengruppe $RG liegt in $loc, erwartet $LOCATION (--location)." >&2; exit 1; }
  echo "• Ressourcengruppe $RG ($LOCATION) vorhanden – wird genutzt"
else
  echo "• Ressourcengruppe $RG ($LOCATION) anlegen …"
  az group create -n "$RG" -l "$LOCATION" --tags app=takepart -o none
fi

if [ -z "$SKIP_ROLE_CHECK" ] && ! my_roles | grep -Eq "^($ROLE_ADMIN_ROLES)$"; then
  echo "Auf $RG keine Rolle gefunden, die Rollen vergeben darf ($ROLE_ADMIN_ROLES)." >&2
  echo "Die Bereitstellung vergibt AcrPull und Key-Vault-Rollen und würde daran scheitern." >&2
  echo "Bei abweichender Rechtevergabe (z. B. über eine nicht lesbare Gruppe) mit --skip-role-check fortfahren." >&2
  exit 1
fi

# Stand der vorhandenen App lesen. Schlägt das fehl, abbrechen: sonst sähe es aus wie „keine Domain“, und die
# Bereitstellung würde eine bestehende Bindung entfernen.
json=""
# Gruppe gibt es noch nicht = keine App; jeder andere Fehler beim Auflisten bricht ab (set -e)
if [ -n "$(rg_location)" ] && [ "$(az containerapp list -g "$RG" --query "length([?name=='$APP'])" -o tsv)" != 0 ]; then
  json="$(az containerapp show -g "$RG" -n "$APP" -o json)" || { echo "$APP nicht lesbar – Abbruch." >&2; exit 1; }
fi
app_field() {
  printf '%s' "$json" | python3 -c '
import json, sys
raw = sys.stdin.read().strip()
app = json.loads(raw) if raw else {}
p = app.get("properties") or {}
doms = ((p.get("configuration") or {}).get("ingress") or {}).get("customDomains") or []
cont = ((p.get("template") or {}).get("containers") or [{}])[0]
env = {e.get("name"): e.get("value") for e in cont.get("env") or []}
print({"domain": doms[0]["name"] if doms else "",
       "cert": (doms[0].get("certificateId") or "") if doms else "",
       "origin": env.get("APP_ORIGIN") or "",
       "hops": env.get("TRUST_PROXY_HOPS") or "",
       "image": cont.get("image") or ""}[sys.argv[1]])
' "$1"
}
BOUND="$(app_field domain)"
CERT="$(app_field cert)"
CURRENT_IMAGE="$(app_field image)"
CURRENT_ORIGIN="$(app_field origin)"
DOMAIN="${DOMAIN:-$BOUND}"
[ -n "$DOMAIN" ] || { echo "--domain fehlt. Passkeys hängen an der Domain – sie muss vor dem ersten Konto feststehen." >&2; exit 1; }
if [ -n "$BOUND" ] && [ "$BOUND" != "$DOMAIN" ]; then
  echo "$APP ist an $BOUND gebunden, angegeben ist $DOMAIN. Ein Wechsel macht alle Passkeys ungültig." >&2
  echo "Wenn gewollt: az containerapp hostname delete -g $RG -n $APP --hostname $BOUND, dann erneut ausführen." >&2
  exit 1
fi
if [ -n "$CURRENT_ORIGIN" ] && [ "$CURRENT_ORIGIN" != "https://$DOMAIN" ]; then
  echo "$APP läuft mit APP_ORIGIN=$CURRENT_ORIGIN, angegeben ist https://$DOMAIN. Ein Wechsel macht alle Passkeys" >&2
  echo "ungültig – Abbruch. Wenn gewollt, die Umgebungsvariable vorher von Hand ändern." >&2
  exit 1
fi
# Cloudflare nur auf Wunsch oder wenn die App schon dahinter steht (sonst fiele die Beschränkung weg)
BEHIND_CF="$CLOUDFLARE"
if [ "$(app_field hops)" = 2 ]; then BEHIND_CF=1; fi

echo "• Gemeinsame Ressourcen (shared.bicep) …"
shared="$(az deployment group create -g "$RG" -n takepart-shared -f "$HERE/shared.bicep" \
  -p prefix="$PREFIX" location="$LOCATION" adminPrincipalId="$ME" vnetAddressPrefix="${VNET_PREFIX:-10.41.0.0/16}" \
  appsSubnetPrefix="${APPS_SUBNET:-10.41.0.0/27}" dbSubnetPrefix="${DB_SUBNET_PREFIX:-10.41.1.0/28}" \
  --query properties.outputs -o json)"
out() { printf '%s' "$shared" | python3 -c "import json,sys;print(json.load(sys.stdin)['$1']['value'])"; }
ENV_ID="$(out envId)"; ACR="$(out acrName)"; ACR_SERVER="$(out acrLoginServer)"; VAULT="$(out vaultName)"
DB_SUBNET="$(out dbSubnetId)"; DB_DNS="$(out dbDnsZoneId)"; VERIFY_ID="$(out envDomainVerificationId)"

# Rollenzuweisung im Key Vault kann ein paar Sekunden brauchen
for _ in $(seq 1 30); do az keyvault secret list --vault-name "$VAULT" -o none 2>/dev/null && break; sleep 5; done

secret_missing() { ! az keyvault secret show --vault-name "$VAULT" -n "$1" -o none 2>/dev/null; }
set_secret() { az keyvault secret set --vault-name "$VAULT" -n "$1" --file /dev/stdin -o none; }

echo "• Geheimnisse …"
# Nur Hex bzw. base64url: keine Zeichen, die in Umgebungsvariablen oder Verbindungen Ärger machen
if secret_missing "$INSTANCE-db-password"; then openssl rand -hex 32 | tr -d '\n' | set_secret "$INSTANCE-db-password"; fi
SETUP_CREATED=""
if secret_missing "$INSTANCE-setup-token"; then
  openssl rand -base64 18 | tr '+/' '-_' | tr -d '=\n' | set_secret "$INSTANCE-setup-token"
  SETUP_CREATED=1
fi

IMAGE="$CURRENT_IMAGE"
if [ -z "$IMAGE" ]; then
  echo "• Erstes Image bauen (Docker buildx, linux/amd64) …"
  command -v docker >/dev/null || { echo "Docker fehlt (nur für das erste Image nötig)." >&2; exit 1; }
  REV="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo setup)"
  IMAGE="$ACR_SERVER/takepart:setup-$(date +%Y%m%d%H%M%S)"
  az acr login -n "$ACR" >/dev/null
  docker buildx build --platform linux/amd64 --build-arg REVISION="$REV" -t "$IMAGE" --push "$ROOT"
fi

cloudflare_ranges() {
  local r
  r="$( (curl -fsS https://www.cloudflare.com/ips-v4; echo; curl -fsS https://www.cloudflare.com/ips-v6) | grep -v '^$' | python3 -c 'import json,sys;print(json.dumps([l.strip() for l in sys.stdin if l.strip()]))')"
  [ "$(printf '%s' "$r" | python3 -c 'import json,sys;print(len(json.load(sys.stdin)))')" -gt 10 ] || { echo "Cloudflare-Adressbereiche nicht abrufbar." >&2; exit 1; }
  printf '%s' "$r"
}

params=(customDomain="$DOMAIN")
if [ -n "$CERT" ]; then params+=(certificateId="$CERT"); fi
if [ -n "$BEHIND_CF" ]; then params+=(allowedSourceRanges="$(cloudflare_ranges)"); fi
if [ -n "$IMPRINT_URL" ]; then params+=(imprintUrl="$IMPRINT_URL"); fi
if [ -n "$PRIVACY_URL" ]; then params+=(privacyUrl="$PRIVACY_URL"); fi
if [ -n "$SOURCE_URL" ]; then params+=(sourceUrl="$SOURCE_URL"); fi
if [ -n "$DB_SKU" ]; then params+=(dbSku="$DB_SKU"); fi
echo "• App und Datenbank (app.bicep) für $DOMAIN$([ -n "$BEHIND_CF" ] && echo ' hinter Cloudflare') … (beim ersten Mal 10–20 Minuten)"
az deployment group create -g "$RG" -n "takepart-$INSTANCE" -f "$HERE/app.bicep" -o none -p \
  instance="$INSTANCE" prefix="$PREFIX" location="$LOCATION" "${params[@]}" \
  image="$IMAGE" envId="$ENV_ID" acrName="$ACR" vaultName="$VAULT" dbSubnetId="$DB_SUBNET" dbDnsZoneId="$DB_DNS" \
  dbAdminPassword="$(az keyvault secret show --vault-name "$VAULT" -n "$INSTANCE-db-password" --query value -o tsv)"

PIPE_CLIENT_ID=""
if [ -n "$PIPELINE_IDENTITY" ]; then
  echo "• Identität $PREFIX-pipeline für Azure DevOps …"
  az identity create -g "$RG" -n "$PREFIX-pipeline" -l "$LOCATION" -o none
  pipe_pid="$(az identity show -g "$RG" -n "$PREFIX-pipeline" --query principalId -o tsv)"
  PIPE_CLIENT_ID="$(az identity show -g "$RG" -n "$PREFIX-pipeline" --query clientId -o tsv)"
  scope="/subscriptions/$SUBSCRIPTION/resourceGroups/$RG"
  if [ -z "$(az role assignment list --assignee "$pipe_pid" --scope "$scope" --role Contributor --query '[0].id' -o tsv 2>/dev/null)" ]; then
    ok=""
    for _ in $(seq 1 12); do
      if az role assignment create --assignee-object-id "$pipe_pid" --assignee-principal-type ServicePrincipal \
        --role Contributor --scope "$scope" -o none 2>/dev/null; then ok=1; break; fi
      sleep 10 # neue Identität ist in Entra ID noch nicht überall sichtbar
    done
    [ -n "$ok" ] || { echo "Contributor für $PREFIX-pipeline auf $RG konnte nicht vergeben werden." >&2; exit 1; }
  fi
fi

FQDN="$(az containerapp show -g "$RG" -n "$APP" --query properties.configuration.ingress.fqdn -o tsv)"
cat <<EOF

Fertig. Werte für Azure DevOps (README.md, Abschnitt „Azure DevOps“) – keine Geheimnisse:
  Abonnement-ID          $SUBSCRIPTION
  Tenant-ID              $TENANT
  Key Vault              $VAULT
  Variablengruppe „takepart“:
    AZURE_RESOURCE_GROUP   $RG
    AZURE_ACR_NAME         $ACR
    AZURE_PREFIX           $PREFIX
  App: https://$DOMAIN  (Azure-Standardadresse: https://$FQDN)
EOF
if [ -n "$PIPE_CLIENT_ID" ]; then
  echo "  Dienstverbindung: Client-ID der Identität $PREFIX-pipeline  $PIPE_CLIENT_ID"
  echo "    Danach Aussteller und Subject aus der Dienstverbindung als Federated Credential eintragen:"
  echo "    az identity federated-credential create -g $RG --identity-name $PREFIX-pipeline -n azure-devops-takepart \\"
  echo "      --issuer <aussteller> --subject <subject> --audiences api://AzureADTokenExchange"
fi
if [ -z "$BOUND" ]; then
  sub="${DOMAIN%%.*}"
  echo "  Domain noch nicht gebunden. DNS-Einträge in der Zone von ${DOMAIN#*.}:"
  echo "    CNAME  $sub         → $FQDN"
  echo "    TXT    asuid.$sub   → $VERIFY_ID"
  if [ -n "$BEHIND_CF" ]; then
    echo "  Bei Cloudflare zunächst „DNS only“, binden wie in README.md (Abschnitt „Cloudflare“), dann „Proxied“."
  else
    echo "  Wenn beide Einträge auflösen, binden (Azure stellt das Zertifikat aus und verlängert es selbst):"
    echo "    az containerapp hostname add  -g $RG -n $APP --hostname $DOMAIN"
    echo "    az containerapp hostname bind -g $RG -n $APP --hostname $DOMAIN --environment ${ENV_ID##*/} --validation-method CNAME"
  fi
  echo "  Erst danach anmelden: Passkeys und Live-Verbindungen funktionieren nur unter https://$DOMAIN."
fi
if [ -n "$SETUP_CREATED" ]; then
  echo "Setup-Token für das erste Konto (gilt nur, solange es kein Konto gibt):"
  echo "  az keyvault secret show --vault-name $VAULT -n $INSTANCE-setup-token --query value -o tsv"
fi
