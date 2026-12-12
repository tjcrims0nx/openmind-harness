// Analyze only the submitted rectangular dataset. No files, remote URLs,
// formulas, user code, credentials, or model requests enter this operation.
const numeric=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function csv(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>65536)throw Error('CSV must fit within 64 KiB.');
 text=text.replace(/^\uFEFF/,'');
 const rows=[];
 let row=[],field='',quoted=false,closed=false;
 const cell=()=>{if(row.length>=24)throw Error('Use at most 24 columns.');row.push(field);field='';closed=false;};
 const line=()=>{cell();rows.push(row);row=[];if(rows.length>2001)throw Error('Use at most 2,000 data rows.');};
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){
   if(c!=='"')field+=c;
   else if(text[i+1]==='"'){field+='"';i++;}
   else{quoted=false;closed=true;}
  }else if(c===',')cell();
  else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;line();}
  else if(c==='"'&&!field&&!closed)quoted=true;
  else{if(closed||c==='"')throw Error('Invalid CSV quoting.');field+=c;}
 }
 if(quoted)throw Error('Unclosed quoted field.');
 if(row.length||field||closed)line();
 return rows;
}
export function analyzeCsv(text){
 const [header,...rows]=csv(text);
 if(!header||!rows.length)throw Error('Include a header and at least one data row.');
 const names=header.map(x=>x.trim());
 if(names.some(x=>!x||x.length>100)||new Set(names).size!==names.length)throw Error('Use distinct column names of 1–100 characters.');
 if(rows.some(row=>row.length!==names.length))throw Error('Every row must match the header width.');
 const columns=names.map((name,i)=>{
  let present=0,numericCount=0,min=Infinity,max=-Infinity;
  const values=[];
  for(const row of rows){
   const text=row[i].trim();
   if(!text)continue;
   present++;
   const value=Number(text);
   if(!numeric.test(text)||!Number.isFinite(value))continue;
   numericCount++;values.push(value);min=Math.min(min,value);max=Math.max(max,value);
  }
  const summary={name,present,missing:rows.length-present};
  if(!present||numericCount!==present)return {...summary,type:present?'text':'empty'};
  // Normalize before summing so finite values near Number.MAX_VALUE do not overflow.
  const scale=Math.max(Math.abs(min),Math.abs(max));
  let sum=0,correction=0;
  if(scale)for(const value of values){
   const adjusted=value/scale-correction,next=sum+adjusted;
   correction=(next-sum)-adjusted;sum=next;
  }
  const mean=Math.max(-1,Math.min(1,sum/present))*scale;
  return {...summary,type:'number',min,max,mean};
 });
 return {rows:rows.length,columns};
}
