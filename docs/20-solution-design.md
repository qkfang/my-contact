# Solution design

## Overview

- One Node.js web app on Azure App Service that serves the page, the API and the MCP endpoint.

## Diagram

```mermaid
flowchart LR
  user["User"] -->|Entra sign-in| app["web-mct"]
  agent["AI agent"] -->|access token, /mcp| app
  app -->|managed identity| db[("Cosmos DB")]
  app -->|managed identity| blob[("Blob Storage")]
```

## Components

| Component | Path | Tech | Does | IDs |
| --- | --- | --- | --- | --- |
| Web page | `src/web/public` | HTML, CSS, JavaScript | User interface | R1-R9 |
| API | `src/web/lib` | Node.js 24, Express 5 | Rules, import, export, sign-in | R1-R8, N1, N2 |
| MCP endpoint | `src/web/lib/mcp` | MCP SDK | Tools for AI agents | R10, N7 |
| Face recognition | `src/web/lib/faces` | ONNX (YuNet, SFace) | Finds and matches faces in the app | R9, N6 |
| Data stores | `src/web/lib/stores` | Azure SDK or local files | Azure data, or `.data` for local runs | N2 |
| Infrastructure | `infra` | Bicep | Azure resources and roles | N3-N5 |
| Delivery | `deploy`, `.github/workflows` | PowerShell 7, GitHub Actions | Test and deploy | - |

## Azure resources

| Resource | Purpose | Defined in |
| --- | --- | --- |
| `plan-mct` (B1), `web-mct` | Hosting and sign-in | `infra/modules/web.bicep` |
| `cosmos-mct` (serverless) | Records, with containers for each user | `infra/modules/cosmos.bicep` |
| `stgmct` (ZRS) | Photos and files | `infra/modules/storage.bicep` |
| `id-mct`, `vnet-mct`, `log-mct` | App identity, network, logs | `infra/main.bicep` |
| `web-mct` app registration | Entra sign-in | `deploy/entra-app.ps1` |

## Data and interfaces

- JSON API under `/api`; health check at `/healthz`.
- MCP over HTTP at `/mcp`; tools are listed in the [README](../README.md#connect-an-ai-agent).
- Data layout is in the [README](../README.md#where-data-is-kept).

## Security

- App Service signs users in with Entra ID; only assigned users get in.
- `/mcp` skips that sign-in and checks a token; only its hash is stored.
- Changing API requests need an app header, which other sites cannot send.
- Stores accept the web app and the last person to run `deploy.ps1`, who can read all data.
- No client secret for sign-in: the app uses its managed identity.

## Decisions

| Decision | Why |
| --- | --- |
| Face models run inside the app | Pictures stay in the app; Azure face identification is restricted |
| Separate containers for each user | Keeps users' data apart |
| No tool for agents to delete people | Limits the harm an agent can do (TBC) |
| Changes are logged where people are stored (`lib/audit.js`) | Page, API and MCP changes cannot miss the log |
| The log has its own container | Long histories do not grow or slow person records |
| Same app runs locally on files | Development needs no Azure |
