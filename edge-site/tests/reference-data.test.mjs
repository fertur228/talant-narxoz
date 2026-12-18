import assert from 'node:assert/strict';
import test from 'node:test';
import {createReferenceLoader} from '../reference-data.js';

const backend = 'https://talant.example';
const expected = {specialties: ['Digital Engineering'], courses: [1]};

function fixture() {
  const requests = [];
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
  const client = {
    from(table) {
      const column = table === 'tn_courses' ? 'course' : 'name';
      const value = table === 'tn_courses' ? 1 : 'Digital Engineering';
      return {select(selected) {
        assert.equal(selected, column);
        return {order(sorted) {
          assert.equal(sorted, column);
          requests.push(table);
          return {data: [{[column]: value, extra: 'private test fixture'}], error: null};
        }};
      }};
    },
  };
  return {client, storage, entries, requests};
}

test('only the two academic labels persist across visits, scoped to a backend', async () => {
  const {client, entries, storage, requests} = fixture();
  const read = () => storage;
  const first = createReferenceLoader(client, backend, read);
  for (const value of await Promise.all([first(), first()])) assert.deepEqual(value, expected);
  const [[, raw]] = entries;
  assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['courses', 'savedAt', 'specialties']);
  assert.ok(!raw.includes('private test fixture'));
  assert.deepEqual(await createReferenceLoader(client, backend, read)(), expected);
  assert.deepEqual(requests, ['tn_specialties', 'tn_courses']);
  await createReferenceLoader(client, 'https://other.example', read)();
  assert.equal(requests.length, 4);
  assert.equal(entries.size, 2);
});

test('stale, malformed and oversized records are discarded and refreshed', async () => {
  const {client, storage, entries, requests} = fixture();
  const load = createReferenceLoader(client, backend, () => storage);
  await load();
  const [key] = entries.keys();
  const now = Date.now();
  for (const bad of [
    'invalid json', ' '.repeat(65537),
    JSON.stringify({...expected, savedAt: now - 86400000}),
    JSON.stringify({...expected, savedAt: now + 86400000}),
    JSON.stringify({...expected, savedAt: String(now)}),
    JSON.stringify({...expected, savedAt: now, courses: ['1']}),
    JSON.stringify({...expected, savedAt: now, specialties: [null]}),
  ]) {
    entries.set(key, bad);
    const before = requests.length;
    assert.deepEqual(await load(), expected);
    assert.equal(requests.length - before, 2);
    assert.notEqual(entries.get(key), bad);
  }
});

test('denied storage and exceeded quota still allow loading and network failures can be retried', async () => {
  const {client, storage, entries} = fixture();
  const denied = () => { throw new Error('Access denied'); };
  assert.deepEqual(await createReferenceLoader(client, backend, denied)(), expected);
  storage.setItem = () => { throw new Error('Quota exceeded'); };
  assert.deepEqual(await createReferenceLoader(client, backend, () => storage)(), expected);
  const failure = new Error('Offline');
  const unstable = {from: () => ({select: () => ({order: () => ({error: failure})})})};
  const load = createReferenceLoader(unstable, backend, () => storage);
  await assert.rejects(load, failure);
  assert.equal(entries.size, 0);
  unstable.from = client.from;
  assert.deepEqual(await load(), expected);
});
