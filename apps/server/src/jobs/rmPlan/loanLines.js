'use strict';

// Four extra focus lines the leadership asked for: loan lead generation, Mudra loan, DRA recovery, irregular account recovery.
// TARA holds no count or commission for these, so there is no rupee target: each working day ONE line is the "loan line of the day" (they take turns),
// and about LOANS_PER_DAY calls across all RMs carry that line as an extra ask. The RM records the count in the call outcome; after two weeks the target is set from it.
const LOANS_PER_DAY = 20;
const LINES = [
  { key: 'loan_lead', name: 'Loan lead generation', ask: 'Ask for the names of customers who need a loan, and pass each lead to the branch.', opening: 'Aapke yahan kisi grahak ko loan ki zaroorat ho to unka naam batayein, hum branch tak pahunchayenge.' },
  { key: 'mudra', name: 'Mudra loan', ask: 'Find small shop owners near the CSP who can take a Mudra loan, and help the CSP bring them in.', opening: 'Aas-paas ke chhote dukandaar jo Mudra loan le sakte hain, unko aap batayein, hum madad karenge.' },
  { key: 'dra', name: 'DRA recovery', ask: 'Ask how many overdue loan accounts the CSP is helping recover this week, and what is stopping the rest.', opening: 'Is hafte DRA recovery mein kitne khate mein aap madad kar paye, aur kahan dikkat aa rahi hai?' },
  { key: 'irregular', name: 'Irregular account recovery', ask: 'Ask the CSP to bring in customers whose loan account has gone irregular, before it turns into a bad account.', opening: 'Jinke loan khate irregular ho gaye hain, unko branch laane mein aap madad kar sakte hain, bad khata hone se pehle.' },
];

// The line for a date: lines take turns across the month's working days. Not a working day -> null.
function lineFor(planDate, workingDays) {
  const i = workingDays.indexOf(planDate);
  return i < 0 ? null : LINES[i % LINES.length];
}

// How many of one RM's calls carry the line today: the day's total split across the RMs that are working, at least one.
const perRm = (rmCount) => Math.max(1, Math.ceil(LOANS_PER_DAY / Math.max(1, rmCount)));

module.exports = { LINES, LOANS_PER_DAY, lineFor, perRm };
