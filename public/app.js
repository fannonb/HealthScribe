import { applySpeakerRoles, detectedSpeakers, evaluationRows, hasSpeakerLabels, markdown, scoreLabel, sections } from './evaluation.js';
import { microphone, microphoneForSpeakers } from './live.js';
import { sample } from './sample.js';
import { transcribeInPieces } from './upload.js';

const byId = id => document.getElementById(id);
const transcript = byId('transcript');
const captureButton = byId('capture-button');
const generateButton = byId('generate-button');
const consent = byId('consent');
const audioSpeakers = byId('audio-speakers');
const reviewed = byId('reviewed');
const settings = byId('settings-dialog');
const replace = byId('replace-dialog');
const detailInputs = {
  name: byId('patient-name'), id: byId('patient-id'), birth: byId('patient-birth'), date: byId('patient-date'), gender: byId('patient-gender'),
};

// Age in whole years on the evaluation date (or today), from ISO date inputs.
function ageFrom(birth, on) {
  const born = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth);
  if (!born) return '';
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(on) ?? /^(\d{4})-(\d{2})-(\d{2})/.exec(new Date().toISOString());
  const age = day[1] - born[1] - (day[2] + day[3] < born[2] + born[3] ? 1 : 0);
  return age >= 0 && age < 130 ? String(age) : '';
}
const scoreInputs = { depression: byId('score-depression'), anxiety: byId('score-anxiety') };
const clinicianNotes = byId('clinician-notes');
const sourceTabs = [...document.querySelectorAll('[data-mode]')];
const outputTabs = [...document.querySelectorAll('[data-output]')];
const modes = {
  live: ['mic', 'Start recording'],
  upload: ['upload', 'Transcribe recording'],
  youtube: ['video', 'Import and transcribe'],
};
const state = {
  mode: 'live', output: 'transcript', file: null, live: null, sourceJob: null, draftJob: null,
  captureState: '', failedAudio: 0, configured: false, draftConfigured: false, note: null, revision: 0, draftedRevision: 0,
  audioSpeakerMode: false, serverAudio: true, hosted: false, speakerLimitMinutes: 120, recordedSeconds: 0,
  speakerSuggestions: false, recordingBlob: null, suggestionJob: null, speakerLabels: false,
};

function status(id, message = '', error = false) {
  const element = byId(id);
  if (element.textContent !== message) element.textContent = message;
  element.hidden = !message;
  element.classList.toggle('error', error);
}

function buttonContent(button, symbol, label) {
  button.querySelector('use').setAttribute('href', '/icons.svg#' + symbol);
  button.querySelector('span').textContent = label;
}

function sync() {
  const busy = Boolean(state.sourceJob || state.captureState);
  const live = state.captureState === 'recording';
  const hasTranscript = Boolean(transcript.value.trim());
  const suggesting = Boolean(state.suggestionJob);
  for (const tab of sourceTabs) tab.disabled = busy;
  consent.disabled = busy || suggesting || Boolean(state.draftJob);
  // Without FFmpeg on the server (as on Vercel), speaker labeling from audio works for live recordings only.
  const speakerMode = state.audioSpeakerMode && (state.serverAudio || state.mode === 'live');
  audioSpeakers.disabled = busy || !speakerMode;
  if (!busy && !speakerMode) audioSpeakers.checked = false;
  const limit = state.hosted ? ` Up to ${state.speakerLimitMinutes} minutes on this server.` : '';
  byId('audio-speaker-info').textContent = speakerMode
    ? 'Uses separate OpenAI audio-token pricing.' + (state.mode === 'live' ? ' Labels appear after you stop recording.' + limit : '')
    : state.audioSpeakerMode ? 'Available for live recordings on this server. For uploads, use Suggest roles from text after transcribing.'
    : 'Audio speaker mode unavailable. You can still edit roles in the transcript.';
  byId('price-model').textContent = audioSpeakers.checked ? 'gpt-4o-transcribe-diarize' : 'gpt-transcribe';
  byId('price-rate').textContent = audioSpeakers.checked ? 'Audio-token pricing' : '$0.0045 / minute';
  byId('file-input').disabled = busy;
  byId('youtube-url').disabled = busy;
  captureButton.disabled = suggesting || state.captureState === 'starting' || state.captureState === 'finalizing';
  const captureLabel = live ? ['stop', 'Stop recording']
    : state.captureState === 'starting' ? ['mic', 'Requesting microphone…']
    : state.captureState === 'finalizing' ? ['clock', 'Finishing transcription…']
    : state.sourceJob ? ['close', 'Cancel transcription'] : modes[state.mode];
  buttonContent(captureButton, ...captureLabel);
  captureButton.classList.toggle('recording', live);
  byId('mode-live').classList.toggle('is-recording', live);
  byId('live-title').textContent = live ? 'Recording in progress' : state.captureState === 'finalizing' ? 'Processing audio' : 'Microphone ready';
  byId('retry-live').hidden = state.mode !== 'live' || busy || !state.failedAudio;
  byId('retry-live').disabled = suggesting || Boolean(state.draftJob);
  byId('retry-captured').hidden = state.mode !== 'live' || busy || !state.recordingBlob;
  byId('retry-captured').disabled = suggesting || Boolean(state.draftJob);
  transcript.readOnly = busy || suggesting;
  byId('paste-button').disabled = busy;
  const showTranscriptActions = hasTranscript && state.output === 'transcript';
  byId('copy-transcript').hidden = !showTranscriptActions;
  byId('transcript-word').hidden = !showTranscriptActions;
  byId('speaker-tools').hidden = !hasTranscript;
  byId('suggest-speakers').hidden = !state.speakerSuggestions || (!suggesting && state.speakerLabels);
  byId('speaker-suggestion-hint').hidden = byId('suggest-speakers').hidden;
  byId('suggest-speakers').disabled = busy || Boolean(state.draftJob);
  byId('suggest-speakers').textContent = suggesting ? 'Cancel speaker suggestions' : 'Suggest roles from text';
  for (const control of byId('speaker-roles').elements) control.disabled = busy || suggesting;
  byId('cancel-draft').hidden = !state.draftJob;
  generateButton.disabled = !hasTranscript || (busy && !live) || suggesting || Boolean(state.draftJob);
  buttonContent(generateButton, 'pen', state.draftJob ? 'Drafting…' : state.note ? 'Redraft evaluation' : 'Draft evaluation');
  const stale = state.draftedRevision !== state.revision;
  const canReview = !busy && !stale && !state.draftJob;
  reviewed.disabled = !canReview;
  byId('export-actions').hidden = state.output !== 'evaluation' || !state.note;
  byId('export-word').disabled = !canReview || !reviewed.checked;
  byId('export-markdown').disabled = !canReview || !reviewed.checked;
  status('stale-status', state.note && stale && !state.draftJob
    ? 'Session information changed. Redraft the evaluation before exporting.' : '');
  // Progress strip: capture, transcript review, evaluation review, export.
  const current = !hasTranscript && !state.captureState && !state.sourceJob ? 0
    : !state.note ? 1 : !reviewed.checked || stale ? 2 : 3;
  [...byId('steps').children].forEach((step, index) => {
    step.dataset.state = index < current ? 'done' : index === current ? 'current' : 'todo';
    if (index === current) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  });
}

function renderSpeakerRoles() {
  state.speakerLabels = hasSpeakerLabels(transcript.value);
  const speakers = detectedSpeakers(transcript.value).filter(speaker => speaker !== 'Unassigned speaker');
  const fields = byId('speaker-role-fields');
  const choices = new Map([...fields.querySelectorAll('select')].map(field => [field.name, field.value]));
  fields.replaceChildren();
  for (const speaker of speakers) {
    const label = document.createElement('label');
    label.textContent = speaker;
    const select = document.createElement('select');
    select.name = speaker;
    select.append(new Option('Keep label', ''));
    for (const role of ['Clinician', 'Patient', 'Interpreter', 'Caregiver', 'Other speaker']) {
      select.append(new Option(role, role));
    }
    select.value = choices.get(speaker) || '';
    label.append(select);
    fields.append(label);
  }
  byId('speaker-roles').hidden = !speakers.length;
}

function changeEvidence() {
  state.revision++;
  reviewed.checked = false;
  sync();
}

function selectTab(tabs, attr, key, panelPrefix) {
  for (const tab of tabs) {
    const selected = tab.dataset[attr] === key;
    tab.setAttribute('aria-selected', selected);
    tab.tabIndex = selected ? 0 : -1;
    byId(panelPrefix + tab.dataset[attr]).hidden = !selected;
  }
}

function setMode(mode) {
  state.mode = mode;
  selectTab(sourceTabs, 'mode', mode, 'mode-');
  status('source-status');
  sync();
}

function setOutput(output) {
  state.output = output;
  selectTab(outputTabs, 'output', output, 'panel-');
  sync();
}

function wireTabs(tabs, attr, select) {
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab.dataset[attr]));
    tab.addEventListener('keydown', event => {
      const delta = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      const next = delta ? (index + delta + tabs.length) % tabs.length
        : { Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined || tabs[next].disabled) return;
      event.preventDefault();
      select(tabs[next].dataset[attr]);
      tabs[next].focus();
    });
  });
}
wireTabs(sourceTabs, 'mode', setMode);
wireTabs(outputTabs, 'output', setOutput);

async function request(path, options = {}) {
  const { data, bytes, signal, permission = false } = options;
  const submission = data !== undefined || bytes !== undefined;
  const headers = submission ? {
    'Content-Type': bytes !== undefined ? 'application/octet-stream' : 'application/json',
    'X-Health-Scribe': '1',
    ...(permission ? { 'X-Scribe-Authorized': 'yes' } : {}),
  } : {};
  const response = await fetch(path, {
    method: submission ? 'POST' : 'GET', headers, signal,
    body: bytes ?? (data !== undefined ? JSON.stringify(data) : undefined),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new Error(failure?.error || (response.status === 413 ? 'This request is too large for the server.'
      : `The server could not complete the request (error ${response.status}).`));
  }
  return response;
}

function showTranscript(text, force = false) {
  if (force || text) {
    byId('transcript-empty').hidden = true;
    transcript.hidden = false;
  }
  if (text === transcript.value) return;
  transcript.value = text;
  renderSpeakerRoles();
  if (transcript.readOnly && state.output === 'transcript') transcript.scrollTop = transcript.scrollHeight;
  changeEvidence();
}

function resetOutput() {
  state.live?.dispose();
  state.live = null;
  clearLevel();
  state.failedAudio = 0;
  state.recordingBlob = null;
  byId('live-caption').textContent = 'Transcription appears as you record.';
  state.note = null;
  state.revision = 0;
  state.draftedRevision = 0;
  reviewed.checked = false;
  transcript.value = '';
  byId('speaker-tools').open = false;
  renderSpeakerRoles();
  delete transcript.dataset.edited;
  transcript.hidden = false;
  byId('transcript-empty').hidden = true;
  setOutput('transcript');
  renderEvaluation();
  status('review-status');
}

function confirmAction(title, description, action) {
  byId('replace-heading').textContent = title;
  byId('replace-description').textContent = description;
  byId('replace-confirm').textContent = action;
  replace.returnValue = '';
  replace.showModal();
  return new Promise(resolve => replace.addEventListener('close', () => resolve(replace.returnValue === 'confirm'), { once: true }));
}

function hasSession() {
  return Boolean(transcript.value || state.note || state.file || state.failedAudio || clinicianNotes.value ||
    Object.values(detailInputs).some(input => input.value) || Object.values(scoreInputs).some(input => input.value) ||
    byId('youtube-url').value || consent.checked || state.recordingBlob);
}

function closeMenu() {
  byId('sidebar').classList.remove('open');
  byId('menu-button').setAttribute('aria-expanded', 'false');
}

async function changeSession(useSample) {
  closeMenu();
  if (state.sourceJob || state.captureState || state.draftJob || state.suggestionJob) {
    status('source-status', 'Finish or cancel the session in progress first.', true);
    return;
  }
  if (hasSession() && !(await confirmAction('Replace this session?', 'The current source, transcript, evaluation, and patient details will be cleared.', useSample ? 'Load sample' : 'Start new session'))) return;
  resetOutput();
  for (const [name, input] of Object.entries(detailInputs)) input.value = useSample ? sample.details[name] ?? '' : '';
  clinicianNotes.value = '';
  for (const input of Object.values(scoreInputs)) input.value = '';
  selectFile(null);
  byId('file-input').value = '';
  byId('youtube-url').value = '';
  byId('details').open = false;
  consent.checked = false;
  audioSpeakers.checked = false;
  setMode('live');
  if (useSample) {
    showTranscript(sample.transcript);
    state.note = structuredClone(sample.note);
    state.draftedRevision = state.revision;
    renderEvaluation();
    status('source-status', 'Fictional sample loaded. No API calls were made.');
  } else {
    transcript.hidden = true;
    byId('transcript-empty').hidden = false;
  }
  sync();
}

async function appStatus() {
  try {
    const info = await (await request('/api/status')).json();
    state.configured = info.keyConfigured;
    state.draftConfigured = info.anthropicKeyConfigured === true;
    state.serverAudio = info.tools.recordings;
    state.hosted = info.hosted === true;
    state.speakerLimitMinutes = info.speakerLimitMinutes ?? 120;
    state.audioSpeakerMode = Boolean(info.audioSpeakerMode);
    byId('tab-youtube').hidden = !info.tools.youtube;
    if (state.hosted) {
      byId('api-key').disabled = true;
      byId('anthropic-api-key').disabled = true;
      byId('api-key').placeholder = 'Set in Vercel';
      byId('anthropic-api-key').placeholder = 'Set in Vercel';
      byId('key-form').querySelector('button[type=submit]').hidden = true;
      byId('key-help').textContent = (state.configured && state.draftConfigured)
        ? 'The keys come from the OPENAI_API_KEY and ANTHROPIC_API_KEY environment variables in Vercel.'
        : 'Add OPENAI_API_KEY and ANTHROPIC_API_KEY under Project Settings, Environment Variables in Vercel, then redeploy.';
    }
    state.speakerSuggestions = info.speakerSuggestions === true;
    byId('connection-text').textContent = (state.configured && state.draftConfigured)
      ? 'OpenAI + Claude keys configured'
      : state.configured ? 'Connect Claude for drafting'
      : state.draftConfigured ? 'Connect OpenAI for audio' : 'Connect API keys';
    byId('connection').classList.toggle('connected', state.configured && state.draftConfigured);
    byId('settings-tools').textContent = [
      `Draft model ${info.claudeNoteModel ?? 'Claude'} (${info.claudeEffort ?? 'low'} effort)`,
      `Speaker suggestions ${info.noteModel}`,
      info.tools.recordings ? 'FFmpeg available' : 'Uploads converted in the browser',
      info.tools.youtube ? 'YouTube importer available' : 'YouTube import unavailable',
    ].join(' · ');
  } catch {
    byId('connection-text').textContent = 'Local server unavailable';
  } finally {
    sync();
  }
}

function openSettings() {
  closeMenu();
  status('key-status');
  if (!settings.open) settings.showModal();
}

function requirePermission(area, provider = 'openai') {
  if (!consent.checked) {
    status(area, 'Confirm permission under Capture the session to continue.', true);
    consent.focus();
    return false;
  }
  const configured = provider === 'anthropic' ? state.draftConfigured : state.configured;
  if (!configured) {
    openSettings();
    status('key-status', provider === 'anthropic'
      ? (state.hosted ? 'This server has no Anthropic key yet.' : 'Enter your Anthropic API key to continue.')
      : (state.hosted ? 'This server has no OpenAI key yet.' : 'Enter your OpenAI API key to continue.'));
    return false;
  }
  return true;
}

function selectFile(file) {
  state.file = file;
  byId('file-label').textContent = file ? file.name : 'Choose or drop a recording';
  byId('dropzone').classList.toggle('selected', Boolean(file));
  status('source-status');
}

async function processSource() {
  if (state.captureState === 'recording') {
    state.captureState = 'finalizing';
    sync();
    void state.live.stop();
    return;
  }
  if (state.sourceJob) {
    state.sourceJob.abort();
    return;
  }
  if (state.draftJob) {
    status('source-status', 'Wait for the evaluation draft to finish first.', true);
    return;
  }
  if (!requirePermission('source-status')) return;
  if (state.mode === 'upload' && (!state.file || state.file.size > 250 * 1024 * 1024)) {
    status('source-status', state.file ? 'Choose a recording under 250 MB.' : 'Choose an audio recording first.', true);
    return;
  }
  if (state.mode === 'youtube' && (!byId('youtube-url').value.trim() || !byId('youtube-url').validity.valid)) {
    status('source-status', 'Enter a complete YouTube video link.', true);
    byId('youtube-url').focus();
    return;
  }
  if ((transcript.value || state.note || state.failedAudio || state.recordingBlob) && !(await confirmAction(
    'Replace the current output?', 'The new source will replace the transcript and evaluation. Patient details will stay in place.', 'Use new source',
  ))) return;
  status('source-status');
  if (state.mode === 'live' && audioSpeakers.checked) await startSpeakerRecording();
  else if (state.mode === 'live') await startLive();
  else await processRecording();
}

function elapsedTime(seconds) {
  const wholeSeconds = Math.floor(seconds);
  return [Math.floor(wholeSeconds / 60), wholeSeconds % 60].map(part => String(part).padStart(2, '0')).join(':');
}

// Live input meter. The newest level enters on the right and scrolls left, so a silent or
// muted microphone shows as a flat line while recording.
const meterBars = new Array(48);
const levels = new Array(meterBars.length).fill(0);
function drawLevel(rms) {
  levels.shift();
  levels.push(Math.min(1, Math.sqrt(rms) * 2.2));
  meterBars.forEach((bar, index) => { bar.style.transform = `scaleY(${Math.max(0.06, levels[index]).toFixed(3)})`; });
}
function clearLevel() {
  levels.fill(0);
  drawLevel(0);
}

function microphoneError(error) {
  state.captureState = '';
  status('source-status', error.name === 'NotAllowedError' ? 'Allow microphone access in your browser to record.'
    : error.name === 'NotFoundError' ? 'No microphone was found.' : error.message, true);
}

async function startSpeakerRecording() {
  state.captureState = 'starting';
  sync();
  try {
    const recorder = await microphoneForSpeakers({
      level: drawLevel,
      limitSeconds: state.speakerLimitMinutes * 60,
      update(seconds) {
        state.recordedSeconds = seconds;
        byId('live-caption').textContent = elapsedTime(seconds) + ' recorded · speakers labeled after stopping';
      },
      stopped(audio, failure) {
        clearLevel();
        state.captureState = '';
        if (audio.size && !failure) {
          state.recordingBlob = audio;
          void processRecording(audio);
        } else {
          state.recordingBlob = audio.size ? audio : null;
          status('source-status', failure || 'No microphone audio was captured.', true);
          sync();
        }
      },
    });
    resetOutput();
    state.live = recorder;
    state.captureState = 'recording';
    byId('live-caption').textContent = 'Recording for speaker labeling…';
  } catch (error) {
    microphoneError(error);
  }
  sync();
}

async function startLive() {
  state.captureState = 'starting';
  sync();
  try {
    const recorder = await microphone({
      level: drawLevel,
      async send(samples, rate, signal) {
        const response = await request('/api/live?rate=' + rate, { bytes: samples, signal, permission: true });
        return (await response.json()).transcript;
      },
      update({ text, seconds, failed, pending, active, error }) {
        if (!active) state.captureState = 'finalizing';
        state.failedAudio = failed;
        const time = elapsedTime(seconds);
        byId('live-caption').textContent = `${time} recorded${active ? ' · text updates about every 12 seconds' : ''}`;
        showTranscript(text, true);
        status('source-status', failed ? `${failed} audio segment(s) need a retry. ${error}`
          : pending || !active ? 'Transcribing captured audio…' : '', Boolean(failed));
        sync();
      },
      stopped(reason) {
        clearLevel();
        state.captureState = '';
        const noAudio = !transcript.value.trim() && !state.failedAudio;
        status('source-status', reason || (state.failedAudio ? 'Some audio is missing. Retry the failed segments.'
          : noAudio ? 'No speech was transcribed. Check your microphone and try again.' : 'Recording complete.'), Boolean(state.failedAudio || noAudio));
        sync();
      },
    });
    resetOutput();
    state.live = recorder;
    state.captureState = 'recording';
    byId('live-caption').textContent = 'Listening for audio…';
  } catch (error) {
    microphoneError(error);
  }
  sync();
}

async function retryLive() {
  if (!state.live || !requirePermission('source-status')) return;
  // Audio can be reassembled in order only while the generated transcript is still the working copy.
  const canReplace = !state.note && transcript.dataset.edited !== 'true' || await confirmAction(
    'Retry missing audio?', 'Retrying will rebuild the transcript from the captured audio. Any transcript edits will be replaced.', 'Retry audio',
  );
  if (!canReplace) return;
  delete transcript.dataset.edited;
  state.captureState = 'finalizing';
  sync();
  await state.live.retry();
  state.captureState = '';
  status('source-status', state.failedAudio ? 'Some audio segments could not be transcribed. You can retry again.' : 'Missing audio processed.', Boolean(state.failedAudio));
  sync();
}

async function transcribeUpload() {
  const controller = new AbortController();
  state.sourceJob = controller;
  sync();
  status('source-status', 'Reading the recording in the browser…');
  let replaced = false;
  try {
    const text = await transcribeInPieces(state.file, {
      signal: controller.signal,
      async send(samples, rate, signal) {
        const response = await request('/api/live?rate=' + rate, { bytes: samples, signal, permission: true });
        return (await response.json()).transcript;
      },
      progress(done, total, text) {
        status('source-status', `Transcribed ${done} of ${total} minute${total === 1 ? '' : 's'}…`);
        if (!text) return;
        if (!replaced) {
          resetOutput();
          replaced = true;
        }
        showTranscript(text, true);
      },
    });
    if (text && !replaced) {
      resetOutput();
      replaced = true;
    }
    if (text) showTranscript(text, true);
    status('source-status', text ? 'Transcription complete.' : 'No speech was transcribed.', !text);
  } catch (error) {
    const message = error.name === 'AbortError' ? 'Transcription cancelled.' : error.message;
    status('source-status', message + (replaced ? ' Partial transcript available for review.' : ''), error.name !== 'AbortError');
  } finally {
    state.sourceJob = null;
    sync();
  }
}

async function processRecording(capturedAudio = null) {
  if (!capturedAudio && state.mode === 'upload' && !state.serverAudio) return transcribeUpload();
  const controller = new AbortController();
  state.sourceJob = controller;
  const withSpeakers = audioSpeakers.checked;
  const query = withSpeakers ? '?speakers=audio' + (capturedAudio ? '&seconds=' + Math.round(state.recordedSeconds) : '') : '';
  sync();
  let replaced = false;
  status('source-status', 'Sending the recording to the server…');
  try {
    const response = await (capturedAudio || state.mode === 'upload'
      ? request('/api/recording' + query, { bytes: capturedAudio ?? state.file, signal: controller.signal, permission: true })
      : request('/api/youtube' + query, { data: { url: byId('youtube-url').value.trim() }, signal: controller.signal, permission: true }));
    let buffer = '', complete = false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let boundary;
      while ((boundary = buffer.indexOf('\n')) !== -1) {
        const event = JSON.parse(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 1);
        if (event.error) throw new Error(event.error);
        if (event.status) status('source-status', event.status);
        if (event.done) complete = true;
        if (event.transcript) {
          if (!replaced) {
            resetOutput();
            replaced = true;
          }
          showTranscript(event.transcript, true);
        }
      }
    }
    if (!complete) throw new Error('The stream ended early. Review any text already transcribed and try again.');
    status('source-status', replaced ? 'Transcription complete.' : 'No speech was transcribed.', !replaced);
    if (replaced && withSpeakers) {
      byId('speaker-tools').open = true;
      status('review-status', 'Review the speaker labels and assign roles before drafting.');
    }
  } catch (error) {
    const message = error.name === 'AbortError' ? 'Transcription cancelled.' : error.message;
    status('source-status', message + (replaced ? ' Partial transcript available for review.' : ''), error.name !== 'AbortError');
  } finally {
    state.sourceJob = null;
    sync();
  }
}

async function suggestSpeakers() {
  if (state.suggestionJob) {
    state.suggestionJob.abort();
    return;
  }
  if (!transcript.value.trim() || state.speakerLabels || !requirePermission('review-status')) return;
  const controller = new AbortController();
  state.suggestionJob = controller;
  sync();
  status('review-status', 'Suggesting speaker roles from the transcript…');
  try {
    const response = await request('/api/speakers/suggest', {
      data: { transcript: transcript.value }, signal: controller.signal, permission: true,
    });
    const labeled = await response.json();
    showTranscript(labeled.transcript);
    byId('speaker-tools').open = true;
    status('review-status', 'Review the suggested roles against the recording before applying them.');
  } catch (error) {
    status('review-status', error.name === 'AbortError' ? 'Speaker suggestions cancelled.' : error.message, error.name !== 'AbortError');
  } finally {
    state.suggestionJob = null;
    sync();
  }
}

function renderEvaluation() {
  const editor = byId('evaluation-editor');
  editor.replaceChildren();
  editor.hidden = !state.note;
  byId('evaluation-empty').hidden = Boolean(state.note);
  if (!state.note) return;
  const sectionRow = (parent, label, source, key) => {
    const wrap = document.createElement('label');
    wrap.textContent = label;
    const field = document.createElement('textarea');
    field.rows = source[key].length > 130 ? 3 : 2;
    field.maxLength = 12000;
    field.value = source[key];
    field.addEventListener('input', () => {
      source[key] = field.value;
      reviewed.checked = false;
      sync();
    });
    wrap.append(field);
    parent.append(wrap);
  };
  for (const section of sections) {
    const group = document.createElement('section');
    group.className = 'note-section';
    const heading = document.createElement('h3');
    heading.textContent = section.label;
    if (section.key === 'scores') {
      group.append(heading);
      for (const [key, label] of Object.entries(section.fields)) {
        const score = document.createElement('p');
        score.dataset.score = key;
        score.textContent = `${label}: ${scoreLabel(scoreInputs[key].value)}`;
        group.append(score);
      }
      const link = document.createElement('button');
      link.className = 'text-button';
      link.textContent = 'Edit Beck scores';
      link.addEventListener('click', () => {
        byId('details').open = true;
        scoreInputs.depression.focus();
      });
      group.append(link);
    } else if (section.fields) {
      group.append(heading);
      for (const [key, label] of Object.entries(section.fields)) sectionRow(group, label, state.note[section.key], key);
    } else {
      sectionRow(group, section.label, state.note, section.key);
      group.classList.add('single-field');
    }
    editor.append(group);
  }
}

async function generate() {
  if (generateButton.disabled || !requirePermission('review-status', 'anthropic')) return;
  if (state.note && !(await confirmAction('Regenerate the evaluation?', 'A new draft will replace the current evaluation and any edits you made.', 'Regenerate'))) return;
  const controller = new AbortController();
  state.draftJob = controller;
  reviewed.checked = false;
  const firstName = detailInputs.name.value.trim().split(/\s+/)[0];
  const revision = state.revision;
  const payload = {
    transcript: transcript.value, 'clinician notes': clinicianNotes.value, 'first name': firstName,
    age: ageFrom(detailInputs.birth.value, detailInputs.date.value), gender: detailInputs.gender.value,
  };
  sync();
  status('review-status', 'Drafting the psychiatric evaluation…');
  try {
    const data = await (await request('/api/draft', { data: payload, signal: controller.signal, permission: true })).json();
    state.note = data.note;
    state.draftedRevision = revision;
    for (const [key, input] of Object.entries(scoreInputs)) input.value = data.scores?.[key] ?? '';
    if (!detailInputs.name.value.trim() && data.clientName) detailInputs.name.value = data.clientName;
    renderEvaluation();
    setOutput('evaluation');
    const issues = Array.isArray(data.issues) ? data.issues : [];
    const markers = JSON.stringify(state.note).split('[Quotation to verify]').length - 1;
    status('review-status', 'Draft ready. Beck scores are estimates from the session; replace them if the inventories were administered.' +
      (markers ? ` ${markers} quotation${markers === 1 ? '' : 's'} could not be matched to the transcript and ${markers === 1 ? 'is' : 'are'} marked [Quotation to verify].` : '') +
      (issues.length ? ' Style check: ' + issues.slice(0, 6).join('; ') + (issues.length > 6 ? '; and more.' : '.') : '') +
      ' Verify findings, diagnoses, and the plan before export.');
  } catch (error) {
    status('review-status', error.name === 'AbortError' ? 'Draft cancelled.' : error.message, error.name !== 'AbortError');
  } finally {
    state.draftJob = null;
    sync();
  }
}

function download(file, name) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadWord(path, data, name, button) {
  button.disabled = true;
  try {
    const response = await request(path, { data });
    download(await response.blob(), name);
  } catch (error) {
    status('review-status', error.message, true);
  } finally {
    button.disabled = false;
    sync();
  }
}

async function exportNote(word) {
  const button = byId(word ? 'export-word' : 'export-markdown');
  if (button.disabled || !state.note) return;
  for (const input of Object.values(scoreInputs)) {
    if (!input.validity.valid) {
      byId('details').open = true;
      input.reportValidity();
      return;
    }
  }
  const details = Object.fromEntries(Object.entries(detailInputs).map(([key, field]) => [key, field.value]));
  const scores = Object.fromEntries(Object.entries(scoreInputs).map(([key, field]) => [key, field.value]));
  if (!word) return download(new Blob([markdown(evaluationRows(state.note, details, scores))], { type: 'text/markdown' }), 'dshs-psychiatric-evaluation.md');
  await downloadWord('/api/word', { note: state.note, details, scores, reviewed: true },
    'dshs-psychiatric-evaluation.docx', button);
}

byId('menu-button').addEventListener('click', () => {
  const open = byId('sidebar').classList.toggle('open');
  byId('menu-button').setAttribute('aria-expanded', String(open));
});
byId('new-session').addEventListener('click', () => void changeSession(false));
byId('load-sample').addEventListener('click', () => void changeSession(true));
byId('open-settings').addEventListener('click', openSettings);
byId('connection').addEventListener('click', openSettings);
byId('open-template').addEventListener('click', () => { closeMenu(); byId('template-dialog').showModal(); });
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
byId('key-form').addEventListener('submit', async event => {
  event.preventDefault();
  const openaiField = byId('api-key');
  const anthropicField = byId('anthropic-api-key');
  const data = {};
  if (openaiField.value.trim()) data.openaiKey = openaiField.value.trim();
  if (anthropicField.value.trim()) data.anthropicKey = anthropicField.value.trim();
  if (!Object.keys(data).length) {
    status('key-status', 'Enter at least one API key.', true);
    return;
  }
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await request('/api/key', { data });
    openaiField.value = '';
    anthropicField.value = '';
    status('key-status', 'Keys saved for this server session.');
    await appStatus();
  } catch (error) {
    status('key-status', error.message, true);
  } finally {
    button.disabled = false;
  }
});
settings.addEventListener('close', () => {
  byId('api-key').value = '';
  byId('anthropic-api-key').value = '';
});
byId('file-input').addEventListener('change', event => selectFile(event.target.files[0] ?? null));
const dropzone = byId('dropzone');
dropzone.addEventListener('dragover', event => {
  event.preventDefault();
  if (!state.sourceJob) dropzone.classList.add('dragging');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
dropzone.addEventListener('drop', event => {
  event.preventDefault();
  dropzone.classList.remove('dragging');
  if (!state.sourceJob && event.dataTransfer.files[0]) selectFile(event.dataTransfer.files[0]);
});
byId('youtube-url').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !captureButton.disabled) captureButton.click();
});
captureButton.addEventListener('click', () => void processSource());
audioSpeakers.addEventListener('change', sync);
byId('retry-live').addEventListener('click', () => void retryLive());
byId('retry-captured').addEventListener('click', () => {
  if (state.recordingBlob && requirePermission('source-status')) void processRecording(state.recordingBlob);
});
byId('paste-button').addEventListener('click', () => { showTranscript('', true); transcript.focus(); });
transcript.addEventListener('input', () => {
  transcript.dataset.edited = 'true';
  renderSpeakerRoles();
  changeEvidence();
});
byId('suggest-speakers').addEventListener('click', () => void suggestSpeakers());
byId('speaker-roles').addEventListener('submit', event => {
  event.preventDefault();
  const roles = new Map([...new FormData(event.currentTarget)].filter(([, role]) => role));
  const labeled = applySpeakerRoles(transcript.value, roles);
  if (labeled === transcript.value) return;
  transcript.dataset.edited = 'true';
  showTranscript(labeled);
  status('review-status', 'Speaker roles updated.');
});
byId('transcript-word').addEventListener('click', event => {
  void downloadWord('/api/transcript/word', { transcript: transcript.value }, 'session-transcript.docx', event.currentTarget);
});
byId('copy-transcript').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(transcript.value);
    status('review-status', 'Transcript copied.');
  } catch {
    setOutput('transcript');
    transcript.select();
    status('review-status', 'Select Copy in your browser to copy the transcript.');
  }
});
detailInputs.name.addEventListener('input', changeEvidence);
clinicianNotes.addEventListener('input', changeEvidence);
detailInputs.id.addEventListener('change', () => {
  reviewed.checked = false;
  sync();
});
// Date of birth, evaluation date, and gender feed the drafted demographics, so they mark the draft as stale.
for (const input of [detailInputs.birth, detailInputs.date, detailInputs.gender]) input.addEventListener('change', changeEvidence);
const scoreFields = sections.find(section => section.key === 'scores').fields;
for (const [key, input] of Object.entries(scoreInputs)) {
  input.addEventListener('input', () => {
    reviewed.checked = false;
    const preview = document.querySelector(`[data-score="${key}"]`);
    if (preview) preview.textContent = `${scoreFields[key]}: ${scoreLabel(input.value)}`;
    sync();
  });
}
generateButton.addEventListener('click', () => void generate());
byId('cancel-draft').addEventListener('click', () => state.draftJob?.abort());
reviewed.addEventListener('change', sync);
byId('export-word').addEventListener('click', () => void exportNote(true));
byId('export-markdown').addEventListener('click', () => void exportNote(false));
window.addEventListener('pagehide', () => {
  state.live?.dispose();
  state.sourceJob?.abort();
  state.draftJob?.abort();
  state.suggestionJob?.abort();
});

for (const section of sections) {
  const item = document.createElement('li');
  item.textContent = section.label;
  byId('template-list').append(item);
}
byId('today').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
for (let index = 0; index < meterBars.length; index++) byId('live-meter').append(meterBars[index] = document.createElement('i'));
sync();
void appStatus();
