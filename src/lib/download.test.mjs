// Downloading a project file (download.js).
//   node --test src/lib/download.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileBlob, fileName } from './download.js';

test('the name is the last part of the path', () => {
  assert.equal(fileName('data/sales.csv'), 'sales.csv');
  assert.equal(fileName('main.py'), 'main.py');
});

test('what the editor holds comes first: unsaved edits are in the download', async () => {
  let asked = false;
  const blob = await fileBlob('main.py', { text: 'print(2)\n', readRaw: async () => ((asked = true), new ArrayBuffer(1)) });
  assert.equal(await blob.text(), 'print(2)\n');
  assert.equal(asked, false);
  assert.match(blob.type, /^text\/plain/);
  assert.match((await fileBlob('nb.ipynb', { text: '{}' })).type, /^application\/x-ipynb\+json/);
});

test('a file the editor does not hold (an image, a database) comes as its bytes', async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
  const blob = await fileBlob('plot.png', { readRaw: async (p) => (p === 'plot.png' ? bytes.buffer : null) });
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
  // An empty text file is still text.
  assert.equal(await (await fileBlob('empty.txt', { text: '' })).text(), '');
});

test('says why when it cannot', async () => {
  await assert.rejects(fileBlob('gone.csv', { readRaw: async () => null }), /doesn't exist/);
  await assert.rejects(fileBlob('data.db', {}), /can't be downloaded here/);
});
