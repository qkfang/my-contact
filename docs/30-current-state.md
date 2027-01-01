# Current state

As of: 2027-01-01, commit 7e3de02

## Summary

- Deployed and working; 45 of 45 tests pass locally.
- Email and chat import in the page is not built.

## Requirement status

| ID | Status | Notes |
| --- | --- | --- |
| R1 | Done | Web page and API |
| R2 | Done | Tested: categories, folders, bulk actions |
| R3 | Done | Tested: common export formats and round trip |
| R4 | Done | Tested: registration and retry |
| R5 | Done | Today view; no browser test |
| R6 | Done | Tested: backup reading, message linking |
| R7 | Done | Tested: both directions and suggestions |
| R8 | Done | Tested: matching and merge |
| R9 | Done | Tested: face learning and naming |
| R10 | Done | Tested: token limits and tools |
| R11 | Not started | Only AI agents can add email and chat |
| N1 | Done | Assignment required on the app registration |
| N2 | Done | Containers for each user |
| N3 | Done | `infra/modules` |
| N4 | Done | Files 30 days, database 7 days |
| N5 | Done | B1 plan, serverless database; cost not measured |
| N6 | Done | Models run in the app |
| N7 | Partial | Tokens outlive a user's removal from Entra |

## Deployments

| Environment | Status | Evidence |
| --- | --- | --- |
| dev | Deployed | `20-web` succeeded at 7e3de02; `10-infra` at 80e2273 |

## Recent changes

Newest first.

- 2027-01-01: Interactions by person, with timeline and channel tabs
- 2027-01-01: Text and call import, owner profile, MCP conversation tools
- 2027-01-01: Phone numbers shown as text until edited
- 2027-01-01: Add and move folders
- 2027-01-01: Duplicates tab with merge
- 2026-12-31: Review flag on people
- 2026-12-31: Address and name handling
- 2026-12-29: Compare two people
- 2026-12-29: Azure deployment from GitHub Actions
- 2026-12-29: A data space for each user

## Gaps

- No browser tests of the web page.
- No tests of the Azure data stores (`lib/stores/azure.js`).
- No error alerts in `infra/`.
- Agent tokens must be revoked by hand when a user is removed.
- Uncommitted `.mcp.json` lacks `my-contact-local`, which the [README](../README.md#connect-an-ai-agent) describes.
