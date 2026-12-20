import { compileProject, example, simulationKeys } from './logicProject.js';
import { caseRequest, pathCase } from './scenarioLab.js';
import { singleCaseCost } from './scenarioEvidence.js';

export const sourceExamples = [
  {
    name: 'Fixed output amount',
    description: 'Check the number and value of inputs and outputs. Anyone can spend to any address if all four checks pass.',
    requirement: 'No witness items. Spend exactly one 1 KAS input into one 0.99 KAS output. Amounts in the source are sompi.',
    recovery: 'There is no fallback. A different input value cannot satisfy the script. An additional fee input or change output also fails.',
    witness: [],
    source: `# Public exercise only. Never fund this script.
# Check counts first. No additional fee inputs or change.
OpTxInputCount 1 OpNumEqualVerify
OpTxOutputCount 1 OpNumEqualVerify

# Index 0 is now the only input and the only output.
0 OpTxInputAmount 100000000 OpNumEqualVerify
0 OpTxOutputAmount 99000000 OpNumEqual
`,
    cases: [
      {name:'0.99 KAS to a sample address', value:'99000000', expected:'accepted'},
      {name:'One sompi less', value:'98999999', expected:'rejected'},
    ],
  },
  {
    name: 'Public hash lock',
    description: 'Check a supplied byte string against a SHA-256 digest. The unlocking bytes are public and anyone can choose the destination.',
    requirement: 'One preimage in hex. Push c0ffee as three bytes. No signature, time limit or minimum output is required.',
    recovery: 'Keep the exact script and matching bytes. There is no alternative spending path. The spend reveals the preimage.',
    witness: ['preimage'],
    source: `# Public exercise only. Never fund this script.
# Supply c0ffee as a single witness item before execution.
OpSHA256
# Push the expected digest, then compare both stack items.
<c47a10dc272b1221f0380a2ae0f7d7fa830b3e378f2f5309bbf13f61ad211913>
OpEqual
`,
    cases: [
      {name:'Matching bytes c0ffee', value:'99000000', witness:'c0ffee', expected:'accepted'},
      {name:'Altered bytes c0ffef', value:'99000000', witness:'c0ffef', expected:'rejected'},
    ],
  },
];

export function exampleFile(item, network) {
  return {network,language:'script',name:item.name,source:item.source,witness:item.witness};
}

// Only literal public examples enter this path. Never sample the open draft
// or wallet. A destination variant pays a temporary test address rather than
// sending an incompatible amount straight back to the same lock.
export function exampleCases(item, network) {
  const project = {...example('custom',network),name:item.name,raw:item.source,witness:item.witness};
  const view = compileProject(project,network);
  const rows = item.cases.map(row=>({...pathCase(view,0),...row,variant:'destination'}));
  const context = {project,view,network,fixture:simulationKeys(),items:[],rawConsent:true};
  const costs = rows.map(row=>singleCaseCost(caseRequest(context,row)));
  return {context,rows,costs};
}
