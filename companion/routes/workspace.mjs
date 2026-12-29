// HTTP routes for workspaces and this PC's files: projects, sidebar layout, the folder browser, terminals and
// opening files in an editor.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { error, text, samePath, resolveDir } from '../core/util.mjs';
import { openTerminal, EDITORS, EDITOR_CHOICES, editorUrl, openWithOs, detectEditor } from '../core/system.mjs';
import { projectColor } from '../workspaces/workspaces.mjs';
export function workspaceRoutes(ctx){
 const {options,store,browse,searchFiles,uiKeys,persist,scheduleSave,ensureProject,refreshBranch,copyEstimate}=ctx;
 return {
   'GET /api/browse':async({url,json})=>{json(await browse(url.searchParams.get('path')||'',{includeFiles:url.searchParams.get('files')==='1'}));return;},
   // New folder from the folder browsers (web New session, iOS): one plain name, created inside an existing directory.
   'POST /api/mkdir':async({body,json})=>{
    const parent=await resolveDir(body.parent);
    const name=typeof body.name==='string'?body.name.trim():'';
    if(!name)throw error('Enter a folder name.');
    if(name.length>255)throw error('The folder name is too long (255 characters at most).');
    if(name==='.'||name.includes('..'))throw error('The folder name cannot be "." or contain "..".');
    if(/[\/\\<>:"|?*\x00-\x1f]/.test(name))throw error('The folder name cannot contain / \\ < > : " | ? * or control characters.');
    if(/[. ]$/.test(name))throw error('The folder name cannot end with a dot or a space.');
    if(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name))throw error(`"${name}" is a reserved name on Windows.`);
    const dir=path.join(parent,name);
    try{await fs.mkdir(dir);}
    catch(e){
     if(e.code==='EEXIST')throw error(`"${name}" already exists in ${parent}.`,409);
     if(e.code==='EACCES'||e.code==='EPERM')throw error(`No permission to create a folder in ${parent}.`,403);
     throw error(`Could not create the folder: ${e.message}`);
    }
    json({path:dir},201);return;
   },
   // New session's warning before a large folder copy (folder-copy.mjs estimateCopy): files and bytes a copy would take.
   'GET /api/copy-estimate':async({url,json})=>{json(await copyEstimate(url.searchParams.get('path')||''));return;},
   'GET /api/files':async({url,json})=>{json(await searchFiles(url.searchParams.get('path')||'',url.searchParams.get('q')||'',Number(url.searchParams.get('limit'))||200));return;},
   'POST /api/projects':async({body,json})=>{
    const dir=await resolveDir(body.path);if(store.projects.some(p=>samePath(p.path,dir)))throw error('This directory is already registered.');
    const p=await ensureProject(dir,typeof body.name==='string'?body.name:'');p.description=String(body.description||'');await persist([]);json(p,201);return;
   },
   // Workspace settings from the sidebar: rename, colour, hide/show, re-read the branch. `path` registers a folder known
   // only from OMP's history first. Hiding never touches sessions or files; hidden workspaces show under Archived.
   'POST /api/projects/update':async({body,json})=>{
    let p=typeof body.id==='string'?store.projects.find(p=>p.id===body.id):null;
    if(!p&&typeof body.path==='string'){const dir=await resolveDir(body.path);p=await ensureProject(dir);}
    if(!p)throw error('Project not found.',404);
    if(body.name!==undefined)p.name=text(body.name,'Workspace name',80);
    if(body.color!==undefined){const c=projectColor(body.color);if(!c)throw error('Unknown colour.');p.color=c;}
    if(body.hidden!==undefined){if(typeof body.hidden!=='boolean')throw error('hidden must be true or false.');if(body.hidden)p.hidden=true;else delete p.hidden;}
    if(body.refreshBranch===true)await refreshBranch(p);
    await persist([]);json(p);return;
   },
   // Sidebar layout (project order per engine filter, collapsed groups), shared by every device; each field replaces the saved list.
   // collapse / expand: group keys to add to or take out of the collapsed list as saved now. A header click sends only its
   // own change: a whole list from a device that had not yet seen another one's click would undo it (last writer wins).
   // Over the cap, the oldest collapsed keys go, never the one just added.
   'POST /api/ui':async({body,json})=>{
    for(const k of ['groupOrder','groupOrderOmp','groupOrderClaude','groupOrderAgy','groupOrderCodex','collapsed'])if(body[k]!==undefined){const v=uiKeys(body[k]);if(!v)throw error(`${k} must be a list of group keys.`);store.ui[k]=v;}
    const add=body.collapse===undefined?[]:uiKeys(body.collapse),drop=body.expand===undefined?[]:uiKeys(body.expand);
    if(!add||!drop)throw error(`${add?'expand':'collapse'} must be a list of group keys.`);
    if(add.length||drop.length){const out=new Set([...add,...drop]);store.ui.collapsed=[...(store.ui.collapsed||[]).filter(k=>!out.has(k)),...add].slice(-500);}
    scheduleSave([]);json(store.ui);return;
   },
   'POST /api/terminal':async({body,json})=>{const dir=await resolveDir(body.path);await openTerminal(dir);json({path:dir});return;},
   'POST /api/editor':async({body,json})=>{if(!EDITOR_CHOICES.includes(body.editor))throw error('Unknown editor.');store.editor=body.editor;await persist([]);json({editor:store.editor});return;},
   // Open in editor: a file from a diff or tool call, relative paths resolved against the session folder.
   'POST /api/open-file':async({body,json})=>{
    let file=text(body.path,'File path',4000);const line=Number.isInteger(body.line)&&body.line>0?body.line:undefined;
    if(!path.isAbsolute(file)){if(typeof body.cwd!=='string'||!path.isAbsolute(body.cwd))throw error('Use an absolute file path.');file=path.resolve(body.cwd,file);}
    let stat;try{file=await fs.realpath(file);stat=await fs.stat(file);}catch{throw error('File does not exist on this machine.',404);}
    if(!stat.isFile())throw error('Path must be a file.');
    const editor=store.editor==='auto'?await detectEditor():store.editor;
    await (options.openExternal||openWithOs)(editor==='reveal'?file:editorUrl(EDITORS[editor],file,line),{reveal:editor==='reveal'});
    json({path:file,editor});return;
   },
 };
}
