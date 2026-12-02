// Private notes on staff (DATAMODEL.md §2.24): gated like «Empleados» (`user.role`), and read,
// changed and deleted only by their author, not even by another admin. The audit never holds the text.
import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { startServer } from './helpers/server.js';
import { reset, resetCases, createActive, tokenFor, logsFor } from './helpers/fixtures.js';

describe('/api/users/:id/notes', () => {
  let server;
  let bossToken;
  let otherAdminToken;
  let workerToken;
  let subject;

  const ACCOUNTS = ['jefa@uaq.mx', 'otra-coordinacion@uaq.mx', 'disenador@uaq.mx', 'sujeto@uaq.mx'];

  before(async () => {
    server = await startServer();
    await reset();
    await createActive({ email: ACCOUNTS[0], role: 'admin' });
    await createActive({ email: ACCOUNTS[1], role: 'admin' });
    await createActive({ email: ACCOUNTS[2], role: 'worker' });
    subject = await createActive({ email: ACCOUNTS[3], role: 'worker' });
    bossToken = await tokenFor(server, ACCOUNTS[0]);
    otherAdminToken = await tokenFor(server, ACCOUNTS[1]);
    workerToken = await tokenFor(server, ACCOUNTS[2]);
  });

  after(async () => {
    await reset();
    await server.close();
  });

  beforeEach(() => resetCases(ACCOUNTS));

  const write = (token, body = 'Pidió cambiar de turno en enero.') =>
    server.post(`/api/users/${subject.id}/notes`, { token, body: { body } });

  test('the author writes a note and reads it back', async () => {
    const created = await write(bossToken);
    assert.equal(created.status, 201);
    assert.equal(created.body.note.body, 'Pidió cambiar de turno en enero.');
    assert.equal(created.body.note.subjectId, subject.id);

    const listed = await server.get(`/api/users/${subject.id}/notes`, { token: bossToken });
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.notes.map((note) => note.id), [created.body.note.id]);
  });

  test('another admin sees none of them, and cannot edit or delete them', async () => {
    const created = await write(bossToken);
    const id = created.body.note.id;

    const listed = await server.get(`/api/users/${subject.id}/notes`, { token: otherAdminToken });
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.notes, []);

    const counts = await server.get('/api/users/notes/counts', { token: otherAdminToken });
    assert.deepEqual(counts.body.counts, {});

    const edited = await server.patch(`/api/users/${subject.id}/notes/${id}`, {
      token: otherAdminToken,
      body: { body: 'reescrita' },
    });
    assert.equal(edited.status, 404);

    const deleted = await server.delete(`/api/users/${subject.id}/notes/${id}`, { token: otherAdminToken });
    assert.equal(deleted.status, 404);

    const still = await server.get(`/api/users/${subject.id}/notes`, { token: bossToken });
    assert.equal(still.body.notes[0].body, 'Pidió cambiar de turno en enero.');
  });

  test('without user.role every notes route is 403', async () => {
    for (const res of [
      await server.get(`/api/users/${subject.id}/notes`, { token: workerToken }),
      await server.get('/api/users/notes/counts', { token: workerToken }),
      await write(workerToken),
    ]) {
      assert.equal(res.status, 403);
    }
  });

  test('the author edits and deletes their note, and the counts follow', async () => {
    const created = await write(bossToken);
    const id = created.body.note.id;

    const counts = await server.get('/api/users/notes/counts', { token: bossToken });
    assert.deepEqual(counts.body.counts, { [subject.id]: 1 });

    const edited = await server.patch(`/api/users/${subject.id}/notes/${id}`, {
      token: bossToken,
      body: { body: 'Ya se resolvió.' },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.note.body, 'Ya se resolvió.');

    const deleted = await server.delete(`/api/users/${subject.id}/notes/${id}`, { token: bossToken });
    assert.equal(deleted.status, 204);

    const listed = await server.get(`/api/users/${subject.id}/notes`, { token: bossToken });
    assert.deepEqual(listed.body.notes, []);
  });

  test('an empty note is 400 and a note about nobody is 404', async () => {
    assert.equal((await write(bossToken, '   ')).status, 400);
    const missing = await server.post('/api/users/999999/notes', { token: bossToken, body: { body: 'x' } });
    assert.equal(missing.status, 404);
  });

  test('the audit records the note without its text', async () => {
    const created = await write(bossToken, 'Texto que no debe quedar en la bitácora');
    const logs = await logsFor('staff_notes', created.body.note.id);
    assert.equal(logs.length, 1);
    assert.doesNotMatch(JSON.stringify(logs), /bitácora/);
  });
});
