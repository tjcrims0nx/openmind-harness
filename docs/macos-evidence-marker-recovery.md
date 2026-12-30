# Old macOS evidence-service PID records

The app checks old PID records only in the private profile directory. It accepts a
decimal PID, optionally followed by the 32-character lowercase profile identifier.
A valid record for a dead or positively unrelated process is moved intact into a
private sibling directory ending in `.legacy-archive-<UUID>/original`. This
one-time migration does not signal a process. Current managed leases do not
generate these archives during normal starts and stops.

Unexpected bytes, a live matching or unidentified server, a changed record, or
an unfinished `.legacy-recovery` directory blocks a new service. Nothing is
silently deleted. Quit competing app instances. Back up the profile and inspect
the existing record and, if present, `.legacy-recovery/original`. Do not
remove an active service's lease or send a signal based solely on a PID
file. Leave disputed files in place until you have established their origin.

## Shutdown during a start or retry

A stop joins pending startup, retry and child cleanup before it sends a shutdown
receipt or permits an explicit restart. An unresolved PID record or ownership
reservation prevents a success receipt on macOS, including when startup
was canceled before reading its registration.

## Native installed UI acceptance still pending

The existing macOS attachment test exercises the real mounted app's attachment
input, exact file bytes, draft preservation and absence of a chat request.
Playwright's file-input assignment does **not** exercise the Cocoa file chooser.
The existing native chooser and personal-provider consent drivers cover Linux
and Windows, not macOS. This revision does not claim or simulate that coverage.

For complete macOS UI acceptance use an isolated Mac test session and the
exact mounted build. Exercise the actual OS dialog by canceling, then selecting
a known fixture file; assert the original draft remains, exact fixture bytes
arrive, removing the file works, and no chat request was made. Exercise the
actual native personal-provider consent on an isolated local HTTPS fixture:
Cancel must cause no requests; approval must fetch the authorized account's
catalog, model selection must preserve the draft and not send, and a single
explicit send must use the selected account/model. Replace the fixture
account, verify a distinct catalog and recipient review, and verify no key
reuse on restart. Do not substitute mocked dialogs, disable native consent,
or bypass OS interaction permissions.
