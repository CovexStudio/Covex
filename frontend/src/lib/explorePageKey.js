// Bare legacy page IDs alias output zero unless the listing supplies its
// own original output index. Successor coins never change a listing key.
export function explorePageKey(value, originalIndex, allowNotePrefix = false) {
  if (typeof value !== 'string') return null;
  const match = /^([0-9a-f]{8,64})(?::(0|[1-9][0-9]{0,9}))?$/.exec(value.trim().toLowerCase());
  if (!match || (!allowNotePrefix && match[1].length !== 64)) return null;
  const explicit = match[2] !== undefined;
  const index = originalIndex === undefined ? Number(match[2] ?? 0) : originalIndex;
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff ||
      (explicit && index !== Number(match[2]))) return null;
  const hash = match[1];
  return { hash, explicit, key:index === 0 ? hash : hash + ':' + index };
}

// Older indexed records may use mainnet-1. Missing labels on legacy
// records inherit the mainnet endpoint, never a different named network.
export function exploreMainnet(network) {
  return network === undefined || network === 'mainnet' || network === 'mainnet-1';
}

export function exploreRowId(row) {
  return exploreMainnet(row?.network) ? explorePageKey(row?.tx_id, row?.outpoint_index)?.key : undefined;
}

// Detail and fallback searches must agree. Only a record stored under a
// bare ID can prove that its unqualified lookup denotes a nonzero output.
export function matchesExploreId(row, value) {
  const request = explorePageKey(value);
  const target = exploreRowId(row);
  return !!request && !!target && (target === request.key ||
    (!request.explicit && row.tx_id.trim().toLowerCase() === request.hash));
}

// Creator event IDs and covenant IDs are not outpoints. Qualify explicit
// output queries against the recorded launch or instance coin only.
export function matchesExploreOutput(item, value) {
  if (item?.kind === 'covenant') return matchesExploreId(item.covenant, value);
  if (item?.kind !== 'creator_event') return false;
  const project = item.project || {};
  const roots = project.record?.roots || project.roots;
  const refs = [roots, project.record?.contracts, item.instances].filter(Array.isArray).flat();
  return refs.some(row => {
    if (!row || (row.tx_id !== undefined && row.txid !== undefined && row.tx_id !== row.txid) ||
        (row.outpoint_index !== undefined && row.index !== undefined && row.outpoint_index !== row.index)) return false;
    return matchesExploreId({
      tx_id: row.tx_id ?? row.txid,
      outpoint_index: row.outpoint_index === undefined ? row.index : row.outpoint_index,
      network: row.network,
    }, value);
  });
}
