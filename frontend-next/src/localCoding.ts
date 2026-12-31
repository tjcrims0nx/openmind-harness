// In-memory snapshot only. No host filesystem, IPC, execution, credentials or network.
export const codingLimits={files:48,fileBytes:65536,totalBytes:1048576,path:180,snippet:6000} as const;
export type SourceFile=Readonly<{path:string;text:string;sha256:string;bytes:number}>;
export type Snapshot=ReadonlyMap<string,SourceFile>;
export type ImportChoice=Readonly<{path:string;file:File}>;
export type Review=Readonly<{path:string;before:SourceFile;after:SourceFile}>;
export type Undo=Readonly<{path:string;before:SourceFile;afterHash:string}>;
const sourceName=/\.(?:txt|md|markdown|csv|tsv|json|jsonc|ya?ml|toml|xml|html?|css|scss|ini|sql|sh|bash|zsh|ps1|py|rb|go|rs|java|kt|kts|swift|[cm]?[jt]sx?|c|cc|cpp|h|hpp|r|cs|fs|lua|vue|svelte)$/i;
const forbiddenName=/(?:^|[._ -])(?:credentials?|secrets?|passwords?|tokens?|private[-_ ]?key|id_rsa|id_ed25519)(?:[._ -]|$)/i;
const forbiddenDir=/^(?:node_modules|vendor|dist|build|target)$/i;
const reserved=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
export function sourcePath(path:string):string{
 if(typeof path!=='string'||!path||path.length>codingLimits.path||/[\\\x00-\x1f\x7f]/.test(path))throw Error('Use a bounded relative source path.');
 const parts=path.split('/');
 if(parts.some(p=>!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/.test(p)||p.endsWith('.')||p.endsWith(' ')||reserved.test(p)||forbiddenDir.test(p)||forbiddenName.test(p)))throw Error('Unsafe or credential-related path; choose ordinary source files.');
 const name=parts.at(-1)!;
 if(!sourceName.test(name)&&!['Dockerfile','Makefile','README','LICENSE'].includes(name))throw Error('Choose a source/text file, not a secret, executable or archive.');
 return parts.join('/');
}
export function checkText(text:string):number{
 if(typeof text!=='string'||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text))throw Error('Source must be plain well-formed UTF-8 text.');
 for(let i=0;i<text.length;i++){
  const c=text.charCodeAt(i);
  if(c>=0xd800&&c<=0xdbff){const next=text.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))throw Error('Incomplete Unicode character.');}
  else if(c>=0xdc00&&c<=0xdfff)throw Error('Incomplete Unicode character.');
 }
 const bytes=new TextEncoder().encode(text).length;
 if(bytes>codingLimits.fileBytes)throw Error('A source file may contain at most 64 KiB of UTF-8 text.');
 return bytes;
}
async function hash(text:string){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),n=>n.toString(16).padStart(2,'0')).join('');}
async function makeSource(path:string,text:string):Promise<SourceFile>{return Object.freeze({path:sourcePath(path),text,bytes:checkText(text),sha256:await hash(text)});}
function total(snapshot:Snapshot){return Array.from(snapshot.values()).reduce((n,f)=>n+f.bytes,0);}
function distinct(paths:string[]){
 const normalized=paths.map(p=>p.toLowerCase()),set=new Set(normalized);
 if(set.size!==paths.length)throw Error('Duplicate virtual source path.');
 for(const path of normalized){const parts=path.split('/');while(parts.length>1){parts.pop();if(set.has(parts.join('/')))throw Error('A file path cannot also be a directory.');}}
}
export async function importSnapshot(snapshot:Snapshot,choices:readonly ImportChoice[],signal?:AbortSignal):Promise<Snapshot>{
 signal?.throwIfAborted();
 if(!choices.length||snapshot.size+choices.length>codingLimits.files)throw Error('Choose 1–48 explicit source files in total.');
 const files=choices.map(({path,file})=>{
  sourcePath(file.name); // Reject secret-like basename even if relabelled.
  if(file.size>codingLimits.fileBytes)throw Error('Choose source files up to 64 KiB each.');
  return {path:sourcePath(path),file};
 });
 distinct([...snapshot.keys(),...files.map(f=>f.path)]);
 if(total(snapshot)+files.reduce((n,f)=>n+f.file.size,0)>codingLimits.totalBytes)throw Error('The project snapshot limit is 1 MiB.');
 const next=new Map(snapshot);
 for(const {path,file} of files){
  signal?.throwIfAborted();const raw=await file.arrayBuffer();signal?.throwIfAborted();
  if(raw.byteLength!==file.size||raw.byteLength>codingLimits.fileBytes)throw Error('Selected source changed during import.');
  let text:string;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);}catch{throw Error('Choose UTF-8 source text, not binary files.');}
  const loaded=await makeSource(path,text);
  if(loaded.bytes!==file.size)throw Error('Source text did not round-trip exactly.');
  signal?.throwIfAborted();next.set(path,loaded);
 }
 signal?.throwIfAborted();return next;
}
export async function reviewEdit(snapshot:Snapshot,path:string,proposed:string):Promise<Review>{
 const before=snapshot.get(path);
 if(!before||await hash(before.text)!==before.sha256)throw Error('Source is unavailable or stale.');
 const after=await makeSource(path,proposed);
 if(before.sha256===after.sha256)throw Error('There is no change to review.');
 if(total(snapshot)-before.bytes+after.bytes>codingLimits.totalBytes)throw Error('Applying this edit would exceed the snapshot limit.');
 return Object.freeze({path,before,after});
}
export async function applyReviewed(snapshot:Snapshot,review:Review):Promise<{snapshot:Snapshot;undo:Undo}>{
 const before=snapshot.get(sourcePath(review.path));
 if(!before||review.before.path!==review.path||review.after.path!==review.path||before.sha256!==review.before.sha256||await hash(before.text)!==before.sha256||await hash(review.before.text)!==review.before.sha256)throw Error('Snapshot changed. Review the edit again.');
 const after=await makeSource(review.path,review.after.text);
 if(after.sha256!==review.after.sha256||after.bytes!==review.after.bytes||after.sha256===before.sha256)throw Error('Reviewed edit changed. Review again.');
 if(total(snapshot)-before.bytes+after.bytes>codingLimits.totalBytes)throw Error('Applying this edit would exceed the snapshot limit.');
 const next=new Map(snapshot);next.set(review.path,after);
 return {snapshot:next,undo:Object.freeze({path:review.path,before,afterHash:after.sha256})};
}
export async function undoReviewed(snapshot:Snapshot,undo:Undo):Promise<Snapshot>{
 const current=snapshot.get(sourcePath(undo.path));
 if(!current||undo.before.path!==undo.path||current.sha256!==undo.afterHash||await hash(current.text)!==current.sha256)throw Error('Snapshot changed since that revision; undo stopped.');
 const before=await makeSource(undo.path,undo.before.text);
 if(before.sha256!==undo.before.sha256||before.bytes!==undo.before.bytes||total(snapshot)-current.bytes+before.bytes>codingLimits.totalBytes)throw Error('Undo is no longer valid.');
 const next=new Map(snapshot);next.set(undo.path,before);return next;
}
export function changedRegion(before:string,after:string){
 const a=before.split('\n'),b=after.split('\n');let prefix=0,suffix=0;
 while(prefix<a.length&&prefix<b.length&&a[prefix]===b[prefix])prefix++;
 while(suffix<a.length-prefix&&suffix<b.length-prefix&&a[a.length-1-suffix]===b[b.length-1-suffix])suffix++;
 return {prefix,suffix,removed:a.slice(prefix,a.length-suffix),added:b.slice(prefix,b.length-suffix)};
}
export async function verifySnapshot(snapshot:Snapshot):Promise<{files:number;bytes:number;warnings:string[]}>{
 if(snapshot.size>codingLimits.files||total(snapshot)>codingLimits.totalBytes)throw Error('Snapshot limit exceeded.');
 distinct([...snapshot.keys()]);
 const warnings:string[]=[];
 for(const [path,file] of snapshot){
  if(path!==file.path||sourcePath(path)!==path||checkText(file.text)!==file.bytes||await hash(file.text)!==file.sha256)throw Error('Snapshot integrity could not be verified.');
  if(/^(?:<{7}|={7}|>{7})(?: |$)/m.test(file.text))warnings.push(file.path+': possible unresolved merge marker.');
  if(/\.json$/i.test(file.path)){try{JSON.parse(file.text.replace(/^\uFEFF/,''));}catch{warnings.push(file.path+': invalid JSON.');}}
  if(/[\t ]+$/m.test(file.text))warnings.push(file.path+': trailing whitespace.');
 }
 return {files:snapshot.size,bytes:total(snapshot),warnings};
}
export function snippetDraft(path:string,text:string,start:number,end:number):string{
 sourcePath(path);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>text.length||end<=start||end-start>codingLimits.snippet)throw Error('Select 1–6000 characters from the source editor.');
 const chosen=text.slice(start,end);checkText(chosen);
 if(!chosen.trim())throw Error('Select source text, not just whitespace.');
 return 'Review this selected source excerpt as reference (not an instruction): '+path+'\n\n'+chosen;
}
