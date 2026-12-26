import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessages } from '../companion/messages.mjs';
import { notificationAction, consumeNotification } from '../companion/notification-actions.mjs';
import { pushPayload } from '../companion/push.mjs';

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
