import assert from 'node:assert/strict';
import test from 'node:test';
import { matchedPairReview } from '../src/matchedPairReview.ts';
const source_kind='checkpoint_counts';
const valid={state:'available',source_kind,review_total:12,factual_inconsistency:2,blocked:3,incomplete_or_error:1,weak_control:2,other_reviewed:4};
const base={configured:true,read_only:true};
const withPair=matched_pair_review=>({...base,matched_pair_review});
const invalid=value=>assert.deepEqual(matchedPairReview(withPair(value)),{state:'invalid'});
const sentinel='SYNTHETIC_PRIVATE_SENTINEL_NEVER_RENDER';
test('all fixed numeric categories preserved; no raw fields or rankings',()=>{
 assert.deepEqual(matchedPairReview(withPair(valid)),{state:'available',total:12,rows:[
  {label:'Factual consistency needs review',count:2},{label:'Blocked reviews',count:3},
  {label:'Incomplete or error',count:1},{label:'Control checks need review',count:2},{label:'Other reviewed',count:4}]});
});
test('older response without optional field is missing',()=>assert.deepEqual(matchedPairReview(base),{state:'missing'}));
test('explicit missing valid state',()=>assert.deepEqual(matchedPairReview(withPair({state:'missing',source_kind})),{state:'missing'}));
test('explicit invalid valid state',()=>assert.deepEqual(matchedPairReview(withPair({state:'invalid',source_kind})),{state:'invalid'}));
test('missing state with false zero is invalid',()=>invalid({state:'missing',source_kind,review_total:0}));
test('available state extra content is invalid and discarded',()=>{const result=matchedPairReview(withPair({...valid,raw:sentinel}));assert.deepEqual(result,{state:'invalid'});assert.ok(!JSON.stringify(result).includes(sentinel));});
test('invalid state extra content is discarded',()=>invalid({state:'invalid',source_kind,source:sentinel}));
test('missing state without exact source is invalid',()=>invalid({state:'missing'}));
test('unexpected source is invalid',()=>invalid({...valid,source_kind:sentinel}));
test('unexpected state is invalid',()=>invalid({...valid,state:sentinel}));
test('missing category invalid',()=>{const {blocked,...missing}=valid;invalid(missing);});
test('string count invalid',()=>invalid({...valid,blocked:'3'}));
test('negative count invalid',()=>invalid({...valid,blocked:-1}));
test('fraction count invalid',()=>invalid({...valid,blocked:2.5}));
test('NaN and Infinity invalid',()=>{invalid({...valid,blocked:NaN});invalid({...valid,review_total:Infinity});});
test('under-reporting and over-reporting invalid',()=>{invalid({...valid,review_total:11});invalid({...valid,review_total:13});});
test('unsafe sum invalid',()=>invalid({...valid,review_total:Number.MAX_SAFE_INTEGER,factual_inconsistency:Number.MAX_SAFE_INTEGER,blocked:1,incomplete_or_error:0,weak_control:0,other_reviewed:0}));
test('unsafe integer invalid',()=>invalid({...valid,review_total:Number.MAX_SAFE_INTEGER+1}));
test('array,null and arbitrary text invalid',()=>{invalid([]);invalid(null);invalid(sentinel);});
test('false or missing read-only/configured flags invalid',()=>{
 for(const bad of [{...withPair(valid),configured:false},{...withPair(valid),read_only:false},{matched_pair_review:valid}])assert.deepEqual(matchedPairReview(bad),{state:'invalid'});
});
test('zero is available but separate from missing',()=>{const result=matchedPairReview(withPair({...valid,review_total:0,factual_inconsistency:0,blocked:0,incomplete_or_error:0,weak_control:0,other_reviewed:0}));assert.equal(result.state,'available');assert.equal(result.total,0);assert.ok(result.rows.every(x=>x.count===0));});

test('backend review cap accepted exactly, over-cap rejected',()=>{
 const max={...valid,review_total:512*512,factual_inconsistency:512*512,blocked:0,incomplete_or_error:0,weak_control:0,other_reviewed:0};
 assert.equal(matchedPairReview(withPair(max)).state,'available');invalid({...max,review_total:max.review_total+1,factual_inconsistency:max.factual_inconsistency+1});
});
