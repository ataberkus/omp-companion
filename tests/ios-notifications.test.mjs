import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessages } from '../companion/core/messages.mjs';
import { notificationAction, consumeNotification } from '../companion/notifications/notification-actions.mjs';
import { pushPayload } from '../companion/notifications/push.mjs';

test('panel completion and failure send ordinary and private activity payloads', () => {
  const alerts = [], web = [];
  const { attention } = createMessages({
    options: {}, store: {}, push: { notify: event => alerts.push(event) }, webPush: { notify: event => web.push(event) },
  });
  const session = { id: 's', title: 'Private project' };
  attention(session, 'review');
  attention(session, 'error', 'Sensitive error');
  attention({ ...session, hidden:true }, 'review');
  assert.deepEqual(alerts.map(a => a.kind), ['review','error']);
  assert.deepEqual(web.map(a => a.kind), ['review','error']);
  const device = { hostRef:'phone', redact:true };
  for (const event of alerts) {
    const payload = pushPayload(device, event);
    assert.equal(payload.sessionID, 's');
    assert.equal(payload.hostID, 'phone');
    assert.ok(!JSON.stringify(payload).includes(session.title));
    assert.ok(!JSON.stringify(payload).includes('Sensitive error'));
    const activity = pushPayload({ ...device, activitySessionId:'s' }, event, 20000);
    assert.deepEqual(activity.aps, {
      timestamp:20, event:'end', 'content-state':{status:event.kind === 'error' ? 'Failed' : 'Finished'}, 'dismissal-date':80
    });
    assert.equal(pushPayload({ ...device, activitySessionId:'other' }, event), null);
  }
});

test('authenticated inline actions are scoped to one prompt instance and expire independently of its ID', () => {
  const request = { id:'q', method:'confirm', title:'Run command?' };
  const session = { id:'s', uiRequests:[request] };
  const first = notificationAction(session, 'question', 1000);
  const grant = notificationAction(session, 'question', 1010);
  const event = { sessionId:'s', kind:'question', action:grant };
  assert.equal(pushPayload({}, event).aps.category, 'OMP_CONFIRM');
  assert.equal(pushPayload({}, event).requestID, 'q');
  assert.equal(pushPayload({redact:true}, event).aps.category, undefined);
  assert.throws(() => consumeNotification(request, {notificationNonce:first.nonce}, 1020), /expired/);
  const body = {notificationNonce:grant.nonce};
  assert.throws(() => consumeNotification(request, body, grant.expires), /expired/);
  consumeNotification(request, body, 1020);
  assert.throws(() => consumeNotification(request, body, 1021), /expired/);
  const plan = notificationAction({_planReview:{id:'proposal'}},'plan');
  assert.equal(plan.category, 'OMP_PLAN');
  assert.equal(plan.requestID, 'proposal');
  request.method = 'input';
  assert.equal(notificationAction(session, 'question').category, 'OMP_REPLY');
  request.secret = true;
  assert.equal(notificationAction(session, 'question'), undefined);
});

test('an in-app answer retires its notification before the engine acknowledges receipt', () => {
  const request = { id:'q', method:'confirm', title:'Apply?' };
  const current = { uiRequests:[request] };
  const first = notificationAction(current, 'question');
  consumeNotification(request, { id:'q', type:'answer', confirmed:false });
  assert.throws(() => consumeNotification(request, {notificationNonce:first.nonce}), /expired/);
  const fresh = notificationAction(current, 'question');
  assert.throws(() => consumeNotification(request, {type:'plan_approve',notificationNonce:fresh.nonce}), /expired/);
  consumeNotification(request, {id:'q',type:'answer',confirmed:true,notificationNonce:fresh.nonce});
});

test('Stop ends an existing Live Activity once, including an abort event that arrives during the command', async t => {
  const { createSessionCommand } = await import('../companion/sessions/session-command.mjs');
  const fixture = await activityFixture(t);
  const { push, session, events, register } = fixture;
  const first = await register('a');
  await push.register({token:'f'.repeat(64),environment:'development',hostRef:'phone'});
  const { command } = createSessionCommand({
    push, runners: new Map(), persist: async () => {}, dropSteers() {}, cancelResume() {}
  });
  await command(session, { type:'abort' });
  assert.equal(session.status, 'paused');
  assert.deepEqual(events, [[first,'Stopped']]);
  // The engine can acknowledge the abort as well. The first APNs call is still outstanding.
  push.notify({ sessionId:'s', kind:'stopped', workStartedAt:session.workStartedAt });
  assert.equal(events.length, 1);
  fixture.finish();
});

test('a late activity token belongs to its own run even when the next run has already started', async t => {
  const { push, session, events, register, finish } = await activityFixture(t);
  const previous = session.workStartedAt;
  session.status = 'paused';
  const late = await register('a');
  session.status = 'running';
  session.workStartedAt = '2026-01-01T11:00:00.000Z';
  const previousToken = await register('b', previous);
  const current = await register('c');
  assert.deepEqual(events, [[late,'Stopped'],[previousToken,'Stopped']]);
  push.notify({ sessionId:'s', kind:'stopped', workStartedAt:previous });
  assert.equal(events.length, 2);
  push.notify({ sessionId:'s', kind:'review', workStartedAt:session.workStartedAt });
  assert.deepEqual(events.at(-1), [current,'Finished']);
  finish();
});

async function activityFixture(t) {
  const { createPush } = await import('../companion/notifications/push.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dataDir = await mkdtemp(join(tmpdir(), 'omp-activity-'));
  const session = { id:'s', status:'running', workStartedAt:'2026-01-01T10:00:00.000Z' };
  const events = [];
  const { promise, resolve } = Promise.withResolvers();
  const { push } = await createPush({dataDir,store:{sessions:[session]}}, async (_env, token, payload) => {
    events.push([token, payload.aps['content-state']?.status]);
    await promise;
    return {status:200};
  });
  t.after(async () => {
    resolve();
    await push.drain();
    await rm(dataDir,{recursive:true,force:true});
  });
  async function register(digit, activityStartedAt = session.workStartedAt) {
    const token=digit.repeat(64);
    await push.register({ token, environment:'development', hostRef:'phone', activitySessionId:'s', activityStartedAt });
    return token;
  }
  return {push,session,events,register,finish:resolve};
}
