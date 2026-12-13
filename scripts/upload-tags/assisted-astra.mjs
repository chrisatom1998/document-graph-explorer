// Run with node_modules/.bin/vite-node from the matching app checkout.
// SET is browser-set or browser-controls-set. RUN is its completed browser
// run, including scorecard.json and tagger-policy.json. Keep JOB private.
//
// 1. Record the task SHA-256 printed by prepare. Give each independent
//    listener one blind-* directory only. For each code in codes.json,
//    present that code's .txt prompt and .wav together, one at a time.
//    Write only the resulting JSON to <code>.json alongside the audio.
// 2. Seal before looking at results and record the answer SHA-256.
// 3. Score with both digests. This never calls the API or changes the app.
//
// Optional reuse arguments after JOB identify a previously sealed run of
// the same cohort. Only identical audio AND prompt pairs share a judgment.
import { prepare, score, seal } from './assisted-astra.lib.mjs';

const [action, ...args] = process.argv.slice(2);
let result;
if (action === 'prepare' && [3, 6].includes(args.length)) result = prepare(...args);
else if (action === 'seal' && args.length === 2) result = { answersSha256: seal(...args) };
else if (action === 'score' && args.length === 6) result = score(...args);
else throw new Error([
  'Expected one command',
  '  prepare SET RUN NEW_JOB [PRIOR_JOB PRIOR_TASK_SHA PRIOR_ANSWERS_SHA]',
  '  seal JOB TASK_SHA',
  '  score SET RUN JOB TASK_SHA ANSWERS_SHA NEW_REPORT.json',
].join('\n'));
console.log(JSON.stringify(result, null, 2));
