// Each association here is checked against emitted instructions and executed
// with positive and negative witnesses in check-author-execution.mjs.
const int = (id,label,value=0,min=0,max=2147483647) => ({id,label,kind:'int',default:String(value),min,max});
const input = int('index','Input index',0,0,65535);
const output = int('index','Output index',0,0,65535);
const size = int('length','Byte count',1,0,100000);
const kas = {id:'kas',label:'Amount (KAS)',kind:'kas',default:'1'};
const hash = label => ({id:'image',label,kind:'hex32',default:''});
const raw = [{type:'byte[]',name:'data'}];
const pair = [{type:'byte[]',name:'left'},{type:'byte[]',name:'right'}];
const number = [{type:'int',name:'value'}];
const a = '{{value}}', i = '{{index}}';
function condition(id,label,ops,fields,expression,params=[]) {
  return {id,label,ops,contractName:'Condition',entryName:'spend',fields,params,lines:['require('+expression+');']};
}
const conditions = [
  {...condition('two-keys','Both signatures',['OpCheckSig'],[],'checkSig(first, a) && checkSig(second, b)',
      [{type:'sig',name:'first'},{type:'sig',name:'second'}]),ctor:[{type:'pubkey',name:'a'},{type:'pubkey',name:'b'}]},
  condition('sequence-hash','Sequence commitment',['OpTxInputSeq'],[input,hash('SHA-256 of 8 little-endian sequence bytes')],
    'sha256(byte[](OpTxInputSeq('+i+'))) == byte[32](0x{{image}})'),
  condition('subnetwork-hash','Subnetwork commitment',['OpTxSubnetId'],[hash('SHA-256 of 20 subnetwork bytes')],
    'sha256(byte[](OpTxSubnetId())) == byte[32](0x{{image}})'),
  condition('unlock-prefix','Unlocking script prefix',['OpTxInputScriptSigSubstr'],[input,int('length','Prefix length in bytes',1,1,520),hash('SHA-256 of prefix')],
    'sha256(OpTxInputScriptSigSubstr('+i+', 0, {{length}})) == byte[32](0x{{image}})'),
  condition('binding-count','Authorized output count',['OpAuthOutputCount'],[input,int('count','Bound outputs',0,0,65535)],
    'OpAuthOutputCount('+i+') == {{count}}'),
  condition('encode-number','Encoded number commitment',['OpNum2Bin'],[int('length','Encoded length',8,1,8),hash('SHA-256 of encoded bytes')],
    'sha256(OpNum2Bin(value, {{length}})) == byte[32](0x{{image}})',number),
  condition('boolean-not','Require a false flag',['OpNot'],[],'!flag',[{type:'bool',name:'flag'}]),
  ...[['sum','Add','OpAdd','+'],['difference','Subtract','OpSub','-'],['product','Multiply','OpMul','*'],
    ['quotient','Divide','OpDiv','/'],['remainder','Remainder','OpMod','%']].map(([id,label,op,symbol])=>
    condition(id,label+' and compare',[op],[int('operand',symbol==='%'||symbol==='/'?'Divisor':'Operand',2,1),int('result','Required result',5)],
      'value '+symbol+' {{operand}} == {{result}}',number)),
  ...[['eq','equals','OpNumEqual','=='],['ne','differs from','OpNumNotEqual','!='],
    ['gt','is above','OpGreaterThan','>'],['lt','is below','OpLessThan','<'],
    ['ge','is at least','OpGreaterThanOrEqual','>='],['le','is at most','OpLessThanOrEqual','<=']]
    .map(([id,label,op,symbol])=>condition('number-'+id,'Integer '+label,[op],[int('value','Compare with',5)],'value '+symbol+' '+a,number)),
  condition('input-exact','Exact input amount',['OpTxInputAmount'],[input,kas],'tx.inputs['+i+'].value == {{kas}}'),
  condition('output-max','Maximum at output',['OpTxOutputAmount','OpLessThanOrEqual'],[output,kas],'tx.outputs['+i+'].value <= {{kas}}'),
  condition('output-sum','Exact sum of two outputs',['OpAdd','OpTxOutputAmount'],[output,int('other','Second output index',1,0,65535),kas],
    'tx.outputs['+i+'].value + tx.outputs[{{other}}].value == {{kas}}'),
  condition('input-count','Exact input count',['OpTxInputCount'],[int('count','Inputs',2,1,65535)],'tx.inputs.length == {{count}}'),
  condition('output-count','Exact output count',['OpTxOutputCount'],[int('count','Outputs',2,1,65535)],'tx.outputs.length == {{count}}'),
  condition('locktime','Transaction lock field equals',['OpTxLockTime'],[int('value','Raw lock time',0,0,Number.MAX_SAFE_INTEGER)],'OpTxLockTime() == '+a),
  condition('gas','Transaction gas equals',['OpTxGas'],[int('value','Gas')],'OpTxGas() == '+a),
  condition('payload-size','Payload length',['OpTxPayloadLen'],[size],'OpTxPayloadLen() == {{length}}'),
  condition('prev-index','Previous output index',['OpOutpointIndex'],[input,int('previous','Previous output index')],'OpOutpointIndex('+i+') == {{previous}}'),
  condition('prev-id','Previous transaction bytes',['OpOutpointTxId'],[input,hash('Transaction ID in script byte order')],'OpOutpointTxId('+i+') == byte[32](0x{{image}})'),
  condition('unlock-size','Unlocking script length',['OpTxInputScriptSigLen'],[input,size],'OpTxInputScriptSigLen('+i+') == {{length}}'),
  condition('origin-score','Funding score at least',['OpTxInputDaaScore'],[input,int('value','Minimum input DAA score',1,0,Number.MAX_SAFE_INTEGER)],'OpTxInputDaaScore('+i+') >= '+a),
  condition('no-coinbase','Exclude a coinbase input',['OpTxInputIsCoinbase'],[input],'!OpTxInputIsCoinbase('+i+')'),
  ...['Input','Output'].flatMap(side=>{
    const f=side==='Input'?input:output;
    const op='OpTx'+side+'Spk';
    return [
      condition(side+'-length',side+' script length',[op+'Len'],[f,size],op+'Len('+i+') == {{length}}'),
      condition(side+'-hash',side+' script commitment',[op,'OpSHA256'],[f,hash('SHA-256 of script public key bytes')],
        'sha256(tx.'+side.toLowerCase()+'s['+i+'].scriptPubKey) == byte[32](0x{{image}})'),
      condition(side+'-slice',side+' script prefix',[op+'Substr'],[f,int('length','Prefix length in bytes',1,1,520),hash('SHA-256 of prefix')],
        'sha256('+op+'Substr('+i+', 0, {{length}})) == byte[32](0x{{image}})'),
    ];
  }),
  condition('payload-prefix','Check payload prefix',['OpTxPayloadSubstr'],[int('length','Prefix length in bytes',1,1,520),hash('SHA-256 of prefix')],
    'sha256(OpTxPayloadSubstr(0, {{length}})) == byte[32](0x{{image}})'),
  condition('unpack','Read a script number',['OpBin2Num'],[int('value','Expected number',5)],'OpBin2Num(data) == '+a,raw),
  ...[['and','OpAnd','&'],['or','OpOr','|'],['xor','OpXor','^']].map(([id,op,symbol])=>
    condition('bits-'+id,'Bitwise '+id.toUpperCase(),[op],[hash('Expected 32-byte result')],'byte[32](left '+symbol+' right) == byte[32](0x{{image}})',pair)),
  ...['blake2b','blake3'].map(fn=>condition(fn+'-public-key',fn+' with fixed public key',
    [fn==='blake2b'?'OpBlake2bWithKey':'OpBlake3WithKey'],[{...hash('Public hash key'),id:'key'},hash('Expected digest')],
    fn+'WithKey(data, '+(fn==='blake2b'?'byte[]':'byte[32]')+'(0x{{key}})) == byte[32](0x{{image}})',raw)),
];
export const recipes = Object.freeze(conditions);
