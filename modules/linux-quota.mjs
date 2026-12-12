import {readFile,mkdir,writeFile,realpath,statfs,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

async function checkPool(pool){
 if(!pool?.startsWith('/sys/fs/cgroup/')||await realpath(pool)!==pool||
   (await statfs(pool)).type!==0x63677270)throw Error('A delegated cgroup v2 execution pool is required');
 const read=async name=>(await readFile(join(pool,name),'utf8')).trim();
 const [cpu,memory,swap,pids]=await Promise.all(['cpu.max','memory.max','memory.swap.max','pids.max'].map(read));
 const [quota,period]=cpu.split(/\s+/).map(Number);
 if(!(quota>0&&period>0&&quota<=period&&+memory>0&&+memory<=536870912&&swap==='0'&&+pids>0&&+pids<=64))
  throw Error('Aggregate cgroup limits required');
}
export async function reserveLinuxQuota(){
 const pool=process.env.OMH_CGROUP_ROOT;
 await checkPool(pool);
 for(let slot=0;slot<4;slot++){
  const dir=join(pool,'job-'+slot);
  try{await mkdir(dir);}catch(e){if(e.code==='EEXIST')continue;throw e;}
  try{
   for(const [name,value] of Object.entries({'cpu.max':'50000 100000','memory.max':'134217728','memory.swap.max':'0','pids.max':'16','memory.oom.group':'1'}))
    await writeFile(join(dir,name),value);
   return {dir,async release(){
    await writeFile(join(dir,'cgroup.kill'),'1');
    for(let retry=0;;retry++){
     try{await rmdir(dir);return;}catch(e){if(e.code!=='EBUSY'||retry===49)throw e;await delay(20);}
    }
   }};
  }catch(error){await rmdir(dir);throw error;}
 }
 throw Error('Aggregate sandbox concurrency limit reached');
}
