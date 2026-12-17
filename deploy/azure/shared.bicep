// TakePart – gemeinsame Azure-Ressourcen (Netz, Container-Apps-Umgebung, Registry, Key Vault, Logs).
// Bereitgestellt von deploy/azure/setup.sh; Anleitung: deploy/azure/README.md.
//
//   Virtuelles Netz         Container-Apps-Umgebung und Datenbank nur intern verbunden
//   Container-Apps-Umgebung (Workload Profiles, Consumption) mit Log Analytics (30 Tage)
//   Container Registry      Image der App (Basic, ohne Admin-Zugang)
//   Key Vault               Geheimnisse (RBAC, Soft Delete, Löschschutz)
//   Private DNS-Zone        Namensauflösung der Datenbank im virtuellen Netz

@description('Kurzer Präfix für alle Ressourcennamen (Kleinbuchstaben/Ziffern), z. B. takepart')
@minLength(3)
@maxLength(10)
param prefix string

param location string = resourceGroup().location

@description('Objekt-ID der Person/Gruppe, die Geheimnisse im Key Vault setzen darf (setup.sh)')
param adminPrincipalId string

@description('Adressraum des virtuellen Netzes, mindestens /23')
param vnetAddressPrefix string = '10.41.0.0/16'
@description('Subnetz der Container-Apps-Umgebung, mindestens /27')
param appsSubnetPrefix string = '10.41.0.0/27'
@description('Subnetz der Datenbank, mindestens /28')
param dbSubnetPrefix string = '10.41.1.0/28'

var tags = { app: 'takepart' }
var suffix = uniqueString(resourceGroup().id)

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${prefix}-logs'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: '${prefix}-vnet'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [vnetAddressPrefix] }
    subnets: [
      {
        name: 'apps'
        properties: {
          addressPrefix: appsSubnetPrefix
          delegations: [{ name: 'apps', properties: { serviceName: 'Microsoft.App/environments' } }]
        }
      }
      {
        name: 'db'
        properties: {
          addressPrefix: dbSubnetPrefix
          delegations: [{ name: 'db', properties: { serviceName: 'Microsoft.DBforMySQL/flexibleServers' } }]
        }
      }
    ]
  }
}

resource dbDns 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: '${prefix}.private.mysql.database.azure.com'
  location: 'global'
  tags: tags
}

resource dbDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = {
  parent: dbDns
  name: '${prefix}-vnet-link'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: { id: vnet.id }
  }
}

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${prefix}-env'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
    vnetConfiguration: {
      infrastructureSubnetId: vnet.properties.subnets[0].id
      internal: false
    }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    zoneRedundant: false
  }
}

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: '${prefix}acr${suffix}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: {
    adminUserEnabled: false
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: '${prefix}-kv-${take(suffix, 8)}'
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

// Key Vault Secrets Officer für die einrichtende Person (Geheimnisse anlegen)
resource adminSecretsOfficer 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, adminPrincipalId, 'secrets-officer')
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7')
    principalId: adminPrincipalId
  }
}

output envId string = env.id
output envDomainVerificationId string = env.properties.customDomainConfiguration.customDomainVerificationId
output acrName string = acr.name
output acrLoginServer string = acr.properties.loginServer
output vaultName string = vault.name
output dbSubnetId string = vnet.properties.subnets[1].id
output dbDnsZoneId string = dbDns.id
