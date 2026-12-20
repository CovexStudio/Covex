// The format and UI token lists are shared with Studio. The browser decoder
// additionally enforces checksums, normalization, file sizes and safe text.
import { readFile, writeFile } from 'node:fs/promises';
import { sourceFormat, sourceLanguages, sourceWitnessTypes } from '../src/lib/sourceProject.js';
import { stages } from '../src/lib/pageVariants.js';
import { PRESETS, SURFACES, LAYOUTS, FONTS, BACKDROPS, BUTTONS, SECTION_TYPES, styleRanges } from '../src/lib/siteDesign.js';

const record=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});
const text=maxLength=>({type:'string',maxLength});
const int=(minimum,maximum)=>({type:'integer',minimum,maximum});
const collection=(items,maxItems,minItems=0)=>({type:'array',items,minItems,maxItems});
const choice=pairs=>({enum:pairs.map(([id])=>id)});
const keyed=(item,limit)=>({type:'object',maxProperties:limit,propertyNames:{pattern:'^[a-zA-Z0-9_]{1,64}$'},additionalProperties:item});
const bool={type:'boolean'};
const align={enum:['start','center','end']};
const link=record({label:text(40),url:{type:'string',pattern:'^https://',maxLength:300}});
const style=record({
  preset:{enum:PRESETS.map(p=>p.id)},accent:{type:'string',pattern:'^(#[A-F0-9]{6})?$'},
  surface:choice(SURFACES),layout:choice(LAYOUTS),font:choice(FONTS),backdrop:choice(BACKDROPS),buttons:choice(BUTTONS),
  ...Object.fromEntries(Object.entries(styleRanges).map(([id,[lo,hi]])=>[id,int(lo,hi)])),
  weight:{enum:[400,500,600,700,800]},align,textAlign:align,motion:{enum:['fade','rise']},
  background:{type:'string',pattern:'^#[A-F0-9]{6}$'},
},['preset','accent','surface','layout','font','backdrop','buttons']);
const action=record({
  label:text(80),description:text(400),button:text(40),primary:bool,hidden:bool,order:int(0,99),
  fields:keyed(record({label:text(60),placeholder:text(120),help:text(200)}),24),
});
const item=record({title:text(120),body:text(600)});
const sections=collection({oneOf:SECTION_TYPES.map(([type])=>{
  const properties={type:{const:type},on:bool,title:text(80)};
  if(type==='schedule') properties.deadline=text(24);
  if(['info','notice'].includes(type)) properties.body=text(600);
  if(type==='notice') properties.tone={enum:['info','warn']};
  if(['steps','faq','tabs','columns'].includes(type)) properties.items=collection(item,['tabs','columns'].includes(type)?6:10);
  if(type==='columns'){
    const primary={...properties,count:{enum:[2,3,4]}};
    return record({...primary,compact:{enum:[1,2]},align},Object.keys(primary));
  }
  return record(properties);
})},12,1);
sections.contains={type:'object',properties:{type:{const:'actions'}},required:['type']};
const page=record({
  version:{const:1},name:text(80),subtitle:text(180),description:text(600),listed:bool,
  readout_labels:keyed(text(120),64),
  design:record({eyebrow:text(60),footer:text(240),links:collection(link,6),style,actions:keyed(action,48),sections}),
});
const ref={$ref:'#/$defs/page'};
const required=['format','network','language','name','source','sha256'];
const schema={
  $schema:'https://json-schema.org/draft/2020-12/schema',
  title:'Covex public source project, version 1',
  description:'Structural checks only. Verify exact UTF-8 content, supported designs and SHA-256 with the Studio decoder.',
  ...record({
    format:{const:sourceFormat},network:{type:'string',pattern:'^[a-z][a-z0-9-]{0,40}$'},
    language:{enum:Object.keys(sourceLanguages)},name:{...text(80),minLength:1},source:text(100000),
    page:ref,states:{type:'object',minProperties:1,propertyNames:{enum:Object.keys(stages).filter(k=>k!=='base')},additionalProperties:ref},
    witness:collection({enum:sourceWitnessTypes},32,1),sha256:{type:'string',pattern:'^[0-9a-f]{64}$'},
  },required),
  dependentRequired:{states:['page']},
  if:{required:['witness']},then:{properties:{language:{const:'script'}}},
  $defs:{page},
};
const path=new URL('../public/examples/source-v1.schema.json',import.meta.url);
const result=JSON.stringify(schema,null,2)+'\n';
if(process.argv[2]==='--write') await writeFile(path,result);
else if(await readFile(path,'utf8')!==result) throw Error('Run node tools/source-schema.mjs --write and review the schema.');
console.log('Source v1 schema matches Studio fields and state identifiers.');
