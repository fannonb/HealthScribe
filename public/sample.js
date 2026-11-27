import { noteFrom } from './evaluation.js';

export const sample = {
  details: { name: 'Jordan Example', id: 'DEMO', birth: '', date: '' },
  transcript: [
    'Clinician: What brings you in today, Jordan?',
    'Jordan: I wake up worrying about everything. It started about three months ago after I lost my job. I sleep four or five hours, and I miss buses because I have trouble getting out the door.',
    'Clinician: How would you describe your mood right now?',
    'Jordan: On edge most of the day.',
    'Clinician: This is a telephone evaluation. Your speech has been clear and your responses have stayed on topic. We can talk about a therapy referral and transportation support at our next visit.',
    'Jordan: I would like help getting to appointments.',
  ].join('\n\n'),
  note: noteFrom({
    chiefComplaint: '"I wake up worrying about everything."',
    subjective: 'JORDAN describes a three-month course of pervasive worry following job loss, with curtailed sleep and difficulty leaving home in time for transportation.',
    objective: "During telephone assessment, the clinician described JORDAN’s speech as clear and responses as on topic.",
    education: 'JORDAN reports job loss approximately three months prior to the evaluation.',
    activities: 'JORDAN reports missing buses and requests assistance with transportation to appointments.',
    symptoms: { anxiety: 'Pervasive worry with curtailed sleep and difficulty leaving home on time. Severity was not documented.' },
    mentalStatus: {
      appearance: 'Not directly observed. Assessment conducted by telephone.',
      speech: 'Speech was clear.',
      mood: '"On edge most of the day."',
      thought: 'Responses remained on topic.',
    },
    recommendations: {
      mentalHealth: 'The clinician discussed revisiting a therapy referral at the next visit.',
      caseManagement: 'The clinician discussed reviewing transportation support at the next visit.',
    },
  }),
};
