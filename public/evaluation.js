export const missing = 'Not documented.';

export const sections = [
  { key: 'chiefComplaint', label: 'Chief Complaint' },
  { key: 'subjective', label: 'Subjective Symptoms' },
  { key: 'objective', label: 'Objective' },
  { key: 'psychosocial', label: 'Psychosocial History' },
  { key: 'medical', label: 'Medical History' },
  { key: 'treatment', label: 'Mental Health Treatment History' },
  { key: 'education', label: 'Education and Employment History' },
  { key: 'substance', label: 'Substance Use History' },
  { key: 'activities', label: 'Instrumental Activities of Daily Living' },
  { key: 'symptoms', label: 'List of symptoms affecting the client', fields: {
    depression: 'Depression', anxiety: 'Anxiety', lability: 'Mood lability', substance: 'Substance use', psychosis: 'Psychosis',
  } },
  { key: 'scores', label: 'Assessment Tools', fields: {
    depression: 'Beck Depression Inventory', anxiety: 'Beck Anxiety Inventory',
  } },
  { key: 'mentalStatus', label: 'Mental Status Examination', fields: {
    appearance: 'Appearance', speech: 'Speech', behavior: 'Attitude and Behavior', mood: 'Mood', affect: 'Affect',
    thought: 'Thought Process', orientation: 'Orientation', perception: 'Perception', memory: 'Memory',
    knowledge: 'Fund of Knowledge', concentration: 'Concentration', abstraction: 'Abstract Thought', judgment: 'Insight and Judgment',
  } },
  { key: 'diagnosis', label: 'List of Diagnosis' },
  { key: 'recommendations', label: 'Recommendation', fields: {
    mentalHealth: 'Mental health', caseManagement: 'Case management', substance: 'Substance use services', education: 'Psychoeducation',
  } },
];

const noteProperties = Object.fromEntries(sections.filter(section => section.key !== 'scores').map(({ key, fields }) => [
  key,
  fields ? {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(fields),
    properties: Object.fromEntries(Object.keys(fields).map(field => [field, { type: 'string' }])),
  } : { type: 'string' },
]));

// The model also returns the client's names from the session and estimated Beck scores.
// These travel outside the note so the clinician can review them in Patient details.
export const noteSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['clientFirstName', 'clientFullName', 'scores', ...Object.keys(noteProperties)],
  properties: {
    clientFirstName: { type: 'string' },
    clientFullName: { type: 'string' },
    scores: {
      type: 'object',
      additionalProperties: false,
      required: ['depression', 'anxiety'],
      properties: { depression: { type: 'integer' }, anxiety: { type: 'integer' } },
    },
    ...noteProperties,
  },
};

const severityWords = { mild: 'Mild', moderate: 'Moderate', severe: 'Severe' };

// Cleans the symptom lists the model returns. A category is either a set of severity lines or a
// single "None identified" line, as in the template, so "none" lines are dropped when findings
// exist. Severity words are capitalized and "None detected" becomes "None identified".
export function tidySymptoms(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim().replace(/^(?:[-*•]\s*)+/, '')).filter(Boolean)
    .map(line => line.replace(/^none(?: (?:identified|detected|reported|endorsed))?\b\.?/i, 'None identified')
      .replace(/^(mild|moderate|severe)(\s*(?:to\s+(?:mild|moderate|severe))?)\s*:/i,
        (_, level, range) => severityWords[level.toLowerCase()] + range.toLowerCase() + ':'));
  const isNone = line => /^(?:None identified|not documented)/i.test(line);
  const findings = lines.filter(line => !isNone(line));
  if (findings.length) return findings.join('\n');
  const none = lines.find(line => line.startsWith('None identified'));
  if (none) return none === 'None identified' ? 'None identified.' : none;
  return missing;
}

const styleChecks = [
  [/\bhaving been\b/i, '"having been"'],
  [/\bbeing\b/i, '"being"'],
  [/\b(?:the|this) (?:patient|client)\b/i, '"the patient" or "the client" instead of the first name'],
  [/[→←⇒~]|->|<-/, 'an arrow or symbol'],
  [/[A-Za-z]\/[A-Za-z]/, 'a slash between words'],
  [/\b(?:e\.g|i\.e|approx|pt|hx|dx|tx|rx|sx|SI|HI|AVH|AH|VH|MDD|GAD|PTSD|AUD|SUD|CBT|DBT|ED|ER|PRN|BID|TID|QHS|ADLs?|IADLs?|DUI|MSE|BDI|BAI)\b/, 'an abbreviation'],
];

// Returns plain-language style problems in a note so the clinician can review them before export.
export function styleIssues(note) {
  const issues = [];
  for (const { key, label, fields } of sections) {
    if (key === 'scores') continue;
    const entries = fields ? Object.entries(fields).map(([name, fieldLabel]) => [label + ', ' + fieldLabel, note[key][name]])
      : [[label, note[key]]];
    for (const [where, text] of entries) {
      for (const [pattern, problem] of styleChecks) {
        const unquoted = text.replace(/"[^"\r\n]*"/g, '').replace(/^[A-Z]\d{2}(?:\.[A-Z0-9]{1,4})?\b/gm, '');
        if (pattern.test(unquoted)) issues.push(`${where}: ${problem}`);
      }
    }
  }
  return issues;
}

export function noteFrom(source, transform = value => value) {
  const field = value => typeof value === 'string' && value.trim()
    ? transform(value.trim().slice(0, 12_000)) || missing : missing;
  return Object.fromEntries(sections.filter(section => section.key !== 'scores').map(({ key, fields }) => [
    key,
    fields ? Object.fromEntries(Object.keys(fields).map(name => [name, field(source?.[key]?.[name])])) : field(source?.[key]),
  ]));
}

export function scoreLabel(value) {
  if (typeof value === 'string' && /^\d{1,2}$/.test(value) && Number(value) <= 63) return String(Number(value));
  return 'Not documented.';
}

export function scoreValue(value) {
  return Number.isInteger(value) && value >= 0 && value <= 63 ? String(value) : '';
}

export const identityFields = {
  name: 'Client Name', birth: 'Date of Birth', id: 'Client ID', date: 'Evaluation Date',
};

function listEntries(text, numbered = false) {
  const marker = numbered ? /^(?:\d+[.)]|[-*•])(?:\s+|$)/ : /^(?:[-*•](?:\s+|$))+/;
  const entries = text.split(/\r?\n/).map(line => line.trim().replace(marker, '')).filter(Boolean);
  return entries.length ? entries : [missing];
}

export function evaluationRows(note, details, scores) {
  const rows = [];
  for (const [key, label] of Object.entries(identityFields)) {
    let value = typeof details?.[key] === 'string' ? details[key].trim().slice(0, 150) : '';
    if (key === 'name') value = value.toUpperCase();
    if (key === 'birth' || key === 'date') {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (match) value = match[2] + '/' + match[3] + '/' + match[1];
    }
    rows.push({ type: 'identity', label, text: value ? value.replace(/\.$/, '') + '.' : '', bold: true });
  }
  for (const { key, label, fields } of sections) {
    rows.push({ type: 'heading', text: label });
    if (key === 'diagnosis' && note[key] !== missing) {
      for (const [index, entry] of listEntries(note[key], true).entries()) {
        const split = entry.indexOf(' [');
        const [lead, text] = split > 0 ? [entry.slice(0, split), entry.slice(split)] : [entry, ''];
        rows.push({ type: 'numbered', number: index + 1, lead, text });
      }
    } else if (fields) {
      for (const [name, fieldLabel] of Object.entries(fields)) {
        if (key === 'symptoms') {
          rows.push({ type: 'subheading', text: fieldLabel });
          for (const text of listEntries(note[key][name])) rows.push({ type: 'bullet', text });
        } else {
          const type = key === 'scores' ? 'body' : 'bullet';
          const text = key === 'scores' ? scoreLabel(scores?.[name]) : note[key][name];
          rows.push({ type, label: fieldLabel, text });
        }
      }
    } else {
      for (const text of note[key].split(/\r?\n[ \t]*\r?\n/)) rows.push({ type: 'body', text });
    }
  }
  return rows;
}

export function markdown(rows) {
  let result = '';
  let previous;
  for (const { type, label, text, number, lead, bold } of rows) {
    const formatted = bold ? '**' + (label ? label + ':' : '') + (text ? ' ' + text : '') + '**'
      : lead ? '**' + lead + '**' + text : label ? '**' + label + ':** ' + text : text;
    const line = {
      title: '# ' + text,
      heading: '## ' + text + ':',
      subheading: '### ' + text + ':',
      numbered: number + '. ' + formatted,
      bullet: '- ' + formatted,
    }[type] ?? formatted;
    if (result) result += type === previous && ['identity', 'numbered', 'bullet'].includes(type) ? '\n' : '\n\n';
    result += line;
    previous = type;
  }
  return result + '\n';
}

const unresolvedSpeaker = /^((?:Speaker \d+|Possible clinician|Possible patient|Possible other speaker|Unassigned speaker)):[ \t]+/;
const speakerLine = /^(Speaker \d+|Clinician|Patient|Interpreter|Caregiver|Other speaker|Possible clinician|Possible patient|Possible other speaker|Unassigned speaker):[ \t]+(.+)$/i;

export function detectedSpeakers(text) {
  return [...new Set(text.split('\n').map(line => unresolvedSpeaker.exec(line)?.[1]).filter(Boolean))];
}

export function hasSpeakerLabels(text) {
  return text.split(/\r?\n/).some(line => speakerLine.test(line));
}

export function applySpeakerRoles(text, roles) {
  return text.split('\n').map(line => line.replace(unresolvedSpeaker, (original, speaker) =>
    roles.has(speaker) ? roles.get(speaker) + ': ' : original)).join('\n');
}

export function transcriptRows(text) {
  return text.split(/\r?\n/).map(line => {
    const match = speakerLine.exec(line);
    return match ? { type: 'body', label: match[1], text: match[2] } : { type: 'body', text: line };
  });
}
