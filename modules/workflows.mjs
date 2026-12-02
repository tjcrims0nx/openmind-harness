/** Sequential, resumable workflow definitions. Task handlers execute only known operations. */
export function validateWorkflow(def,registeredKinds){
  if(!def||typeof def.name!=='string'||!Array.isArray(def.steps)||def.steps.length<1||def.steps.length>50)throw new TypeError('Invalid workflow');
  if(def.steps.some(s=>!s||typeof s.kind!=='string'||!registeredKinds.includes(s.kind)||typeof s.input!=='object'||s.input===null))throw new TypeError('Unknown workflow step');
  // Approval is per-execution, granted by a human at execution time. It is
  // never stored in a workflow: a baked-in approval would let an
  // approval-gated operation execute without a human approving that run.
  return {name:def.name,steps:def.steps.map(s=>{const input=structuredClone(s.input);delete input.approved;return {kind:s.kind,input};})};
}
export class WorkflowRunner {
  constructor(queue){this.queue=queue;}
  async submit(def){
    const clean=validateWorkflow(def,Object.keys(this.queue.handlers));
    const tasks=await this.queue.enqueueSequence(clean.steps);
    return {name:clean.name,taskIds:tasks.map(task=>task.id)};
  }
  async executeSequential(def){const clean=validateWorkflow(def,Object.keys(this.queue.handlers));const results=[];for(const step of clean.steps){const task=await this.queue.enqueue(step.kind,step.input);const result=await this.queue.runById(task.id);results.push(result);if(result?.status!=='completed')break;}return {name:clean.name,results};}
}
