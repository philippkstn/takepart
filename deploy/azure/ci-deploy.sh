#!/usr/bin/env bash
# TakePart – neues Image in die Container App ausrollen, warten, bis die neue Revision bereit ist, und prüfen,
# dass /api/health die erwartete Version meldet. Läuft in der Azure-DevOps-Pipeline (AzureCLI@2), geht aber
# auch von Hand mit az login.
#
#   bash deploy/azure/ci-deploy.sh <ressourcengruppe> <container-app> <image> [<commit>]
set -euo pipefail
RG="${1:?Ressourcengruppe fehlt}"
APP="${2:?Container App fehlt}"
IMAGE="${3:?Image fehlt}"
COMMIT="${4:-}"

# Seit F18 startet der Server mit TRUST_PROXY_HOPS > 0 nur mit TRUSTED_PROXIES. Ältere Apps (vor app.bicep mit
# TRUSTED_PROXIES) bekommen den Wert in derselben Revision – den Container erreicht nur der Ingress.
extra=()
has_proxies="$(az containerapp show -g "$RG" -n "$APP" --query "length(properties.template.containers[0].env[?name=='TRUSTED_PROXIES'])" -o tsv)"
if [ "$has_proxies" = 0 ]; then
  echo "Ergänze TRUSTED_PROXIES=*"
  extra=(--set-env-vars 'TRUSTED_PROXIES=*')
fi
az containerapp update -g "$RG" -n "$APP" --image "$IMAGE" ${extra[@]+"${extra[@]}"} -o none
revision="$(az containerapp show -g "$RG" -n "$APP" --query properties.latestRevisionName -o tsv)"
echo "Neue Revision: $revision"
for _ in $(seq 1 60); do
  ready="$(az containerapp show -g "$RG" -n "$APP" --query properties.latestReadyRevisionName -o tsv)"
  state="$(az containerapp revision show -g "$RG" -n "$APP" --revision "$revision" --query properties.runningState -o tsv 2>/dev/null || true)"
  if [ "$ready" = "$revision" ]; then break; fi
  case "$state" in Failed | Degraded) echo "##vso[task.logissue type=error]Revision $revision: $state"; exit 1 ;; esac
  sleep 10
done
[ "$ready" = "$revision" ] || { echo "##vso[task.logissue type=error]Revision $revision ist nach 10 Minuten nicht bereit"; exit 1; }

# /api/health zeigt die ersten 12 Zeichen der Revision aus dem Image (Dockerfile → REVISION)
fqdn="$(az containerapp show -g "$RG" -n "$APP" --query properties.configuration.ingress.fqdn -o tsv)"
# Hinter Cloudflare nimmt die App nur dessen Adressen an – der Agent käme nicht durch, dann genügt „Revision bereit“
restricted="$(az containerapp show -g "$RG" -n "$APP" --query "length(properties.configuration.ingress.ipSecurityRestrictions || \`[]\`)" -o tsv)"
if [ -n "$COMMIT" ] && [ "$restricted" = 0 ]; then
  want="${COMMIT:0:12}"
  for _ in $(seq 1 12); do
    got="$(curl -fsS "https://$fqdn/api/health" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("release",""))' 2>/dev/null || true)"
    if [ "$got" = "$want" ]; then echo "$APP läuft mit $IMAGE (Version $got)"; exit 0; fi
    sleep 5
  done
  echo "##vso[task.logissue type=error]/api/health meldet „$got“, erwartet $want"
  exit 1
fi
echo "$APP läuft mit $IMAGE"
