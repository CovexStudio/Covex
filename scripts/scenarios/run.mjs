// Isolated Studio v1 conformance exercises. There is deliberately no submit mode.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../frontend/',import.meta.url));
const pack = fileURLToPath(new URL('../../docs/studio-examples/',import.meta.url));
const local = createRequire(root+'package.json');
const engine = process.env.COVEX_TOCCATA_EXEC;
const network = 'mainnet'; // Only the project schema discriminator. No network client.
const bytes = h=>Buffer.from(h,'hex');
const hex = b=>Buffer.from(b).toString('hex');
const zero = '00'.repeat(32);
const projects = ['01-savings','02-vault','03-escrow','04-restricted','05-successor','06-fallback',
  '07-combination','08-raw','09-offline'];
const sha = value=>createHash('sha256').update(value).digest('hex');
const fixed = (value,n)=>{
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(BigInt(value));
  return data.subarray(0,n);
};
const chunk = h=>Buffer.concat([fixed(h.length/2,4),bytes(h)]);
const fallback = '700000000';
let stage = 'initialization';
let tests = 0;

async function suite() {
  assert.ok(engine && isAbsolute(engine) && statSync(engine).isFile());
  const wasm = await import(root+'node_modules/@onekeyfe/kaspa-wasm/kaspa.js');
  const module = await WebAssembly.compile(readFileSync(root+'node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin'));
  wasm.initSync({module});
  const {createServer} = await import(local.resolve('vite'));
  // No repository Vite configuration, build hooks, .env, watchers or relay.
  const server = await createServer({root,configFile:false,envDir:false,
    server:{middlewareMode:true,hmr:false,ws:false,watch:null},optimizeDeps:{noDiscovery:true,include:[]},appType:'custom'});
  try {
    const {makeScenario,importProject,exportProject,simulationKeys,compileProject,push} =
      await server.ssrLoadModule('/src/lib/logicProject.js');
    const {p2shLockHex}=await server.ssrLoadModule('/src/lib/kaspaScript.js');
    const lock=code=>p2shLockHex(bytes(code));
    const fixture = simulationKeys();
    const independent = spawnSync('python3',[here+'offline.py','--compare'],{
      input:JSON.stringify(fixture.pub),encoding:'utf8',timeout:5000,
      env:{PATH:process.env.PATH,PYTHONUTF8:'1'}
    });
    assert.equal(independent.status,0);
    const recovery = JSON.parse(independent.stdout);
    const load=name=>importProject(readFileSync(pack+name+'.json','utf8'),network);

    function replay(req,previous={id:zero,index:0,amount:'100000000',spk:lock(req.redeem)}) {
      assert.equal(previous.spk,lock(req.redeem));
      const witness=[...req.items,req.redeem].map(h=>push(bytes(h))).join('');
      // Native execute_replay wire with exactly one populated input and one output.
      const blob=Buffer.concat([fixed(0,2),fixed(req.lock,8),fixed(0,4),fixed(1,2),bytes(previous.id),
        fixed(previous.index,4),fixed(req.sequence,8),fixed(req.sigops,1),chunk(witness),
        fixed(previous.amount,8),fixed(0,2),chunk(previous.spk),fixed(1,8),fixed(0,1),
        fixed(1,2),fixed(req.value,8),fixed(0,2),chunk(req.output),fixed(0,2)]);
      const check=spawnSync(engine,['replay',hex(blob)],{timeout:5000,env:{},encoding:'utf8'});
      if(check.status===0 && !check.stderr.trim())return 'accepted';
      if(check.status===1 && /^(EvalFalse|UnsatisfiedLockTime|VerifyError|InvalidStackOperation|NullFail|CheckSigVerify|CheckMultiSigVerify|NumEqualVerify|EqualVerify|InvalidSignature)/.test(check.stderr))return 'rejected';
      throw Error('Unavailable engine or unexpected verdict '+(check.stderr?.match(/^[a-zA-Z]+/)?.[0]||''));
    }
    function parentId(req) {
      const outpoint={transactionId:zero,index:0};
      const tx=new wasm.Transaction({version:0,inputs:[{
        previousOutpoint:outpoint,signatureScript:bytes([...req.items,req.redeem].map(h=>push(bytes(h))).join('')),
        sequence:BigInt(req.sequence),sigOpCount:req.sigops,
        utxo:{outpoint,amount:100000000n,scriptPublicKey:new wasm.ScriptPublicKey(0,bytes(lock(req.redeem))),
          blockDaaScore:1n,isCoinbase:false}
      }],outputs:[{value:BigInt(req.value),scriptPublicKey:new wasm.ScriptPublicKey(0,bytes(req.output))}],
      lockTime:BigInt(req.lock),subnetworkId:new Uint8Array(20),gas:0n,payload:new Uint8Array(0)});
      try {
        tx.finalize().free();
        assert.match(tx.id,/^[0-9a-f]{64}$/);
        assert.notEqual(tx.id,zero);
        return tx.id;
      } finally {tx.free();}
    }

    for(const name of projects) {
      stage=name;
      const p=load(name);
      const view=compileProject(p,network,fixture.pub);
      assert.equal(view.redeem,recovery[name].redeem);
      assert.equal(view.lock,recovery[name].lock);
      const exported=exportProject(p);
      const again=importProject(exported,network);
      assert.deepEqual(again,p);
      assert.throws(()=>importProject(exported,'testnet'));
      const broken=JSON.parse(exported); broken.project.name+=' edited';
      assert.throws(()=>importProject(JSON.stringify(broken),network));
      assert.ok(!Object.values(fixture.pub).some(pub=>exported.includes(pub)));
      const build=(index=0,variant='match',options={},items=[])=>makeScenario(p,network,fixture,index,variant,items,options);
      let accepted=0,rejected=0;
      function run(label,expected,req,previous) {
        stage=name+' · '+label;
        const got=replay(req,previous);
        assert.equal(got,expected);
        if(got==='accepted')accepted++;else rejected++;
        tests++;
      }
      const yes=(label,req,prev)=>run(label,'accepted',req,prev);
      const no=(label,req,prev)=>run(label,'rejected',req,prev);
      if(!view.opaque) {
        for(const [i,path] of view.paths.entries()) {
          yes(path.label,build(i));
          no(path.label+' wrong signer',build(i,'signature'));
          no(path.label+' missing item',build(i,'missing'));
          if(path.lock!=='0'||path.sequence!=='0')no(path.label+' premature',build(i,'early'));
          if(path.dest)no(path.label+' wrong destination',build(i,'destination'));
          if(path.value)no(path.label+' one sompi short',build(i,'amount'));
        }
      }
      if(name==='02-vault') {
        yes('alternate quorum',build(0,'match',{roles:['a','c']}));
        no('one of three',build(0,'match',{roles:['c']}));
      }
      if(name==='03-escrow')no('bad preimage',build(0,'secret'));
      if(name==='05-successor') {
        const first=build();
        yes('parent for linked replay',first);
        const child=load('05b-next-state');
        assert.equal(child.raw,recovery['05b-next-state'].redeem);
        const coin={id:parentId(first),index:0,amount:first.value,spk:first.output};
        assert.equal(coin.spk,recovery['05b-next-state'].lock);
        const second={redeem:child.raw,items:[],sigops:1,sequence:'0',lock:'0',value:'98000000',output:lock(child.raw)};
        yes('linked successor',second,coin);
        no('wrong successor amount',{...second,value:'97999999'},coin);
        no('wrong predecessor amount',second,{...coin,amount:'98999999'});
        assert.throws(()=>replay({...second,redeem:'51'},coin));
      }
      if(name==='06-fallback') {
        const fallbackCase=build(0,'match',{lock:fallback},['','']);
        yes('timeout fallback',fallbackCase);
        no('too early',{...fallbackCase,lock:'699999999'});
        no('no evidence',build(0,'match',{},['','01']));
        // Fresh key in a separate disposable script. The digest is a static test
        // phrase, never an event ID, price, outcome or oracle attestation.
        const digest=sha('Covex local message exercise v1');
        assert.ok(view.redeem.startsWith('6320'+digest+'20'));
        const signed=fixture.sign('a',digest).slice(0,-2);
        const isolated={...fallbackCase,lock:'0',items:[signed,'01'],
          redeem:'6320'+digest+'20'+fixture.pub.a+view.redeem.slice(134)};
        assert.notEqual(isolated.redeem,view.redeem);
        yes('isolated signed message',isolated);
        no('wrong embedded signer',{...isolated,redeem:view.redeem});
        no('changed digest',{...isolated,redeem:isolated.redeem.replace(digest,sha('changed test phrase'))});
      }
      if(name==='07-combination')no('missing second participant',build(0,'match',{roles:['a']}));
      if(name==='08-raw') {
        yes('22 plus 20',build(0,'match',{},['16','14']));
        no('22 plus 19',build(0,'match',{},['16','13']));
        no('missing witness',build(0,'missing',{},['16','14']));
      }
      if(name==='09-offline') {
        yes('matching public sample',build(0,'match',{},['c0ffee']));
        no('changed public sample',build(0,'match',{},['c0ffef']));
      }
      assert.ok(accepted && rejected);
      console.log(name,accepted+' accepted, '+rejected+' rejected, independent bytes and import guards match');
    }
    console.log(tests+' native decisions. No submitted transactions.');
    const exercisesMode=process.argv.includes('--examples');
    let exercises;
    if(exercisesMode){
      stage='guided practice';
      const library=await server.ssrLoadModule('/src/lib/studioExercises.js');
      const {caseRequest}=await server.ssrLoadModule('/src/lib/scenarioLab.js');
      exercises=library.exercises;
      assert.deepEqual(exercises.map(x=>x.id),projects);
      let count=0;
      for(const exercise of exercises){
        stage='practice '+exercise.id;
        const project=load(exercise.id);
        const query=new URL(library.exercisePath(exercise.id,'test'),'http://localhost').searchParams;
        const source=library.openExercise(query,network);
        assert.deepEqual(project,source.project);
        const view=compileProject(project,network,fixture.pub);
        for(const row of library.exerciseCases(exercise,view)){
          const request=caseRequest({project,network,fixture,view,items:[],rawConsent:true},row);
          assert.equal(replay(request),row.expected);
          count++;
        }
      }
      console.log(count+' prepared comparisons matched the native verdicts across all nine Studio examples.');
    }
    if(process.argv.includes('--browser') || process.argv.includes('--rules')) {
      stage='browser checks';
      const {browserChecks}=await import('./studio-browser.mjs');
      await browserChecks({root,local,createServer,projects,pack,load,importProject,network,replay,exercises});
    }
  } finally {await server.close();}
}

suite().catch(err=>{
  // Do not dump transient fixture inputs, stack traces or browser HTML.
  const info=/^Unavailable engine/.test(err.message) ? err.message : err.name;
  console.error('Scenario check failed at '+stage+' ('+info+'). Check the local engine, project bytes and dependencies.');
  process.exitCode=1;
});
