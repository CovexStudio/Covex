import { apiUrl } from '../apiBase';
import { redeemChannel } from '../composer/redeem';
import { safeUint } from '../exactUint';
import { kasToSompi } from '../gameAmounts';
import { memberInputToXonly } from '../multiparty/kaspaAddress';

const ID_RE = /^[0-9a-f]{64}$/;
const SOMPI_PER_KAS = 100_000_000;
const FINGERPRINT_FIELDS = [
  'hostTx', 'status', 'host', 'owner', 'joiner', 'white', 'black', 'hostXonly', 'joinerXonly',
  'stakeKas', 'feeBps', 'hostP2sh', 'redeemHex', 'redeemKind', 'lockDaa', 'deadlineDaa', 'deployTx', 'joinerFunded',
];

function refuse(reason) {
  throw new Error(`Chess deposit refused: ${reason}`);
}

function norm(value) {
  return String(value || '').trim().toLowerCase();
}

function requireId(value, label) {
  const id = norm(value);
  if (!ID_RE.test(id)) refuse(`${label} is invalid.`);
  return id;
}

// Legacy tables can carry decimal text. Never coerce an array or boolean into a deposit.
function depositSompi(kas) {
  return typeof kas === 'number' || typeof kas === 'string' ? kasToSompi(kas) : null;
}

function requireStake(kas) {
  const sompi = depositSompi(kas);
  if (sompi === null || sompi < SOMPI_PER_KAS || sompi > 1000 * SOMPI_PER_KAS) {
    refuse('the amount is invalid. Use 1 to 1,000 KAS with up to eight decimal places.');
  }
  return sompi;
}

function assertSeat(row, connectedAddress, routeId) {
  const id = requireId(routeId, 'the table ID');
  if (requireId(row?.hostTx, 'the saved table ID') !== id) refuse('the displayed table ID changed.');
  const me = norm(connectedAddress);
  const host = norm(row.host);
  if (!me || norm(row.joiner) !== me || host === me) {
    refuse('the connected wallet is not the joining seat.');
  }
  if (row.status !== 'matched' || row.redeemKind !== 'channel' || row.joinerFunded
    || norm(row.owner) !== host) {
    refuse('the table seats or lock state are inconsistent.');
  }
  const hostKey = memberInputToXonly(row.host, 'mainnet');
  const joinerKey = memberInputToXonly(connectedAddress, 'mainnet');
  if (norm(row.hostXonly) !== hostKey || norm(row.joinerXonly) !== joinerKey) {
    refuse('the table keys do not match the wallet seats.');
  }
  const white = norm(row.white);
  const black = norm(row.black);
  if (!((white === host && black === me) || (white === me && black === host))) {
    refuse('the displayed colors do not match the two seats.');
  }
  return { id, hostKey, joinerKey };
}

function assertSeekingSeat(row, connectedAddress, routeId) {
  const id = requireId(routeId, 'the table ID');
  if (requireId(row?.hostTx, 'the saved table ID') !== id) refuse('the displayed table ID changed.');
  const me = norm(connectedAddress);
  const host = norm(row.host);
  if (!me || !host || host === me) refuse('the connected wallet is not a second seat.');
  if (row.joiner || row.joinerXonly || row.white || row.black) refuse('this seat is already recorded.');
  if (row.status !== 'seeking' || row.redeemKind !== 'channel' || row.joinerFunded || norm(row.owner) !== host) {
    refuse('the table is not an open seat.');
  }
  const hostKey = memberInputToXonly(row.host, 'mainnet');
  const joinerKey = memberInputToXonly(connectedAddress, 'mainnet');
  if (norm(row.hostXonly) !== hostKey) refuse('the host key does not match the saved seat.');
  return { id, hostKey, joinerKey };
}

function expectedRedeem(row, hostKey, joinerKey) {
  const lockDaa = safeUint(row.lockDaa);
  if (!lockDaa) refuse('the timeout is invalid.');
  return Array.from(redeemChannel({ p1: hostKey, p2: joinerKey, lock_daa: lockDaa }),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function assertIndexedChannel(covenant, deployTx, redeemHex, advertisedAddress, stakeSompi) {
  if (!covenant || !new RegExp(`^${deployTx}:[0-9]+$`, 'i').test(String(covenant.tx_id || ''))
    || covenant.network !== 'mainnet' || covenant.classification_source !== 'deploy-record'
    || covenant.finality !== 'final' || covenant.interactive !== true || covenant.spendable !== true
    || covenant.redeem_kind !== 'channel') {
    refuse('the host deploy is not a final, live indexed channel.');
  }
  const indexedAddress = norm(covenant.p2sh_address);
  if (!indexedAddress || indexedAddress !== advertisedAddress || norm(covenant.address) !== indexedAddress
    || norm(covenant.redeem_script_hex) !== redeemHex) {
    refuse('the indexed address or redeem script differs from this table.');
  }
  if (depositSompi(covenant.amount_kaspa_at_deploy) !== stakeSompi
    || covenant.funding_state !== 'funded'
    || depositSompi(covenant.current_balance_kas) !== stakeSompi) {
    refuse('the indexed host amount is missing or has a different amount.');
  }
  return indexedAddress;
}

function fingerprint(row) {
  return JSON.stringify(FINGERPRINT_FIELDS.map((name) => Object.hasOwn(row ?? {}, name) ? [row[name]] : []));
}

async function readJson(fetcher, url) {
  const response = await fetcher(url, { cache: 'no-store' });
  if (!response?.ok) refuse('fresh payment evidence is unavailable.');
  return response.json();
}

async function verifyIndexedSeat({ row, id, hostKey, joinerKey, fetcher }) {
  const stakeSompi = requireStake(row.stakeKas);
  if (Object.hasOwn(row, 'feeBps') && safeUint(row.feeBps) !== 200) refuse('the recorded fee must be 2%.');
  const redeemHex = expectedRedeem(row, hostKey, joinerKey);
  if (norm(row.redeemHex) !== redeemHex) refuse('the saved redeem script does not match the seats.');
  const deployTx = requireId(row.deployTx, 'the host deploy transaction');
  const advertisedAddress = norm(row.hostP2sh);
  if (!advertisedAddress.startsWith('kaspa:')) refuse('the saved covenant address is invalid.');

  const publicUrl = apiUrl(`/chess-table/${encodeURIComponent(id)}`);
  const first = await readJson(fetcher, publicUrl);
  if (fingerprint(first.chess) !== fingerprint(row)) refuse('the public table changed before verification.');

  const detail = await readJson(fetcher, apiUrl(`/covenants/${encodeURIComponent(deployTx)}`));
  const indexedAddress = assertIndexedChannel(detail?.covenant, deployTx, redeemHex, advertisedAddress, stakeSompi);

  const last = await readJson(fetcher, publicUrl);
  if (fingerprint(last.chess) !== fingerprint(row)) refuse('the public table changed during verification.');
  return { address: indexedAddress, stakeSompi, joinerKey, redeemHex };
}

/**
 * Publishing a second seat is refused unless both keys rebuild the redeem of a
 * final indexed channel. The public table must still be the open seat. This
 * check sends nothing and does not make the script pay a winner.
 */
export async function verifiedChessSeat({ row, connectedAddress, routeId, fetcher = fetch }) {
  const seat = assertSeekingSeat(row, connectedAddress, routeId);
  return verifyIndexedSeat({ row, fetcher, ...seat });
}

/**
 * A public chess table is display state only. A joiner payment requires a fresh indexed
 * channel whose redeem matches a script rebuilt from both mainnet seat addresses.
 */
export async function verifiedChessJoinTarget({ row, connectedAddress, routeId, fetcher = fetch }) {
  const seat = assertSeat(row, connectedAddress, routeId);
  const checked = await verifyIndexedSeat({ row, fetcher, ...seat });
  return { address: checked.address, stakeSompi: checked.stakeSompi };
}
