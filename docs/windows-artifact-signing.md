# Stage a signed Windows desktop candidate

This manual workflow signs on the protected default branch. It never creates a
release or changes download links. Treat unsigned PR builds as test builds only.

1. In [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
   complete publisher identity validation in the portal. Create a **Public Trust**
   certificate profile. Do not put a legal name, identity documents, or credentials
   in the repository. The approved name will appear in public Windows signatures.
2. Configure a protected GitHub environment named `windows-release-signing`.
   Restrict it to the default branch, require a designated reviewer, and prevent
   self-approval where available. Configure an Azure federated identity restricted
   to the exact GitHub environment, with the Artifact Signing Certificate Profile
   Signer role scoped to the intended profile. Don't use an Azure client secret.
3. Set the following as environment variables (not workflow inputs):
   - `OMH_AZURE_SIGNING_CLIENT_ID`, `OMH_AZURE_SIGNING_TENANT_ID`,
     `OMH_AZURE_SIGNING_SUBSCRIPTION_ID`
   - `OMH_AZURE_SIGNING_ENDPOINT`, `OMH_AZURE_SIGNING_ACCOUNT`,
     `OMH_AZURE_SIGNING_PROFILE`
   - `OMH_WINDOWS_PUBLISHER_NAME` (approved publisher common name) and
     `OMH_WINDOWS_PUBLISHER_SUBJECT` (the full Windows-displayed certificate
     subject, checked independently against the issued publisher certificate).
4. Run full **Release candidate verification** on the default branch. Then dispatch
   **Stage signed Windows desktop (no publication)** on that same commit with the
   successful verification run ID. The job verifies the signatures on the NSIS
   installer, portable EXE, packaged app and app as installed; it regenerates
   checksums and attests the signed bytes.
5. Run installed-app and in-place upgrade acceptance against the signed artifact,
   not the earlier unsigned build, before authorizing a release.

References: [Microsoft CI integration](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations)
and [electron-builder v26 Windows signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/).
