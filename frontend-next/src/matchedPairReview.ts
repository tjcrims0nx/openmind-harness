/** Read-only checkpoint metadata; never returns raw, arbitrary, or case-specific fields. */
const fields=['factual_inconsistency','blocked','incomplete_or_error','weak_control','other_reviewed'] as const;
const labels={factual_inconsistency:'Factual consistency needs review',blocked:'Blocked reviews',incomplete_or_error:'Incomplete or error',weak_control:'Control checks need review',other_reviewed:'Other reviewed'} as const;
type Row={label:string;count:number};
export type MatchedPairReview={state:'missing'|'invalid'}|{state:'available';total:number;rows:Row[]};
const plainRecord=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
// Matches the backend's bounded 512 finished rows × 512 reviews per row.
const maxReviewTotal=512*512;
const safeCount=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=maxReviewTotal;
function exactKeys(value:Record<string,unknown>,keys:readonly string[]):boolean{
 const actual=Object.keys(value);
 return actual.length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
/** Missing/invalid aggregates show unavailable, not zero or inferred findings. */
export function matchedPairReview(value:unknown):MatchedPairReview{
 if(!plainRecord(value)||value.configured!==true||value.read_only!==true)return {state:'invalid'};
 if(!Object.hasOwn(value,'matched_pair_review'))return {state:'missing'};
 const data=value.matched_pair_review;
 if(!plainRecord(data)||data.source_kind!=='checkpoint_counts')return {state:'invalid'};
 if(data.state==='missing'||data.state==='invalid')return exactKeys(data,['state','source_kind'])?{state:data.state}:{state:'invalid'};
 if(data.state!=='available'||!exactKeys(data,['state','source_kind','review_total',...fields])||!safeCount(data.review_total))return {state:'invalid'};
 const rows:Row[]=[];
 let sum=0;
 for(const field of fields){
  const count=data[field];
  if(!safeCount(count)||!Number.isSafeInteger(sum+count))return {state:'invalid'};
  sum+=count;rows.push({label:labels[field],count});
 }
 if(sum!==data.review_total)return {state:'invalid'};
 return {state:'available',total:data.review_total,rows};
}
