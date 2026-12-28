param projectAbbr string
param location string
param identityId string
param identityClientId string
param entraClientId string
param subnetId string
param logsId string
param appSettings object

var allSettings = union(appSettings, {
  // Makes sign-in use the managed identity, so there is no client secret to store or rotate.
  OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID: identityClientId
  // deploy.ps1 reads this back when it cannot manage the app registration.
  ENTRA_CLIENT_ID: entraClientId
  // Unpacking the packages on a B1 plan can take longer than the default 230 seconds.
  WEBSITES_CONTAINER_START_TIME_LIMIT: '600'
})

resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: 'plan-${projectAbbr}'
  location: location
  kind: 'linux'
  sku: { name: 'B1', tier: 'Basic' }
  properties: { reserved: true }
}

resource site 'Microsoft.Web/sites@2023-12-01' = {
  name: 'web-${projectAbbr}'
  location: location
  kind: 'app,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identityId}': {} }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    clientAffinityEnabled: false
    virtualNetworkSubnetId: subnetId
    vnetRouteAllEnabled: true
    siteConfig: {
      linuxFxVersion: 'NODE|24-lts'
      appCommandLine: 'node server.js'
      alwaysOn: true
      http20Enabled: true
      minTlsVersion: '1.3'
      scmMinTlsVersion: '1.2'
      ftpsState: 'Disabled'
      healthCheckPath: '/healthz'
      appSettings: [for setting in items(allSettings): { name: setting.key, value: setting.value }]
    }
  }

  resource ftp 'basicPublishingCredentialsPolicies' = {
    name: 'ftp'
    properties: { allow: false }
  }

  resource scm 'basicPublishingCredentialsPolicies' = {
    name: 'scm'
    properties: { allow: false }
  }
}

resource signIn 'Microsoft.Web/sites/config@2023-12-01' = {
  parent: site
  name: 'authsettingsV2'
  properties: {
    platform: { enabled: true }
    globalValidation: {
      requireAuthentication: true
      unauthenticatedClientAction: 'RedirectToLoginPage'
      redirectToProvider: 'azureactivedirectory'
      // AI agents call /mcp with an access token, which the app checks itself.
      excludedPaths: ['/healthz', '/mcp']
    }
    identityProviders: {
      azureActiveDirectory: {
        enabled: true
        registration: {
          clientId: entraClientId
          clientSecretSettingName: 'OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID'
          openIdIssuer: '${environment().authentication.loginEndpoint}${tenant().tenantId}/v2.0'
        }
      }
    }
    login: {
      tokenStore: { enabled: false }
      // Without the app's own address here, App Service can reject the app's POST requests.
      allowedExternalRedirectUrls: ['https://${site.properties.defaultHostName}']
    }
    httpSettings: { requireHttps: true }
  }
}

resource diagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  scope: site
  name: 'logs'
  properties: {
    workspaceId: logsId
    logs: [
      { category: 'AppServiceConsoleLogs', enabled: true }
      { category: 'AppServiceHTTPLogs', enabled: true }
      { category: 'AppServicePlatformLogs', enabled: true }
    ]
  }
}

output name string = site.name
output hostName string = site.properties.defaultHostName
