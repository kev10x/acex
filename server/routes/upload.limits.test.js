'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

function load(maxFileSize) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-limits-'));
  const saved = { size: process.env.MAX_FILE_SIZE, dir: process.env.UPLOAD_DIR };
  process.env.UPLOAD_DIR = dir;
  if (maxFileSize === undefined) delete process.env.MAX_FILE_SIZE; else process.env.MAX_FILE_SIZE = maxFileSize;
  const loaded = loadWithMocks(path.join(__dirname, 'upload.js'), {
    '../database/connection': { query: async () => ({ rows: [], insertId: 1 }) },
    '../middleware/auth': { requireAuth: (req, _res, next) => { req.user = { id: 7, role: 'lecturer' }; next(); } },
    '../services/videoProcessingService': { runVideoProcessingCycle: async () => {} }
  });
  const app = express();
  app.use(express.json());
  app.use('/upload', loaded.module);
  return {
    app,
    restore: () => {
      loaded.restore();
      for (const [key, name] of [['size', 'MAX_FILE_SIZE'], ['dir', 'UPLOAD_DIR']]) {
        if (saved[key] === undefined) delete process.env[name]; else process.env[name] = saved[key];
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('documents up to 50 MB by default; sizes in .env can carry a unit', async (t) => {
  const byDefault = load(undefined);
  t.after(byDefault.restore);
  assert.equal((await request(byDefault.app).get('/upload/test')).body.maxFileSize, '50 MB');
  byDefault.restore();

  const withUnit = load('25MB');
  assert.equal((await request(withUnit.app).get('/upload/test')).body.maxFileSize, '25 MB', '"25MB" is 25 MB, not 25 bytes');
  withUnit.restore();

  const inBytes = load(String(30 * 1024 * 1024));
  assert.equal((await request(inBytes.app).get('/upload/test')).body.maxFileSize, '30 MB');
  inBytes.restore();
});

test('a file over the limit gets a clear 413 message instead of a server error', async (t) => {
  const small = load('2KB');
  t.after(small.restore);
  const res = await request(small.app).post('/upload/multiple').attach('pdfs', Buffer.alloc(4096, 'a'), 'thesis.pdf');
  assert.equal(res.status, 413);
  assert.match(res.body.error, /^This file is larger than the 2 KB upload limit\./);
  assert.match(res.body.error, /MAX_FILE_SIZE/);
});
