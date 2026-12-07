import {copyFile,mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,join} from 'node:path';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
await mkdir(join(root,'public'),{recursive:true});
await copyFile(resolve(root,'../assets/brand/app-icon.webp'),join(root,'public','app-icon.webp'));
console.log('OMH official logo copied into frontend build assets');

const {openuiLibrary}=await import('@openuidev/react-ui/genui-lib');
// Keep the catalog small enough for local models with a short context window.
const signatures=Object.values(openuiLibrary.components).map(({name,props})=>
 name+'('+Object.keys(props.shape).join(', ')+')');
await writeFile(join(root,'public','component-prompt.txt'),[
 'Reply in Markdown for plain text. To show a chart, table, form or other visual, use bare OpenUI Lang.',
 'Start with root = Stack([title, body]). On subsequent lines define referenced components, parents before children.',
 'Use one assignment per line, positional arguments, double quoted strings and arrays. Omit code fences.',
 'Example: root = Stack([title, body])\ntitle = TextContent("Progress", "large-heavy")\nbody = Table([Col("Task", ["Build"])])',
 'Available component signatures:', ...signatures
].join('\n'));
await copyFile(resolve(root,'node_modules/@openuidev/react-ui/LICENSE'),join(root,'public','OpenUI-LICENSE.txt'));
