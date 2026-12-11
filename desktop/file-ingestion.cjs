'use strict';
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const {basename,extname} = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const MAX_FILE = 8 * 1024 * 1024;
const MAX_TOTAL = 32 * 1024 * 1024;
const MAX_COUNT = 10;
const TEXT = new Set(['.txt','.md','.csv','.json','.js','.ts','.py','.html','.css','.xml','.log']);
async function ingestSelectedFiles(paths) {
 if (!Array.isArray(paths) || paths.length > MAX_COUNT) throw new Error('Attachment count exceeded');
 const results = [];
 let total = 0;
 for (const path of paths) {
  if (typeof path !== 'string') throw new Error('Invalid selection');
  const before = await fs.lstat(path);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('Not a regular file');
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
   const stat = await handle.stat();
   if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > MAX_FILE || total + stat.size > MAX_TOTAL) throw new Error('Attachment rejected');
   const buffer = Buffer.alloc(stat.size + 1);
   let offset = 0;
   while (offset < buffer.length) {
    const {bytesRead} = await handle.read(buffer,offset,buffer.length-offset,offset);
    if (!bytesRead) break;
    offset += bytesRead;
   }
   const after = await handle.stat();
   if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('File changed during import');
   const bytes = buffer.subarray(0,offset);
   const ext = extname(path).toLowerCase();
   if (!TEXT.has(ext)) throw new Error('Unsupported attachment type');
   const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
   if (text.includes('\u0000')) throw new Error('Binary content rejected');
   total += offset;
   results.push({id:randomUUID(),name:basename(path),size:offset,sha256:createHash('sha256').update(bytes).digest('hex'),text});
  } finally { await handle.close(); }
 }
 return results;
}
module.exports = {ingestSelectedFiles,MAX_FILE,MAX_TOTAL,MAX_COUNT};
