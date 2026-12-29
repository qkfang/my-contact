using './main.bicep'

param projectAbbr = 'mct'

// The web-mct app registration. deploy.ps1 sets this, because client IDs are not kept in tracked files.
param entraClientId = readEnvironmentVariable('ENTRA_CLIENT_ID', '')

// Set by deploy.ps1 to the person who runs it.
param readerPrincipalId = readEnvironmentVariable('READER_PRINCIPAL_ID', '')
param readerIpAddress = readEnvironmentVariable('READER_IP_ADDRESS', '')

// Set by deploy.ps1 when a person runs it.
param createRoles = bool(readEnvironmentVariable('CREATE_ROLES', 'false'))

