param projectAbbr string
param location string
param appPrincipalId string
param appSubnetId string
param readerPrincipalId string
param readerIpAddress string
param createRoles bool

resource account 'Microsoft.DocumentDB/databaseAccounts@2024-05-15' = {
  name: 'cosmos-${projectAbbr}'
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    locations: [{ locationName: location, failoverPriority: 0 }]
    capabilities: [{ name: 'EnableServerless' }]
    consistencyPolicy: { defaultConsistencyLevel: 'Session' }
    // Entra only: account keys are rejected.
    disableLocalAuth: true
    disableKeyBasedMetadataWriteAccess: true
    minimalTlsVersion: 'Tls12'
    publicNetworkAccess: 'Enabled'
    isVirtualNetworkFilterEnabled: true
    virtualNetworkRules: [{ id: appSubnetId }]
    ipRules: empty(readerIpAddress) ? [] : [{ ipAddressOrRange: readerIpAddress }]
    networkAclBypass: 'None'
    // Point-in-time restore, in case contacts are deleted or overwritten by mistake.
    backupPolicy: {
      type: 'Continuous'
      continuousModeProperties: { tier: 'Continuous7Days' }
    }
  }
}

resource database 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-05-15' = {
  parent: account
  name: 'contacts'
  properties: { resource: { id: 'contacts' } }
}

// One record for each user, naming the containers that belong to them. The app creates those, for their
// people, access tokens (only hashes are stored), and categories and folders.
resource users 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: database
  name: 'users'
  properties: {
    resource: {
      id: 'users'
      partitionKey: { paths: ['/partition'], kind: 'Hash', version: 2 }
      uniqueKeyPolicy: { uniqueKeys: [{ paths: ['/code'] }] }
    }
  }
}

// Creating a container is a management operation, which the Cosmos DB data roles do not cover.
var containerCreatorName = guid(resourceGroup().id, 'container-creator')
var containerCreatorId = resourceId('Microsoft.Authorization/roleDefinitions', containerCreatorName)

resource containerCreator 'Microsoft.Authorization/roleDefinitions@2022-04-01' = if (createRoles) {
  name: containerCreatorName
  properties: {
    roleName: 'my-contact container creator (${projectAbbr})'
    description: 'Creates Cosmos DB containers, without access to the account, its keys or its network rules.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: [
          'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/read'
          'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers/write'
        ]
      }
    ]
  }
}

resource appContainers 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: database
  name: guid(database.id, appPrincipalId, containerCreatorId)
  properties: {
    principalId: appPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: containerCreatorId
  }
  dependsOn: [containerCreator]
}

resource appData 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = {
  parent: account
  name: guid(account.id, appPrincipalId, 'data-contributor')
  properties: {
    principalId: appPrincipalId
    roleDefinitionId: '${account.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002'
    scope: account.id
  }
}

resource readerData 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-05-15' = if (!empty(readerPrincipalId)) {
  parent: account
  name: guid(account.id, readerPrincipalId, 'data-reader')
  properties: {
    principalId: readerPrincipalId
    roleDefinitionId: '${account.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000001'
    scope: account.id
  }
}

output endpoint string = account.properties.documentEndpoint
output databaseName string = database.name
output databaseId string = database.id
