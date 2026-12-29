// /login: OMP runs it only in its terminal UI (selector-controller.ts #handleOAuthLogin, a cancellable login dialog); the
// companion runs the same AuthStorage.oauth.login with the dashboard's dialogs. One flow serves the typed /login and the ⋯
// menu's "Log in to a provider…" (OmpSession#login): the sign-in link as an open_url request, pasted codes and OMP's risk
// acknowledgement as dialogs bound to the login's abort signal, progress as login_state frames and the outcome as a
// login_end frame plus a transcript note. The login runs outside the command queue (io.track): it waits as long as the
// user needs in the browser while prompts go on, and every client sees the same link, prompts and Stop.
import { sdkFile, sdkPackage } from '../omp-compat.mjs';
import { randomUUID } from 'node:crypto';
import { builtinEntry } from './command-hosts.mjs';

export const host = {
 name: 'login',
 async load({ at, optional, pkg, m }) {
  // Its sign-in window, for a provider that takes a browser session instead of a redirect (Perplexity's SSO).
  const [oauth, logout, terminal, browser] = await Promise.all([pkg(sdkPackage.oauth), at(sdkFile.logout), at(sdkFile.oauthTerminal), Promise.resolve(optional(sdkFile.browserSession)).catch(() => null)]);
  const sdk = {
   getOAuthProviders: oauth.getOAuthProviders, isLoginListed: oauth.isLoginListed, listLogoutAccounts: logout.listLogoutAccounts,
   formatLoginIdentity: terminal.formatLoginIdentity, loginFollowUps: terminal.loginFollowUps,
  };
  for (const [name, value] of Object.entries(sdk)) if (value === undefined) throw new Error(`OMP's ${name} for /login was not found`);
  const entry = builtinEntry(m.builtinRegistry, 'login');
  return io => new Login(io, entry, sdk, browser?.captureBrowserSession);
 },
};

// The key of the login's background run (command_run frames): the dashboard's Stop for it calls stopRun('login').
const RUN = 'login';
const cancelledError = () => Object.assign(new Error('Login cancelled.'), { cancelled: true });

class Login {
 names = ['login'];
 #io; #entry; #sdk; #browserSession;
 // The login in progress (one at a time, as OMP's TUI has one login dialog): { id, provider, abort, view }; provider is
 // undefined while the picker is open.
 #run;
 constructor(io, entry, sdk, browserSession) { this.#io = io; this.#entry = entry; this.#sdk = sdk; this.#browserSession = browserSession; }

 // Provider ids complete after `/login ` (web and iOS composers), each with its logged-in state.
 commands() {
  let list = [];
  try { list = this.providers().filter(p => p.available); } catch {}
  return [{ ...this.#entry, ...(list.length ? { subcommands: list.map(p => ({ name: p.id, description: p.authenticated ? `${p.name} · logged in` : p.name })) } : {}) }];
 }

 /** OMP's sign-in providers as its RPC get_login_providers lists them, with whether each is logged in now. */
 providers() {
  const auth = this.#io.session.modelRegistry.authStorage;
  return this.#sdk.getOAuthProviders()
   .filter(p => this.#sdk.isLoginListed(p, auth.credentials))
   .map(p => ({ id: p.id, name: p.name || p.id, available: p.available !== false, authenticated: auth.keys.source(p.storeCredentialsAs ?? p.id) !== undefined, ...(p.storeCredentialsAs ? { store: p.storeCredentialsAs } : {}) }));
 }
 /** The list after re-reading stored credentials, so a login or logout made elsewhere (a terminal) shows at once. */
 async freshProviders() { await this.#io.session.modelRegistry.authStorage.credentials.reload(); return this.providers(); }

 async run(parsed) {
  const arg = parsed.args.trim();
  this.#refuseSecond();
  if (arg) { this.start(this.#find(arg, await this.freshProviders()).id); return { consumed: true }; }
  // The picker waits in the background, as the login does: prompts sent meanwhile are not held behind it.
  const run = this.#begin(undefined, 'Login');
  this.#io.track(this.#pick(run).catch(e => this.#end(run, { ok: false, cancelled: !!e?.cancelled || run.abort.signal.aborted, text: e?.cancelled || run.abort.signal.aborted ? 'Login cancelled.' : `Login failed: ${e instanceof Error ? e.message : e}` })));
  return { consumed: true };
 }

 /** Starts a login (the ⋯ menu, /login <provider>, a turn's "Log in to …"); the outcome arrives as login_end. */
 start(providerId) {
  this.#refuseSecond();
  const provider = this.#find(providerId, this.providers());
  const run = this.#begin(provider);
  this.#io.track(this.#login(run, provider));
  return { providerId: provider.id };
 }

 /** Cancels the login in progress (the link's ✕, the run's Stop); true when one was running. */
 cancel() { if (!this.#run) return false; this.#run.abort.abort(cancelledError()); return true; }
 stopRun(key) { if (key === undefined || key === RUN) this.cancel(); }
 dispose() { this.cancel(); }

 #refuseSecond() {
  const run = this.#run;
  if (run) throw new Error(run.provider ? `A login to ${run.provider.name} is already running. Finish it in the browser, or cancel it with Stop (or ✕ on the sign-in link) first.` : 'The provider picker for /login is already open. Choose a provider there, or cancel it first.');
 }
 #find(arg, list) {
  const want = arg.trim().toLowerCase();
  const p = list.find(x => x.id.toLowerCase() === want) ?? list.find(x => x.name.toLowerCase() === want);
  const ids = list.filter(x => x.available).map(x => x.id);
  if (!p) throw new Error(`Unknown login provider "${arg}". ${ids.length ? `Providers you can log in to: ${ids.join(', ')}. ` : ''}/login alone opens the provider picker.`);
  if (!p.available) throw new Error(`${p.name} is not available to log in to with this OMP build.${ids.length ? ` Providers you can log in to: ${ids.join(', ')}.` : ''}`);
  return p;
 }

 #begin(provider, label) {
  const run = { id: randomUUID(), provider, abort: new AbortController() };
  this.#run = run;
  this.#io.emit({ type: 'command_run', key: RUN, label: label ?? `${provider.name} login`, active: true });
  this.#state(run, provider ? { phase: 'starting', message: `Starting ${provider.name} login…` } : { phase: 'choosing', message: 'Choose a provider to log in to.' });
  return run;
 }
 #state(run, patch) {
  if (this.#run !== run) return;
  run.view = { ...run.view, ...(run.provider ? { provider: run.provider.id, name: run.provider.name } : {}), ...patch };
  this.#io.emit({ type: 'login_state', login: run.view });
 }
 #end(run, outcome) {
  if (this.#run !== run) return;
  this.#run = undefined;
  run.abort.abort(cancelledError());
  this.#io.emit({ type: 'command_run', key: RUN, active: false });
  this.#io.emit({ type: 'login_end', ...(run.provider ? { provider: run.provider.id, name: run.provider.name } : {}), ...outcome });
  this.#io.output(outcome.text);
 }

 // OMP's TUI picker (OAuthSelector): every provider, the logged-in ones marked; unavailable ones listed but not choosable.
 async #pick(run) {
  const list = await this.freshProviders();
  if (!list.length) { this.#end(run, { ok: false, text: 'OMP has no providers to log in to.' }); return; }
  const labels = list.map(p => list.filter(x => x.name === p.name).length > 1 ? `${p.name} (${p.id})` : p.name);
  const value = await this.#io.dialog({
   method: 'select', title: 'Log in to which provider?', options: labels,
   optionDetails: list.map(p => ({ description: !p.available ? 'Not available with this OMP build' : p.authenticated ? 'Logged in · choosing it adds another account' : p.id })),
   checkedIndices: list.flatMap((p, i) => p.authenticated ? [i] : []),
   disabledIndices: list.flatMap((p, i) => p.available ? [] : [i]),
  }, r => r.cancelled ? undefined : 'value' in r ? r.value : undefined, { signal: run.abort.signal });
  const provider = list[labels.indexOf(value)];
  if (!provider) throw cancelledError();
  if (!provider.available) throw new Error(`${provider.name} is not available to log in to with this OMP build.`);
  run.provider = provider;
  this.#io.emit({ type: 'command_run', key: RUN, label: `${provider.name} login`, active: true });
  this.#state(run, { phase: 'starting', message: `Starting ${provider.name} login…` });
  await this.#login(run, provider);
 }

 // The flow of OMP's #handleOAuthLogin: login, then refreshAfterLogin (the provider's models, the session's scoped models
 // and a default model when the session had none), then the account the login stored.
 async #login(run, provider) {
  const io = this.#io, session = io.session, auth = session.modelRegistry.authStorage, { signal } = run.abort;
  const store = provider.store ?? provider.id, wasIn = auth.keys.source(store) !== undefined;
  const before = await this.#accountCount(provider.id);
  let outcome;
  try {
   const login = auth.oauth.login(provider.id, {
    signal,
    onAuth: info => {
     io.emit({ type: 'extension_ui_request', id: randomUUID(), method: 'open_url', url: info.url, launchUrl: info.launchUrl, instructions: info.instructions });
     this.#state(run, { phase: 'waiting', message: `Finish signing in to ${provider.name} in your browser.`, instructions: info.instructions || undefined });
    },
    onProgress: message => this.#state(run, { progress: String(message).slice(0, 500) }),
    onPrompt: prompt => this.#ask(run, prompt),
    ...(this.#browserSession ? { onBrowserSession: (request, abort) => {
     this.#state(run, { phase: 'waiting', message: `Finish signing in to ${provider.name} in the browser window that opens on the computer running the companion.` });
     return this.#browserSession(request, abort ?? signal);
    } } : {}),
    // The browser returns to OMP on this computer's loopback address; signed in on another device (a phone), it cannot:
    // the address it ended on (or the code it shows) is pasted here instead. Closed by OMP once the browser got through.
    onManualCodeInput: manual => this.#ask(run, { message: `If the browser could not return to OMP (say you signed in on another device), paste the address it ended on, or the code it shows.`, placeholder: 'Address or code', secret: true, manual: true }, manual),
   });
   login.catch(() => {});
   const identity = await Promise.race([login, new Promise((_, reject) => {
    if (signal.aborted) reject(cancelledError());
    else signal.addEventListener('abort', () => reject(cancelledError()), { once: true });
   })]);
   this.#state(run, { phase: 'finishing', message: `Signed in to ${provider.name}; loading its models…`, progress: undefined });
   await session.refreshAfterLogin(provider.id);
   outcome = { ok: true, text: await this.#success(provider, identity, wasIn, before) };
  } catch (e) {
   const cancelled = signal.aborted || !!e?.cancelled || e?.name === 'LoginCancelledError';
   outcome = { ok: false, cancelled, text: cancelled ? `Login to ${provider.name} cancelled.` : `Login to ${provider.name} failed: ${e instanceof Error ? e.message : e}` };
  }
  this.#end(run, outcome);
  // The picker's and the completion's logged-in marks follow at once.
  await io.publishCommands();
 }

 // A pasted code, the manual redirect address, or OMP's risk acknowledgement: masked fields stay masked, and nothing typed
 // is kept, logged or shown. Cancelling any of them cancels the login.
 async #ask(run, prompt, settled) {
  const ui = this.#io.ui, signal = settled ? AbortSignal.any([run.abort.signal, settled]) : run.abort.signal;
  if (prompt.riskAcknowledgement) {
   const ok = await ui.confirm(`${run.provider.name}: use at your own risk`, String(prompt.message).replace(/\n*Type "yes" to accept the risk and continue\s*$/i, '\n\nContinue and accept the risk?'), { signal });
   if (ok) return 'yes';
   if (!signal.aborted) run.abort.abort(cancelledError());
   throw cancelledError();
  }
  this.#state(run, { phase: 'waiting', ...(prompt.manual ? {} : { message: prompt.message }) });
  const value = await ui.input(prompt.message, prompt.placeholder, { signal, ...(prompt.secret || prompt.manual ? { secret: true } : {}) });
  if (value !== undefined) return value;
  // The browser got through first (OMP closed the paste field): not the user's cancel.
  if (settled?.aborted && !run.abort.signal.aborted) throw cancelledError();
  run.abort.abort(cancelledError());
  throw cancelledError();
 }

 async #accountCount(providerId) {
  try { const s = this.#io.session; return (await this.#sdk.listLogoutAccounts(s.modelRegistry.authStorage, providerId, s.sessionId)).length; }
  catch { return undefined; }
 }
 // The TUI's success line (formatLoginIdentity) and its follow-ups (loginFollowUps: a sign-in that did not grant the
 // provider, else its login notice; then where to manage its access).
 async #success(provider, identity, wasIn, before) {
  if (identity && identity.type === 'api_key') return `Saved the ${provider.name} API key.`;
  const who = this.#sdk.formatLoginIdentity(identity);
  const parts = [`Logged in to ${provider.name}${who ? ` as ${who}` : ''}.`];
  if (identity) parts.push(...this.#sdk.loginFollowUps(provider.id, identity, `/login ${provider.id}`).map(line => line.text));
  const after = await this.#accountCount(provider.id);
  if (wasIn) {
   if (after !== undefined && before !== undefined && after > before) parts.push(`This added another ${provider.name} account.`);
   else if (after !== undefined && before !== undefined) parts.push(`That account was already logged in; its sign-in was renewed.`);
   else parts.push(`${provider.name} was already logged in: a different account was added beside it, the same one renewed.`);
  }
  if (after !== undefined && after > 1) parts.push(`${provider.name} has ${after} accounts now: choose which one sessions use with “Choose provider accounts…” in the session’s ⋯ menu (Accounts and quotas on iPhone).`);
  return parts.join(' ');
 }
}
