# Local fixture only. Invoke through check-spend-simnet.sh with its loopback-only network.
import grpc,sys,time,json,subprocess
import messages_pb2 as wire,messages_pb2_grpc as rpc,rpc_pb2 as msg
channel=grpc.insecure_channel('127.0.0.1:29110',options=[('grpc.enable_http_proxy',0)])
grpc.channel_ready_future(channel).result(timeout=12)
client=rpc.RPCStub(channel)
def call(name,**kwargs):
 n=name[0].lower()+name[1:]
 req=wire.KaspadRequest(id=1,**{n+'Request':getattr(msg,name+'RequestMessage')(**kwargs)})
 result=getattr(next(client.MessageStream(iter([req]),timeout=8)),n+'Response')
 if result.error.message:raise ValueError(result.error.message)
 return result
s=call('GetServerInfo')
print(s)
expected_version='2.3.0' if '--native-inventory' in sys.argv else '2.1.0'
assert s.networkId in ['kaspa-simnet','simnet'] and s.serverVersion==expected_version and s.hasUtxoIndex
addr='kaspasim:pr89wgtzs5f9qphvrqvhhkqcggsua7j4nwc8npqsmxd9hwjmqlx36x509ft6l'
def mine(n):
 for i in range(n):
  block=call('GetBlockTemplate',payAddress=addr).block
  block.header.nonce=i+1
  assert not call('SubmitBlock',block=block).rejectReason
def coins(address):
 return call('GetUtxosByAddresses',addresses=[address]).entries
import os
mine(1015)
coin=min(coins(addr),key=lambda c:c.utxoEntry.blockDaaScore)
assert coin.utxoEntry.blockDaaScore+1000<call('GetServerInfo').virtualDaaScore
fixture=dict(compile=any(m.startswith('--compiled') for m in sys.argv),raw='--compiled-raw' in sys.argv,argent='--compiled-argent' in sys.argv,interleaved='--interleaved' in sys.argv,witness='--witness' in sys.argv,
             network='simnet',value=str(coin.utxoEntry.amount),txid=coin.outpoint.transactionId,index=coin.outpoint.index)
print('mature',fixture)
result=json.loads(subprocess.check_output(['node','--no-warnings','--loader','../conformance/lib/loader.mjs','scripts/simnet-plan.mjs'],cwd=os.environ['FRONTEND'],input=json.dumps(fixture),text=True))
def convert(row):
 tx=row['tx']
 outputs=[]
 for output in tx['outputs']:
  data=dict(amount=int(output['amount']),scriptPublicKey=output['scriptPublicKey'])
  if c:=output.get('covenant'):
   data['covenant']=dict(authorizing_input=c['authorizingInput'],covenant_id=c['covenantId'])
  outputs.append(data)
 return msg.RpcTransaction(version=tx['version'],inputs=tx['inputs'],outputs=outputs,subnetworkId=tx['subnetworkId'],lockTime=tx['lockTime'],payload=tx['payload'],storage_mass=row['mass'])
def rejected(tx, reason):
 try:call('SubmitTransaction',transaction=tx,allowOrphan=False)
 except ValueError as e:
  assert reason in str(e),str(e)[:280]
  print('expected rejection',reason)
 else:raise RuntimeError('invalid spend accepted')

compiled=fixture['compile']
for n,row in enumerate(result['txs']):
 tx=convert(row)
 if n==1:
  if fixture['witness']:
   rejected(convert(result['early']),'Unsatisfied lock time')
   tx.inputs[1].signatureScript='04cafebeee'+tx.inputs[1].signatureScript[10:]
   rejected(tx,'false')
   tx=convert(row)
   tx.inputs[1].previousOutpoint.CopyFrom(tx.inputs[0].previousOutpoint)
   rejected(tx,'duplicate')
  elif compiled:
   tx.inputs[0].signatureScript='00'+tx.inputs[0].signatureScript
   rejected(tx,'unexpected items')
   rejected(convert(result['negative']),'verification failed')
   assert len(result['refusals'])==12
   for case in result['refusals']:
    print('oracle case',case['label'])
    rejected(convert(case['row']),case['reason'])
  else:
   tx.lockTime-=1
   rejected(tx,'Unsatisfied lock time')
  tx=convert(row)
 reply=call('SubmitTransaction',transaction=tx,allowOrphan=False)
 print('accepted',row.get('label',n),reply.transactionId,row['mass'])
 assert reply.transactionId==row['txid']
 if n==1 and "--rapid" in sys.argv:continue
 mine(6 if compiled else (5 if n==2 else 4))
 for index,output in enumerate(tx.outputs):
  found=[c for c in coins(row['outputs'][index]) if c.outpoint.transactionId==row['txid'] and c.outpoint.index==index]
  assert len(found)==1,('missing output',n,index)
  entry=found[0].utxoEntry
  assert entry.amount==output.amount and entry.scriptPublicKey==output.scriptPublicKey
  assert entry.covenant_id==(result['id'] if output.HasField('covenant') else '')
 print('outputs verified',len(tx.outputs))
consumed=[(0,i) for i in range(len(result['txs'][0]['outputs']))]
if not compiled and not fixture['witness']:consumed.extend([(1,0),(1,1)])
for n,index in consumed:
 row=result['txs'][n]
 assert not any(c.outpoint.transactionId==row['txid'] and c.outpoint.index==index for c in coins(row['outputs'][index]))
print('simnet resulting outputs and spent inputs verified',len(consumed))
