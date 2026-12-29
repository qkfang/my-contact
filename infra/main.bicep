@description('Short project code, used in resource names.')
param projectAbbr string

@description('Region for all resources.')
param location string = resourceGroup().location

@description('Client ID of the Entra app registration used for sign-in.')
@minLength(36)
param entraClientId string

@description('Object ID of the user who may read the stored data. Empty for nobody.')
param readerPrincipalId string = ''

@description('Public IPv4 address the reader connects from. Empty keeps the data stores closed to everything but the app.')
param readerIpAddress string = ''

@description('Creates or updates the custom role. Needs permission to define roles, so deploy.ps1 only asks for it when a person runs it.')
param createRoles bool = false

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${projectAbbr}'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

output logsName string = logs.name

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: 'vnet-${projectAbbr}'
  location: location
  properties: {
    addressSpace: { addressPrefixes: ['10.30.0.0/24'] }
    subnets: [
      {
        name: 'snet-web'
        properties: {
          addressPrefix: '10.30.0.0/26'
          delegations: [{ name: 'web', properties: { serviceName: 'Microsoft.Web/serverFarms' } }]
          // Service endpoints let the data stores accept this subnet only.
          serviceEndpoints: [
            { service: 'Microsoft.Storage' }
            { service: 'Microsoft.AzureCosmosDB' }
          ]
        }
      }
    ]
  }
}

var webSubnetId = '${network.id}/subnets/snet-web'

resource appIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${projectAbbr}'
  location: location
}

module storage 'modules/storage.bicep' = {
  name: 'storage'
  params: {
    projectAbbr: projectAbbr
    location: location
    appPrincipalId: appIdentity.properties.principalId
    appSubnetId: webSubnetId
    readerPrincipalId: readerPrincipalId
    readerIpAddress: readerIpAddress
    logsId: logs.id
  }
}

module cosmos 'modules/cosmos.bicep' = {
  name: 'cosmos'
  params: {
    projectAbbr: projectAbbr
    location: location
    appPrincipalId: appIdentity.properties.principalId
    appSubnetId: webSubnetId
    readerPrincipalId: readerPrincipalId
    readerIpAddress: readerIpAddress
    createRoles: createRoles
  }
}

module web 'modules/web.bicep' = {
  name: 'web'
  params: {
    projectAbbr: projectAbbr
    location: location
    identityId: appIdentity.id
    identityClientId: appIdentity.properties.clientId
    entraClientId: entraClientId
    subnetId: webSubnetId
    logsId: logs.id
    appSettings: {
      NODE_ENV: 'production'
      SCM_DO_BUILD_DURING_DEPLOYMENT: 'false'
      AZURE_CLIENT_ID: appIdentity.properties.clientId
      AZURE_COSMOS_ENDPOINT: cosmos.outputs.endpoint
      AZURE_COSMOS_DATABASE: cosmos.outputs.databaseName
      AZURE_COSMOS_DATABASE_ID: cosmos.outputs.databaseId
      AZURE_LOCATION: location
      AZURE_BLOB_ENDPOINT: storage.outputs.blobEndpoint
    }
  }
}

output webName string = web.outputs.name
output webHostName string = web.outputs.hostName
output appPrincipalId string = appIdentity.properties.principalId

