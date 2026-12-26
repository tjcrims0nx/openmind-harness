import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement as h} from 'react';
import {renderToStaticMarkup as html} from 'react-dom/server';
import {ThemeProvider,MarkDownRenderer} from '@openuidev/react-ui';
import {Renderer} from '@openuidev/react-lang';
import {openuiLibrary} from '@openuidev/react-ui/genui-lib';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeTexSource from '../src/rehype-tex-source.mjs';

const themed=e=>html(h(ThemeProvider,{mode:'dark'},e));
const ordinary=s=>themed(h(MarkDownRenderer,{textMarkdown:s}));
const structured=(s,contained)=>themed(h(MarkDownRenderer,{textMarkdown:s,options:{
  remarkPlugins:[[remarkGfm,{singleTilde:false}],[remarkMath,{singleDollarTextMath:false}]],
  rehypePlugins:contained?[rehypeTexSource]:[]
}}));
const classes='omh-tex-source';
test('ordinary assistant Markdown keeps headings, emphasis, inline code and lists',()=>{
  const out=ordinary('# Status\n\n**Ready** and `stamp`.\n\n- One\n- Two');
  for(const tag of ['<h1','<strong','<code','<li']) assert.ok(out.includes(tag),tag);
  assert.doesNotMatch(out,/omh-tex-source/);
});
test('structured non-math Markdown is unchanged byte for byte',()=>{
  const s='**Status**\n\n| Item | Value |\n| ---- | ----- |\n| Build | ready |\n\n- [Notes](https://example.com)';
  assert.equal(structured(s,true),structured(s,false));
  assert.match(structured(s,true),/<table/);
  assert.match(structured(s,true),/<strong/);
});
test('actual OpenUI catalog still renders a structured text and table response',()=>{
  const response='root = Stack([title, body])\ntitle = TextContent("**Ready**", "large-heavy")\nbody = Table([Col("Task", ["Build"])])';
  const out=themed(h(Renderer,{response,library:openuiLibrary,isStreaming:false}));
  for(const frag of ['<strong>Ready</strong>','<table','Build'])assert.ok(out.includes(frag),frag);
});
test('inline TeX is a readable inline code element, not a highlighter block',()=>{
  const s=structured('Before $$x_1 + y$$ after',true);
  assert.match(s,/<p>Before <code[^>]*omh-tex-source[^>]*>x_1 \+ y<\/code> after<\/p>/);
  assert.ok(s.includes('TeX source (typesetting unavailable)'));
  assert.doesNotMatch(s,/<button|class="katex"/);
});
test('display TeX preserves source, spacing, and line breaks inside pre/code',()=>{
  const s=structured('$$\nx_1 = 3\ny_2 = 4\n$$',true);
  assert.match(s,/<pre><code[^>]*omh-tex-source[^>]*>x_1 = 3\ny_2 = 4<\/code><\/pre>/);
});
test('ordinary fenced code and a currency sentence stay unchanged',()=>{
  const s='A ticket costs $5.\n\n```js\nconst value = 5;\n```';
  assert.equal(structured(s,true),structured(s,false));
  assert.ok(!structured(s,true).includes(classes));
});
