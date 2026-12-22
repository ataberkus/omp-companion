// Built-ins about the session itself that OMP runs only in its terminal UI, or whose text-mode form does not fit a panel
// session: /local (a session file in $EDITOR → the dashboard's editor), /delete and /session delete, /copy and /open
// (clipboard and browser belong to whoever is at the dashboard), /queue, and /move, whose text-mode handler moves the
// whole process and leaves the companion showing the old folder.
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { builtinEntry } from './command-hosts.mjs';
import { fenced } from './tui-context.mjs';

// What a dashboard editor answer may hold (EDITOR_MAX in session-views.mjs); a longer file would come back cut.
const MAX_CHARS = 200000;
const entriesOf = (m, names) => names.filter(n => m.builtinRegistry.BUILTIN_SLASH_COMMANDS_INTERNAL.some(c => c.name === n)).map(n => builtinEntry(m.builtinRegistry, n));

export const local = {
 name: 'local',
 async load({ at, optional, m }) {
  const [entry] = entriesOf(m, ['local']), editor = await optional('modes/local-file-editor.ts');
  if (!entry || !editor) return null;
  const urls = await at('internal-urls/index.ts');
  const sdk = { resolve: editor.resolveLocalEditorTarget, revalidate: editor.revalidateLocalEditorEntry, list: urls.listLocalFiles, options: urls.sessionLocalProtocolOptions };
  for (const [name, fn] of Object.entries(sdk)) if (typeof fn !== 'function') throw new Error(`OMP's ${name} for /local was not found`);
  return io => ({ names: ['local'], commands: () => [entry], run: (parsed, call) => editLocal(io, sdk, parsed.args.trim(), call.signal) });
 },
};

async function editLocal(io, sdk, name, signal) {
 const { ui, output, session } = io, options = sdk.options(session.sessionManager);
 let locate = () => sdk.resolve(name, options);
 if (!name) {
  const files = (await sdk.list(options)).slice(0, 100);
  if (!files.length) { output('No local:// files in this session yet.'); return { consumed: true }; }
  const picked = await ui.select('Edit a local:// file', files.map(f => ({ label: f.url, description: `${f.size.toLocaleString('en-US')} bytes` })), { signal, private: true });
  const entry = files.find(f => f.url === picked);
  if (!entry) return { consumed: true };
  // The listing is stale once the picker returns, so the entry is located again, inside the session's folder.
  locate = () => sdk.revalidate(entry, options);
 }
 const file = await locate();
 const read = async () => {
  const bytes = await fs.readFile(file.path);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch {}
  if (text === undefined || text.includes('\0')) throw new Error(`${file.url} is not a text file; it cannot be edited here.`);
  if (text.length > MAX_CHARS) throw new Error(`${file.url} is too large to edit here (over ${MAX_CHARS.toLocaleString('en-US')} characters).`);
  return text;
 };
 const before = await read();
 // A browser's text field holds \n only: a file with Windows line ends gets them back.
 const crlf = /\r\n/.test(before) && !/(^|[^\r])\n/.test(before), shown = before.replace(/\r\n?/g, '\n');
 const edited = await ui.editor(`Edit ${file.url}`, shown, { signal, private: true });
 if (edited === undefined || edited.replace(/\r\n?/g, '\n') === shown) { output(`${file.url} is unchanged.`); return { consumed: true }; }
 // The agent may have written it while the editor was open, or swapped the path for a link out of the session's folder.
 const now = await locate();
 if (now.path !== file.path) throw new Error(`${file.url} moved while it was open; it was not saved.`);
 if (await read() !== before && !await ui.confirm(`${file.url} changed while you were editing`, 'Replace the newer version with yours?', { signal })) { output(`${file.url} was not saved: it changed while the editor was open.`); return { consumed: true }; }
 await fs.writeFile(file.path, crlf ? edited.replace(/\r?\n/g, '\r\n') : edited);
 output(`Saved ${file.url}.`);
 return { consumed: true };
}

export const remove = {
 name: 'delete',
 load({ m }) {
  const entries = entriesOf(m, ['delete']);
  return io => ({
   names: ['delete'], commands: () => entries,
   // The text-mode /session delete replaces the session behind the companion's back; both go this way.
   claims: p => p.name === 'delete' && entries.length > 0 || p.name === 'session' && p.args.trim() === 'delete',
   run: (parsed, call) => deleteSession(io, parsed, call.signal),
  });
 },
};

async function deleteSession(io, parsed, signal) {
 const { session, ui } = io;
 if (parsed.name === 'delete' && parsed.args.trim()) throw new Error('/delete takes no arguments.');
 const idle = () => { if (session.isStreaming || session.isCompacting) throw new Error('Wait for the current response to finish or stop it before deleting the session.'); };
 idle();
 if (!session.sessionManager.getSessionFile()) throw new Error('Nothing to delete: this session is not saved.');
 if (!await ui.confirm('Delete this OMP session?', 'Its conversation and files are removed from disk for good. The panel entry stays, with a new empty session.', { signal })) return { consumed: true };
 idle();
 const r = await io.changeSession('new_session', {}, async () => ({ cancelled: !(await session.newSession({ drop: true })) }));
 if (r.cancelled) throw new Error('An extension cancelled deleting the session.');
 return { consumed: true, sessionChanged: true, note: 'Session deleted. A new, empty one starts here.' };
}

const COPY = { '': 'last', last: 'last', code: 'code', cmd: 'cmd', command: 'cmd', link: 'link', url: 'link', local: 'local' };
const NONE = { last: 'OMP has not replied yet.', code: 'No code block to copy.', cmd: 'No command to copy.', link: 'No link to copy.' };
export const copy = {
 name: 'copy, /open',
 async load({ optional, m }) {
  const targets = await optional('modes/view-model/overlays/copy-targets.ts'), entries = entriesOf(m, ['copy', 'open']);
  if (!targets || !entries.length) return null;
  for (const name of ['extractLastCodeBlock', 'extractLastCommand', 'extractLastLink']) if (typeof targets[name] !== 'function') throw new Error(`OMP's ${name} was not found`);
  return io => {
   // The dashboard copies on the device it runs on (command type copy_text).
   const copyText = async what => {
    const s = io.session, kind = Object.hasOwn(COPY, what) ? COPY[what] : undefined;
    if (!kind) throw new Error('Usage: /copy [code|cmd|link|local]');
    if (kind === 'local') { await fs.mkdir(s.localRoot, { recursive: true }); return { kind, text: s.localRoot }; }
    const text = kind === 'last' ? s.getLastAssistantText() : kind === 'code' ? targets.extractLastCodeBlock(s.messages)?.code : kind === 'cmd' ? targets.extractLastCommand(s.messages)?.code : targets.extractLastLink(s.messages)?.href;
    if (!text) throw new Error(NONE[kind]);
    return { kind, text };
   };
   return {
    names: entries.map(e => e.name), commands: () => entries, copyText,
    // From a client without its own /copy, or an extension: the text goes to the chat, ready to be copied there.
    async run(parsed) {
     const what = parsed.args.trim().toLowerCase();
     if (parsed.name === 'open') {
      if (what && what !== 'link' && what !== 'url') throw new Error('Usage: /open [link]');
      const link = targets.extractLastLink(io.session.messages);
      if (!link) throw new Error('No link to open.');
      io.emit({ type: 'extension_ui_request', id: randomUUID(), method: 'open_url', url: link.href, instructions: link.href });
      return { consumed: true };
     }
     const { kind, text } = await copyText(what);
     io.output(kind === 'last' ? text : fenced(text.split('\n')));
     return { consumed: true };
    },
   };
  };
 },
};

export const queue = {
 name: 'queue',
 async load({ optional, m }) {
  const [entry] = entriesOf(m, ['queue']), input = await optional('modes/view-model/prompt/queue-input.ts');
  if (!entry || !input) return null;
  if (typeof input.splitQueuedMessages !== 'function') throw new Error('OMP’s splitQueuedMessages was not found');
  return () => ({
   names: ['queue'], commands: () => [entry],
   // The companion's own queue takes the messages (session-command.mjs): visible, editable and kept across restarts.
   queueItems: text => input.splitQueuedMessages(text),
   run() { throw new Error('/queue works from the message field only; nothing was queued.'); },
  });
 },
};

export const move = {
 name: 'move',
 async load({ pkg }) {
  const dirs = await pkg('@oh-my-pi/pi-utils');
  if (typeof dirs.setProjectDir !== 'function' || typeof dirs.getProjectDir !== 'function') throw new Error('OMP’s project folder helpers were not found');
  return io => ({
   // Listed by OMP itself: it has a text-mode handler, which runs here.
   names: ['move', 'cd'], commands: () => [],
   async run(parsed, call) {
    const manager = io.session.sessionManager, from = manager.getCwd(), project = dirs.getProjectDir();
    let result;
    try { result = await io.rt.builtins.executeAcpBuiltinSlashCommand(parsed.text, io.commandRuntime(call.signal)); }
    finally {
     // It also makes the new folder the process's own, which every other session here shares.
     if (dirs.getProjectDir() !== project) dirs.setProjectDir(project);
     const cwd = manager.getCwd();
     if (cwd !== from) io.emit({ type: 'session_moved', cwd, sessionFile: manager.getSessionFile() });
    }
    return result === false ? undefined : result;
   },
  });
 },
};
