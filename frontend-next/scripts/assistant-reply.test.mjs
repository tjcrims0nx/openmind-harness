import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {MarkDownRenderer} from '@openuidev/react-ui';
import {Renderer} from '@openuidev/react-lang';
import {openuiLibrary} from '@openuidev/react-ui/genui-lib';
import {AssistantReply} from '../src/AssistantReply.ts';

const card='root = Stack([title])\ntitle = TextContent("Build complete", "large-heavy")';
const reply=(text,phase='complete')=>AssistantReply({text,phase,onCompose(){}});
function markdown(text,phase){
 const element=reply(text,phase);
 assert.equal(element.type,MarkDownRenderer);
 assert.equal(element.props.textMarkdown,text);
}

test('math, prose and source examples keep their exact original Markdown',()=>{
 for(const text of [
  'root = 4 (square root of 16)', "root = Path('/tmp')",
  "\`\`\`\nroot = Path('/tmp')\n\`\`\`", '\`\`\`python\n'+card+'\n\`\`\`',
  '    '+card,'Here is a card:\n\`\`\`openui\n'+card+'\n\`\`\`',
  '\`\`\`openui\n'+card+'\n\`\`\`\nMore explanation.',
  'root = constructor("inherited name")', '\`\`\`openui\n'+card
 ])markdown(text);
});

test('documented bare and standalone fenced catalog components still render',()=>{
 for(const text of [card,'\n'+card,'\`\`\`\n'+card+'\n\`\`\`','\`\`\`OpenUI-Lang\r\n'+card+'\r\n\`\`\`','\`\`\`openui\n'+card+'\n\`\`\`']){
  const element=reply(text);
  assert.equal(element.type,Renderer);assert.equal(element.props.response,card);
  assert.equal(element.props.library,openuiLibrary);assert.equal(element.props.isStreaming,false);
 }
});

test('live structured deltas use streaming mode, completed cards do not',()=>{
 const partial='\`\`\`openui\nroot = Stack([title])\ntitle = TextContent("Build';
 assert.equal(reply(partial,'streaming').type,Renderer);
 assert.equal(reply(partial,'streaming').props.isStreaming,true);
 assert.equal(reply(card,'complete').props.isStreaming,false);
});

test('interrupted structured text stays visible and inert after serialization and restart',()=>{
 const content='root = Stack([title])\ntitle = TextContent("<strong>partial';
 const stored=JSON.parse(JSON.stringify({role:'assistant',content,incomplete:true}));
 const element=reply(stored.content,stored.incomplete?'interrupted':'complete');
 assert.equal(element.type,'pre');
 const html=renderToStaticMarkup(element);
 assert.match(html,/^<pre><code>root = Stack/);
 assert.match(html,/&lt;strong&gt;partial/);
 assert.doesNotMatch(html,/<strong>|<button|<form/);
 markdown('**A partial paragraph**','interrupted');
});
