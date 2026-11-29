# Folders are shared as Folder Files, not Convex share links

Users share folders (or a selection of videos) by **Export**ing a `.vfolder` file and sending it through the system share sheet (AirDrop, Messages, Mail) or saving it. The recipient **Import**s it in the iOS or Mac app. There's no share link backed by Convex.

A share link would be the first thing in the app that lets someone read part of another user's library. That brings public or cross-user read access, link expiry and revocation, guessable-ID and scraping concerns, and a question of what happens to a link after the sender edits or deletes the folder. The app is a personal library shared with family, and the recipient needs the app and an account to import either way, so a link adds that new attack surface for little gain. A file is a snapshot: the sender's later changes don't reach it, and the backend never learns who received it.

The file carries its own format version, separate from the app version. App releases that don't change the file's shape keep reading and writing the same version, so files from older apps keep importing. An app refuses only files whose format version is newer than any it knows, and asks the user to update.

## Considered Options

- **Convex share link** (a token row giving read access to a folder snapshot or live folder). Rejected for the reasons above. Revisit it under Extras if family use shows the file round trip is a real obstacle. Treat it as a security design, not a convenience feature.
- **Both from the start.** Rejected: twice the surface for the same outcome.

## Consequences

- No sender identity goes in the file (no name or email), because a file can be forwarded anywhere.
- A file is limited to 1,000 videos. Full library backup is a separate feature (Extras) and doesn't use this format.
