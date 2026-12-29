import { error } from '../core/util.mjs';

export function terminalGuard(ctx, s, body, engine) {
  if (!['prompt', 'steer', 'follow_up', 'interrupt', 'send_follow_up', 'compact'].includes(body.type)) return;
  if (ctx[engine.id + 'Live']?.terminalHolds(s[engine.sessionKey])) {
    throw error(`This session is open in ${engine.name} in a terminal. Take it over to write here.`, 409);
  }
}
