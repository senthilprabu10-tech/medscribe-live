# MedScribe Live

Browser-based medical scribing web app with live voice-to-text, horizontal auto-scrolling transcript bar, independent patient sessions, automatic local saving, long-consultation audio chunking, structured clinical note generation, and offline TXT / DOCX / PDF export.

## Live App Link
Open the published GitHub Pages site in **Google Chrome** or **Microsoft Edge**:
`https://senthilprabu10-tech.github.io/medscribe-live/`

## Key Features
- **Live Voice-to-Text** — Built-in free Chrome/Edge Speech Recognition for microphone dictation out of the box, plus optional **Deepgram Live (`nova-3-medical · en-IN`)** support for **simultaneous Microphone + Windows System Audio** transcription.
- **Horizontal Auto-Scrolling Transcript Bar** — Always-visible `LIVE` strip plus `Paragraph`, `Horizontal`, and `Timeline` views; scrolls strictly inside the transcript panel without moving the whole page.
- **Read-Only Transcript & Source Labels** — Separate color-coded labels and live audio level meters for **Microphone** and **System Audio**, auto-punctuation, medical vocabulary boosting (`Vocabulary`), and format cleanup.
- **Patient Separation & Autosave** — **`+ New Patient`**, **`Start` / `Pause` / `End`** (`F9` shortcut), independent session dates/notes/transcripts, **autosave every 2 seconds**, and rolling **audio chunk backup** (`15s`/`30s`/`60s`) saved locally in browser storage (`IndexedDB` with `localStorage` fallback).
- **Saved Sessions Drawer** — Search patients, open past sessions, delete sessions, export/restore `.json` backups.
- **Structured Clinical Notes** — SOAP, H&P, Follow-Up / Progress, Discharge Summary, and Referral Letter templates with quick macros and a built-in offline clinical summarizer (optional Gemini / OpenAI API upgrade in Settings).
- **Offline Local Exports** — Download as **TXT**, **DOCX** (Word), or **PDF** (with print/Save-as-PDF fallback for non-Latin scripts), zero CDN dependencies.

## Windows Desktop Offline Launch (Optional)
Download this folder and double-click **`Start-MedScribe.bat`** to run locally via built-in Windows PowerShell (`http://127.0.0.1:8765/`) — no Node or Python installation needed. See **`HOW-TO-USE.txt`** for simple step-by-step instructions.

## Privacy Note
All patient sessions, transcripts, notes, and audio chunks are stored **locally in your own browser**. There is no central MedScribe backend database. If you connect a personal Deepgram, Gemini, or OpenAI API key in Settings, it is stored only in your browser for personal use on your trusted PC.
