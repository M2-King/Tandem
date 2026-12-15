// Making a .zip of project files (zip.js).
//   node --test src/lib/zip.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, filesIn, makeZip, zipName } from './zip.js';

// Reads a zip back with nothing but its central directory (as unzip does).
function readZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packed = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + packed);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out[name] = { data, method };
    at += 46 + nameLen;
  }
  return out;
}

test('crc32 is the usual one', () => {
  const bytes = new TextEncoder().encode('The quick brown fox jumps over the lazy dog');
  assert.equal(crc32(bytes), zlib.crc32(bytes));
  assert.equal(crc32(new Uint8Array()), 0);
});

test('text and bytes, folders kept, compressed where it helps', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const csv = 'a,b\n' + '1,2\n'.repeat(500);
  const blob = await makeZip([
    { name: 'main.py', data: 'print("hi")\n' },
    { name: 'data/sales.csv', data: csv },
    { name: 'img/logo.png', data: png },
    { name: 'notes/café ☕.txt', data: 'é' },
  ]);
  assert.equal(blob.type, 'application/zip');
  const files = readZip(Buffer.from(await blob.arrayBuffer()));
  assert.deepEqual(Object.keys(files), ['main.py', 'data/sales.csv', 'img/logo.png', 'notes/café ☕.txt']);
  assert.equal(files['main.py'].data.toString(), 'print("hi")\n');
  assert.equal(files['data/sales.csv'].data.toString(), csv);
  assert.equal(files['data/sales.csv'].method, 8, 'a long text file is deflated');
  assert.deepEqual([...files['img/logo.png'].data], [...png]);
  assert.equal(files['notes/café ☕.txt'].data.toString(), 'é');
});

test('Python’s zipfile reads it too (what people will open it with)', async (t) => {
  let python = null;
  for (const p of ['python3', 'python']) {
    try {
      execFileSync(p, ['--version'], { stdio: 'ignore' });
      python = p;
      break;
    } catch {}
  }
  if (!python) return t.skip('no Python here');
  const blob = await makeZip([{ name: 'a/b.txt', data: 'x'.repeat(1000) }, { name: 'c.py', data: 'print(1)\n' }]);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zip-test-')), 'out.zip');
  fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
  const listed = execFileSync(python, ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(",".join(z.namelist()), len(z.read("a/b.txt")))', file], { encoding: 'utf8' });
  assert.equal(listed.trim(), 'a/b.txt,c.py 1000');
});

test('a choice of files and folders', () => {
  const all = ['main.py', 'data/a.csv', 'data/raw/b.csv', 'database.db', 'notes.txt'];
  assert.deepEqual(filesIn(['data'], all), ['data/a.csv', 'data/raw/b.csv']);
  assert.deepEqual(filesIn(['data/', 'main.py', './notes.txt'], all), ['main.py', 'data/a.csv', 'data/raw/b.csv', 'notes.txt']);
  assert.deepEqual(filesIn(['nope'], all), []);
});

test('the zip’s name', () => {
  assert.equal(zipName('bundle'), 'bundle.zip');
  assert.equal(zipName('Bundle.ZIP'), 'Bundle.ZIP');
  assert.equal(zipName('../x/y.zip'), 'y.zip');
  assert.equal(zipName('', 'My Project'), 'My Project.zip');
});
