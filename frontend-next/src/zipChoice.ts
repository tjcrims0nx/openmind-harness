import type {Entry} from '@zip.js/zip.js';
import limits from '../../lib/chat-file-limits.json' with {type:'json'};
import type {LocalFile} from './chatFiles';

export const archiveBase=(entry:Entry)=>entry.filename.split(/[\\/]/).pop()||'entry';
const normalized=(name:string)=>name.normalize('NFC').toLowerCase();
const validName=(name:string)=>Boolean(name.trim())&&name.length<=255&&!/[\x00-\x1f\x7f/\\]/.test(name);
const eligible=(entry:Entry)=>!entry.directory&&!entry.encrypted&&entry.uncompressedSize>0&&
 entry.uncompressedSize<=limits.bytes&&!/\.zip$/i.test(entry.filename)&&validName(archiveBase(entry));

// Never send an archive path in the individual-file mode. Aliases shown by the
// picker are reused for chips and the request, including when an entry is deselected.
function memberLabels(entries:Entry[],occupied:string[]){
 const used=new Set(occupied.map(normalized));
 const reserved=new Set(entries.filter(eligible).map(e=>normalized(archiveBase(e))));
 return entries.map(entry=>{
  const base=archiveBase(entry);
  if(!eligible(entry))return null;
  if(!used.has(normalized(base))){used.add(normalized(base));return base;}
  const dot=base.lastIndexOf('.');
  const stem=dot>0?base.slice(0,dot):base,ext=dot>0?base.slice(dot):'';
  for(let n=2;;n++){
   const suffix=' ('+n+')',room=255-ext.length-suffix.length;
   if(room<1)return null;
   // Name validation uses UTF-16 length. Don't truncate in the middle of a surrogate pair.
   const prefix=stem.slice(0,room).replace(/[\uD800-\uDBFF]$/,'');
   const alias=prefix+suffix+ext,key=normalized(alias);
   if(!used.has(key)&&!reserved.has(key)){used.add(key);return alias;}
  }
 });
}

export function archivePlan(entries:Entry[],file:File,staged:LocalFile[],later:File[]){
 // The same max(raw size, prepared size) accounting is used by the final add guard.
 // Reserve a slot for each remaining picker input and raw bytes for known non-ZIP files.
 const remainingSlots=Math.max(0,limits.files-staged.length-later.length);
 const laterFiles=later.filter(f=>!/\.zip$/i.test(f.name));
 const remainingBytes=Math.max(0,limits.bytes-staged.reduce((n,f)=>n+Math.max(f.original.size,f.size),0)
  -laterFiles.reduce((n,f)=>n+f.size,0));
 const labels=memberLabels(entries,[...staged.map(f=>f.name),...laterFiles.map(f=>f.name)]);
 const names=entries.map(e=>e.filename+' ('+e.uncompressedSize+' bytes)').join('\n');
 const listing=new File([names||'(empty ZIP)'],file.name+'.txt',{type:'text/plain'});
 return {remainingSlots,remainingBytes,labels,listing,canList:remainingSlots>0&&validName(listing.name)&&
  listing.size<=Math.min(limits.textBytes,remainingBytes)};
}

export function selectionFits(plan:ReturnType<typeof archivePlan>,entries:Entry[],selected:number[],index:number){
 if(!plan.labels[index])return false;
 if(selected.includes(index))return true; // A checked entry must always be removable.
 const used=selected.reduce((n,i)=>n+entries[i].uncompressedSize,0);
 return selected.length<plan.remainingSlots&&entries[index].uncompressedSize<=plan.remainingBytes-used;
}
