import {test} from 'node:test';
import assert from 'node:assert/strict';
import {barChartLayout,readPythonOutput} from '../src/pythonArtifacts.ts';

const prefix='OMH_CHART_V1 ';
const sample={title:'Monthly data <as text>',labels:['loss','profit'],values:[-3,9]};

test('extracts bounded inert chart and preserves emitted text',()=>{
 const result=readPythonOutput('Summary\r\n'+prefix+JSON.stringify(sample)+'\r\n');
 assert.deepEqual(result,{text:'Summary',chart:sample});
 const {width,height,zero,rows}=barChartLayout(result.chart);
 assert.ok(width<=720&&height<=540);
 assert.ok(rows[0].x<zero&&rows[0].width>0&&rows[1].x===zero&&rows[1].width>0);
});

test('leaves malformed, unsupported, overlarge, and ambiguous chart declarations as plain stdout',()=>{
 const cases=[
  'not JSON', '{"title":"x","labels":["a"],"values":[1e300]}',
  JSON.stringify({...sample,markup:'<b>not allowed</b>'}),
  JSON.stringify({...sample,labels:['\u202E']}),
  JSON.stringify({...sample,labels:['a'],values:[1,2]}),
  JSON.stringify({...sample,title:'x'.repeat(3800)}),
  JSON.stringify({...sample,labels:Array(13).fill('a'),values:Array(13).fill(1)}),
  JSON.stringify(sample)+'\n'+prefix+JSON.stringify(sample),
  JSON.stringify(sample)+'\nline after chart',
 ];
 for(const value of cases){
  const stdout='Safe text\n'+prefix+value+'\n';
  assert.deepEqual(readPythonOutput(stdout),{text:stdout});
 }
});

test('all zeros still produce finite coordinates',()=>{
 const {rows}=barChartLayout({title:'A',labels:['X'],values:[0]});
 assert.ok(Number.isFinite(rows[0].x));
 assert.equal(rows[0].width,0);
});
