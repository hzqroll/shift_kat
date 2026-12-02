import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { WorkContext } from './evidence.js';

const types = new Map([['.md','text/plain'],['.txt','text/plain'],['.csv','text/plain'],['.html','text/plain'],
  ['.png','image/png'],['.jpg','image/jpeg'],['.jpeg','image/jpeg'],['.webp','image/webp'],
  ['.pdf','application/pdf'],['.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.pptx','application/vnd.openxmlformats-officedocument.presentationml.presentation']]);
for (const ext of ['.ts','.tsx','.js','.jsx','.py','.java','.go','.rs','.css','.json','.yaml','.yml','.diff','.patch'])
  types.set(ext,'text/plain');
export interface FileTarget { workspace: string; file: string; at: number }
export function artifactsFor(s: WorkContext & { id: string; client: string }, lookup: Map<string,FileTarget>) {
  const found = new Map<string,{label: string; url: string; at: number; turn: string; target: FileTarget}>();
  if (!s.workspace || !isAbsolute(s.workspace)) return [];
  for (const fact of s.facts ?? []) for (const file of fact.files ?? []) {
    const path = resolve(s.workspace, file);
    const local = relative(s.workspace, path);
    if (!local || isAbsolute(local) || local.split(sep).some(p => p.startsWith('.')) || !types.has(extname(file).toLowerCase())) continue;
    const id = createHash('sha256').update(JSON.stringify([s.client,s.id,s.workspace,file,fact.id,fact.at])).digest('hex');
    const target = {workspace:s.workspace,file:path,at:fact.at};
    lookup.set(id,target);
    found.set(path,{label:basename(path),url:'/api/artifacts/'+id,at:fact.at,turn:fact.turn,target});
  }
  return [...found.values()].map(({target, ...item}) => {
    let modifiedAt: number | undefined;
    try { modifiedAt = inspectArtifact(target, (_fd, _type, mtime) => mtime); }
    catch { /* A file may have been removed, moved, or become unreadable. */ }
    return {...item, available:modifiedAt !== undefined, modifiedAt};
  });
}

function inspectArtifact<T>(target: FileTarget, inspect: (fd: number, type: string, modifiedAt: number) => T): T | undefined {
  const root = realpathSync(target.workspace);
  const path = realpathSync(target.file);
  const local = relative(root,path);
  const type = types.get(extname(path).toLowerCase());
  if (!type || !local || isAbsolute(local) || local.split(sep).some(p => p.startsWith('.'))) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4*1024*1024) return;
    return inspect(fd, type, Math.floor(stat.mtimeMs));
  } finally { closeSync(fd); }
}

export function readArtifact(target: FileTarget) {
  return inspectArtifact(target, (fd, type) =>
    ({type: type.startsWith('text/') ? type+'; charset=utf-8' : type, data:readFileSync(fd)}));
}
