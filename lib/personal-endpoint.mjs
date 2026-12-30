// Shared native and renderer validation. The main process confirms the full destination.
export function customChatURL(input){
 if(typeof input!=='string'||input.length>250||!/^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?(?:\/[a-zA-Z0-9_./~-]*)?$/.test(input))return;
 let url;
 try{url=new URL(input);}catch{return;}
 if(!url.hostname||url.port==='0'||url.pathname.includes('//')||url.href!==(url.pathname==='/'&&!input.endsWith('/')?input+'/':input))return;
 const base=url.href.replace(/\/$/,'');
 if(base.endsWith('/models')||base.endsWith('/messages'))return;
 return base.endsWith('/chat/completions')?base:base+'/chat/completions';
}
