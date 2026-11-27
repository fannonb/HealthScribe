# Health Scribe

Health Scribe is a single-user local app for turning a microphone session, audio recording, or YouTube video into a clinician-reviewed DSHS Psychiatric Evaluation. It uses [the supplied template](<DSHS Psychiatric Evaluation Template.md>) for section order and documentation style.

## Run locally

1. Install Node.js 22 or later. Audio uploads also require `ffmpeg` and `ffprobe` on your PATH. YouTube imports additionally require an up-to-date `yt-dlp`. The app has no npm dependencies.
2. In this project folder, run `npm start` and open [http://localhost:4317](http://localhost:4317) in Edge or Chrome.
3. Use **Open a sample session** to review and export a fictional example without API calls. For your own test, open **Settings** and enter your OpenAI API key. The settings dialog holds the key on the local server until it stops. For reuse across restarts, copy `.env.example` to `.env` and set `OPENAI_API_KEY` there.

Set `PORT` in `.env` if the default is in use. Optional `FFMPEG_PATH`, `FFPROBE_PATH`, and `YTDLP_PATH` settings accept full paths to those executables.

## Deploy on Vercel

The repository deploys to Vercel as is. Vercel serves the pages in `public/` and runs every `/api/*` request through one serverless function (`api/[...path].js`), which reuses the local server's code. Settings are in `vercel.json`. There is no build step and there are no dependencies.

1. In Vercel, select **Add New › Project**, import this GitHub repository, and leave the framework preset as **Other**.
2. Before deploying, open **Environment Variables** and add `OPENAI_API_KEY` with your key. Optionally add `OPENAI_NOTE_MODEL` (default `gpt-6-luna`) and `SPEAKER_LIMIT_MINUTES` (default 12). Then select **Deploy**. If you add or change a variable later, redeploy for it to take effect.
3. Open the deployment URL in Edge or Chrome.

Differences from running locally:

| Feature | On Vercel |
|---|---|
| Live recording, drafting, Word export | Same as local. |
| Uploads | The browser decodes the file and sends it in one-minute pieces, because Vercel limits requests to 4.5 MB and has no FFmpeg. Very long files need a computer with plenty of memory. |
| Speaker labeling from audio | Live recordings only, stopped automatically at 12 minutes. A function may run for at most 300 seconds on the Hobby plan, and labeling takes about a third of the recording's length. On a Pro plan, raise `maxDuration` in `vercel.json` to 800 and `SPEAKER_LIMIT_MINUTES` to 25. For uploads, use **Suggest roles from text**. |
| YouTube import | Not available, because Vercel has no `yt-dlp`. |
| API key | Read from the `OPENAI_API_KEY` environment variable; the Settings dialog can't change it. |

The deployment has no sign-in. Anyone who has the URL can use it and spend your OpenAI credit, so set a monthly budget on the OpenAI project that owns the key.

## Session workflow

1. Choose **Live**, **Upload**, or **YouTube** and confirm permission to process the source. Standard live capture sends roughly 12-second audio segments and displays text as it arrives. Select **Label speakers from audio** for voice-based speaker groups. This option sends one recording so the speaker identifiers are consistent. For a live microphone session in this mode, the transcript and labels appear after you stop. Uploads support MP3, WAV, M4A, FLAC, WebM, and other common formats, up to 250 MB and two hours. Use a completed YouTube video you have permission to download. Upload its audio if YouTube blocks import.
2. In **1. Transcript**, open **Speaker labels** to assign roles such as **Clinician**, **Patient**, or **Interpreter** to detected voices. You can correct any individual turn in the editable transcript. For a standard or pasted transcript, **Suggest roles from text** can propose roles using the wording. Unclear turns stay unassigned. Review suggestions against the recording. The transcript Word export includes the labels.
3. Under **Patient details**, enter the name, date of birth, evaluation date, and gender. The date of birth and gender supply the age and gender in the Chief Complaint. Add any clinician observations, such as appearance for an in-person visit, under **Clinician observations and plan**. Then select **Draft evaluation**. The draft follows the template. It refers to the client by first name in capitals and quotes the client's words throughout. It assigns severity levels, writes a full mental status examination from the interview, and lists compatible diagnoses with ICD-10-CM codes and a bracketed rationale. It also writes recommendations and estimates Beck Depression Inventory and Beck Anxiety Inventory totals, which fill the Beck score fields. Replace the estimates with administered scores when available. You can draft during a live recording once text arrives and redraft after it ends.
   - Every quotation is checked against the client's turns in the transcript. Words from another speaker lose their quotation marks. A quotation that matches no one is replaced with **[Quotation to verify]**.
   - After drafting, the status line reports any unmatched quotations and any style problems, such as abbreviations, "having been", "being", or "the patient" in place of the name.
4. In **2. DSHS evaluation**, check the findings and quotations, confirm review, and select **Download evaluation (.docx)**. The Word file follows the Markdown template's DSHS section order and uses the sample's compact header, bold headings, narrative paragraphs, and lists. Headings stay with the content that follows. Markdown is also available.

## Costs and data handling

- `gpt-transcribe` costs **$0.0045 per audio minute**, or about **$0.27 for 60 minutes**. Audio-based speaker labeling uses `gpt-4o-transcribe-diarize` at its separate audio-token rate. OpenAI schedules that model to shut down on **February 26, 2027**. Manual labels and text-based suggestions remain available. Suggestions and drafting use the token-billed `OPENAI_NOTE_MODEL`, which defaults to `gpt-6-luna`. In a comparison on two test sessions, run twice, `gpt-6-luna` gave the most complete and consistent diagnoses, wrote at the same specialist level, and cost under $0.01 per draft in about 30 seconds. `gpt-5.5` cost about $0.16 per draft and took about 70 seconds. `gpt-6.1-sol` and `gpt-5.6-terra` cost about $0.05 per draft; `gpt-6.1-sol` writes the most formal prose but under-coded substance use disorders. `gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-5.4-mini`, and `gpt-5.5` with low reasoning effort missed or added diagnoses and are not recommended. `OPENAI_REASONING_EFFORT` can raise or lower the model's reasoning effort, and each draft's token use is printed in the server log. [OpenAI API pricing](https://developers.openai.com/api/docs/pricing) · [Transcribe Diarize pricing](https://developers.openai.com/api/docs/models/gpt-4o-transcribe-diarize) · [Model deprecations](https://developers.openai.com/api/docs/deprecations)
- Run locally, the server binds to loopback. The page keeps the transcript, draft, and form fields in memory. Uploads and YouTube audio use temporary files during processing, which the server removes on normal completion, failure, or cancellation. Downloaded Word and Markdown files remain wherever you save them.
- Audio and draft evidence go to OpenAI. Date of birth and patient ID fields are used locally for exports. Any identifiers spoken in the recording or included in the transcript are part of the submitted evidence. Use synthetic or de-identified sessions until your organization has approved the data flow, including API project settings, retention, and any applicable agreements. [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)
