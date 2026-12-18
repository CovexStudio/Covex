// Run from a checkout with the frontend dependencies installed. No network.
// Each project has one SVG master, two layouts and a 1280 × 640 social card.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('playwright');
const source = readFileSync(new URL('../../frontend/public/covex-wordmark.svg', import.meta.url), 'utf8');
const letters = source.match(/<path [^>]+>/g).join('');
const projects = [
  {
    dir:'Covex', label:'Kaspa covenant studio', title:['The script is','the rule.'],
    colors:['#59f7dc','#26d8c0','#076a69','#03313c'],
    topic:'From SilverScript to a spend',
    flow:[
      ['Write','Source and arguments','in the browser'],
      ['Compile','Redeem script','and ABI'],
      ['Fund','Approved inputs','lock a new output'],
      ['Spend','A node checks','the witness'],
    ],
  },
  {
    dir:'Covex-Wallet', label:'Kaspa wallet', title:['The key stays','on the device.'],
    colors:['#72f4d9','#3ac8de','#145894','#0f2852'],
    topic:'One signature request',
    flow:[
      ['Connect','Check the site','and grant access'],
      ['Review','Account, outputs,','fee and network'],
      ['Approve','Sign the reviewed','inputs locally'],
      ['Return','A signed reply','to the calling site'],
    ],
  },
  {
    dir:'covex-recovery', label:'Cold recovery', title:['Check the files.','Keep your kit.'],
    colors:['#ffda9d','#eeae52','#995126','#452920'],
    topic:'Recover a supported spend',
    flow:[
      ['Verify','Check both files','and the source'],
      ['Load','Your kit and the','unspent output'],
      ['Review','Check branch, fee','and destination'],
      ['Export','Keep signed JSON','until submission'],
    ],
  },
];
const many = (n, f) => Array.from({length:n}, (_,i) => f(i)).join('');
const group = (pos, body) => `<g transform="${pos}">${body}</g>`;
const text = (x,y,size,content,fill='#f4fbfc',weight=500,extra='') =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" ${extra}>${content}</text>`;
const path = (d,fill='none',stroke='none',width=1,extra='') =>
  `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;
const rect = (x,y,w,h,r,fill,stroke='none',extra='') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" ${extra}/>`;
const mark = path('M0 37 19 25 38 37 19 49Z M25 22 64 0V30L53 37 64 44V74L25 52 38 44 48 50V24L38 30Z','url(#logo)');
const logo = group('translate(8 10) scale(.8)',mark) + letters;
const line = (d,color='#42edcf',w=1,fx='') => path(d,'none',color,w,fx);
const grad = (id,colors,x=1,y=1) =>
  `<linearGradient id="${id}" x2="${x}" y2="${y}">${colors.map((c,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
function shell(p,w,h,body,label) {
  const [a,b,c,d]=p.colors;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}" font-family="Arial, Helvetica, sans-serif">
<title>${label}</title>
<defs>
${grad('logo',['#75f9e3','#10c5ba','#037974'],0,1)}
${grad('ice',['#efffff',a,b,c])}
${grad('edge',[d,b,a,d,c,a,d],1,0)}
${grad('dark',['#173130','#0e1a22'])}
${grad('glint',['#ffffff',a,c,d],1,.6)}
${grad('glass',['#152028','#0d1922'])}
</defs>
${rect(0,0,w,h,24,'#080e13')}
${body}
${rect(1,1,w-2,h-2,23,'none','#33434e')}
</svg>\n`;
}

// A circuit board, an isolated signer and the two recovery files.
function studio([a,b,c,d]) {
  const layer = (offset, fill) => group('translate(0 '+offset+')',
    path('M-174 0V13Q-174 22-160 30L-18 105Q0 115 18 105L160 30Q174 22 174 13V0Z','url(#edge)',b) +
    path('M-160-17 -18-92Q0-102 18-92L160-17Q188 0 160 17L18 92Q0 102-18 92L-160 17Q-188 0-160-17Z',fill,a,1.3));
  return layer(76,'url(#glass)')+layer(15,'url(#ice)')+
    layer(-57,'url(#dark)')+
    group('translate(0 -57) matrix(.94 .5 -.94 .5 0 0)',
      rect(-75,-75,150,150,15,'none',c)+rect(-64,-64,128,128,10,'none',b)+
      group('translate(-40 -47) scale(1.25)',mark));
}

function wallet([a,b,c,d]) {
  const card = (x,y,fill,facing) => group(`matrix(.93 -.38 .04 1 ${x} ${y})`,
    rect(5,7,277,187,21,'url(#edge)',b)+rect(0,0,277,187,20,fill,a,'stroke-width="1.7"')+
    rect(9,9,259,169,14,'none',c)+
    (facing ?
      group('translate(19 23) scale(.64)',mark)+
      many(4,i=>rect(25+23*i,137,12,12,6,a))+line('M32 101h65m14 0h19',b,5)+
      many(6,i=>line(`M136 ${156-i*4}Q${158+i*3} ${152-i*6} 174 ${114-i*4}T246 ${46-i}`,b,1,'opacity=".44"'))
      : rect(19,22,237,17,5,d)));
  return card(-211,-78,'url(#glass)')+card(-167,-44,'url(#ice)')+card(-125,-11,'url(#dark)',true)+
    group('translate(127 73)',
      path('M0-79Q34-54 70-52V-10Q68 57 0 89Q-68 57-70-10V-52Q-34-54 0-79Z','url(#edge)',a,1.5)+
      path('M0-69Q29-48 61-44V-10Q59 50 0 78Q-59 50-61-10V-44Q-29-48 0-69Z','url(#dark)',a,1.5)+
      line('M-20-5V-17A20 20 0 0 1 20-17V-5',a,6)+rect(-29,-6,58,47,10,'url(#ice)')+
      path('M-3 15a6 6 0 1 1 6 0v12h-6Z',d));
}

function recovery([a,b,c,d]) {
  const sheet=(x,y,front)=>group(`matrix(.94 .38 -.08 1 ${x} ${y})`,
    path('M0 15Q0 0 15 0H142L207 65V234Q207 250 192 250H15Q0 250 0 235Z',front?'url(#glass)':'url(#ice)',a,2)+
    path('M142 0V49Q142 65 158 65H207Z','url(#glint)',a,1.5)+
    group('translate(25 26) scale(.57)',mark)+
    many(4,i=>rect(27,98+i*21,[125,149,118,70][i],7,3,front?b:d))+
    line('M27 212H134',b,3));
  return sheet(-43,-189,false)+sheet(-113,-147,true)+
    group('translate(121 78)', many(8,i=>`<circle cy="${8-i}" r="74" fill="url(#edge)" stroke="${d}"/>`)+
      '<circle r="68" fill="url(#dark)" stroke="#ffdeb4" stroke-width="2"/>'+
      line('M-28 0-8 20 30-19',a,11,'stroke-linecap="round" stroke-linejoin="round"'));
}

function hero(p,i,mode) {
  const mobile = mode==='mobile', social = mode==='social';
  const [w,h] = mobile ? [620,736] : social ? [1280,640] : [1200,452];
  const [a,b]=p.colors;
  const left=mobile?44:72, top=mobile?34:social?114:53;
  const cx=mobile?310:social?961:893, cy=mobile?512:h/2;
  const art = [studio,wallet,recovery][i](p.colors);
  const titleSize=mobile?59:social?80:72;
  const body =
    group(`translate(${cx} ${cy}) scale(${social ? 1.13 : mobile ? .94 : 1})`,art)+
    group(`translate(${left} ${top}) scale(${mobile ? .83 : .79})`,logo)+
    text(left,top+(mobile?144:159),titleSize,p.title[0],'#f4fbfd',700,'letter-spacing="-2.6"')+
    text(left,top+(mobile?208:237),titleSize,p.title[1],a,700,'letter-spacing="-2.6"')+
    text(left,top+(mobile?267:313),mobile?21:23,p.label, '#c3d5df',500)+
    (social?text(left,h-65,22,'github.com/CovexStudio/'+p.dir,b,500):'');
  return shell(p,w,h,body,'Covex '+p.label+'. '+p.title.join(' '));
}

function diagram(p,mobile,system) {
  const flow = system ? [
    ['Covex','Compile a rule','and publish a page'],
    ['Covex Wallet','Review and sign','on your device'],
    ['Kaspa','Validate the spend','under the script'],
  ] : p.flow;
  const topic=system?'How the projects fit together':p.topic;
  const [a] = p.colors;
  const width=mobile?620:1200;
  let height=mobile?flow.length*132+124:300;
  if (system) height+=mobile?112:70;
  let body=text(mobile?35:48,64,mobile?30:37,topic,'#fff',700,'letter-spacing="-1"');
  const muted='#c7d4da';
  const step = (width-64)/flow.length;
  for (const [i,[title,first,second]] of flow.entries()) {
    const x=mobile?40:48+step*i;
    const y=mobile?140+132*i:156;
    const offset=mobile?63:0;
    body+=text(x+offset,y,31,title,a,600)+
      text(x+offset,y+37,25,first,muted)+text(x+offset,y+69,25,second,muted);
    if (i) body+=mobile
      ?line(`M54 ${y-85}v96m-11-12 11 12 11-12`,a,2.4)
      :line(`M${x-86} ${y-11}h46m-13-12 13 12-13 12`,a,2.4);
  }
  if (system) {
    body+=line(`M40 ${height-(mobile?146:92)}H${width-40}`,'#2b4248')+
      text(46,height-(mobile?96:40),26,'Recovery',a,600)+
      text(mobile?46:205,height-(mobile?57:40),24,mobile?'Build a supported spend from a saved kit':'Build a supported spend from a saved kit and submit it to Kaspa separately.',muted)+
      (mobile?text(46,height-25,24,'and submit it to Kaspa separately.',muted):'');
  }
  return shell(p,width,height,body,topic);
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/*',r => r.abort());
  for(const [i,p] of projects.entries()) {
    const out=resolve(workspace,p.dir,'assets/guide');
    mkdirSync(out,{ recursive:true });
    function save(name,bytes) {
      assert(Buffer.byteLength(bytes)<100000,'Large graphic '+name);
      writeFileSync(resolve(out,name),bytes);
    }
    for (const mobile of [false,true]) {
      const ext=mobile?'-mobile.svg':'.svg';
      save('hero'+ext,hero(p,i,mobile?'mobile':'wide'));
      save('flow'+ext,diagram(p,mobile,false));
      save('ecosystem'+ext,diagram(p,mobile,true));
    }
    await page.setViewportSize({width:1280,height:640});
    await page.setContent('<style>body{margin:0;background:#080e13}</style>'+hero(p,i,'social'));
    save('social.jpg',await page.screenshot({type:'jpeg',quality:92}));
    console.log('Generated',p.dir);
  }
} finally { await browser.close(); }
