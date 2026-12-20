// Fixed Studio v1 project files. Test byte-for-byte equivalence with the docs
// after serialization, and always use the regular checksum + artifact importer.
import files from './studioExercises.v1.json';
import {importProject} from './logicProject.js';
import {pathCase} from './scenarioLab.js';

export const childId='05b-next-state';
export const exercises=[
  {
    id:'01-savings',title:'Time-locked savings',
    idea:'Keep a withdrawal locked until a network milestone.',
    who:'Alice must sign. Passing the milestone alone never moves the money.',
    when:'The transaction lock time must reach DAA score 700,000,000. DAA measures chain progress, not a calendar date. Alice chooses the recipient.',
    fail:'A lock time one unit early fails. Losing Alice’s key leaves no recovery route.',
    keep:'Keep the public project, the DAA threshold and a separate backup for the authorized account.',
    edit:'In Logic, change the DAA threshold. In Test, compare the new boundary with a value one lower.',
    rows:[['At the threshold'],['One unit early',{lock:'699999999'}]]
  },{
    id:'02-vault',title:'Family vault',
    idea:'Share control with a delayed recovery option.',
    who:'Any two of Alice, Bob and Casey can approve. Dana can sign alone on the recovery path.',
    when:'The group can spend immediately. At DAA score 700,000,000 Dana can also spend. The first path stays open. Neither path fixes a recipient.',
    fail:'One group signature is insufficient. If the quorum and Dana are both unavailable, funds stay locked.',
    keep:'Preserve the public keys in their original order, the threshold and Dana’s recovery rules. Each signer needs their own independent backup.',
    edit:'In Test, replace Casey with Bob and run the pair again. In Logic, inspect Recover to see who can act later.',
    rows:[['Alice and Casey',{roles:['a','c']}],['Only Casey',{roles:['c']}],['Dana can recover',{},1,true],['Dana is too early',{lock:'699999999'},1]]
  },{
    id:'03-escrow',title:'Conditional escrow',
    idea:'Require a matching value as well as a signature.',
    who:'Alice must sign and reveal the bytes matching the BLAKE2b commitment. Dana has a separate recovery path.',
    when:'Alice can claim immediately. Dana can spend at DAA score 700,000,000 or later. Either can choose the destination. Both paths remain possible after the threshold.',
    fail:'A wrong preimage fails even with Alice’s signature. The sample value is public and the claim reveals it.',
    keep:'Keep the project and recovery terms. A real, private preimage would need separate offline storage. Never paste one here.',
    edit:'Compare the matching and incorrect public samples in Test. Switch to Recover and try Dana’s threshold.',
    rows:[['Alice and matching bytes'],['Wrong preimage',{variant:'secret'}],['Dana can recover',{},1,true]]
  },{
    id:'04-restricted',title:'Restricted payment',
    idea:'Commit both the payee and the exact payment.',
    who:'Alice signs. Bob receives the payment and need not sign.',
    when:'The only permitted output is exactly 0.99 KAS to Bob. The script does not check a deadline or set a fee ceiling.',
    fail:'Changing the address or subtracting one sompi fails. No change output or fallback is available. An oversized input could leave an excessive fee.',
    keep:'Preserve Bob’s public key, the exact 99,000,000 sompi requirement and the project. This sample lacks an independent withdrawal path.',
    edit:'Compare the redirected payment and the one-sompi change. In Logic, edit the recipient to see how the lock changes.',
    rows:[['Bob receives 0.99 KAS'],['Different payee',{variant:'destination'}],['One sompi short',{value:'98999999'}]]
  },{
    id:'05-successor',title:'Successor lock',
    idea:'Move value to a second script with different conditions.',
    who:'Alice signs the first spend. The second program requires no signature and leaves the recipient unrestricted.',
    when:'Exactly 0.99 KAS must go to the committed next lock. Its program checks that input zero is 0.99 KAS and its only output is 0.98 KAS.',
    fail:'A redirect fails the parent. A lock hash alone cannot recover the child script. Anyone can satisfy the second stage with the stated values.',
    keep:'Save both project files. Compare the next script against the committed lock before testing the child.',
    edit:'Copy the passing case to Transaction and run it. Open Test successor of output 1, select Public Studio project and load the next script file. Prepare the successor, set its output to 98000000 sompi and run it separately.',
    rows:[['To the next lock'],['Redirected payment',{variant:'destination'}],['One sompi short',{value:'98999999'}]]
  },{
    id:'06-fallback',title:'Message or fallback',
    idea:'Compare a message check with a delayed, public exit.',
    who:'The message path checks a signature for a fixed demo key and digest. No signing key is supplied. The fallback needs no signature.',
    when:'An empty selector chooses the public fallback at DAA score 700,000,000. Anyone can spend then. The script does not restrict the recipient.',
    fail:'An earlier fallback fails. A true selector without evidence fails too. The fixed message proves no event, outcome or oracle finality.',
    keep:'Preserve the original bytes, public key, message digest, threshold and slot order. No external service or attestation is involved.',
    edit:'In Test, review the signature and selector slots. A dash means empty bytes. Compare two empty pushes with an empty signature and a true selector.',
    rows:[['Public fallback',{lock:'700000000',witness:'- -'}],['Before the threshold',{lock:'699999999',witness:'- -'}],['No message signature',{witness:'- 01'}]]
  },{
    id:'07-combination',title:'Two-person release',
    idea:'Combine a delay, two approvals and a fixed payout.',
    who:'Alice and Casey must both sign for Bob. Dana can independently use the recovery path.',
    when:'The release needs a relative sequence of at least 36,000 DAA units and exactly one payment of 0.99 KAS to Bob. At absolute score 700,000,000 Dana may instead choose any destination.',
    fail:'A shorter sequence or missing signer blocks release. Bob’s restriction does not apply to Dana. Both paths can be available together.',
    keep:'Preserve both paths, the key order, the origin coin’s DAA score and the exact amount. Each signer should keep independent access to their own account.',
    edit:'Compare sequence 36000 with 35999. Switch to Dana’s recovery case and inspect its absolute lock time.',
    rows:[['Both approve after delay'],['One unit short',{sequence:'35999'}],['Only Alice',{roles:['a']}],['Dana can recover',{},1,true]]
  },{
    id:'08-raw',title:'Raw script arithmetic',
    idea:'Read a small program directly from its bytes.',
    who:'No signer is required. Anyone with two numbers that sum to 42 can spend.',
    when:'There is no timing or destination restriction. The public witness uses hex 16 and 14, which encode 22 and 20.',
    fail:'Replacing the second byte with 13 gives a sum of 41. No recovery rule or ownership check protects this exercise.',
    keep:'Save the exact script and both public test items in push order. Export stores slot names, not the input values.',
    edit:'In Code, inspect the addition and comparison instructions. In Test, try another pair with the same sum.',
    rows:[['22 plus 20',{witness:'16 14'}],['22 plus 19',{witness:'16 13'}]]
  },{
    id:'09-offline',title:'Offline recovery',
    idea:'Reconstruct a hash lock from the saved script.',
    who:'No signer is required. Anyone who knows the matching bytes can spend. This sample is deliberately public.',
    when:'The script compares SHA-256 of the supplied bytes with a fixed digest. No time, amount or destination restriction applies.',
    fail:'Changing c0ffee to c0ffef fails. Without the matching input there is no other path. Never fund this public example.',
    keep:'Export the script and record c0ffee separately. Use the independent offline checker to reconstruct both the redeem script and its P2SH lock.',
    edit:'Compare the two public inputs in Test. For an independent check, run python3 scripts/scenarios/offline.py from a local Covex checkout.',
    rows:[['Matching public bytes',{witness:'c0ffee'}],['One byte changed',{witness:'c0ffef'}]]
  }
];

const prefix='exercise-v1-';
export function exercisePath(id,view){
  if(!exercises.some(x=>x.id===id)||!['code','logic','design','test'].includes(view))throw new Error('Choose a listed exercise and view.');
  return '/design?start='+prefix+id+'&view='+view;
}
export function exerciseFile(id,network){
  if(!Object.hasOwn(files,id))throw new Error('Choose a listed Studio exercise.');
  const text=JSON.stringify(files[id],null,2);
  importProject(text,network);
  return text;
}
export function openExercise(query,network){
  // A saved Design application retains its start parameter. It must reopen
  // through the normal application loader, never reset to a bundled example.
  if(query.has('project')||query.has('workspace'))return null;
  const starts=query.getAll('start');
  if(!starts.some(s=>s.startsWith('exercise-')))return null;
  const exercise=exercises.find(x=>prefix+x.id===starts[0]);
  if(!exercise||starts.length!==1)return {error:'Choose a single supported exercise from the Studio examples.'};
  try{
    const project=importProject(exerciseFile(exercise.id,network),network);
    return {workspace:'',exercise,project};
  }catch{return {error:'The example needs its original Studio v1 bytes and mainnet project format. No funds are needed.'};}
}
export function exerciseCases(exercise,view){
  return exercise.rows.map(([name,change,index=0,pass],i)=>({
    ...pathCase(view,index),name,...change,expected:i===0||pass?'accepted':'rejected'
  }));
}
