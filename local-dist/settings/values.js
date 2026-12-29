// Setting names, groups and values as text.

export const GROUPS =[['model', 'Models'], ['interaction', 'Interaction & approvals'], ['context', 'Context & compaction'], ['tools', 'Tools'], ['tasks', 'Tasks & subagents'], ['appearance', 'Appearance'], ['shell', 'Shell'], ['files', 'Files'], ['memory', 'Memory'], ['providers', 'Providers'], ['other', 'Other'], ['internal', 'Advanced']];
export const groupLabel = g => (GROUPS.find(x => x[0] === g) || [g, g[0].toUpperCase() + g.slice(1)])[1];
// Records that map a name to a model selector get the model picker instead of raw JSON.
export const MODEL_MAPS = new Set(['modelRoles', 'task.agentModelOverrides']);
export const human = key => { const last = key.split('.').pop().replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2'); return last[0].toUpperCase() + last.slice(1); };
export const fmtVal = v => v === undefined ? 'not set' : typeof v === 'string' ? v : JSON.stringify(v);
export const stringList = v => Array.isArray(v) && v.every(x => typeof x === 'string');
