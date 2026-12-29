// /secrets: OMP runs it only in its terminal UI (slash-commands/builtin-session.ts handleSecretsTui). The companion runs
// the same calls on OMP's secret store and the session's obfuscator. A value is only ever typed into the dashboard's masked
// field and handed to OMP: it is never part of a command, the transcript, a draft, a notice or an error.
import { sdkFile } from '../omp-compat.mjs';
import { builtinEntry } from './command-hosts.mjs';

const USAGE = 'Usage: /secrets [list | add [name] | rm <name|#n>]';

export const host = {
 name: 'secrets',
 async load({ optional, m }) {
  const [ids, detect, settings] = await Promise.all([optional(sdkFile.secretId), optional(sdkFile.secretDetect), optional(sdkFile.secretSettings)]);
  if (!m.builtinRegistry.BUILTIN_SLASH_COMMANDS_INTERNAL.some(c => c.name === 'secrets')) return null;
  const sdk = { normalize: ids?.normalizeSecretId, unsafe: detect?.isUnsafeSecretName, pasteEnabled: settings?.isSecretsPasteEnabled, enabled: settings?.cfgSecretsEnabled };
  for (const [name, value] of Object.entries(sdk)) if (value === undefined) throw new Error(`OMP's ${name} for /secrets was not found`);
  const entry = builtinEntry(m.builtinRegistry, 'secrets');
  return io => ({ names: ['secrets'], commands: () => [entry], run: (parsed, call) => run(io, sdk, parsed.args.trim(), call.signal) });
 },
};

async function run(io, sdk, args, signal) {
 const [action, name, extra] = args.split(/\s+/, 3);
 if (extra !== undefined || (action === 'list' && name !== undefined) || (action === 'rm' && name === undefined) || (action && !['list', 'add', 'rm'].includes(action))) throw new Error(USAGE);
 const { session, ui, output } = io;
 // Whatever OMP's store throws may quote what it was given, so its text stays out of the reply.
 const store = await Promise.resolve(session.userSecretStore).catch(() => { throw new Error('Could not access saved secrets.'); });
 if (!action || action === 'list') {
  const saved = store.listMeta().map(({ id }) => `- \`@s:${id}\``);
  const ephemeral = (session.obfuscator?.getNamedSecrets() ?? []).filter(e => e.ephemeral && e.n !== undefined).map(({ n }) => `- #${n}`);
  output([`Storage: ${store.encrypted ? 'OS keychain' : 'agent.db (OS keychain unavailable)'}`, '', 'Saved secrets:', ...(saved.length ? saved : ['- none']), '', 'Session-only secrets:', ...(ephemeral.length ? ephemeral : ['- none'])].join('\n'));
  return { consumed: true };
 }
 if (action === 'rm') { remove(io, sdk, store, name); return { consumed: true }; }
 if (!sdk.pasteEnabled(sdk.enabled.get(session.settings))) throw new Error('Secret protection is disabled. Change secrets.enabled in Settings to add a secret.');
 const typed = name ?? await ui.input('Name for the secret', 'e.g. stripe-api-key', { signal });
 if (typed === undefined) return { consumed: true };
 const id = sdk.normalize(typed);
 if (!id || sdk.unsafe(typed, '')) throw new Error('Invalid or unsafe secret name.');
 const value = await ui.input(`Secret value for @s:${id}`, undefined, { secret: true, signal });
 if (value === undefined) return { consumed: true };
 if (!value) throw new Error('A secret value cannot be empty.');
 if (id === sdk.normalize(value) || sdk.unsafe(typed, value)) throw new Error('The name resembles a secret value. Choose a different name.');
 let replaces;
 try { replaces = store.has(id) && store.get(id) !== value; } catch { throw new Error('Could not access saved secrets.'); }
 if (replaces && !await ui.confirm('Overwrite secret?', `Replace the saved value for @s:${id}?`, { signal })) return { consumed: true };
 try { store.set(id, value); } catch { throw new Error('Could not save the secret.'); }
 try { await session.registerNamedSecret(id, value); }
 catch { io.notice('warning', 'Secret saved, but it could not be activated in this session.'); return { consumed: true }; }
 if (!store.encrypted) io.notice('warning', 'Saved in agent.db (OS keychain unavailable).');
 output(`Saved \`@s:${id}\`. Write it that way in a message to use it.`);
 return { consumed: true };
}

function remove(io, sdk, store, name) {
 const { session, output } = io, sessionOnly = /^#(\d+)$/.exec(name);
 if (sessionOnly) {
  const n = Number(sessionOnly[1]), entry = session.obfuscator?.getNamedSecrets().find(e => e.ephemeral && e.n === n);
  if (!entry) throw new Error(`Session-only secret #${n} not found.`);
  session.obfuscator.removeNamedSecret(entry.id);
  output(`Removed session-only secret #${n}.`);
  return;
 }
 const id = sdk.normalize(name.replace(/^@s:/, ''));
 if (!id || sdk.unsafe(name, '')) throw new Error('Invalid or unsafe secret name.');
 let removed;
 try { removed = store.delete(id); } catch { throw new Error('Could not access saved secrets.'); }
 if (!removed) throw new Error('Saved secret not found.');
 session.obfuscator?.removeNamedSecret(id);
 output(`Removed \`@s:${id}\`.`);
}
