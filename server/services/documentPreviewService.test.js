'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { sendDocumentPreview } = require('./documentPreviewService');

const appFor = (options) => {
  const app = express();
  app.get('/preview', (req, res) => sendDocumentPreview(res, options));
  return app;
};

test('a PDF is streamed inline; other documents are sent as text, extracted when not stored', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pdf = path.join(dir, 'a.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4 test');
  const docx = path.join(dir, 'b.docx');
  fs.writeFileSync(docx, 'binary');

  const pdfRes = await request(appFor({ filePath: pdf, filename: 'Thesis "final".pdf' })).get('/preview');
  assert.equal(pdfRes.status, 200);
  assert.match(pdfRes.headers['content-type'], /application\/pdf/);
  assert.match(pdfRes.headers['content-disposition'], /^inline; filename="Thesis final.pdf"$/);
  assert.equal(pdfRes.headers['cache-control'], 'private, no-store');

  const stored = await request(appFor({ filePath: docx, filename: 'b.docx', extractedText: 'Chapter 1 Introduction' })).get('/preview');
  assert.deepEqual(stored.body, { kind: 'text', filename: 'b.docx', text: 'Chapter 1 Introduction', truncated: false });

  let extracted = 0;
  const fresh = await request(appFor({ filePath: docx, filename: 'b.docx', extractedText: '', extract: async () => { extracted += 1; return 'Fresh text'; } })).get('/preview');
  assert.equal(fresh.body.text, 'Fresh text');
  assert.equal(extracted, 1);

  assert.equal((await request(appFor({ filePath: path.join(dir, 'gone.pdf'), filename: 'gone.pdf' })).get('/preview')).status, 404);
  assert.equal((await request(appFor({ filePath: docx, filename: 'b.docx', extract: async () => '' })).get('/preview')).status, 422);
  assert.equal((await request(appFor({ filePath: path.join(dir, 'gone.docx'), filename: 'gone.docx' })).get('/preview')).status, 404);
});
