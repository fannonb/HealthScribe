# Health Scribe — improving output medical language

Verdict: the pipeline mechanics are fundamentally sound (structured schema, quote verification,
style flags, template order). The prose ceiling is set by three things: a cheap fast draft model used
for everything, one single pass that must juggle facts + diagnoses + scores + style rules at once, and
abstract style instructions ("precise, formal, specialist terminology") with no worked example of the
target voice. Fix those and the language improves without reworking the app.

## What limits the language today (code evidence)

1. **One model does everything.** `OPENAI_NOTE_MODEL` defaults to `gpt-6-luna` (`lib/openai.js`) and is
   used for speaker-role suggestions AND the final evaluation draft (`structuredResponse`). Your own
   README notes `gpt-6.1-sol` "writes the most formal prose" at ~$0.05/draft vs Luna <$0.01. For a DSHS
   evaluation the draft cost is noise next to clinician edit time — the final prose pass is the wrong
   place to save a nickel.
2. **Single-pass generation.** One call turns the whole transcript into all 14 sections (`server.js`
   `draft()`). Facts, chronology, MSE inference, DSM-5-TR diagnosis compatibility, ICD-10 coding, and
   42 Beck items all compete in one generation. Result: safe generic prose, dropped quotes, and
   "Not documented." filler where the schema forces a string per field.
3. **No style exemplar in the prompt.** The server loads only the messy template .md (all-caps meta
   instructions, typos included) into every request. The gold-standard sample note (32 KB .docx in this
   folder) is never shown to the model. Abstract adjectives do not teach voice; an example does.
4. **Thin input context.** Draft input is transcript + free-text clinician notes + age/gender. No med
   list, problem list, or prior-diagnosis context — so drug names/doses are whatever transcription
   heard, and historical vs current distinctions rest on the transcript alone.
5. **Verification stops at quotations.** Quote checking against patient turns is genuinely good.
   Everything else is unchecked: diagnosis codes/compatibility are prompt-only rules, Beck totals are
   returned with no item-level audit trail, word limits are prompt-only (code slices at 12,000 chars),
   and `styleIssues` only regex-flags a handful of patterns without fixing or scoring them.
6. **Transcription arrives unlabelled and uncorrected.** Standard mode sends no medical keyterm prompt;
   live mode transcribes independent 12-second fragments; the diarisation model
   (`gpt-4o-transcribe-diarize`) is scheduled for shutdown 26 Feb 2027 per your README. Garbled drug
   names and lost speaker turns become note errors no draft model can undo.

## The fix, in priority order

### P0 — biggest language jump, small change
1. **Split model roles:** keep Luna for speaker suggestions; use `gpt-6.1-sol` (env already supported)
   for the final draft. Re-run your model comparison on 5–10 de-identified transcript→note pairs
   (the current claim rests on 2 sessions × 2 runs) scoring field completeness, terminology,
   quote fidelity, diagnosis compatibility, and edit minutes.
2. **Add a style exemplar to the prompt:** append a condensed excerpt of the sample .docx labelled
   "STYLE REFERENCE — de-identified example; copy voice and sentence structure, never facts."
   Teach by transformation, e.g.:
   - Lay: "He says he feels down and can't sleep." → Clinical: "Reports persistent low mood with
     fragmented sleep, characterised by difficulty initiating and maintaining sleep."
   - Vague: "He is doing okay." → "Affect is constricted; mood is described as 'flat'."
   - Anchors: Reports… / Denies… / Endorses… / Appears… / Presentation is consistent with…
3. **Three passes instead of one:**
   - Pass 1 — facts ledger (JSON): claims with speaker, timeframe, reported-vs-observed, source quote.
   - Pass 2 — section drafting from the ledger only (your current schema).
   - Pass 3 — language polish with facts/quotes/diagnoses/scores frozen: formalise terminology,
     expand abbreviations, remove filler and duplicated sentences, vary sentence openings.
     Re-run the quote checker afterwards and reject the polish if any number/medication token changed.
4. **Per-section lexicon in the prompt:** MSE descriptor vocabulary per item (speech: rate, rhythm,
   volume, prosody, spontaneity; thought process: linear/logical/goal-directed/tangential/
   circumstantial/loose associations; affect: range, intensity, stability, congruence), plus a
   vague-word ban list outside quotations (good, fine, okay, stuff, things, a lot, really, somewhat).

### P1 — correctness that reads as expertise
5. **Structured diagnoses:** change the diagnosis field from one string to an array
   {code, label, criteriaEvidence[], duration, impairment, exclusionsConsidered, rationale}.
   Add deterministic validators beside `styleIssues`: ICD-10 format/existence, duplicate category
   (specified + unspecified), unipolar + bipolar conflict, substance-induced vs independent overlap,
   remission-code checks. Render to the current one-line format for Word export.
6. **Beck scores with an audit trail:** return 21+21 item integers, sum in code, flag totals that
   disagree with assigned severity. Better: label unadministered scores "estimated from interview"
   — a precise invented integer ("25") undermines credibility with an adjudicator.
7. **Deterministic style layer:** auto-expand the abbreviation dictionary instead of only flagging;
   detect duplicated sentences across sections; enforce the template word limits by sentence;
   warn on "Not documented." density per field. Flag numbers/medication names in the note that
   appear nowhere in transcript/notes (allowlist: diagnoses, recommendations).
8. **Richer context packet + transcription keyterms:** pass the medication/problem list into both the
   transcription prompt (keyword hints) and the draft input as structured context, and separate
   "clinician observations (observed)" from "client report" instead of one free-text notes blob.
9. **Plan the diarisation replacement now:** whole-file diarised transcription for evaluation sessions
   (live fragments lose speaker turns); schedule the successor to `gpt-4o-transcribe-diarize` before
   the Feb 2027 retirement — or evaluate a diarisation API behind the existing speakers module.

### P2 — polish and hygiene
10. **Clean the template file:** extract pure section templates; move style rules into curated
    instructions. The all-caps command block (with typos) currently burns tokens and attention on
    every request.
11. **Reconcile the sample with the rules:** the gold sample uses "The patient…", blank MSE items and
    blank Beck fields — all currently prohibited by the prompt. Decide the house style once
    (including ALL-CAPS first-name-everywhere vs normal case after first mention) and align prompt,
    checker, and sample.
12. **Reasoning effort:** keep draft reasoning at low/medium. Published SOAP-generation research found
    heavy reasoning can *reduce* note fidelity (omissions rise); this is an extraction task, not a
    diagnostic-reasoning task.

## Expected economics

Transcription ~$0.27/hr of audio; three-pass drafting still lands under ~$0.50 per evaluation even on
Sol-class models — against 20–40 minutes of clinician editing and the legal weight of a DSHS
disability evaluation, token cost is irrelevant. Spend the money on the polish pass and the shootout.

## Keep (already strong)
Structured-output schema per template section; verbatim-quote verification with review markers;
speaker-role safeguards ("Possible/Unassigned" never silently treated as fact); store:false;
style-issue reporting to the clinician instead of silent rewriting.
