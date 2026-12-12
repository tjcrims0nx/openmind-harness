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
// Every finite binary64 value is an integer multiple of 2^-1074.
// Keep that integer sum exactly so cancelling terms cannot lose small rows.
function meanOfFiniteValues(values){
 const bits=new DataView(new ArrayBuffer(8));
 const implicitBit=1n<<52n;
 let sum=0n;
 for(const value of values){
  bits.setFloat64(0,value);
  const raw=bits.getBigUint64(0);
  const exponent=(raw>>52n)&0x7ffn;
  const fraction=raw&(implicitBit-1n);
  const units=exponent===0n?fraction:(implicitBit+fraction)<<(exponent-1n);
  sum+=value<0?-units:units;
 }
 // Divide in units of the result's ULP, rounding only once (ties to even).
 const magnitude=sum<0n?-sum:sum;
 const count=BigInt(values.length);
 const shift=Math.max(0,(magnitude/count).toString(2).length-53);
 const divisor=count<<BigInt(shift);
 let rounded=magnitude/divisor;
 const twiceRemainder=2n*(magnitude%divisor);
 if(twiceRemainder>divisor||(twiceRemainder===divisor&&rounded%2n===1n))rounded++;
 return (sum<0n?-1:1)*Number(rounded)*2**(shift-1074);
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
  return {...summary,type:'number',min,max,mean:meanOfFiniteValues(values)};
 });
 return {rows:rows.length,columns};
}
