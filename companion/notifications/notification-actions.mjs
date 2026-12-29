// The runner can reuse a dialog id. Bind a lock-screen action to this particular instance and
// consume it at dispatch, even if the caller timed out waiting for the original response.
import { randomUUID } from 'node:crypto';
import { error } from '../core/util.mjs';

function category(request) {
 if (!request || request.secret || request.title?.length > 300) return;
 if (request.method === 'confirm' && [request.title, request.message].join('\n').length <= 300) return 'OMP_CONFIRM';
 if (request.method === 'select' && request._approval?.reply?.value === 'Approve' && !request.disabled?.includes(0)) return 'OMP_CONFIRM';
 if (request.method === 'input') return 'OMP_REPLY';
 if (request.method === 'ask' && request.questions?.length === 1) {
  const q = request.questions[0];
  if (!q.noOther && (!q.text || q.text.type === 'text')) return 'OMP_REPLY';
 }
}

export function notificationAction(session, kind, time = Date.now()) {
 const item = kind === 'question' ? session.uiRequests?.at(-1) : kind === 'plan' ? session._planReview : null;
 if (!item?.id) return;
 const name = kind === 'plan' ? 'OMP_PLAN' : category(item);
 if (!name) { delete item._notification; return; }
 item._notification = { category: name, nonce: randomUUID(), expires: time + 10 * 60_000 };
 return { ...item._notification, requestID: item.id };
}

export function consumeNotification(item, body, time = Date.now()) {
 // Ordinary in-app answers also retire the action before the asynchronous runner call.
 if (body.notificationNonce === undefined) {
  if (item) delete item._notification;
  return;
 }
 const grant = item?._notification;
 const expected = body.type === 'plan_approve' ? 'OMP_PLAN' : category(item);
 if (!grant || grant.nonce !== body.notificationNonce || grant.category !== expected ||
     !Number.isSafeInteger(grant.expires) || time >= grant.expires) {
  throw error('This notification has expired. Review the current request in the session.', 409);
 }
 delete item._notification;
}
