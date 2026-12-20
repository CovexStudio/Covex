import { jsonLanguage } from '@codemirror/lang-json';
import { compileProject } from './logicProject.js';
import { typedRanges } from './logicXray.js';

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
  // Duplicates and rounded JSON numbers must fail before interpreting the
  // document. No exception here may include a fragment of the edited text.
  const fail=(at,message)=>{
    const prefix=text.slice(0,at);
    const line=prefix.split('\n').length, column=at-prefix.lastIndexOf('\n');
    throw Object.assign(Error('Line '+line+' · column '+column+' · '+message),{offset:at});
  };
  function parsed(node) {
    try{return JSON.parse(text.slice(node.from,node.to));}
    catch{fail(node.from,'Check the JSON syntax and escape sequences.');}
  }
  const scope=[];
  let depth=0;
  syntax.iterate({enter(n){
    if(n.type.isError)fail(n.from,'Check quotes, commas and brackets.');
    if((n.name==='Object'||n.name==='Array')&&++depth>12)fail(n.from,'Reduce the nesting in this file.');
    if(n.name==='Object')scope.push(new Set());
    if(n.name==='PropertyName'){
      const key=parsed(n);
      const fields=scope.at(-1);
      if(!fields)fail(n.from,'Move this property inside an object.');
      if(fields.has(key))fail(n.from,'Remove the duplicate property.');
      fields.add(key);
    }
    if(n.name==='Number'&&!/^[1-4]$/.test(text.slice(n.from,n.to)))
      fail(n.from,'Only thresholds use numbers from 1 to 4. Quote amounts and time values.');
  },leave(n){
    if(n.name==='Object')scope.pop();
    if(n.name==='Object'||n.name==='Array')depth--;
  }});
  const paths=parsed(syntax.topNode);
  const array=syntax.topNode.getChild('Array');
  if(!array||!Array.isArray(paths)||!paths.length||paths.length>12)fail(array?.from??0,'Use an array of one to twelve spending paths.');
  const groups=array.getChildren('Object');
  if(groups.length!==paths.length)fail(array.from,'Each path needs a label and a rules array.');
  const properties=node=>new Map(node.getChildren('Property').map(prop=>[parsed(prop.getChild('PropertyName')),prop]));
  const rules=paths.map((path,i)=>{
    const node=groups[i],props=properties(node);
    const conditions=props.get('rules')?.getChild('Array');
    if(!conditions||!Array.isArray(path.rules))fail(props.get('rules')?.from??node.from,'Use an array of conditions for rules.');
    if(!path.rules.length||path.rules.length>32)fail(conditions.from,'Add one to 32 conditions on this path.');
    const nodes=conditions.getChildren('Object');
    if(nodes.length!==path.rules.length)fail(conditions.from,'Each condition must be an object with a type.');
    path.rules.forEach((rule,j)=>{
      if(typeof rule.type!=='string')fail(nodes[j].from,'Specify a condition type.');
    });
    return nodes;
  });

  let result;
  try { result=compileProject({...project,paths},network,pub); }
  catch(e) {
    // Ask the same compiler to locate the first failing path and prefix.
    // Avoid reimplementing monetary limits or the lowering rules in the editor.
    for(const [i,path] of paths.entries()) {
      try {compileProject({...project,paths:[path]},network,pub);}
      catch(groupError) {
        const name='Path '+(i+1);
        for(let j=0;j<path.rules.length;j++){
          try { compileProject({...project,paths:[{...path,rules:path.rules.slice(0,j+1)}]},network,pub); }
          catch(prefixError) {
            const node=rules[i][j],props=properties(node);
            const message=prefixError.message;
            const key=/threshold|signers/.test(message)?'required':
              /participant|duplicate public keys/.test(message)?'who':
              /supported condition/.test(message)?'type':/whole number|hash|P2SH|amount limits/.test(message)?'value':'';
            const scope=/conditions per path|project fields/.test(message)&&j===0?groups[i]:node;
            fail(props.get(key)?.from??scope.from,name+' · condition '+(j+1)+' · '+message.replace(/^On path 1, /,''));
          }
        }
        fail(groups[i].from,name+' · '+groupError.message);
      }
    }
    fail(array.from,e.message);
  }
  const emitted=typedRanges(result);
  const ranges=rules.map((nodes,i)=>nodes.map(({from,to},j)=>({
    from,to,offset:emitted?.[i][j].start,end:emitted?.[i][j].end
  })));
  return {paths,ranges,bytes:result.redeem.length/2};
}

// A temporary pause keeps the exact formatting only while the same
// project and public checkpoint still exist. Nothing here writes storage.
export function resumePaths(paused,project,recovery,network,pub) {
  if(!paused||paused.project!==project||!recovery.paths)return null;
  try {
    const {paths}=inspectPaths(paused.text,project,network,pub);
    if(pathsSource(paths)!==pathsSource(recovery.paths))return null;
    const {anchor,head}=paused;
    if(![anchor,head].every(pos=>Number.isInteger(pos)&&pos>=0&&pos<=paused.text.length))return null;
    return {text:paused.text,anchor,head};
  } catch {return null;}
}
