'use strict';

/**
 * Revision tracker management: editing a series, deleting one revision, and chapters
 * (each chapter with its own drafts).
 *
 * Run:  node --test server/routes/revisions.manage.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revisions-manage-'));
  process.env.UPLOAD_DIR = dir;
  const file = (name) => { const p = path.join(dir, name); fs.writeFileSync(p, 'x'); return p; };
  const db = {
    series: [{ id: 3, user_id: 7, rubric_id: 8, name: 'Thesis', student_name: 'Pat Lee', student_user_id: null }],
    rubrics: [{ id: 8, user_id: 7, name: 'Thesis rubric', total_points: 100, criteria: '[]' }, { id: 9, user_id: 7, name: 'Chapter rubric', total_points: 50, criteria: '[]' }, { id: 10, user_id: 99 }],
    students: [{ id: 55, name: 'Pat Lee', organisation_id: 1 }, { id: 56, name: 'Sam Moyo', organisation_id: 1 }],
    tracks: [],
    revisions: [
      { id: 41, series_id: 3, revision_number: 1, track_id: null, assignment_id: 71, marking_result_id: 501, comparison_json: null, status: 'completed' },
      { id: 42, series_id: 3, revision_number: 2, track_id: null, assignment_id: 72, marking_result_id: 502, comparison_json: '{"narrative_summary":"x"}', status: 'completed' }
    ],
    assignments: [{ id: 71, file_path: file('a.txt'), filename: 'v1.txt' }, { id: 72, file_path: file('b.txt'), filename: 'v2.txt' }],
    deletedMarking: [],
    healUpdates: []
  };
  let nextId = 900;
  const trackFilter = (sql, params, offset) => {
    if (sql.includes('rv.track_id IS NULL')) return (r) => r.track_id == null;
    if (sql.includes('rv.track_id = ?')) return (r) => r.track_id === params[offset];
    return () => true;
  };
  const query = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT * FROM revision_series WHERE id = ? AND user_id = ?') || q.startsWith('SELECT id FROM revision_series WHERE id = ? AND user_id = ?') || q.startsWith('SELECT rs.id FROM revision_series rs WHERE rs.id = ? AND rs.user_id = ?')) {
      return db.series.filter((s) => s.id === params[0] && s.user_id === params[1]);
    }
    if (q.startsWith('SELECT id FROM rubrics WHERE id = ? AND user_id = ?')) return db.rubrics.filter((r) => r.id === params[0] && r.user_id === params[1]);
    if (q.startsWith("SELECT id, organisation_id FROM users WHERE role = 'student'")) return db.students.filter((s) => s.name.toLowerCase() === String(params[0]).toLowerCase());
    if (q.startsWith('UPDATE revision_series SET name = ?')) { Object.assign(db.series.find((s) => s.id === params[4]), { name: params[0], student_name: params[1], rubric_id: params[2], student_user_id: params[3] }); return {}; }
    // Chapters
    if (q.startsWith('SELECT id, name, position FROM revision_tracks WHERE series_id = ?')) return db.tracks.filter((t) => t.series_id === params[0]);
    if (q.startsWith('SELECT id, name FROM revision_tracks WHERE series_id = ? AND id <> ?')) return db.tracks.filter((t) => t.series_id === params[0] && t.id !== params[1]);
    if (q.startsWith('SELECT id FROM revision_tracks WHERE id = ? AND series_id = ?')) return db.tracks.filter((t) => t.id === params[0] && t.series_id === params[1]);
    if (q.startsWith('INSERT INTO revision_tracks')) { const id = nextId++; db.tracks.push({ id, series_id: params[0], name: params[1], position: params[2] }); return { insertId: id, rows: [{ id }] }; }
    if (q.startsWith('UPDATE revision_tracks SET name = ?')) { db.tracks.find((t) => t.id === params[1]).name = params[0]; return {}; }
    if (q.startsWith('DELETE FROM revision_tracks')) { db.tracks = db.tracks.filter((t) => t.id !== params[0]); return {}; }
    // Revisions
    if (q.startsWith('SELECT rv.id, rv.revision_number, rv.track_id, rv.marking_result_id, rv.assignment_id, a.file_path')) {
      return db.revisions.filter((r) => r.series_id === params[0] && r.revision_number === params[1])
        .map((r) => ({ ...r, file_path: db.assignments.find((a) => a.id === r.assignment_id)?.file_path }));
    }
    if (q.startsWith('SELECT rv.id, rv.marking_result_id, rv.assignment_id, a.file_path')) {
      return db.revisions.filter((r) => r.series_id === params[0] && r.track_id === params[1])
        .map((r) => ({ ...r, file_path: db.assignments.find((a) => a.id === r.assignment_id)?.file_path }));
    }
    if (q.startsWith('SELECT rv.id FROM revision_submissions rv WHERE rv.series_id = ? AND rv.revision_number > ?')) {
      const match = trackFilter(q, params, 2);
      return db.revisions.filter((r) => r.series_id === params[0] && r.revision_number > params[1] && match(r)).sort((a, b) => a.revision_number - b.revision_number).slice(0, 1);
    }
    if (q.startsWith('DELETE FROM revision_submissions')) { db.revisions = db.revisions.filter((r) => r.id !== params[0]); return {}; }
    if (q.startsWith('DELETE FROM marking_results')) { db.deletedMarking.push(params[0]); return {}; }
    if (q.startsWith('DELETE FROM assignments')) { db.assignments = db.assignments.filter((a) => a.id !== params[0]); return {}; }
    if (q.startsWith('UPDATE revision_submissions SET comparison_json = NULL')) { db.revisions.find((r) => r.id === params[0]).comparison_json = null; return {}; }
    if (q.startsWith('SELECT MAX(revision_number)')) return [{ max_number: Math.max(0, ...db.revisions.filter((r) => r.series_id === params[0]).map((r) => r.revision_number)) }];
    if (q.startsWith('INSERT INTO assignments')) { const id = nextId++; db.assignments.push({ id, file_path: params[1], filename: params[0] }); return { insertId: id, rows: [{ id }] }; }
    if (q.startsWith('INSERT INTO revision_submissions')) {
      const id = nextId++;
      db.revisions.push({ id, series_id: params[0], revision_number: params[1], assignment_id: params[2], track_id: params[8], status: 'processing' });
      return { insertId: id, rows: [{ id }] };
    }
    if (q.startsWith('SELECT id FROM revision_series WHERE id = ? AND student_user_id = ?')) return db.series.filter((x) => x.id === params[0] && x.student_user_id === params[1]);
    if (q.startsWith('SELECT a.filename, a.file_path, a.extracted_text FROM revision_submissions rv')) {
      const r = db.revisions.find((x) => x.series_id === params[0] && x.revision_number === params[1]);
      const a = r && db.assignments.find((x) => x.id === r.assignment_id);
      return a ? [{ filename: a.filename, file_path: a.file_path, extracted_text: 'Draft text of ' + a.filename }] : [];
    }
    // Self-healing
    if (q.startsWith('SELECT rv.id, rv.series_id, rv.revision_number, rv.assignment_id, rv.check_type, rv.status, rv.error_message')) {
      return params[0] === 1 ? (db.healRows || []) : [];
    }
    if (q.startsWith("UPDATE revision_submissions SET status = 'failed', error_message = ?")) { db.healUpdates.push(['failed', params[1]]); return {}; }
    if (q.startsWith("UPDATE revision_submissions SET status = 'processing', error_message = NULL, auto_retries")) { db.healUpdates.push(['retry', params[0]]); return {}; }
    if (q.startsWith('SELECT id, role, organisation_id, department_id FROM users WHERE id = ?')) return [{ id: params[0], role: 'lecturer', organisation_id: 1 }];
    // Detail
    if (q.startsWith('SELECT rs.*, r.name AS rubric_name, r.total_points, r.criteria')) {
      return db.series.filter((s) => s.id === params[0] && s.user_id === params[1]).map((s) => ({ ...s, rubric_name: 'Thesis rubric', total_points: 100, criteria: '[]' }));
    }
    if (q.startsWith('SELECT rv.id, rv.revision_number, rv.progress_score')) {
      return db.revisions.filter((r) => r.series_id === params[0]).sort((a, b) => a.revision_number - b.revision_number)
        .map((r) => ({ ...r, filename: 'x.txt', status: 'completed' }));
    }
    return [];
  };
  const started = [];
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'revisions.js'), {
    '../database/connection': { query, rowsOf: (r) => (Array.isArray(r) ? r : r?.rows || []), firstRow: (r) => (Array.isArray(r) ? r[0] : r?.rows?.[0]) || null },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { id: 7, role: 'lecturer', organisation_id: 1 }; next(); },
      requireRoles: () => (_req, _res, next) => next(),
      normalizeRole: (role) => role
    },
    // Uploads start background marking; not needed here.
    '../services/documentExtractService': { extractTextFromDocument: async () => { started.push('extract'); throw new Error('not in this test'); } }
  });
  const app = express();
  app.use(express.json());
  app.use('/revisions', router);
  return { app, db, router, restore: () => { restore(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a series can be renamed, given another student (re-linked by name) and another rubric', async (t) => {
  const { app, db, restore } = setup();
  t.after(restore);
  const post = (url, body) => request(app).post(url).send(body);

  let res = await post('/revisions/3/update', { name: 'PhD thesis', link_student: true });
  assert.equal(res.status, 200);
  assert.deepEqual([db.series[0].name, db.series[0].student_user_id], ['PhD thesis', 55], 'linked to the student account found by name');
  assert.equal(res.body.series.student_linked, true);

  res = await post('/revisions/3/update', { student_name: 'Sam Moyo', rubric_id: 9 });
  assert.deepEqual([db.series[0].student_name, db.series[0].student_user_id, db.series[0].rubric_id], ['Sam Moyo', 56, 9], 'a new student is re-linked');

  res = await post('/revisions/3/update', { link_student: false });
  assert.equal(db.series[0].student_user_id, null, 'unlinked');

  assert.equal((await post('/revisions/3/update', { rubric_id: 10 })).status, 404, "someone else's rubric");
  assert.equal((await post('/revisions/3/update', { name: '  ' })).status, 400);
  assert.equal((await post('/revisions/4/update', { name: 'x' })).status, 404);
});

test('deleting a revision removes its marking and file and clears the next draft\'s comparison', async (t) => {
  const { app, db, restore } = setup();
  t.after(restore);
  const filePath = db.assignments[0].file_path;
  const res = await request(app).post('/revisions/3/revisions/1/delete');
  assert.equal(res.status, 200);
  assert.deepEqual(db.revisions.map((r) => r.revision_number), [2]);
  assert.deepEqual(db.deletedMarking, [501]);
  assert.equal(db.assignments.some((a) => a.id === 71), false);
  assert.equal(db.revisions[0].comparison_json, null, 'revision 2 was compared with the deleted one');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fs.existsSync(filePath), false);
  assert.equal((await request(app).post('/revisions/3/revisions/1/delete')).status, 404);
});

test('chapters: add, rename, upload a draft into one (numbers stay unique), list drafts per chapter, delete', async (t) => {
  const { app, db, restore } = setup();
  t.after(restore);
  const post = (url, body) => request(app).post(url).send(body);

  const created = await post('/revisions/3/tracks', { name: '  Chapter 1:   Introduction ' });
  assert.equal(created.status, 201);
  const trackId = created.body.track.id;
  assert.equal(created.body.track.name, 'Chapter 1: Introduction');
  assert.equal((await post('/revisions/3/tracks', { name: 'chapter 1: introduction' })).status, 409, 'names are unique');
  assert.equal((await post('/revisions/3/tracks', { name: '' })).status, 400);
  const second = (await post('/revisions/3/tracks', { name: 'Chapter 2' })).body.track;
  assert.equal(second.position, 2);

  assert.equal((await post(`/revisions/3/tracks/${second.id}/update`, { name: 'Chapter 2: Literature review' })).status, 200);
  assert.equal(db.tracks.find((tr) => tr.id === second.id).name, 'Chapter 2: Literature review');
  assert.equal((await post(`/revisions/3/tracks/${second.id}/update`, { name: 'Chapter 1: Introduction' })).status, 409);

  const upload = await request(app).post('/revisions/3/upload').field('track_id', String(trackId)).attach('file', Buffer.from('Chapter one text'), 'ch1.txt');
  assert.equal(upload.status, 202, JSON.stringify(upload.body));
  assert.deepEqual([upload.body.revision_number, upload.body.track_id], [3, trackId], 'numbered after the series\' last revision');
  assert.equal((await request(app).post('/revisions/3/upload').field('track_id', '12345').attach('file', Buffer.from('x'), 'x.txt')).status, 404);

  const detail = await request(app).get('/revisions/3');
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.tracks.map((tr) => tr.name), ['Chapter 1: Introduction', 'Chapter 2: Literature review']);
  assert.deepEqual(detail.body.revisions.map((r) => [r.revision_number, r.track_id, r.draft_number]), [[1, null, 1], [2, null, 2], [3, trackId, 1]]);

  const removed = await post(`/revisions/3/tracks/${trackId}/delete`);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.deleted_revisions, 1);
  assert.deepEqual(db.revisions.map((r) => r.revision_number), [1, 2], 'its drafts are deleted; the whole-document drafts stay');
  assert.equal(db.tracks.some((tr) => tr.id === trackId), false);
});

test('a draft can be previewed by its lecturer (and not by others)', async (t) => {
  const { app, restore } = setup();
  t.after(restore);
  const res = await request(app).get('/revisions/3/revisions/2/document');
  assert.equal(res.status, 200);
  assert.deepEqual([res.body.kind, res.body.text], ['text', 'Draft text of v2.txt']);
  assert.equal((await request(app).get('/revisions/3/revisions/9/document')).status, 404);
  assert.equal((await request(app).get('/revisions/4/revisions/1/document')).status, 404);
});

test('self-healing: interrupted and failed drafts are retried once; repeat and permanent failures are left for people', async (t) => {
  const { db, router, restore } = setup();
  t.after(restore);
  const file = db.assignments[0].file_path;
  const old = new Date(Date.now() - 5 * 60 * 60 * 1000);
  const recent = new Date();
  const row = (id, extra) => ({ id, series_id: 3, revision_number: id, assignment_id: 71, check_type: 'full', user_id: 7, file_path: file, filename: 'a.txt', auto_retries: 0, uploaded_at: old, ...extra });
  db.healRows = [
    row(1, { status: 'processing' }), // interrupted by a restart: released, then retried
    row(2, { status: 'failed', error_message: 'AI marking failed: rate limited' }), // retried once
    row(3, { status: 'failed', error_message: 'AI marking failed again', auto_retries: 1 }), // keeps failing
    row(4, { status: 'failed', error_message: 'No text could be read from this document, so it cannot be checked.' }), // the lecturer must act
    row(5, { status: 'processing', uploaded_at: recent }) // may still be starting: left alone
  ];
  const result = await router.healRevisions(1);
  assert.deepEqual(result, { released: 1, retried: 2, keeps_failing: 1, last_error: 'AI marking failed again' });
  assert.deepEqual(db.healUpdates, [['failed', 1], ['retry', 1], ['retry', 2]]);
  await router.waitForRevisionJobs();
  assert.deepEqual(await router.healRevisions(2), { released: 0, retried: 0, keeps_failing: 0, last_error: null }, 'other organisations are untouched');
});
