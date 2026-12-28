# Project rules

These rules apply to every change in this repository.

- Never overwrite an existing file. Add what is missing, and report what was skipped.
- Every folder must contain at least one file, because Git does not track empty folders.
- Never write secrets, subscription IDs, tenant IDs or client IDs into tracked files. Use GitHub secrets, Key Vault, or an untracked `.env` file.
- Workflows only run tests and call `deploy/*.ps1`. Deployment logic lives in the scripts.
- Resource names use `<type>-mct`, for example `func-mct`, `web-mct`. Storage accounts take no hyphens. The resource group is `rg-my-contact` and the storage account is `stgmct`.
- PowerShell scripts use PowerShell 7, set `$ErrorActionPreference = 'Stop'`, build paths from `$PSScriptRoot`, and check `$LASTEXITCODE` after each native command.
- Comment only where the code needs clarification.
