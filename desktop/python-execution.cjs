'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const MAX_SOURCE_BYTES = 8 * 1024;
const MAX_ATTACHMENT_BYTES = 20 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const STARTS_PER_MINUTE = 4;
const WINDOW_MS = 60_000;

function preparedRun(value) {
 if (!value || typeof value !== 'object' || Array.isArray(value) ||
     !Object.hasOwn(value,'source') || typeof value.source !== 'string' || !value.source.trim() ||
     value.source.includes('\0') || Buffer.byteLength(value.source) > MAX_SOURCE_BYTES) return null;
 const source=value.source;
 const code=Buffer.from(source,'utf8');
 const consent={bytes:code.length,digest:createHash('sha256').update(code).digest('hex')};
 if (Object.keys(value).length===1) return {program:source,consent};
 if (Object.keys(value).length!==2 || !Object.hasOwn(value,'attachment')) return null;
 const attachment=value.attachment;
 if (!attachment || typeof attachment!=='object' || Array.isArray(attachment) ||
     Object.keys(attachment).length!==2 || !Object.hasOwn(attachment,'name') || !Object.hasOwn(attachment,'data') ||
     typeof attachment.name!=='string' || !attachment.name.trim() || attachment.name.length>255 ||
     /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/]/u.test(attachment.name) ||
     typeof attachment.data!=='string' || !attachment.data || attachment.data.length>Math.ceil(MAX_ATTACHMENT_BYTES/3)*4 ||
     !/^[a-zA-Z0-9+/]+={0,2}$/.test(attachment.data)) return null;
 const bytes=Buffer.from(attachment.data,'base64');
 if (!bytes.length || bytes.length>MAX_ATTACHMENT_BYTES || bytes.toString('base64')!==attachment.data || bytes.includes(0)) return null;
 try { new TextDecoder('utf-8',{fatal:true}).decode(bytes); } catch { return null; }
 // Treat the selected bytes strictly as data. The fixed hex literals cannot
 // alter wrapper syntax. Preserve future imports/line numbers in the script.
 // At these limits the wrapped program remains below the OS backends' 64 KiB.
 const program="exec(compile(bytes.fromhex('"+code.toString('hex')+"').decode('utf-8'), '<analysis>', 'exec'), {'__name__':'__main__', 'omh_input':bytes.fromhex('"+bytes.toString('hex')+"').decode('utf-8')})\n";
 consent.attachment={name:attachment.name,bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
 return {program,consent};
}

function createPythonExecution({ authorize, approve, audit, execute, platform, now = () => performance.now() }) {
 const starts=[];
 let active;
 async function run(context, request) {
  if (!authorize(context)) return {status:'denied'};
  const payload=preparedRun(request);
  if (!payload) return {status:'invalid'};
  if (active) return {status:'busy'};
  if (!execute || !audit) return {status:'unavailable'};
  const controller=new AbortController();
  const job={context,controller,runId:randomUUID()};
  active=job;
  const record=event=>audit.append({runId:job.runId,platform,event});
  try {
   const current=now();
   while (starts.length&&current-starts[0]>=WINDOW_MS) starts.shift();
   if (starts.length>=STARTS_PER_MINUTE) return {status:'rate-limited'};
   const selection=await approve(payload.consent);
   if (controller.signal.aborted || !authorize(context)) {
    record('cancelled');
    return {status:'cancelled'};
   }
   if (selection!==true) {
    record('denied');
    return {status:'cancelled'};
   }
   record('approved');
   record('started');
   starts.push(now());
   let result;
   try {
    result=await execute(payload.program,{signal:controller.signal});
   } catch (error) {
    const status=controller.signal.aborted?'cancelled':
     error?.code==='PYTHON_TIMEOUT'||error?.message==='Python execution deadline exceeded'?'timed-out':
     error?.code==='PYTHON_LIMIT'||error?.message==='Python output limit exceeded'?'resource-limit':'failed';
    record(status);
    return {status};
   }
   if (controller.signal.aborted||!authorize(context)) {
    record('cancelled');
    return {status:'cancelled'};
   }
   if (typeof result?.stdout!=='string'||typeof result.stderr!=='string'||
       Buffer.byteLength(result.stdout)+Buffer.byteLength(result.stderr)>MAX_OUTPUT_BYTES) {
    record('resource-limit');
    return {status:'resource-limit'};
   }
   record('completed');
   return {status:'ok',stdout:result.stdout,stderr:result.stderr};
  } catch {
   // Never fall back to a direct interpreter, return unaudited output, or
   // expose host exception messages. Native backends must bound the OS job.
   return {status:'unavailable'};
  } finally {
   if (active===job) active=undefined;
  }
 }
 function cancel(context) {
  if (!active||!authorize(context)||!authorize(active.context)||
      active.context.sender!==context.sender) return false;
  active.controller.abort();
  return true;
 }
 function invalidate() { active?.controller.abort(); }
 return Object.freeze({run,cancel,invalidate});
}
module.exports={createPythonExecution,MAX_SOURCE_BYTES,MAX_ATTACHMENT_BYTES};
