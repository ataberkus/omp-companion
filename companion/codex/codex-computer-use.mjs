// Codex Computer Use: following the desktop app's pipe across restarts, and what to do when it cannot be reached.
import { codexComputerUsePipes, codexServedPipes, codexPipeAlive, codexDesktopAppRunning } from './codex-cli.mjs';

export class CodexComputerUse {
 #session;
 #restart = null;
 pipes = null;
 constructor(session) { this.#session = session; }


 // Computer Use's pipe renamed (the Codex desktop app restarted): this process's MCP servers keep the old name, and neither
 // js_reset nor a new turn rereads it, so Codex CLI restarts here (same thread) before the next message. Not while the
 // pipe this process has is still served: the app did not move, only its config text changed.
 follow() {
  if (this.pipes === undefined || codexComputerUsePipes().join('|') === this.pipes) return null;
  if (!this.#restart && this.pipes) {
   const served = codexServedPipes();
   if (this.pipes.split('|').some(p => codexPipeAlive(p, served))) return null;
  }
  return this.#restart ??= (async () => {
   const old = this.#session.server;
   this.#session.server = null;
   this.#session._readyFlag = false;
   await old?.close(2000).catch(() => {});
   if (this.#session.stopping) return;
   this.#session.ready = this.#session._start();
   this.#session.ready.catch(() => {});
   await this.#session.ready;
   if (this.#session.stopping) { await this.#session.server?.close(2000).catch(() => {}); return; }
   this.#session._emit({ type: 'notice', level: 'info', message: 'The Codex desktop app was restarted, so Codex CLI was restarted too: Computer Use reaches the app again.' });
  })().finally(() => { this.#restart = null; });
 }
 // What to do about a Computer Use call that could not reach the desktop app, by what is true now: which Computer Use
 // pipes are served (the app's, whatever the config says) and whether the app's process is open. The config naming no
 // live pipe never alone means the app is closed: an open app can have its Computer Use stopped, or not yet published.
 hint() {
  const served = codexServedPipes();
  const mine = this.pipes ? this.pipes.split('|') : [];
  if (mine.some(p => codexPipeAlive(p, served))) return 'Computer Use: the Codex desktop app dropped the connection during this call; it is running and serves the pipe this Codex CLI uses. Send your message again to retry.';
  if (served?.length) {
   if (codexComputerUsePipes().some(p => codexPipeAlive(p, served))) return 'Computer Use: the Codex desktop app was restarted and listens on a new pipe this Codex CLI process does not know. Send your message again: the panel restarts Codex CLI first, so Computer Use reaches the app.';
   return 'Computer Use: the Codex desktop app is running on a new pipe but has not written it to its config yet, so Codex CLI cannot be pointed at it. Quit and reopen the Codex app, then send your message again: the panel restarts Codex CLI on the new pipe.';
  }
  const app = codexDesktopAppRunning();
  if (app === true) return 'Computer Use: the Codex desktop app is open but is not serving Computer Use right now (its Computer Use connection stopped, or Computer Use is turned off in the app). Turn Computer Use on in the app, or quit and reopen it, then send your message again; if it comes back under a new pipe, the panel restarts Codex CLI to reach it.';
  if (app === false) return 'Computer Use needs the Codex desktop app: Codex CLI controls the desktop through a pipe that app serves while it runs, and the app is not running now (closed or crashed). Open the Codex app and leave it open, then send your message again; if the app starts under a new pipe, the panel restarts Codex CLI to reach it.';
  return 'Computer Use: Codex CLI could not reach the Codex desktop app, and the panel could not tell whether the app is running. Make sure the Codex app is open with Computer Use on, then send your message again; if it runs under a new pipe, the panel restarts Codex CLI to reach it.';
 }
}
