// Standalone application interchange using the same validators as the web editor.
// Node 22.15+ with an npm ci installation. Does not contact a node or wallet.
import {registerHooks} from 'node:module';
import {readFile,stat} from 'node:fs/promises';
import {extname} from 'node:path';

const hook = registerHooks({ resolve(id, context, next) {
  if (id.startsWith('.') && id.endsWith('.json')) return {...next(id, context), importAttributes:{type:'json'}};
  try {return next(id, context);}
  catch (e) {
    if (e.code !== 'ERR_MODULE_NOT_FOUND' || !id.startsWith('.') || extname(id)) throw e;
    return next(id + '.js', context);
  }
}});
const {example} = await import('../src/lib/logicProject.js');
const {initialPages, maxBundle, exportBundle, importBundle} = await import('../src/lib/studioBundle.js');
hook.deregister();

const [action,network,path] = process.argv.slice(2);
if (!['example','verify','pack'].includes(action) || !network || (!path && action !== 'example'))
  throw new Error('Use example NETWORK, verify NETWORK FILE or pack NETWORK FILE.');
if (action === 'example') {
  const draft = example('vault',network);
  const pages = initialPages(draft);
  pages.active = {...pages.base,subtitle:'Choose an approval or review the delayed recovery path.'};
  console.log(exportBundle(draft,pages));
} else {
  if ((await stat(path)).size > maxBundle) throw new Error('Select an application up to 800 KB.');
  const text = await readFile(path,'utf8');
  if (action === 'verify') {
    const {project,pages} = importBundle(text,network);
    console.log('Valid application file. '+Object.keys(pages).length+' page designs. '+(project.raw.trim()?'Opaque script.':project.paths.length+' paths.')+' No execution or funding check.');
  } else {
    const input=JSON.parse(text);
    if(Object.keys(input).sort().join(',')!=='pages,project' || input.project.network!==network)throw new Error('Supply only project and pages for the selected network.');
    const packed = exportBundle(input.project,input.pages);
    const {isDeepStrictEqual} = await import('node:util');
    if(!isDeepStrictEqual(importBundle(packed,network),input)) throw new Error('Use canonical public fields. Export a fresh example for comparison.');
    console.log(packed);
  }
}
