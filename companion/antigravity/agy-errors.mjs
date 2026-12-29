// Antigravity CLI's failures in words the user can act on.

export function agyError(text) {
 const msg = String(text || '').trim();
 if (!msg) return 'Antigravity CLI failed.';
 if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 'Antigravity CLI quota or rate limit reached (429 RESOURCE_EXHAUSTED).';
 if (/UNAUTHENTICATED|401|login|sign.?in/i.test(msg)) return 'Antigravity CLI is not signed in. Run `agy` in a terminal to sign in.';
 return msg.length > 500 ? msg.slice(0, 500) + '…' : msg;
}

// `agy acp` ended without an error of its own on stderr. The companion's own stops (Stop, pause, archive, a restart for
// a launch flag) never reach this: they end the turn as aborted or restart between turns. So the process crashed, or
// something outside the companion ended it (Task Manager, an antivirus, another tool's process-tree kill, the OS).
export function agyExitMessage(code, signal, { midTurn = false, undelivered = 0 } = {}) {
 const how = signal ? `was ended by ${signal}` : `exited with code ${code ?? 0}`;
 let msg = `Antigravity CLI stopped unexpectedly: its process ${how} without reporting an error, so it crashed or something outside the companion closed it.`;
 msg += midTurn
  ? ' The conversation so far is saved; press Retry last message to continue it.'
  : ' The conversation is saved; your next message starts it again.';
 if (undelivered > 0) msg += ` ${undelivered === 1 ? 'The message you sent during the turn was' : `The ${undelivered} messages you sent during the turn were`} not delivered; resend ${undelivered === 1 ? 'it' : 'them'}.`;
 return msg;
}
