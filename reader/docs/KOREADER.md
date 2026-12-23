# KOReader plugin

The Kindle's own browser works without this. The plugin adds the same features inside KOReader. If the dashboard is installed, the plugin uses its connection and needs no pairing: see [the AI reader guide](../../docs/5-ai-reader.md). To use the plugin on its own, follow the steps below. It then stores only the server address and a device token.

## Install

1. Copy `koreader/aviato.koplugin/` to `koreader/plugins/` on the Kindle (USB, or `scp -r koreader/aviato.koplugin kindle:/mnt/us/koreader/plugins/`).
2. Restart KOReader.
3. Menu → Tools → Aviato Reader → Server address: `http://<server-ip>:8080`.
4. Create a PIN in Aviato admin → Devices, then Aviato Reader → Pair with PIN.
5. Test connection.

Remove the folder to uninstall.

## Use

- Tools → Aviato Reader → **Ask AI about this page**. To open it by holding a corner, choose the action "Aviato: Ask AI about this page" under gear → Taps and gestures → Gestures in reader → Long-press on corner.
- Hold a word → **Explain here** in the dictionary popup. Sends the word's sentence and up to 60 words before it, never text from the next page.
- Select text → **Ask Aviato** → pick an action. Only the selection and up to 60 words before it are sent (never the text after it). Slow answers are retried every 10 s, six times.
- Answer screen: Simpler, Go deeper, up to three suggested questions, Ask…, Save… (flashcard or note), Back to book.
- Tools → Aviato Reader → The Aviato Daily (opens the 15-minute edition as a book; the dashboard also offers 5 minutes and Deep), Daily revision, Ask about this book (spoiler-free, needs the same book in the Aviato library).

The Daily is kept in KOReader's own `aviato-daily` folder, newest date only. It is left out of the reading history and copies the font size and margins of the previous paper.

## API used

`POST /api/pair`, `GET /api/me`, `POST /api/ask`, `POST /api/cards`, `POST /api/notes`, `GET /api/daily/book`, `GET /api/revision/due`, `POST /api/revision/:id/review`, `POST /api/book-question`. All except `/api/pair` and `/api/health` need `Authorization: Bearer <token>`.

## Status

Used in KOReader v2026.07.2 on a Kindle 8th gen since December 2026. Ask AI, Book memory, the Daily and the corner hold have been used on the device. **Explain here** and the follow-up buttons are tested in code only. KOReader APIs used: `ReaderDictionary:addToDictButtons`, `Dispatcher:registerAction`, `ReaderHighlight:addToHighlightDialog`, `getSelectedWordContext`, `NetworkMgr:runWhenOnline`, `TextViewer`, `ButtonDialog`, `InputDialog`, `socketutil` timeouts, `json`.
