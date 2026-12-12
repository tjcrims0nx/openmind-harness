'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const MAX_SOURCE_BYTES = 8 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const STARTS_PER_MINUTE = 4;
const WINDOW_MS = 60_000;

function sourceFrom(value) {
 if (!value || typeof value !== 'object' || Array.isArray(value) ||
     Object.keys(value).length !== 1 || !Object.hasOwn(value,'source') ||
     typeof value.source !== 'string' || !value.source.trim() ||
     value.source.includes('\0') || Buffer.byteLength(value.source) > MAX_SOURCE_BYTES) return null;
 return value.source;
}

function createPythonExecution({ authorize, approve, audit, execute, platform, now = () => performance.now() }) {
 const starts=[];
 let active;
 async function run(context, request) {
  if (!authorize(context)) return {status:'denied'};
  const source=sourceFrom(request);
  if (source===null) return {status:'invalid'};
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
   const selection=await approve({
    bytes:Buffer.byteLength(source),
    digest:createHash('sha256').update(source).digest('hex')
   });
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
    result=await execute(source,{signal:controller.signal});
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
module.exports={createPythonExecution,MAX_SOURCE_BYTES};
