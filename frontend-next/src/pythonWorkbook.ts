import {entryBlob,inspectArchive} from './inspectArchive';
import type {FileEntry} from '@zip.js/zip.js';

export const pythonInputLimit=20*1024;
export const isPythonWorkbook=(name:string)=>/\.xlsx$/i.test(name);
const spreadsheetNS=['http://schemas.openxmlformats.org/spreadsheetml/2006/main','http://purl.oclc.org/ooxml/spreadsheetml/main'];
const relNS=['http://schemas.openxmlformats.org/officeDocument/2006/relationships','http://purl.oclc.org/ooxml/officeDocument/relationships'];
const packageNS='http://schemas.openxmlformats.org/package/2006/relationships';
const kids=(node:Element,name:string)=>[...node.children].filter(child=>child.localName===name&&child.namespaceURI===node.namespaceURI);
const textRuns=(node:Element)=>kids(node,'t').concat(kids(node,'r').flatMap(r=>kids(r,'t'))).map(t=>t.textContent??'').join('');
const validSheetPath=/^(?:\/xl\/|xl\/)?(worksheets\/[A-Za-z0-9_.-]+\.xml)$/;

async function xml(entry:FileEntry){
 const raw=new TextDecoder('utf-8',{fatal:true}).decode(await (await entryBlob(entry,1024*1024)).arrayBuffer());
 if(/<!DOCTYPE/i.test(raw))throw Error('Unsupported workbook XML.');
 const doc=new DOMParser().parseFromString(raw,'application/xml');
 if(doc.getElementsByTagNameNS('*','parsererror').length)throw Error('Invalid workbook XML.');
 return doc.documentElement;
}
function requireRoot(root:Element,name:string,ns:string[]){
 if(root.localName!==name||!ns.includes(root.namespaceURI??''))throw Error('Invalid workbook part.');
}

// Keep original worksheet names and sparse cell addresses. Values are literal
// strings (not Excel-formatted numbers/dates); formulas are never evaluated.
// Read only known internal OOXML parts, never hyperlinks or external targets.
export async function pythonWorkbookInput(file:File){
 const {entries,close}=await inspectArchive(file);
 try{
  const byName=new Map<string,FileEntry>();
  for(const entry of entries){
   if(entry.directory)continue;
   if(byName.has(entry.filename))throw Error('Duplicate workbook parts.');
   byName.set(entry.filename,entry as FileEntry);
  }
  function requirePart(name:string){
   const part=byName.get(name);
   if(!part)throw Error('Workbook is missing an internal part.');
   return part;
  }
  const workbook=await xml(requirePart('xl/workbook.xml'));
  requireRoot(workbook,'workbook',spreadsheetNS);
  const rels=await xml(requirePart('xl/_rels/workbook.xml.rels'));
  requireRoot(rels,'Relationships',[packageNS]);
  const relations=new Map<string,string>();
  for(const rel of kids(rels,'Relationship')){
   const id=rel.getAttribute('Id')??'', type=rel.getAttribute('Type')??'';
   if(!relNS.some(ns=>type===ns+'/worksheet'))continue;
   const path=(rel.getAttribute('Target')??'').match(validSheetPath)?.[1];
   if(!id||relations.has(id)||!path||rel.getAttribute('TargetMode')==='External')
    throw Error('Unsupported worksheet relationship.');
   relations.set(id,'xl/'+path);
  }
  const sheetsNode=kids(workbook,'sheets')[0];
  const sheetDefs=sheetsNode?kids(sheetsNode,'sheet'):[];
  if(!sheetDefs.length||sheetDefs.length>16)throw Error('Choose a workbook with 1 to 16 worksheets.');
  const stringPart=byName.get('xl/sharedStrings.xml');
  let strings:string[]=[];
  if(stringPart){
   const root=await xml(stringPart);
   requireRoot(root,'sst',spreadsheetNS);
   const items=kids(root,'si');
   if(items.length>20000)throw Error('Workbook has too many shared strings.');
   strings=items.map(textRuns);
  }
  const sheets:{name:string;cells:Record<string,string>}[]=[];
  const names=new Set<string>(), usedPaths=new Set<string>(), encoder=new TextEncoder();
  let size=0, count=0;
  for(const sheet of sheetDefs){
   const id=relNS.map(ns=>sheet.getAttributeNS(ns,'id')).find(Boolean);
   const path=id?relations.get(id):undefined, name=sheet.getAttribute('name')??'';
   if(!path||!name||names.has(name)||usedPaths.has(path))throw Error('Invalid worksheet identity.');
   names.add(name);usedPaths.add(path);
   const root=await xml(requirePart(path));
   requireRoot(root,'worksheet',spreadsheetNS);
   const data=kids(root,'sheetData')[0], cells:Record<string,string>=Object.create(null);
   const addresses=new Set<string>();
   for(const row of data?kids(data,'row'):[]){
    for(const cell of kids(row,'c')){
     const address=cell.getAttribute('r')??'', match=address.match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/);
     const col=match?[...match[1]].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0):0;
     if(!match||col>16384||Number(match[2])>1048576||addresses.has(address)||++count>10000)
      throw Error('Invalid or too many worksheet cells.');
     addresses.add(address);
     const type=cell.getAttribute('t'), raw=kids(cell,'v')[0]?.textContent??'';
     let value=raw;
     if(type==='s'){
      if(!/^(0|[1-9][0-9]{0,5})$/.test(raw)||strings[Number(raw)]===undefined)
       throw Error('Invalid workbook shared string.');
      value=strings[Number(raw)];
     }else if(type==='inlineStr'){
      const inline=kids(cell,'is')[0];
      value=inline?textRuns(inline):'';
     }
     if(value==='')continue;
     size+=encoder.encode(JSON.stringify(address)+':'+JSON.stringify(value)+',').length;
     if(size>pythonInputLimit)throw Error('Worksheet data exceeds the 20 KiB Python input limit.');
     cells[address]=value;
    }
   }
   sheets.push({name,cells});
  }
  const bytes=encoder.encode(JSON.stringify({sheets}));
  if(bytes.length>pythonInputLimit)throw Error('Worksheet data exceeds the 20 KiB Python input limit.');
  return {size:bytes.length,data:btoa(String.fromCharCode(...bytes))};
 }finally{await close();}
}
