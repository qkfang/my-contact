# My Contact

A personal relationship manager for the people around you, written in Node.js. It keeps who they are, how they are connected, what you talked about and their files. It can say who is in a photo, and AI agents can use it over MCP. Azure resource names use the short code `mct`.

## What it does

- **Today:** birthdays coming up, people you meant to get in touch with, and recent activity.
- **People:** names, contact details, who they are, how you met, groups, notes and reminders. Contact details are phones, emails, postal addresses with their parts (street, city, postal code and so on), instant messaging accounts and websites, each with a label and an optional preferred one, listed first. A phone number with a `+` from Australia, China, Hong Kong, Macau, Singapore or North America is split into country code, area code and number, such as `+86 21 62593458`. Names can have a prefix and suffix. Type a full name and the first, middle and last names are filled in; correct a part and the full name follows. This also happens to names from imports, AI agents and people saved earlier. Email addresses, phone numbers and company names are left unsplit. The full name box is only there for a new person; a saved one is renamed through the parts. On a person, a phone number reads as text until you hover over or focus it. Addresses are on a person's **Address** tab, and websites and social links on the **Social** tab. Who they are and how you met are on the **Story** tab, and their company and job title on the **Profession** tab. Their category and folder are on the **Attributes** tab. Show people as a list, or as a grid that saves as you type. Tick **Review** on a person to mark them for checking; their picture then has a small red flag. Search and sort. The grid has no columns for full name, middle name, who they are, company or birthday; edit those on the person. In the grid, a **!** on a person's picture means only their name is recorded. The grid of one folder has no Folder column, and the grid of one category has no Category column. A save is refused, and the row turns red, when the person was changed somewhere else in the meantime.
- **Several at once:** tick people, or Shift-click and Ctrl-click rows, then move them to a folder or category, add or remove groups, duplicate, merge or delete. People are unticked once changed or dropped, so the next change takes only those you tick for it. To add or remove **Favorite** or **Review**, point at the star or the flag icon and choose. **Compare** shows two people side by side.
- **Duplicates:** this tab groups people who share a name, email address or phone number. A number or address used by more than three names is taken as shared, and does not group them. The merge button shows every record of a group side by side with the result. The result starts as a suggested merge: the record with the most recorded is kept and gains what the others have. Edit it, or take a value from any record, then merge. Records can be left out, or another one kept.
- **Trash:** deleting or merging moves people to Trash. Restore them there, or delete them permanently. Until then they are left out of search, reminders, exports, face matching and AI agents.
- **Categories and folders:** set up your own in **Settings**, then move people between them by dragging, in the grid or several at once. Exports do not include them.
- **Relationships:** link people as spouse, parent, friend, colleague and more. Each link reads correctly from both sides. A map shows the people around someone, lists connections through others ("their spouse → sibling"), and suggests links for people with the same address, family name or company.
- **Photos:** a person's photo teaches their face. Choose **Who's in a photo?** to name everyone in another picture, correct mistakes, and log that you met, keeping the photo with each person.
- **Files:** attach documents to a person (25 MB each).
- **Activity:** log calls, messages, visits, gifts and notes.
- **Log:** a person's **Log** tab lists every change to them, the latest first: when, who (the signed-in user, or the name of an AI agent's token), and each changed field with its old and new value. Changes made in the page and by AI agents are both logged, including bulk changes, merges, imports and relationship links. A save that changes nothing is not logged. Changes made before the log existed are not in it. Deleting a person permanently deletes their log.
- **Interaction:** everyone you have texted, called, emailed or chatted with, the latest first. Choose a person to see it all on one timeline, including groups they are in, with a tab for each channel. Your messages are on the right, and everyone else's on the left. People are linked by phone number or email address, and an unknown number can be linked by hand. Choose which contact is you under **Settings > Profile**. **Import texts & calls** reads XML backups from the Android app SMS Backup & Restore; what is already saved is skipped, and attachments are not kept. Email and chat have no import in the page yet; AI agents can add them. A person's **Interaction** tab lists the same for that one person, and **Open in Interaction** shows their timeline. In People, a small **2w**, **1m**, **6m** or **1y** on someone's picture means you were in touch within the last 2 weeks, month, 6 months or year, by a message, a call or an entry on their Activity tab; hover over it for the date.
- **Import and export:** CSV, Excel (`.xlsx`) and vCard, including Google Contacts, Outlook, LinkedIn, iPhone, Android and Samsung exports, and their relationships. Related people who are not in your contacts are kept by name on the **Relationships** tab. Photos inside a vCard file are imported, and others can be added in bulk. To keep everything from a file that repeats people, choose **Add new details to them**. Export to CSV or vCard; photos and files are not exported.
- **Admin:** **Back up now** saves your people, including those in Trash, with their relationships, activity, change logs, photos and files, and your categories, folders, profile and conversations, as one ZIP file in the app's storage. Download a backup to keep a copy elsewhere, or delete it. Up to 10 are kept. Face descriptions and AI agent tokens are left out, and there is no restore in the page yet.
- **AI agents:** an MCP endpoint at `/mcp`.

## Where data is kept

| What | Where |
| --- | --- |
| One record for each user, with their 6-character code | Cosmos DB (`cosmos-mct`, database `contacts`, container `users`) |
| People, relationships, activity, file lists and face descriptions | Cosmos DB, container `{code}-people` |
| AI access token hashes | Cosmos DB, container `{code}-tokens` |
| Categories, folders and your profile | Cosmos DB, container `{code}-setup` |
| Conversations and their messages | Cosmos DB, container `{code}-messages` |
| Change logs of people | Cosmos DB, container `{code}-audit` |
| Photos and files | Blob Storage (`stgmct`, container `{code}-files`) |
| Backups, as ZIP files | Blob Storage, container `{code}-files`, beside the photos and files |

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

In this repository, [.mcp.json](.mcp.json) already has two servers:

| Server | App | Token |
| --- | --- | --- |
| `my-contact` | Deployed | Set `MYCT_MCP_TOKEN` to a token made in that app |
| `my-contact-local` | `http://localhost:3000/mcp` | `./script/set-mcp-token.ps1` |

`set-mcp-token.ps1` keeps one token in `.env` and sets `MYCT_LOCAL_MCP_TOKEN` from it, so there is nothing to create in the app. It can read and change, and the deployed app never accepts it. `script/run.ps1` runs it for you; `-New` replaces the token.

| Tools | Token needed |
| --- | --- |
| `search_people`, `get_person`, `find_related`, `how_connected`, `list_reminders`, `list_folders`, `identify_people_in_photo`, `get_my_profile`, `list_conversations`, `get_conversation`, `get_timeline`, `get_change_log` | Read only |
| `add_person`, `update_person`, `log_interaction`, `set_relationship`, `remove_relationship`, `add_folder`, `move_to_folder`, `import_contacts`, `set_photo`, `set_my_profile`, `import_messages`, `link_conversation_party` | Read and change |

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

`npm start` needs no Azure. It keeps data in `src/web/.data` and only accepts connections from this computer. To run the app against the data in Azure instead, so that changes are saved in Cosmos DB and Blob Storage:

```powershell
./script/run.ps1                  # Opens access if needed, then keeps the app running until Ctrl+C
./script/dev-access.ps1 -Disable  # When you are done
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
