import {downloadFile} from './FileTools';
const extensions:Record<string,string>={javascript:'js',typescript:'ts',python:'py',bash:'sh',markdown:'md',csv:'csv',json:'json',html:'html',css:'css',xml:'xml',sql:'sql',yaml:'yaml',text:'txt',tsv:'tsv'};
export function ReplyDownloads({text}:{text:string}){
 const blocks=Array.from(text.matchAll(/^\x60{3}([a-zA-Z0-9_-]*)[^\n]*\n([\s\S]*?)^\x60{3}\s*$/gm));
 function save(name:string,value:string){downloadFile(new Blob([value],{type:'text/plain;charset=utf-8'}),name);}
 return <div><button className="download-reply" onClick={()=>save('reply.md',text)}>Download reply</button>
  {blocks.map(([,language,body],i)=>{
   const ext=extensions[language.toLowerCase()]||(/^[a-z0-9]{1,8}$/i.test(language)?language:'txt');
   const name='output-'+(i+1)+'.'+ext;
   return <button className="download-reply" key={i} onClick={()=>save(name,body)}>Download {name}</button>;
  })}</div>;
}
