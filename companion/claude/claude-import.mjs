// Imports one Claude Code transcript into OMP's session store with OMP's own importer (what `omp --from-claude` runs after
// its terminal picker), for claude-history.mjs. Run on Bun: OMP's SDK is TypeScript.
// argv: <OMP SDK src folder> <Claude .jsonl> <Claude session id> <folder when the recorded one is gone>.
// Prints {"file":"<new OMP session file>"} on success; OMP's error goes to stderr and the exit code is 1.
import { sdkAccess, sdkFile } from '../omp/omp-compat.mjs';
import * as fs from 'node:fs/promises';
const [src,file,id,cwd]=process.argv.slice(2);
try{
 const {at}=sdkAccess(src);
 const [{ClaudeSessionStore},{persistForeignSession}]=await Promise.all([at(sdkFile.claudeSessionStore),at(sdkFile.foreignSessionImport)]);
 const st=await fs.stat(file);
 const info={source:'claude',id,path:file,cwd,created:new Date(st.birthtimeMs||st.mtimeMs),modified:new Date(st.mtimeMs)};
 const manager=await persistForeignSession(new ClaudeSessionStore(),info,{fallbackCwd:cwd});
 await manager.flush?.();
 process.stdout.write(JSON.stringify({file:manager.getSessionFile()})+'\n');
 process.exit(0);
}catch(e){process.stderr.write(String(e?.message||e)+'\n');process.exit(1);}
