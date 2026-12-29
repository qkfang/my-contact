# My Contact

A personal relationship manager for the people around you, written in Node.js. It keeps who they are, how they are connected, what you talked about and their files. It can say who is in a photo, and AI agents can use it over MCP. Azure resource names use the short code `mct`.

## What it does

- **Today:** birthdays coming up, people you meant to get in touch with, and recent activity.
- **People:** contact details, who they are, how you met, groups, notes and reminders. Show them as a list, or as a grid that saves as you type. Search and sort. The grid of one folder has no Folder column, and the grid of one category has no Category column. A save is refused, and the row turns red, when the person was changed somewhere else in the meantime.
- **Several at once:** tick people, or Shift-click and Ctrl-click rows, then move them to a folder or category, add or remove groups, favorite, duplicate, merge or delete. **Compare** shows two people side by side.
- **Trash:** deleting or merging moves people to Trash. Restore them there, or delete them permanently. Until then they are left out of search, reminders, exports, face matching and AI agents.
- **Categories and folders:** set up your own in **Settings**, then move people between them by dragging, in the grid or several at once. Exports do not include them.
- **Relationships:** link people as spouse, parent, friend, colleague and more. Each link reads correctly from both sides. A map shows the people around someone, lists connections through others ("their spouse → sibling"), and suggests links for people with the same address, family name or company.
- **Photos:** a person's photo teaches their face. Choose **Who's in a photo?** to name everyone in another picture, correct mistakes, and log that you met, keeping the photo with each person.
- **Files:** attach documents to a person (25 MB each).
- **Activity:** log calls, messages, visits, gifts and notes.
- **Import and export:** CSV, Excel (`.xlsx`) and vCard, including Google Contacts, Outlook, LinkedIn and iPhone exports, and their relationships. Photos can be added in bulk. Export to CSV or vCard.
- **AI agents:** an MCP endpoint at `/mcp`.

## Where data is kept

| What | Where |
| --- | --- |
| One record for each user, with their 6-character code | Cosmos DB (`cosmos-mct`, database `contacts`, container `users`) |
| People, relationships, activity, file lists and face descriptions | Cosmos DB, container `{code}-people` |
| AI access token hashes | Cosmos DB, container `{code}-tokens` |
| Categories and folders | Cosmos DB, container `{code}-setup` |
| Photos and files | Blob Storage (`stgmct`, container `{code}-files`) |

The app does no encryption of its own; Azure encrypts both stores at rest. Storage and Cosmos DB have account keys switched off, the web app signs in to them with a managed identity, and they accept traffic only from the web app and the person who last ran `deploy.ps1`, who can read everyone's data there. Deleted files can be recovered for 30 days, and Cosmos DB can be restored to any point in the last 7 days.

Everyone signs in with Microsoft Entra ID and sees only their own people. Only assigned users can sign in; to add one, open **Entra ID > Enterprise applications > web-mct > Users and groups**. Their first sign-in registers them and creates their containers, so that page takes longer to load.

Data saved before users had containers of their own, in `people`, `tokens`, `setup` and `files`, is copied across when its owner is registered. The originals stay until you delete those containers. Until you have opened the web page once after upgrading, AI agents' tokens are not accepted.

## Set up your contacts

1. Choose **Import contacts**. Use your phone's or mail's export, or [the template](src/web/public/contacts-template.csv). Its `Relationships` column takes entries such as `spouse: Sam Lee ::: child: Jo Lee`, matched by name.
2. In the same window, add photos named after people (`Grace Ho.jpg`). Each clear single face is learned.
3. Choose **Who's in a photo?** with group pictures. Naming a face that was not recognised teaches the app that person.

Importing again skips people already there, or adds their new details.

## Face recognition

Faces are found with [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT) and compared with [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) (Apache 2.0). Both run inside the web app, so pictures are not sent to another service. Azure AI Face is not used, because Microsoft only offers face identification to approved enterprise customers.

- A match is shown as **likely** or **possible**. It can be wrong, especially for relatives, children, old photos and small or side-on faces.
- A face description is 128 numbers kept with the person. It is never sent to the browser or included in exports, but it is biometric data about someone else. **Forget face** removes it, and so does deleting the person permanently.

## Connect an AI agent

Open **AI agent access**, create a token and copy the configuration it shows for VS Code, GitHub Copilot CLI or Claude Code. Agents can then ask things like "who is Sam's partner?", "whose birthday is coming up?" or "who is in this photo?".

| Tools | Token needed |
| --- | --- |
| `search_people`, `get_person`, `find_related`, `how_connected`, `list_reminders`, `identify_people_in_photo` | Read only |
| `add_person`, `update_person`, `log_interaction`, `set_relationship`, `remove_relationship`, `import_contacts`, `set_photo` | Read and change |

- There is no tool to delete people.
- `/mcp` skips the Entra sign-in and accepts only tokens. A token works until it expires or is revoked, even if its owner is later removed from Entra, so revoke tokens then too.
- What an agent reads is sent to the AI service behind it. Notes from imported files are other people's text, so be careful letting an agent with write access act on them.

## Structure

| Folder | Contents |
| --- | --- |
| `.github/workflows/` | CI workflows |
| `.sdlc/` | Project settings |
| `deploy/` | Deployment scripts |
| `docs/sdlc/` | Project rules |
| `infra/` | Bicep templates |
| `script/` | Local helper scripts |
| `src/web/` | The app: `lib/` server, `public/` web page, `test/` tests |

## Develop

Needs Node.js 24 or later.

```powershell
cd src/web
npm install
npm run models   # Face models, about 39 MB
npm start        # http://localhost:3000
npm test
```

A local run needs no Azure. It keeps data in `src/web/.data` and only accepts connections from this computer. To work with the data in Azure instead:

```powershell
./script/dev-access.ps1 -Enable   # Writes src/web/.env and opens the firewalls to you
cd src/web; npm start
./script/dev-access.ps1 -Disable
```

## Deploy

Needs PowerShell 7, the Azure CLI and Node.js. Sign in with `az login` first.

```powershell
./deploy/deploy.ps1      # Azure resources and the Entra app registration, in rg-my-contact
./deploy/deploy-web.ps1  # The web app
```

The main cost is the B1 App Service plan. Cosmos DB is serverless and storage is pay-per-use. To remove everything, delete the resource group `rg-my-contact` and the `web-mct` app registration.

The GitHub workflows need the repository secret `AZURE_CREDENTIALS`, and their service principal needs access to the resource group. Run `deploy.ps1` yourself once first, because the workflow does not create the app registration. Then set up both:

```powershell
./script/set-azure-rbac.ps1    # Contributor, and User Access Administrator without privileged roles
./script/set-azure-secret.ps1  # Copies the shared credential from Key Vault to GitHub
```
