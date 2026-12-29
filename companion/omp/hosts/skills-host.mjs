// /skills: OMP runs it only in its terminal UI (slash-commands/builtin-skills.ts). Its own handler runs here on a
// stand-in for the terminal (tui-context.mjs): reports go to the chat, the "install skill with scripts?" question to the
// dashboard, and an install, update or forget refreshes this session's skills, which the Tools page cannot do.
import { sdkFile } from '../omp-compat.mjs';
import { builtinEntry } from './command-hosts.mjs';
import { loadTuiKit, tuiContext, fenced } from './tui-context.mjs';

export const host = {
 name: 'skills',
 async load({ at, optional, pkg, m }) {
  const skills = await optional(sdkFile.builtinSkills);
  if (!skills) return null;
  const spec = skills.BUILTIN_SKILLS_SLASH_COMMANDS?.find(c => c.name === 'skills');
  if (typeof spec?.handleTui !== 'function') throw new Error('OMP’s /skills handler was not found');
  const kit = await loadTuiKit({ pkg, at }), entry = builtinEntry(m.builtinRegistry, 'skills');
  return io => {
   const ctx = tuiContext(io, kit, {
    showStatus: (text, options) => options?.dim ? io.notice('info', String(text)) : io.output(fenced(Bun.stripANSI(String(text)).split('\n'))),
    refreshSkillState: async () => { await io.session.refreshSkills(); await io.publishCommands(); },
   });
   return {
    names: ['skills'], commands: () => [entry],
    async run(parsed, { signal }) {
     const stop = () => ctx.cancelDialogs();
     signal?.addEventListener('abort', stop, { once: true });
     // draftDetached: the dashboard already took the command out of its composer.
    try { await ctx.command(() => spec.handleTui(parsed, { ctx, draftDetached: true })); }
     finally { signal?.removeEventListener('abort', stop); }
     return { consumed: true };
    },
   };
  };
 },
};
