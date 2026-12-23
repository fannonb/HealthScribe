# Health Scribe — switching the draft model to Claude: what you gain

## Where OpenAI is used today (from code)

| Function | File | OpenAI call | Claude replacement? |
|---|---|---|---|
| Standard transcription | `lib/openai.js transcribe()` | `gpt-transcribe` on `/audio/transcriptions` | **None — Claude has no audio input or transcription API. Keep `gpt-transcribe` (or another STT vendor).** |
| Speaker diarisation | `lib/openai.js transcribeWithSpeakers()` + `lib/speakers.js` | `gpt-4o-transcribe-diarize` (retires 26 Feb 2027) | **None — same STT caveat. Diarisation succession is a separate project either way.** |
| Speaker-role suggestions | `lib/speakers.js suggestSpeakerRoles()` → `structuredResponse()` | Draft model (`gpt-6-luna` default) | Optional — cheap classifier; Luna or Claude Haiku both fine |
| **Evaluation drafting** | `server.js draft()` → `structuredResponse()` | Draft model on `/responses`, strict JSON schema | **Yes — this is the switch. Messages API + `output_config.format` JSON schema.** |

Net: "replace OpenAI with Claude" really means **hybrid** — OpenAI (or another STT) keeps audio,
Claude takes over text drafting. Claude models accept text/image input only.

## Expected gain (MedScribe benchmark, SOAP-from-transcript, Nov 2026)

| Draft model | MedScribe accuracy | Price /1M in/out |
|---|---:|---|
| GPT-6 Luna (current default) | 83.71% | $0.10 / $0.50 |
| GPT-6.1 Sol (env-var switch, no code) | 86.45% | $2 / $10 |
| Claude Haiku 5.5 | 89.54% | $0.10 / $0.50 |
| **Claude Sonnet 5.5** | **91.10%** | $2 / $10 |
| Claude Opus 5.5 | 91.43% | $4 / $20 |

- Vs current Luna default: Sonnet 5.5 is **+7.4 points** on the task benchmark; Haiku 5.5 **+5.8** at Luna-like prices.
- Vs simply switching the env var to Sol: Sonnet is **+4.65 points** — the incremental Claude premium is real but smaller.
- Caveats: benchmark used max-effort settings, general SOAP (not DSHS psychiatry), LLM judge at 80.5% human agreement. Directionally reliable, exact points won't transfer. Your own README (2 sessions × 2 runs) already found Luna weakest on prose formality.

## Cost per evaluation (typical: ~17.5k input tokens OpenAI-equiv, ~2k output)

| Draft model | Est. cost/draft | At 100 evals/mo |
|---|---:|---:|
| GPT-6 Luna (current) | ~$0.003 | ~$0.30 |
| GPT-6.1 Sol | ~$0.05 | ~$5 |
| Claude Sonnet 5.5 (tokenizer ≈ +30% tokens) | ~$0.07–0.08 | ~$7–8 |
| Claude Opus 5.5 | ~$0.15 | ~$15 |
| Claude Haiku 5.5 | ~$0.004 | ~$0.40 |

Transcription ($0.27 per hour of audio) stays the dominant cost and is unchanged. Draft-model choice is
a few dollars a month at DSHS volumes — buy accuracy, not savings.

## Implementation scope (small, contained)

`structuredResponse()` in `lib/openai.js` is the single seam — both callers already pass
(instructions, input, schema, name). Add a Claude branch:

- `POST https://api.anthropic.com/v1/messages`, headers `x-api-key`, `anthropic-version`;
  body `{model:'claude-sonnet-5-5', max_tokens, system:instructions, messages:[{role:'user',content:input}],
  output_config:{format:{type:'json_schema',schema}, effort:'low'}}` — adaptive thinking is always on for
  Sonnet 5.5, so `effort:'low'` is the fidelity/latency control for this extraction task.
- Parse text content blocks; map `stop_reason:'max_tokens'` to your existing incomplete-draft error;
  normalise usage to `{input_tokens, output_tokens}` so server logging/UI keep working.
- Route by call name: `dshs_evaluation` → Claude Sonnet 5.5; `speaker_suggestions` → stay on Luna
  (or Haiku) — classification doesn't need Sonnet. Keep `transcribe*` on OpenAI untouched.
- Config: `ANTHROPIC_API_KEY` (env on Vercel; second Settings field locally — today's single-key
  `authorized()` must split per provider), `CLAUDE_NOTE_MODEL`, keep `OPENAI_*` for audio.
  Update `/api/status` model display and the Settings dialog labels.
- Error mapping: Anthropic 401/403/404/429 → your existing user messages (model-access wording).
- Optional free win: prompt-cache the system block (instructions+template repeat every draft;
  Sonnet 5.5 cache reads are 0.05× input price).

## Compliance consequences (the real cost of the switch)

- Claude for PHI requires a **HIPAA-ready Anthropic API org**: Primary Owner signs the BAA, then
  Anthropic sales must activate it. Covered models require **30-day retention** (no ZDR on those models).
- Batch API (50% off) is **not BAA-covered** — don't use it for PHI drafts.
- You now hold two BAAs (OpenAI for audio, Anthropic for drafting) with different retention postures.
  Accessing Claude via Bedrock/Vertex moves coverage under AWS/Google BAAs instead — worth it only if
  hosting moves there anyway; your current Vercel setup favours the direct API.
- Until BAA activation, pilot on synthetic/de-identified transcripts only — your README already
  restricts real sessions pending approved data flow.

## Recommendation

**Hybrid switch, piloted:** keep OpenAI transcription; move only `dshs_evaluation` drafting to
Claude Sonnet 5.5 at low effort. Before committing, run a 5–10 transcript shootout
(Luna vs Sol vs Sonnet 5.5 vs Haiku 5.5, identical prompt/schema) scoring field completeness,
diagnosis compatibility, quotation fidelity, `styleIssues` count, and clinician edit minutes.
Expected outcome: the largest prose-quality jump available to this codebase, for roughly
+$0.07 per evaluation and one contained adapter function. Opus 5.5 only if the shootout shows
Sonnet missing clinically material content that Opus catches.
