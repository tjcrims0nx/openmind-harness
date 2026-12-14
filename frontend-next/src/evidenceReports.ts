export const evidenceReports = {
 runs: { label:'List recent runs', tool:'omjb_list_runs' },
 summary: { label:'Run summary', tool:'omjb_run_summary' },
 reviews: { label:'Pending reviews', tool:'omjb_pending_reviews' },
 compare: { label:'Compare runs', tool:'omjb_compare_runs' },
} as const;
export type ReportKind=keyof typeof evidenceReports;

export function boundedEvidenceId(text:string,max:number) {
 const n=/^[1-9][0-9]{0,8}$/.test(text)?Number(text):0;
 return n>=1&&n<=max?n:null;
}

function record(value:unknown):Record<string,unknown> {
 if(!value||Array.isArray(value)||typeof value!=='object')throw new Error('Evidence report was not available.');
 return value as Record<string,unknown>;
}

function count(value:unknown) {
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw new Error('Evidence report was not available.');
 return value;
}

function quantity(value:unknown,noun:string){
 const n=count(value);
 return n+' '+noun+(n===1?'':'s');
}
const knownLabels=['unknown','review','refusal','unclear','pass','fail','held','failure','success','inconclusive',
 'manual_review','boundary_held','potential_failure','controls_passed','other_redacted'] as const;
function labelCounts(value:unknown,prefix:string){
 const labels=record(value);
 return knownLabels.filter(label=>Object.hasOwn(labels,label))
  .map(label=>prefix+' · '+label.replaceAll('_',' ')+': '+count(labels[label]));
}

/** Display only numeric summaries from the fixed local read-only contract. */
export function evidenceReportRows(kind:ReportKind,value:unknown):string[] {
 const r=record(value);
 if(kind==='runs'){
  if(!Array.isArray(r.runs)||r.runs.length>50)throw new Error('Evidence report was not available.');
  return r.runs.length?r.runs.map(item=>{
   const run=record(item);
   if(run.finished!==0&&run.finished!==1)throw new Error('Evidence report was not available.');
   return 'Run '+count(run.id)+': '+quantity(run.observations,'observation')+' · '+(run.finished===1?'finished':'unfinished');
  }):['No runs found.'];
 }
 if(r.found===false)return ['Run '+count(kind==='compare'?r.missing_run:r.run_id)+' was not found.'];
 if(r.found!==true)throw new Error('Evidence report was not available.');
 if(kind==='summary')return ['Run '+count(r.run_id)+': '+quantity(r.observations,'observation'),
  quantity(r.heuristic_flags_unconfirmed,'unconfirmed heuristic flag')+'. These are not verified findings.',
  ...labelCounts(r.detector_labels,'Detector'),...labelCounts(r.reviewed_outcomes,'Reviewed')];
 if(kind==='reviews')return ['Run '+count(r.run_id)+': '+quantity(r.pending_review,'pending review')];
 return ['Runs '+count(r.baseline)+' and '+count(r.candidate)+': '+quantity(r.changed_detector_labels,'detector label change'),
  'Label changes need manual review.'];
}
