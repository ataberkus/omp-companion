// The only registry of session engines. Adapters own launch defaults, runner
// construction and engine commands. The dashboard receives plain capabilities.
import { error } from '../core/util.mjs';
import { omp } from './omp.mjs';
import { claude } from './claude.mjs';
import { codex } from './codex.mjs';
import { agy } from './agy.mjs';

export const engines = Object.freeze({ omp, claude, codex, agy });
export const engineInfo = Object.values(engines).map(({ id, name, capabilities }) => ({ id, name, capabilities }));

export function engineById(id) {
  if (typeof id !== 'string' || !Object.hasOwn(engines, id)) throw error('Engine must be omp, claude, agy or codex.');
  return engines[id];
}
export const engineFor = session => engineById(session?.engine || 'omp');
export const requestedEngine = body => engineById(body.engine == null || body.engine === '' ? 'omp' : body.engine);
