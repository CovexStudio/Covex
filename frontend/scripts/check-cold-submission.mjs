// Local dated signer only. Run in an isolated network namespace. The identity
// lives only inside the page. Every node transport is replaced before signing.
import {chromium, firefox, webkit} from 'playwright';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const file=pathToFileURL(resolve(process.env.FRONTEND_DIST || 'dist','tools/cold-recovery/20261220-r2/covex-cold-recovery.html'));
for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
const browser=await ({chromium,firefox,webkit})[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined})
try{
const page=await browser.newPage({serviceWorkers:'block'})
page.setDefaultTimeout(15000)
await page.route('http://**', route=>route.abort())
await page.route('https://**', route=>route.abort())
await page.routeWebSocket('**/*', ws=>ws.close())
await page.goto(file.href)
await page.locator('#readyBanner.offline').waitFor();
const status=await page.evaluate(async()=>{
  const k=await initWasm();
  const buffer=crypto.getRandomValues(new Uint8Array(32))
  const key=new k.PrivateKey(bytesToHex(buffer))
  const addr=key.toKeypair().toAddress('testnet-10').toString()
  key.free()
  const redeemHex=k.payToAddressScript(addr).script
  const p2sh=k.payToScriptHashScript(hexToBytes(redeemHex))
  const funding={transactionId:'42'.repeat(32),index:0,amount:'100000000',scriptPublicKey:{version:p2sh.version,script:p2sh.script}}
  const sample={kind:'singlesig',network:'testnet-10',redeemHex,funding}
  let mode='lost',connects=0,sent=0
  WASM={...k,Resolver:class{},RpcClient:class{
    async connect(){++connects;if(mode==='down')throw Error('offline');if(mode==='edited')$('fee').dispatchEvent(new Event('input'))}
    async disconnect(){}
    async submitTransaction({transaction}){sent++;if(mode==='lost')throw Error('lost');return {transactionId:mode==='different'?'bb'.repeat(32):transaction.id}}
  }}
  function start(){ $('kit').value=JSON.stringify(sample);$('parseKit').click();$('dest').value=addr;$('fee').value='10000';$('priv').value=bytesToHex(buffer);$('buildSign').click() }
  async function wait(){ for(let i=0;i<100 && (signing||sending);i++)await new Promise(r=>setTimeout(r,10)) }
  const checks=[]
  for(const test of ['lost','different','down','edited','success','index','wrong']){
    mode=test
    sample.funding.index=test==='index'?4294967296:checks.length
    if(test==='wrong')funding.scriptPublicKey.script='00'
    start();await wait()
    if(test==='index'||test==='wrong'){
      checks.push(!signedTx && !$('priv').value && $('broadcast').disabled && /outside|does not match/.test($('buildOut').textContent))
      continue
    }
    if(!signedTx)return {error:'signing failed',enabled:!$('buildSign').disabled,cleared:!$('priv').value}
    const json=JSON.parse($('signedJson').value)
    const valid=!$('priv').value&&json.inputs[0].signatureScript.length>120&&BigInt(json.outputs[0].value)===99990000n&&/^[a-f0-9]{64}$/.test(signedTx.id)
    const n=sent
    $('broadcast').click();$('broadcast').click();await wait()
    const out=$('submitOut').textContent
    if(test==='down')checks.push(valid&&sent===n&&!$('broadcast').disabled&&out.includes('Nothing'))
    else if(test==='edited')checks.push(valid&&sent===n&&$('broadcast').disabled&&!$('signedJson').value)
    else checks.push(valid&&sent===n+1&&$('broadcast').disabled&&out.includes(test==='success'?'Node accepted':'unconfirmed')&&out.includes(signedTx.id))
    if(test==='lost'){start();await wait();checks.push(!signedTx&&!$('priv').value&&$('broadcast').disabled)}
  }
  buffer.fill(0)
  return {checks,connects,sent}
})
assert.equal(status.checks?.filter(Boolean).length,8);assert.equal(status.sent,3);console.log(engine,'local signing and simulated node replies passed')
}finally{await browser.close()}
}
