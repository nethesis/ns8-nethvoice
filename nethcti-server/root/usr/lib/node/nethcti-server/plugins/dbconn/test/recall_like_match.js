const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const modulePath = path.resolve(__dirname, '../plugins/dbconn_ast_proxy.js');
const context = { exports: {}, require: () => ({}), process: { env: {} } };
vm.runInNewContext(fs.readFileSync(modulePath, 'utf8'), context, { filename: modulePath });
const { matchRecalls } = context;

// true if a call to dst is a recall of the caller, as the former statement
// "dst LIKE CONCAT('%', caller, '%')"
const isRecall = (dst, caller) => matchRecalls(
  [{ callid: 'a', caller, time1: '2026-12-02 10:00:00', queue: '6000' }],
  [{ dst, cnam: 'LT 1', calldate: '2026-12-02 10:01:00' }]
).length === 1;

// [dst, caller, result of MariaDB 11.8 with utf8mb3_general_ci and utf8mb3_uca1400_ai_ci]
const cases = [
  ['0123', '123', true], ['0123', '124', false], ['abc', 'ABC', true], ['ABC', 'b', true],
  // "_" any character, "%" any string, also empty
  ['9x9', '9_9', true], ['99', '9_9', false], ['a', '_', true], ['', '_', false],
  ['123', '%', true], ['123', '%%', true], ['', '%', true],
  ['1x2y3', '1%2%3', true], ['1x3y2', '1%2%3', false], ['aXbXc', 'a_b_c', true], ['abc', 'a%%c', true],
  // empty caller: any dst
  ['x', '', true], ['', '', true],
  // escaped wildcards and backslashes
  ['12%3', '2\\%3', true], ['1223', '2\\%3', false], ['1_3', '1\\_3', true], ['123', '1\\_3', false],
  ['%', '\\%', true], ['_', '\\_', true], ['a', '\\_', false], ['x%y', '%\\%%', true],
  ['ab\\c', 'b\\\\c', true], ['abc', 'a\\bc', true],
  // a backslash at the end of the caller escapes the closing "%"
  ['ab%', 'ab\\', true], ['ab%x', 'ab\\', false], ['abc', 'ab\\', false], ['ab\\', 'ab\\', false],
  // exact and longer
  ['39012345678', '+39012345678', false], ['+39012345678', '+39012345678', true],
  ['abc', 'abcd', false], ['abcd', 'abcd', true],
  // case and accents
  ['ÀBC', 'àbc', true], ['àbc', 'ÀBC', true], ['é', 'e', true], ['ß', 'ss', false]
];
cases.forEach(([dst, caller, expected]) => {
  assert.strictEqual(isRecall(dst, caller), expected, JSON.stringify(dst) + ' LIKE %' + JSON.stringify(caller) + '%');
});
// NULL dst never matches
assert.strictEqual(matchRecalls(
  [{ callid: 'a', caller: '%', time1: '2026-12-02 10:00:00', queue: '6000' }],
  [{ dst: null, cnam: 'LT 1', calldate: '2026-12-02 10:01:00' }]
).length, 0);
console.log('PASS: recall callers match as MySQL LIKE (' + cases.length + ' cases)');

// Many "%" and a suffix that is never found: a regular expression takes
// seconds for each row (exponential backtracking), the matcher is linear
// in the rows and at most the product of the lengths for each row.
{
  const caller = '%0'.repeat(20) + '%1';
  const lost = [];
  for (let i = 0; i < 20; i++) {
    lost.push({ callid: 'c' + i, caller: caller + '_'.repeat(i), time1: '2026-12-02 10:00:00', queue: '6000' });
  }
  const cdrs = [];
  for (let i = 0; i < 500; i++) {
    cdrs.push({ dst: '0'.repeat(80), cnam: 'LT 1', calldate: '2026-12-02 10:01:00' });
  }
  const start = Date.now();
  assert.strictEqual(matchRecalls(lost, cdrs).length, 0);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 2000, 'took ' + elapsed + ' ms');
  console.log('PASS: wildcard callers are matched without backtracking (' + elapsed + ' ms for 10000 pairs)');
}
