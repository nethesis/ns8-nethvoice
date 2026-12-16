// SPDX-License-Identifier: GPL-3.0-or-later
// The Recordings page asks before an upload overwrites a recording, but it checks the name before the upload,
// and the server cleans it ("però.wav" becomes "pero"). freepbx-recordings-upload-name-conflict.patch checks
// the name the server returns against the saved recordings and the files of the recording being edited, and
// discards the upload when the answer is no. Runs the patched callbacks from the patch itself.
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
assert.equal(hunks.length, 3, 'the patch changes the add and done callbacks and adds discardUpload');

function between(code, from, to, label) {
  const start = code.indexOf(from);
  const end = code.indexOf(to, start);
  assert.ok(start !== -1 && end !== -1, `${label} is in the patch`);
  return code.slice(start, end + to.length);
}

// add: the part of the callback that checks one file, from the name to the end of the conflict check.
const addBody = between(hunks[0], 'var s = ', '\n\t\t\t}\n\t\t});', 'the add check').replace(/\n\t\t}\);$/, '');
// done: the success branch.
const doneBody = `${between(hunks[1], 'if(data.result.status) {', 'alert(data.result.message);', 'the done callback')}\n}`;
const discardBody = between(hunks[2], 'function discardUpload(file) {', '\n}', 'discardUpload');

// A small stand-in for the page: the file list, the saved recordings, jQuery and the upstream addFile().
function page({ saved = [], files = [], replace = null, answers = [] } = {}) {
  const state = { asked: 0, posts: [], files: files.map((file) => ({ ...file, classes: new Set() })), answers: [...answers] };
  if (replace !== null) { state.files[replace].classes.add('replace'); }
  const entry = (file) => ({
    data: (key) => file[key],
    addClass: (name) => { file.classes.add(name); },
  });
  const collection = (items) => ({
    length: items.length,
    filter: (callback) => collection(items.filter((item) => callback.call(item))),
    first: () => collection(items.slice(0, 1)),
    data: (key) => items[0].data(key),
    addClass: (name) => { items.forEach((item) => item.addClass(name)); },
  });
  const $ = (selector) => {
    if (selector === undefined) { return collection([]); }
    if (selector === '.replace') { return collection(state.files.filter((file) => file.classes.has('replace')).map(entry)); }
    if (selector === '#files li') { return collection(state.files.map(entry)); }
    if (typeof selector === 'object') { return selector; }
    throw new Error(`unexpected selector ${selector}`);
  };
  $.post = (url, body) => { state.posts.push({ url, ...body }); };
  const addFile = (name, filenames, languages, temp) => {
    const target = state.files.find((file) => file.classes.has('replace'));
    if (target) {
      target.filenames = { ...target.filenames, it: filenames.it };
      target.temporary = { ...target.temporary, it: temp ? 1 : 0 };
      if (!target.languages.includes('it')) { target.languages = [...target.languages, 'it']; }
      target.classes.delete('replace');
    } else {
      state.files.push({ name, filenames, languages, temporary: { it: temp ? 1 : 0 }, classes: new Set() });
    }
  };
  const sysRecConflict = (name) => saved.includes(name);
  const confirm = () => { state.asked += 1; return state.answers.length ? state.answers.shift() : true; };
  const discardUpload = new Function('$', `${discardBody}\nreturn discardUpload;`)($);
  const scope = ['$', 'sysRecConflict', 'confirm', 'addFile', 'discardUpload', 'language', 'conflictMessage'];
  const args = [$, sysRecConflict, confirm, addFile, discardUpload, 'it', 'overwrite?'];
  // A thrown 'skip' stands for the return false that stops the upload in add.
  const add = new Function(...scope, 'data', 'v', `var submit = true;\n${addBody.replace('return false;', "throw 'skip';")}\nreturn submit;`);
  const done = new Function(...scope, 'data', doneBody);
  state.upload = (original, filename, localfilename) => {
    const data = {};
    try {
      add(...args, data, { name: original });
    } catch (error) {
      if (error === 'skip') { return false; }
      throw error;
    }
    data.result = { status: true, filename, localfilename };
    done(...args, data);
    return true;
  };
  return state;
}

const deleted = (state) => state.posts.map((post) => JSON.parse(post.filenames).temp);

// Saved recordings.
let p = page({ saved: ['custom/pero'], answers: [false] });
p.upload('però.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 1, 'a cleaned name that matches a saved recording asks');
assert.equal(p.files.length, 0, 'declining keeps the saved recording');
assert.deepEqual(deleted(p), ['pero-1.wav'], 'declining discards the upload');

p = page({ saved: ['custom/pero'] });
p.upload('però.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 1, 'a cleaned name that matches a saved recording asks once');
assert.deepEqual(p.files.map((file) => file.name), ['custom/pero'], 'confirming adds the file');
assert.deepEqual(deleted(p), [], 'confirming keeps the upload');

p = page({ saved: ['custom/pero'] });
p.upload('pero.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 1, 'a name confirmed before the upload is not asked twice');
assert.equal(p.files.length, 1, 'a name confirmed before the upload is added');

p = page({ saved: ['custom/pero'], answers: [false] });
assert.equal(p.upload('pero.wav', 'pero', 'pero-1.wav'), false, 'declining before the upload stops it, as before');

p = page();
p.upload('però.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 0, 'a name without conflict is not asked');
assert.equal(p.files.length, 1, 'a name without conflict is added');

// Files of the recording being edited, not saved yet, in both upload orders.
for (const [first, second] of [['lunedi.wav', 'lunedì.wav'], ['lunedì.wav', 'lunedi.wav']]) {
  p = page({ answers: [false] });
  p.upload(first, 'lunedi', 'lunedi-1.wav');
  p.upload(second, 'lunedi', 'lunedi-2.wav');
  assert.equal(p.asked, 1, `${second} after ${first} asks`);
  assert.equal(p.files.length, 1, `${second} after ${first} does not add a second custom/lunedi`);
  assert.equal(p.files[0].filenames.it, 'lunedi-1.wav', 'declining keeps the first file');
  assert.deepEqual(deleted(p), ['lunedi-2.wav'], 'declining discards the second upload');

  p = page();
  p.upload(first, 'lunedi', 'lunedi-1.wav');
  p.upload(second, 'lunedi', 'lunedi-2.wav');
  assert.equal(p.asked, 1, `${second} after ${first} asks once`);
  assert.equal(p.files.length, 1, 'confirming replaces the file in the list');
  assert.equal(p.files[0].filenames.it, 'lunedi-2.wav', 'confirming keeps the second file');
  assert.deepEqual(deleted(p), ['lunedi-1.wav'], 'confirming discards the replaced upload');
}

// A saved file of this recording: confirmed before the upload, replaced without a second question.
p = page({ saved: ['custom/pero'], files: [{ name: 'custom/pero', filenames: { it: 'custom/pero.wav' }, temporary: { it: 0 }, languages: ['it'] }] });
p.upload('pero.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 1, 'a file of this recording confirmed before the upload is not asked twice');
assert.equal(p.files.length, 1, 'the file of this recording is replaced, not added twice');
assert.equal(p.files[0].filenames.it, 'pero-1.wav', 'the file of this recording plays the upload');
assert.deepEqual(deleted(p), [], 'a saved file is never discarded');

// The same name in another language only adds this language.
p = page({ files: [{ name: 'custom/pero', filenames: { en: 'pero-en.wav' }, temporary: { en: 1 }, languages: ['en'] }] });
p.upload('però.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 0, 'a file of this recording in another language is not asked');
assert.equal(p.files.length, 1, 'the language is added to the file of this recording');
assert.deepEqual(p.files[0].filenames, { en: 'pero-en.wav', it: 'pero-1.wav' }, 'both languages are kept');
assert.deepEqual(deleted(p), [], 'the other language is not discarded');

// The same name in another language of this recording, and saved in this language: still asks.
p = page({ saved: ['custom/pero'], answers: [false], files: [{ name: 'custom/pero', filenames: { en: 'pero-en.wav' }, temporary: { en: 1 }, languages: ['en'] }] });
p.upload('però.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 1, 'a saved recording in this language asks even when this recording has the name in another language');
assert.deepEqual(p.files[0].filenames, { en: 'pero-en.wav' }, 'declining keeps the other language and the saved recording');
assert.deepEqual(deleted(p), ['pero-1.wav'], 'declining discards the upload');

// Explicit replace mode is left as it was.
p = page({ saved: ['custom/pero'], files: [{ name: 'custom/martedi', filenames: { it: 'martedi-1.wav' }, temporary: { it: 1 }, languages: ['it'] }], replace: 0 });
p.upload('però.wav', 'pero', 'pero-1.wav');
assert.equal(p.asked, 0, 'replace mode is not asked again');
assert.equal(p.files[0].filenames.it, 'pero-1.wav', 'replace mode replaces the chosen file');

const containerfile = fs.readFileSync(path.join(__dirname, '../Containerfile'), 'utf8');
assert.match(containerfile, /patch --batch --fuzz=0 -p1 -d \/var\/www\/html\/freepbx\/admin\/modules\/recordings < \/tmp\/nethvoice-core-patches\/freepbx-recordings-upload-name-conflict\.patch && \\/,
  'the patch must be applied to the Recordings module, failing the build when it does not apply');

console.log('PASS: the Recordings page asks before an upload overwrites another file, and discards declined uploads');
