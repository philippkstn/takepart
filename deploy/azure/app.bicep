// TakePart – eine Instanz: Container App, verwaltete MySQL-Datenbank, eigene Identität, Geheimnisse aus dem Key Vault.
// Bereitgestellt von deploy/azure/setup.sh nach shared.bicep; Anleitung: deploy/azure/README.md.
//
//   Azure Database for MySQL Flexible Server 8.4 (nur im virtuellen Netz, TLS Pflicht, Backups 7 Tage).
//     Azure bietet kein verwaltetes MariaDB mehr an; TakePart läuft auf MariaDB 10.11 und MySQL 8.4.
//   Container App mit genau 1 Replikat: WebSocket-Hub, Run-Sperren, Passkey-Challenges und Hintergrundläufe
//     liegen im Speicher des einen Prozesses (CLAUDE.md, Regel 3). Kein Scale-to-Zero.
//   Eigene Domain (customDomain + certificateId) ist Teil der Vorlage: ein erneuter Lauf behält die Bindung.
//   Mit Cloudflare davor: Zugang nur aus dessen Adressbereichen, zwei Proxys vor der App.

param instance string = 'prod'
param prefix string
param location string = resourceGroup().location

@description('Öffentliche Domain, z. B. takepart.example.de. Passkeys hängen an ihr: vor dem ersten Konto festlegen, später nicht mehr wechseln. Leer = Azure-Standardadresse (nur zum Ausprobieren).')
param customDomain string = ''

@description('Ressourcen-ID des Zertifikats für customDomain (verwaltet oder hochgeladen); leer = Domain noch nicht gebunden')
param certificateId string = ''

@description('Vollständiger Image-Name inkl. Tag, z. B. takepartacrxyz.azurecr.io/takepart:<commit>')
param image string

@description('CPU und Arbeitsspeicher der App. 1 vCPU/2 GiB: Importe bis 200 MB, Datei-Zwischenspeicher bis 150 MB, ~300 Teilnehmende.')
param cpu string = '1.0'
param memory string = '2Gi'

@description('SKU der Datenbank; Standard_B… = Burstable, sonst General Purpose')
param dbSku string = 'Standard_B1ms'

@description('Nur diese Adressbereiche erreichen die App, z. B. die von Cloudflare; leer = keine Beschränkung')
param allowedSourceRanges array = []

@description('Rechtliche Links und Quellcode (AGPL § 13); leer = nicht anzeigen bzw. Standard')
param imprintUrl string = ''
param privacyUrl string = ''
param sourceUrl string = ''

param envId string
param acrName string
param vaultName string
param dbSubnetId string
param dbDnsZoneId string

@secure()
@description('Passwort des Datenbank-Administrators (aus dem Key Vault, von setup.sh erzeugt)')
param dbAdminPassword string

var tags = { app: 'takepart', instance: instance }
var name = '${prefix}-${instance}'
var dbUser = 'takepart'
var dbName = 'takepart'
// Client → Ingress → App = 1; Client → Cloudflare → Ingress → App = 2. Zu hoch erlaubt gefälschte IPs.
var trustProxyHops = empty(allowedSourceRanges) ? '1' : '2'

resource env 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: last(split(envId, '/'))
}
var appOrigin = empty(customDomain) ? 'https://${name}.${env.properties.defaultDomain}' : 'https://${customDomain}'

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: acrName
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: vaultName
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${name}-id'
  location: location
  tags: tags
}

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: acr
  name: guid(acr.id, identity.id, 'acrpull')
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// Key Vault Secrets User – liest die Geheimnisse dieser Instanz
resource secretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, identity.id, 'secrets-user')
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource db 'Microsoft.DBforMySQL/flexibleServers@2024-12-30' = {
  name: '${name}-mysql'
  location: location
  tags: tags
  sku: { name: dbSku, tier: startsWith(dbSku, 'Standard_B') ? 'Burstable' : 'GeneralPurpose' }
  properties: {
    version: '8.4'
    administratorLogin: dbUser
    administratorLoginPassword: dbAdminPassword
    storage: { storageSizeGB: 32, autoGrow: 'Enabled', autoIoScaling: 'Enabled' }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: {
      delegatedSubnetResourceId: dbSubnetId
      privateDnsZoneResourceId: dbDnsZoneId
      publicNetworkAccess: 'Disabled'
    }
  }
}

resource database 'Microsoft.DBforMySQL/flexibleServers/databases@2024-12-30' = {
  parent: db
  name: dbName
  properties: { charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' }
  dependsOn: [secureTransport]
}

// Folienbilder (Druckbild bis 3840 px) und Dateien bis 15 MB liegen als Blob in der Datenbank.
// Serverparameter nacheinander setzen – Azure lehnt gleichzeitige Änderungen ab.
resource packet 'Microsoft.DBforMySQL/flexibleServers/configurations@2024-12-30' = {
  parent: db
  name: 'max_allowed_packet'
  properties: { value: '268435456', source: 'user-override' }
}

resource secureTransport 'Microsoft.DBforMySQL/flexibleServers/configurations@2024-12-30' = {
  parent: db
  name: 'require_secure_transport'
  properties: { value: 'ON', source: 'user-override' }
  dependsOn: [packet]
}

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: name
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  dependsOn: [acrPull, secretsUser, database, secureTransport]
  properties: {
    environmentId: envId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3000
        // auto = HTTP/1.1 mit WebSockets (Live-Ansichten, Editor)
        transport: 'auto'
        allowInsecure: false
        customDomains: empty(customDomain) || empty(certificateId) ? [] : [
          { name: customDomain, certificateId: certificateId, bindingType: 'SniEnabled' }
        ]
        ipSecurityRestrictions: [for (range, i) in allowedSourceRanges: {
          name: 'allow-${i}'
          action: 'Allow'
          ipAddressRange: range
        }]
      }
      registries: [{ server: acr.properties.loginServer, identity: identity.id }]
      secrets: [
        { name: 'db-password', keyVaultUrl: '${vault.properties.vaultUri}secrets/${instance}-db-password', identity: identity.id }
        { name: 'setup-token', keyVaultUrl: '${vault.properties.vaultUri}secrets/${instance}-setup-token', identity: identity.id }
      ]
    }
    template: {
      containers: [
        {
          name: 'app'
          image: image
          resources: { cpu: json(cpu), memory: memory }
          env: concat([
            { name: 'NODE_ENV', value: 'production' }
            { name: 'HOST', value: '0.0.0.0' }
            { name: 'PORT', value: '3000' }
            { name: 'APP_ORIGIN', value: appOrigin }
            { name: 'DB_HOST', value: db.properties.fullyQualifiedDomainName }
            { name: 'DB_PORT', value: '3306' }
            { name: 'DB_USER', value: dbUser }
            { name: 'DB_NAME', value: dbName }
            { name: 'DB_SSL', value: 'true' }
            { name: 'DB_PASSWORD', secretRef: 'db-password' }
            // Gilt nur, solange es noch kein Konto gibt (auth.ts); steht so nie im Log
            { name: 'SETUP_TOKEN', secretRef: 'setup-token' }
            { name: 'TRUST_PROXY_HOPS', value: trustProxyHops }
            // Den Container erreicht nur der Ingress (keine anderen Wege ins Replikat)
            { name: 'TRUSTED_PROXIES', value: '*' }
          ], empty(imprintUrl) ? [] : [{ name: 'IMPRINT_URL', value: imprintUrl }],
            empty(privacyUrl) ? [] : [{ name: 'PRIVACY_URL', value: privacyUrl }],
            empty(sourceUrl) ? [] : [{ name: 'SOURCE_URL', value: sourceUrl }])
          probes: [
            // Der Entrypoint wartet bis zu 60 s auf die Datenbank und migriert erst dann
            { type: 'Startup', httpGet: { path: '/api/health', port: 3000 }, initialDelaySeconds: 10, periodSeconds: 15, failureThreshold: 10 }
            { type: 'Liveness', httpGet: { path: '/api/health', port: 3000 }, periodSeconds: 30, failureThreshold: 3 }
            { type: 'Readiness', httpGet: { path: '/api/health', port: 3000 }, periodSeconds: 10 }
          ]
        }
      ]
      // genau 1 (siehe oben); kein Scale-to-Zero
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
}

output appName string = app.name
output appFqdn string = app.properties.configuration.ingress.fqdn
output appOrigin string = appOrigin
output dbHost string = db.properties.fullyQualifiedDomainName
