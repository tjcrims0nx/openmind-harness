/** Persistent trace journal for OMH runner; opt-in, newline-delimited. */
import {mkdir,appendFile,readFile} from 'node:fs/promises';
import {dirname,basename} from 'node:path';
import {redact} from './trace.mjs';
const TYPES=new Set(['task.queued','task.started','task.finished','workflow.started','workflow.finished','sandbox.denied','memory.updated','skill.published','agent.event']);
// Cap preserved corrupt lines in memory so one huge corrupt file cannot
// grow the journal unboundedly; the count is still exact and the lines
// themselves remain on disk in the journal file.
const MAX_PRESERVED_CORRUPT_LINES=100;
export class TraceJournal {
 constructor(file,{enabled=false}={}){this.file=file;this.enabled=enabled;this.degraded=false;this.skipped=0;this.skippedLines=[];this.totalLines=0;}
 async record(type,fields={}){if(!TYPES.has(type))throw new TypeError('Unknown event');if(!this.enabled)return false;await mkdir(dirname(this.file),{recursive:true});await appendFile(this.file,JSON.stringify({at:new Date().toISOString(),type,fields:redact(fields)})+'\n',{mode:0o600});return true;}
 // Read the journal, preserving corrupt lines as evidence instead of
 // silently dropping them: they stay in the file, and this instance
 // records how many were skipped and (up to the cap) their raw text.
 // auditIntegrity() reports the degraded state to callers.
 async read({limit=100}={}){
  if(!Number.isInteger(limit)||limit<1||limit>10000)throw new RangeError('Invalid limit');
  let content;
  try{content=await readFile(this.file,'utf8');}
  catch(e){if(e.code==='ENOENT'){this.degraded=false;this.skipped=0;this.skippedLines=[];this.totalLines=0;return [];}throw e;}
  const lines=content.trim().split('\n').filter(Boolean);
  this.totalLines=lines.length;
  this.skipped=0;this.skippedLines=[];
  const entries=[];
  for(const line of lines){
   try{entries.push(JSON.parse(line));}
   catch{
    this.skipped++;
    if(this.skippedLines.length<MAX_PRESERVED_CORRUPT_LINES)this.skippedLines.push(line);
   }
  }
  this.degraded=this.skipped>0;
  if(this.degraded)process.stderr.write('OMH audit: skipped '+this.skipped+' corrupt line(s) in '+basename(this.file)+'; audit integrity is degraded\n');
  return entries.slice(-limit);
 }
 auditIntegrity(){return {degraded:this.degraded,skipped:this.skipped,total:this.totalLines,skippedLines:[...this.skippedLines]};}
}
