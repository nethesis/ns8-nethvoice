// SPDX-License-Identifier: GPL-3.0-or-later
// The Recordings page asks before an upload overwrites a recording, but it checks the name before the upload,
// and the server cleans it ("però.wav" becomes "pero"). freepbx-recordings-upload-name-conflict.patch checks
// the name the server returns as well. Runs the patched upload callback from the patch itself.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const patch = fs.readFileSync(path.join(__dirname, '../patches/freepbx-recordings-upload-name-conflict.patch'), 'utf8');
assert.ok(patch.startsWith('--- a/assets/js/recordings.js\n+++ b/assets/js/recordings.js\n'), 'the patch targets the Recordings page script');

// The code after the patch, one string per hunk: context and added lines.
const hunks = patch.split(/^@@[^\n]*\n/m).slice(1).map((hunk) => hunk.split('\n')
  .filter((line) => line[0] === ' ' || line[0] === '+')
  .map((line) => line.slice(1))
  .join('\n'));
assert.equal(hunks.length, 2, 'the patch changes the add and done callbacks');

const add = hunks[0];
assert.ok(add.indexOf('data.checkedName = "custom/"+s;') !== -1, 'add remembers the name it checks');
assert.ok(add.indexOf('data.checkedName') < add.indexOf('sysRecConflict("custom/"+s)'), 'add remembers the name before it asks');

const start = hunks[1].indexOf('if(data.result.status) {');
const end = hunks[1].indexOf('alert(data.result.message);');
assert.ok(start !== -1 && end !== -1, 'the done callback is in the patch');
const body = `${hunks[1].slice(start, end)}alert(data.result.message);\n}`;

function upload({ checkedName, filename, conflicts = [], replace = false, answer = true }) {
  const asked = [];
  const added = [];
  const done = new Function('data', '$', 'sysRecConflict', 'confirm', 'addFile', 'alert', 'language', 'conflictMessage', body);
  done(
    { checkedName, result: { status: true, filename, localfilename: `${filename}-1.wav` } },
    () => ({ length: replace ? 1 : 0 }),
    (name) => conflicts.includes(name),
    (message) => { asked.push(message); return answer; },
    (name, paths, languages) => added.push({ name, paths, languages }),
    (message) => { throw new Error(message); },
    'it',
    'overwrite?',
  );
  return { asked, added };
}

let result = upload({ checkedName: 'custom/però', filename: 'pero', conflicts: ['custom/pero'], answer: false });
assert.equal(result.asked.length, 1, 'a cleaned name that matches another recording asks again');
assert.equal(result.added.length, 0, 'declining keeps the other recording');

result = upload({ checkedName: 'custom/però', filename: 'pero', conflicts: ['custom/pero'], answer: true });
assert.equal(result.asked.length, 1, 'a cleaned name that matches another recording asks again');
assert.deepEqual(result.added, [{ name: 'custom/pero', paths: { it: 'pero-1.wav' }, languages: ['it'] }], 'confirming adds the file');

result = upload({ checkedName: 'custom/pero', filename: 'pero', conflicts: ['custom/pero'] });
assert.equal(result.asked.length, 0, 'a name confirmed before the upload is not asked twice');
assert.equal(result.added.length, 1, 'a name confirmed before the upload is added');

result = upload({ checkedName: 'custom/però', filename: 'pero', conflicts: [] });
assert.equal(result.asked.length, 0, 'a name without conflict is not asked');
assert.equal(result.added.length, 1, 'a name without conflict is added');

result = upload({ checkedName: 'custom/però', filename: 'pero', conflicts: ['custom/pero'], replace: true });
assert.equal(result.asked.length, 0, 'replace mode is not asked again');
assert.equal(result.added.length, 1, 'replace mode adds the file');

const containerfile = fs.readFileSync(path.join(__dirname, '../Containerfile'), 'utf8');
assert.match(containerfile, /patch --batch --fuzz=0 -p1 -d \/var\/www\/html\/freepbx\/admin\/modules\/recordings < \/tmp\/nethvoice-core-patches\/freepbx-recordings-upload-name-conflict\.patch && \\/,
  'the patch must be applied to the Recordings module, failing the build when it does not apply');

console.log('PASS: the Recordings page asks before an upload overwrites another recording');
