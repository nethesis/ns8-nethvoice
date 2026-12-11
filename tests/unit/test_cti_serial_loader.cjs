// Run with: node tests/unit/test_cti_serial_loader.cjs
// The "Last calls" panel of the CTI loads through createSerialLoader: one load
// at a time, the mounts that see the same reload share it, and the reloads
// asked during a load run once after it.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const file = path.resolve(__dirname, '../../nethvoice-cti/lib/serialLoader.ts');

function load() {
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'))
    .replace(/^export function /m, 'function ');
  const context = { Promise, Math };
  vm.runInNewContext(source + '\nthis.createSerialLoader = createSerialLoader;', context);
  return context.createSerialLoader;
}

// A fetch that answers when told to, and records how many run at once.
function fakeFetch() {
  const calls = [];
  let running = 0;
  let maxRunning = 0;
  const fetch = args => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    return new Promise((resolve, reject) => {
      calls.push({
        args,
        resolve: () => { running--; resolve('rows of ' + args); },
        reject: () => { running--; reject(new Error('failed ' + args)); }
      });
    });
  };
  return { fetch, calls, max: () => maxRunning };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('the two mounts of the panel share the load of the same reload', async () => {
  const f = fakeFetch();
  const loader = load()(f.fetch);
  const a = loader.load('alice|desc', 'desc', 3);
  const b = loader.load('alice|desc', 'desc', 3);
  await tick();
  assert.equal(f.calls.length, 1);
  f.calls[0].resolve();
  // results come from another vm realm: compare plain copies
  assert.deepEqual(JSON.parse(JSON.stringify(await a)), { key: 'alice|desc', data: 'rows of desc' });
  assert.equal(await b, await a);
});

test('reloads asked during a load run once after it, never at the same time', async () => {
  const f = fakeFetch();
  const loader = load()(f.fetch);
  const first = loader.load('alice|desc', 'desc', 1);
  await tick();
  // three rings end while the first load runs, each seen by both mounts
  const later = [];
  for (const seq of [2, 2, 3, 3, 4, 4]) {
    later.push(loader.load('alice|desc', 'desc', seq));
  }
  await tick();
  assert.equal(f.calls.length, 1, 'nothing starts while a load runs');
  f.calls[0].resolve();
  await first;
  await tick();
  assert.equal(f.calls.length, 2, 'one more load for all of them');
  f.calls[1].resolve();
  const results = await Promise.all(later);
  results.forEach(r => assert.equal(r.key, 'alice|desc'));
  assert.equal(f.max(), 1);
  // the reload already loaded is joined, a new one starts a load
  const again = loader.load('alice|desc', 'desc', 4);
  await tick();
  assert.equal(f.calls.length, 3, 'after the end a request loads again');
  f.calls[2].resolve();
  await again;
});

test('the last request made during a load wins and says which key it loaded', async () => {
  const f = fakeFetch();
  const loader = load()(f.fetch);
  loader.load('alice|desc', 'desc', 0);
  const asc = loader.load('alice|asc', 'asc', 0);
  const desc = loader.load('alice|desc', 'desc', 1);
  await tick();
  f.calls[0].resolve();
  await tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].args, 'desc');
  f.calls[1].resolve();
  assert.equal((await asc).key, 'alice|desc', 'the caller of asc sees that it got another key');
  assert.equal((await desc).key, 'alice|desc');
});

test('a failed load does not block the next one', async () => {
  const f = fakeFetch();
  const loader = load()(f.fetch);
  const failed = loader.load('alice|desc', 'desc', 1);
  const next = loader.load('alice|desc', 'desc', 2);
  await tick();
  f.calls[0].reject();
  await assert.rejects(failed, /failed desc/);
  await tick();
  f.calls[1].resolve();
  assert.equal((await next).data, 'rows of desc');
});
