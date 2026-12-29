// Actions of the New session page.
import { S } from '../../core/state.js';
import { loadRoots, setMkdir } from '../../home/folders.js';
import { newSession, startSession } from '../../home/new-session.js';
import { openLaunch } from '../../sessions/launch-options.js';
import { projectOf } from '../../sessions/model.js';

export const homeActions = {
  homeLaunch() { openLaunch('home'); },
  newHere({ c }) {
    const s = c.kind === 'session' ? S.store.sessions.find(x => x.id === c.id) : null;
    newSession(s ? projectOf(s)?.path || s.cwd : (S.native.find(n => n.file === c.file)?.cwd || S.previews.get(c.file)?.cwd));
  },
  start() { startSession(); },
  homeRetry() { loadRoots(); },
  mkdirOpen() { setMkdir(!S.home.mkdirOpen); },
  mkdirCancel() { setMkdir(false); },
};
