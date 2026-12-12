// Imports one Codex CLI rollout into OMP's session store with OMP's own importer (what `omp --from-codex` runs after its
// terminal picker), for codex-history.mjs. Run on Bun: OMP's SDK is TypeScript.
// argv: <OMP SDK src folder> <Codex home> <rollout .jsonl> <Codex thread id> <folder when the recorded one is gone>.
// Prints {"file":"<new OMP session file>"} on success; OMP's error goes to stderr and the exit code is 1.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
const [src,home,file,id,cwd]=process.argv.slice(2);
try{
 const at=rel=>import(pathToFileURL(path.join(src,rel)).href);
 const [{CodexSessionStore},{persistForeignSession}]=await Promise.all([at('session/codex-session-store.ts'),at('session/foreign-session-import.ts')]);
 const st=await fs.stat(file);
 const info={source:'codex',id,path:file,cwd,created:new Date(st.birthtimeMs||st.mtimeMs),modified:new Date(st.mtimeMs)};
 const manager=await persistForeignSession(new CodexSessionStore(home),info,{fallbackCwd:cwd});
 await manager.flush?.();
 process.stdout.write(JSON.stringify({file:manager.getSessionFile()})+'\n');
 process.exit(0);
}catch(e){process.stderr.write(String(e?.message||e)+'\n');process.exit(1);}
