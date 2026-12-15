import { createElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { STATE_OUTPUT_GOLDEN_ID, TESTED_STATE_REDEEM_HEX, buildStateFunding } from './genesisCovenant.js';
import { PINNED_SILVERC_PREFIX, acceptScriptDeploy } from './scriptDeploy.js';
import { loadDraft, saveDraft } from './studioDraft.js';
import StateFundingPanel, { DeployRecordKept } from '../components/StateFundingPanel.jsx';
import {
  MAX_DEPLOY_RECORDS,
  clearDeployRecord,
  listDeployRecords,
  loadDeployRecord,
  recordAfterSeenCoin,
  saveDeployRecord,
} from './deployRecord.js';

const FUNDING = {
  txid: '11'.repeat(32),
  index: 0,
  amountSompi: 1000n,
  scriptHex: '51',
  seenOnNode: true,
};

function installStorage() {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
  return map;
}

function probeDeploy(entrypoints = 'spend') {
  return acceptScriptDeploy({
    kind: 'redeem',
    redeemHex: TESTED_STATE_REDEEM_HEX,
    entrypoints,
    covenantTemplate: true,
  });
}

beforeEach(() => {
  installStorage();
});

describe('deploy record', () => {
  it('stores the redeem, the entrypoints, and the derived covenant id', () => {
    const saved = saveDeployRecord({
      deploy: probeDeploy(),
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    });
    expect(saved.ok).toBe(true);
    expect(saved.record.covenantId).toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(saved.record.covenantId).not.toBe('b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f');
    expect(saved.record.covenantId).not.toBe('07'.repeat(32));
    expect(saved.record.redeemHex).toBe(TESTED_STATE_REDEEM_HEX);
    expect(saved.record.entrypoints.map((entry) => entry.name)).toEqual(['spend']);
    expect(saved.record.fundable).toBe(false);
    expect(saved.record.submit).toBe(false);
    expect(saved.record.sendsKas).toBe(false);
    expect(saved.record.transactionId).toBe('');
    const loaded = loadDeployRecord(STATE_OUTPUT_GOLDEN_ID);
    expect(loaded.redeemHex).toBe(TESTED_STATE_REDEEM_HEX);
    expect(loaded.entrypoints[0].name).toBe('spend');
    expect(loaded.transactionId).toBe('');
    const raw = localStorage.getItem(`covex.deploy.record.${STATE_OUTPUT_GOLDEN_ID}`);
    expect(raw).toContain('"transactionId":""');
    expect(raw).not.toContain('11'.repeat(32));
    expect(raw).not.toContain('signatureScript');
    expect(raw).not.toContain('b33958b9');
    expect([...localStorage._map.keys()].some((key) => key.startsWith('covex.studio.draft.'))).toBe(false);
    expect(loadDraft(STATE_OUTPUT_GOLDEN_ID)).toBeNull();
    const html = renderToStaticMarkup(createElement(DeployRecordKept, { record: loaded }));
    expect(html).toContain('data-testid="deploy-record-kept"');
    expect(html).toContain('data-sends-kas="0"');
    expect(html).toContain('does not send KAS');
    expect(html).not.toContain('transaction');
    expect(html).not.toContain('kaspa:');
    const idle = renderToStaticMarkup(createElement(StateFundingPanel, {
      redeemHex: TESTED_STATE_REDEEM_HEX,
      deploy: probeDeploy(),
    }));
    expect(idle).toContain('Read this outpoint');
    expect(idle).not.toContain('deploy-record-kept');
    expect(idle).toContain('does not send KAS');
    const silver = acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex: TESTED_STATE_REDEEM_HEX,
      abi: { contracts: { Probe: { entries: { spend: { dispatch_tag: '81876f37', params: [{ name: 'n', type: 'int' }] } } } } },
      compilerRevision: PINNED_SILVERC_PREFIX,
      covenantTemplate: true,
    });
    const silverFunding = { ...FUNDING, txid: '33'.repeat(32) };
    const silverId = buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: silverFunding,
      seenOnNode: true,
      feeSompi: 100,
    }).covenantId;
    const silverSaved = saveDeployRecord({
      deploy: silver,
      funding: silverFunding,
      seenOnNode: true,
      covenantId: silverId,
      feeSompi: 100,
    });
    expect(silverSaved.ok).toBe(true);
    expect(silverSaved.record.compilerRevision).toBe(PINNED_SILVERC_PREFIX);
    expect(silverSaved.record.entrypoints[0].dispatchTag).toBe('81876f37');
    expect(silverSaved.record.entrypoints[0].args).toEqual([{ name: 'n', type: 'int' }]);
    expect(silverSaved.record.transactionId).toBe('');
    expect(silverSaved.record.fundable).toBe(false);
    expect(loadDeployRecord(silverId).contractName).toBe('Probe');
  });

  it('keeps a second outpoint apart and replaces the same id in place', () => {
    saveDeployRecord({
      deploy: probeDeploy('spend'),
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    });
    const otherFunding = { ...FUNDING, txid: '22'.repeat(32) };
    const other = saveDeployRecord({
      deploy: probeDeploy('refund'),
      funding: otherFunding,
      seenOnNode: true,
      covenantId: 'ignored',
      feeSompi: 100,
    });
    expect(other.ok).toBe(false);
    const derived = saveDeployRecord({
      deploy: probeDeploy('refund'),
      funding: otherFunding,
      seenOnNode: true,
      covenantId: '',
      feeSompi: 100,
    });
    expect(derived.ok).toBe(false);
    const planId = saveDeployRecord({
      deploy: probeDeploy('refund'),
      funding: otherFunding,
      seenOnNode: true,
      feeSompi: 100,
      covenantId: 'cd'.repeat(32),
    });
    expect(planId.ok).toBe(false);
    expect(planId.error).toContain('does not match');
    const id = buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: otherFunding,
      seenOnNode: true,
      feeSompi: 100,
    }).covenantId;
    const stored = saveDeployRecord({
      deploy: probeDeploy('refund'),
      funding: otherFunding,
      seenOnNode: true,
      covenantId: id,
      feeSompi: 100,
    });
    expect(stored.ok).toBe(true);
    expect(stored.record.covenantId).not.toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(listDeployRecords()).toHaveLength(2);
    saveDeployRecord({
      deploy: probeDeploy('open'),
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    });
    expect(listDeployRecords()).toHaveLength(2);
    expect(loadDeployRecord(STATE_OUTPUT_GOLDEN_ID).entrypoints[0].name).toBe('open');
    clearDeployRecord(id);
    expect(loadDeployRecord(id)).toBeNull();
    expect(loadDeployRecord(STATE_OUTPUT_GOLDEN_ID).entrypoints[0].name).toBe('open');
  });

  it('does not store a closed deploy, an unseen outpoint, a send, or a transaction id', () => {
    const closed = acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex: TESTED_STATE_REDEEM_HEX,
      abi: { contracts: { Probe: { entries: { spend: { dispatch_tag: '81876f37', params: [] } } } } },
      compilerRevision: '',
      covenantTemplate: true,
    });
    expect(closed.ok).toBe(false);
    expect(saveDeployRecord({
      deploy: closed,
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).ok).toBe(false);
    expect(saveDeployRecord({
      deploy: probeDeploy(),
      funding: FUNDING,
      seenOnNode: false,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).error).toContain('does not show a covenant id');
    const open = probeDeploy();
    open.deploy.transactionId = 'ab'.repeat(32);
    expect(saveDeployRecord({
      deploy: open,
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).error).toContain('does not store a transaction id');
    const sending = probeDeploy();
    sending.deploy.sendsKas = true;
    expect(saveDeployRecord({
      deploy: sending,
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).error).toContain('does not store a deploy that sends');
    const fundable = probeDeploy();
    fundable.deploy.fundable = true;
    expect(saveDeployRecord({
      deploy: fundable,
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).ok).toBe(false);
    const keyed = probeDeploy();
    keyed.deploy.mnemonic = 'abandon abandon';
    expect(saveDeployRecord({
      deploy: keyed,
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).error).toContain('does not store a key');
    const huge = probeDeploy();
    huge.deploy.entrypoints[0].args = [{ name: 'note', type: 'x'.repeat(20000) }];
    expect(saveDeployRecord({
      deploy: huge,
      funding: FUNDING,
      seenOnNode: true,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
      feeSompi: 100,
    }).error).toContain('does not fit on this device');
    expect(loadDeployRecord(STATE_OUTPUT_GOLDEN_ID)).toBeNull();
    expect([...localStorage._map.keys()].filter((key) => key.startsWith('covex.deploy.record.'))).toEqual([]);
    const page = { content: [{ type: 'Heading', props: { id: 'h-1', text: 'Hello' } }], root: { props: {} } };
    expect(saveDraft('cov1', page)).toBe(true);
    expect(JSON.stringify(loadDraft('cov1').data)).not.toContain(TESTED_STATE_REDEEM_HEX);
  });

  it('drops a stored transaction id and refuses a 33rd deploy', () => {
    localStorage.setItem(`covex.deploy.record.${'ab'.repeat(32)}`, JSON.stringify({
      schema: 'covex-deploy-record-v1',
      covenantId: 'ab'.repeat(32),
      redeemHex: '51',
      entrypoints: [{ name: 'spend', dispatchTag: '', args: [] }],
      fundable: false,
      submit: false,
      sendsKas: false,
      transactionId: 'cd'.repeat(32),
    }));
    expect(loadDeployRecord('ab'.repeat(32))).toBeNull();
    expect(localStorage.getItem(`covex.deploy.record.${'ab'.repeat(32)}`)).toBeNull();
    for (let i = 0; i < MAX_DEPLOY_RECORDS; i += 1) {
      const txid = `${i.toString(16).padStart(2, '0')}${'44'.repeat(31)}`;
      const funding = { txid, index: 0, amountSompi: '20000', scriptHex: '51' };
      const covenantId = buildStateFunding({
        redeemHex: TESTED_STATE_REDEEM_HEX,
        funding,
        seenOnNode: true,
      }).covenantId;
      const saved = saveDeployRecord({
        deploy: probeDeploy(),
        funding,
        seenOnNode: true,
        covenantId,
      });
      expect(saved.ok).toBe(true);
    }
    const extra = { txid: `ff${'55'.repeat(31)}`, index: 0, amountSompi: '20000', scriptHex: '51' };
    const extraId = buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: extra,
      seenOnNode: true,
    }).covenantId;
    const refused = saveDeployRecord({
      deploy: probeDeploy(),
      funding: extra,
      seenOnNode: true,
      covenantId: extraId,
    });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('does not store another');
    expect(loadDeployRecord(extraId)).toBeNull();
    expect(listDeployRecords()).toHaveLength(MAX_DEPLOY_RECORDS);
  });

  it('stores only after the node coin is seen, and a closed deploy stores nothing', () => {
    const seen = { ...FUNDING, amountSompi: '20000' };
    const missed = recordAfterSeenCoin({
      deploy: probeDeploy(),
      funding: { ...seen, seenOnNode: false },
      covenantId: STATE_OUTPUT_GOLDEN_ID,
    });
    expect(missed.stored).toBe(false);
    expect(missed.error).toContain('does not show a covenant id');
    expect(loadDeployRecord(STATE_OUTPUT_GOLDEN_ID)).toBeNull();
    const closed = recordAfterSeenCoin({
      deploy: { ok: false, deploy: null, error: 'closed' },
      funding: seen,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
    });
    expect(closed.stored).toBe(false);
    expect(closed.error).toBe('');
    const kept = recordAfterSeenCoin({
      deploy: probeDeploy(),
      funding: seen,
      covenantId: STATE_OUTPUT_GOLDEN_ID,
    });
    expect(kept.stored).toBe(false);
    expect(kept.error).toContain('does not match');
    const covenantId = buildStateFunding({
      redeemHex: TESTED_STATE_REDEEM_HEX,
      funding: seen,
      seenOnNode: true,
    }).covenantId;
    const stored = recordAfterSeenCoin({
      deploy: probeDeploy(),
      funding: seen,
      covenantId,
    });
    expect(stored.stored).toBe(true);
    expect(stored.record.transactionId).toBe('');
    expect(stored.record.sendsKas).toBe(false);
    expect(stored.record.redeemHex).toBe(TESTED_STATE_REDEEM_HEX);
    expect(stored.record.covenantId).not.toBe('b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f');
  });
});
