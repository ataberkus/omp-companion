// Runs the action a clicked [data-act] element names, from the tables beside this file.
import { composerActions } from './actions/composer.js';
import { engineActions } from './actions/engines.js';
import { homeActions } from './actions/home.js';
import { navigationActions } from './actions/navigation.js';
import { sessionActions } from './actions/session.js';
import { systemActions } from './actions/system.js';

export const runAction = (act, context) => {
  for (const table of [navigationActions, composerActions, sessionActions, homeActions, engineActions, systemActions]) if (Object.hasOwn(table, act)) return table[act](context);
};
