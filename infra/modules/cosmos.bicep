param projectAbbr string
param location string
param appPrincipalId string
param appSubnetId string
param readerPrincipalId string
param readerIpAddress string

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

// One record for each person, with their relationships, activity and file list, partitioned by the signed-in user.
resource people 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: database
  name: 'people'
  properties: {
    resource: {
      id: 'people'
      partitionKey: { paths: ['/ownerId'], kind: 'Hash', version: 2 }
    }
  }
}

// Access tokens for AI agents. Only their hashes are stored.
resource tokens 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: database
  name: 'tokens'
  properties: {
    resource: {
      id: 'tokens'
      partitionKey: { paths: ['/ownerId'], kind: 'Hash', version: 2 }
    }
  }
}

// One record for each user, with their categories and folders.
resource setup 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-05-15' = {
  parent: database
  name: 'setup'
  properties: {
    resource: {
      id: 'setup'
      partitionKey: { paths: ['/ownerId'], kind: 'Hash', version: 2 }
    }
  }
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
