// node --test src/runtime/ipad/packages.test.mjs
// Package names on iPad: names as code imports them, notebooks, namespaces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { didYouMean, importKey, packageNames, scanImports, scanNotebookImports } from './packages.js';

test('a name as code imports it installs its package', () => {
  const { specs, notes } = packageNames(['sklearn', 'PIL', 'cv2>=4', 'numpy', 'crypto', 'Crypto', 'serial']);
  assert.deepEqual(specs, ['scikit-learn', 'pillow', 'opencv-python>=4', 'numpy', 'crypto', 'pycryptodome', 'pyserial']);
  assert.equal(notes[0], 'sklearn is the name you import; the package is scikit-learn.');
});

test('namespace imports are known by two parts', () => {
  assert.equal(importKey('google.protobuf.message'), 'google.protobuf');
  assert.equal(importKey('numpy.linalg'), 'numpy');
  const found = scanImports('import numpy as np\nfrom google.protobuf import message\nfrom sklearn.linear_model import LinearRegression\n');
  assert.deepEqual(
    found.map((f) => [f.module, f.top, f.line]),
    [['numpy', 'numpy', 1], ['google.protobuf', 'google', 2], ['sklearn', 'sklearn', 3]]
  );
});

test("a notebook's imports, cell by cell", () => {
  const nb = JSON.stringify({
    cells: [
      { cell_type: 'markdown', source: ['import nothing'] },
      { cell_type: 'code', source: ['%matplotlib inline\n', 'import pandas as pd\n'] },
      { cell_type: 'code', source: '!pip install tabulate\nfrom tabulate import tabulate' },
    ],
  });
  assert.deepEqual(
    scanNotebookImports(nb).map((f) => [f.module, f.line]),
    [['pandas', 'cell 2'], ['tabulate', 'cell 3']]
  );
  assert.deepEqual(scanNotebookImports('not json'), []);
});

test('a misspelt package gets a suggestion, as on the desktop', () => {
  assert.equal(didYouMean('sklean'), 'Did you mean scikit-learn (imported as sklearn)?');
  assert.equal(didYouMean('pnadas'), 'Did you mean pandas?');
  assert.equal(didYouMean('matplotlip==3.8'), 'Did you mean matplotlib?');
  assert.equal(didYouMean('seaborne'), 'Did you mean seaborn?');
  assert.equal(didYouMean('beautifulsoup'), 'Did you mean beautifulsoup4?');
  for (const name of ['numpy', 'sklearn', 'zzqx', 're']) assert.equal(didYouMean(name), '', name);
});
