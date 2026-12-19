import { jsonLanguage } from '@codemirror/lang-json';
import { compileProject } from './logicProject.js';

// One rule per line in the canonical display. JSON.stringify protects all user text.
export function pathsSource(paths) {
  return '[\n'+paths.map(({label,rules})=>'  {\n    "label": '+JSON.stringify(label)+',\n    "rules": ['+
    (rules.length?'\n'+rules.map(rule=>'      '+JSON.stringify(rule)).join(',\n')+'\n    ':'')+
    ']\n  }').join(',\n')+'\n]';
}

export function inspectPaths(text, project, network, pub) {
  if (project.raw.trim()) throw Error('This project uses a raw script. Keep the original bytes.');
  if (text.length>160000) throw Error('Reduce paths.json to 160,000 characters or fewer.');
  const syntax=jsonLanguage.parser.parse(text);
  // Reject ambiguous keys before JSON.parse could silently keep only the last value.
  const scope=[];
  const fail=(at,message)=>{
    const line=text.slice(0,at).split('\n').length;
    throw Object.assign(Error('Line '+line+' · '+message),{offset:at});
  };
  syntax.iterate({enter(n){
    if(n.type.isError)fail(n.from,'Check quotes, commas and brackets.');
    if(n.name==='Object')scope.push(new Set());
    if(n.name==='PropertyName'){
      const key=JSON.parse(text.slice(n.from,n.to));
      if(scope.at(-1).has(key))fail(n.from,'Remove the duplicate property.');
      scope.at(-1).add(key);
    }
    if(n.name==='Number'&&!/^[1-4]$/.test(text.slice(n.from,n.to)))
      fail(n.from,'Only thresholds use numbers from 1 to 4. Quote amounts and time values.');
  },leave(n){if(n.name==='Object')scope.pop();}});
  const paths=JSON.parse(text);
  if(!Array.isArray(paths)||!paths.every(x=>x&&Array.isArray(x.rules)&&x.rules.every(r=>r&&typeof r.type==='string')))
    throw Error('Use an array of paths, each with a label and a rules array of typed conditions.');
  const result=compileProject({...project,paths},network,pub);
  const ranges=syntax.topNode.getChild('Array').getChildren('Object').map(path=>
    path.getChildren('Property').find(prop=>prop.getChild('Array')).getChild('Array')
      .getChildren('Object').map(({from,to})=>({from,to})));
  return {paths,ranges,bytes:result.redeem.length/2};
}
