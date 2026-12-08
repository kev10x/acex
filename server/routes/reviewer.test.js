'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

test('a lecturer sets the reviewer name used on annotations; empty goes back to the account name', async (t) => {
  const users = { 7: { name: 'Ada Nkosi', reviewer_name: null } };
  const query = async (sql, params) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT name, reviewer_name FROM users')) return { rows: users[params[0]] ? [users[params[0]]] : [] };
    if (q.startsWith('UPDATE users SET reviewer_name = ?')) { users[params[1]].reviewer_name = params[0]; return { rows: [] }; }
    throw new Error(`Unexpected SQL: ${q}`);
  };
  const connection = { '../database/connection': { query } };
  const service = loadWithMocks(path.join(__dirname, '..', 'services', 'reviewerService.js'), connection);
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'reviewer.js'), {
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { id: 7, role: 'lecturer' }; next(); },
      requireRoles: () => (_req, _res, next) => next()
    },
    '../services/reviewerService': service.module
  });
  t.after(() => { restore(); service.restore(); });
  const app = express();
  app.use(express.json());
  app.use('/reviewer', router);

  assert.deepEqual((await request(app).get('/reviewer')).body, { success: true, reviewer_name: null, default_name: 'Ada Nkosi', effective: 'Ada Nkosi' });
  const saved = await request(app).post('/reviewer').send({ reviewer_name: '  Dr A.\n Nkosi  ' });
  assert.equal(saved.body.effective, 'Dr A. Nkosi', 'trimmed, one line');
  assert.equal(await service.module.reviewerNameFor(7), 'Dr A. Nkosi');
  assert.equal((await request(app).post('/reviewer').send({ reviewer_name: '' })).body.effective, 'Ada Nkosi');
  assert.equal(users[7].reviewer_name, null);
  assert.equal((await request(app).post('/reviewer').send({ reviewer_name: 5 })).status, 400);
  assert.equal(await service.module.reviewerNameFor(null), 'Reviewer', 'no user: a neutral name');
});
