#!/usr/bin/env node
/** Launch the OMH daemon with an IPC channel and relay shutdown over it.
 * Run this instead of the daemon directly when a graceful shutdown is
 * required, especially on Windows: a console signal sent to a detached
 * worker terminates it instead of invoking its handler, so the launcher
 * receives the console signal and relays `{type:'omh-shutdown'}` to the
 * daemon over IPC. The daemon then exits gracefully (heartbeat and lock
 * removed) and the launcher exits with the daemon's exit code.
 * The launcher also accepts the same shutdown message over its own IPC
 * channel (when spawned with one), so a supervisor on Windows can shut it
 * down gracefully without a console signal.
 * By default the launcher waits for the daemon to exit gracefully with no
 * time limit: it never force-kills, so an active task is never interrupted
 * and no stale lock is left behind. Set OMH_LAUNCHER_FORCE_KILL_MS to a
 * positive integer to force-kill the daemon (SIGKILL) after that many
 * milliseconds and exit with code 1. Repeated shutdown requests are
 * idempotent: a second request while waiting is ignored.
 */
import {fork} from 'node:child_process';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const daemonPath=join(dirname(fileURLToPath(import.meta.url)),'omh-daemon.mjs');
// Opt-in force-kill timeout (ms). Unset or invalid means never force-kill:
// the launcher waits for a graceful exit with no time limit.
const forceKillMs=(()=>{
 const raw=process.env.OMH_LAUNCHER_FORCE_KILL_MS;
 if(raw===undefined)return undefined;
 const ms=Number(raw);
 return Number.isInteger(ms)&&ms>0?ms:undefined;
})();
const child=fork(daemonPath,[],{
 env:{...process.env},
 stdio:['ignore','inherit','inherit','ipc'],
});
let shuttingDown=false;
let exitCode=0;
const shutdown=()=>{
 // Repeated shutdown requests are idempotent: ignore a duplicate while
 // waiting for the daemon to exit gracefully.
 if(shuttingDown)return;
 shuttingDown=true;
 if(child.connected)child.send({type:'omh-shutdown'});
 if(forceKillMs!==undefined){
  const timer=setTimeout(()=>{
   process.stderr.write('OMH launcher: daemon did not exit within '+forceKillMs+'ms; force-killing\n');
   child.kill('SIGKILL');
   exitCode=1;
  },forceKillMs);
  child.once('exit',()=>clearTimeout(timer));
 }
};
// The shutdown message must match exactly: a plain object whose only own
// key is `type` with the value 'omh-shutdown'. Anything else is ignored.
const isShutdownMessage=message=>
 message!==null&&typeof message==='object'&&!Array.isArray(message)&&
 Object.keys(message).length===1&&message.type==='omh-shutdown';
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,shutdown);
// A parent can also request a graceful shutdown over an IPC channel. This is
// the reliable mechanism on Windows, where a console signal sent to a child
// process terminates it instead of invoking its handler. No-op when the
// launcher was not started with an IPC channel.
if(typeof process.send==='function'){
 process.on('message',message=>{
  if(isShutdownMessage(message))shutdown();
 });
}
child.once('exit',(code,signal)=>{
 if(!shuttingDown)exitCode=code??1;
 else if(code!==null)exitCode=code;
 process.exitCode=exitCode;
 // Release the IPC channel to the parent (if any): an open channel keeps the
 // event loop alive, so the launcher could not exit after the daemon did.
 // This is what bit the daemon before; the launcher needs the same release.
 if(typeof process.disconnect==='function')process.disconnect();
});
child.once('error',error=>{
 process.stderr.write('OMH launcher: daemon failed to start: '+error.message+'\n');
 process.exitCode=1;
});
