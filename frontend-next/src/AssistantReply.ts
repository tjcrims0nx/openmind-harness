import {createElement as h} from 'react';
import {MarkDownRenderer} from '@openuidev/react-ui';
import {Renderer} from '@openuidev/react-lang';
import {openuiLibrary} from '@openuidev/react-ui/genui-lib';

type Phase='streaming'|'complete'|'interrupted';

// OpenUI's parser tolerates arbitrary non-DSL text. Only hand it a reply
// rooted in this app's actual component catalog, never a generic assignment.
function structuredSource(text:string,phase:Phase):string|null{
 let source=text.replace(/^(?:[ \t]*\r?\n)+/,'');
 const fence=/^ {0,3}```(?:openui(?:-lang)?)?[ \t]*\r?\n/i.exec(source);
 if(fence){
  source=source.slice(fence[0].length);
  const close=/^ {0,3}```[ \t]*\r?$/m.exec(source);
  // A fenced example embedded in a longer Markdown reply isn't the whole reply.
  if(close){
   if(source.slice(close.index+close[0].length).trim())return null;
   source=source.slice(0,close.index).trimEnd();
  }else if(phase==='complete')return null;
 }
 const root=/^ {0,3}root[ \t]*=[ \t]*([A-Za-z][A-Za-z0-9_]*)[ \t]*\(/.exec(source);
 return root&&Object.hasOwn(openuiLibrary.components,root[1])?source:null;
}

export function AssistantReply({text,phase,onCompose}:{
 text:string;phase:Phase;onCompose:(value:string)=>void
}){
 const source=structuredSource(text,phase);
 if(source===null)return h(MarkDownRenderer,{textMarkdown:text});
 // Retain what arrived, without mounting controls from a truncated program.
 if(phase==='interrupted')return h('pre',null,h('code',null,source));
 return h(Renderer,{response:source,library:openuiLibrary,isStreaming:phase==='streaming',
  onAction:event=>onCompose(event.humanFriendlyMessage||'')});
}
