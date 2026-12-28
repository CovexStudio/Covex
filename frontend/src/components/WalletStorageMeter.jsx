import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getWalletStorage } from '../lib/platform/api.js';
import { formatDecimalBytes, walletCapacity } from '../lib/planCapacity.js';

/**
 * Compact per-wallet reusable storage meter for Covex Studio upload & publish panels.
 * Shows current used / quota, projected total after publishing the current draft,
 * and an exact-byte over-limit notice that keeps the local draft intact.
 */
export default function WalletStorageMeter({
  address = '',
  pendingBytes = 0,
  existingProjectId = null,
  refreshKey = 0,
  onQuotaState = null,
}) {
  const [read, setRead] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const scope = useMemo(() => ({ address: String(address || '').trim(), refreshKey, attempt }), [address, refreshKey, attempt]);
  const pendingRead = read?.scope !== scope;
  const data = pendingRead ? null : read.data;

  useEffect(() => {
    if (!scope.address) return;
    const controller = new AbortController();
    getWalletStorage(scope.address, 'mainnet', {signal: controller.signal})
      .then(res => walletCapacity(res, scope.address))
      .catch(() => null)
      .then(snapshot => {
        if (!controller.signal.aborted) setRead({scope, data:snapshot});
      });
    return () => controller.abort();
  }, [scope]);

  const usedBytes = data?.used_bytes ?? 0;
  const reserved = data?.reserved_bytes ?? 0;
  const quotaBytes = data?.quota_bytes ?? 5_000_000;
  const tier = data?.tier || 'FREE';
  const existingRow = existingProjectId && Array.isArray(data?.per_event_breakdown)
    ? data.per_event_breakdown.find((r) => r?.project_id === existingProjectId && r.returned === false)
    : null;
  const existingEventBytes = Number.isSafeInteger(existingRow?.billable_bytes) && existingRow.billable_bytes > 0
    ? existingRow.billable_bytes : 0;
  const pending = Math.max(0, Number(pendingBytes) || 0);
  const baseOther = Math.max(0, usedBytes - existingEventBytes) + reserved;
  const projectedBytes = baseOther + pending;
  const overQuota = projectedBytes > quotaBytes;
  const shrinkingAllowed = Boolean(existingRow && overQuota && projectedBytes <= usedBytes);
  const blocked = overQuota && !shrinkingAllowed;
  const bytesOver = Math.max(0, projectedBytes - quotaBytes);
  const remainingAfter = Math.max(0, quotaBytes - projectedBytes);

  // The publish control must never display the previous address's quota
  // decision while a new wallet's storage is being checked.
  useLayoutEffect(() => {
    if (typeof onQuotaState === 'function') {
      onQuotaState(data ? { blocked, overQuota, shrinkingAllowed, bytesOver, usedBytes, projectedBytes, quotaBytes, tier } : null);
    }
  }, [onQuotaState, data, blocked, overQuota, shrinkingAllowed, bytesOver, usedBytes, projectedBytes, quotaBytes, tier]);

  if (!address) {
    return (
      <div className="cx-storage-meter" data-testid="studio-storage-meter">
        <div className="cx-storage-row">
          <span className="cx-storage-title">Wallet storage</span>
          <span className="cx-storage-num">Free includes 5 MB reusable</span>
        </div>
        <p className="cx-storage-note">Connect Covex Wallet to see your exact storage usage before publishing.</p>
      </div>
    );
  }

  const refresh = (
    <button className="cx-storage-link min-h-11" type="button" aria-disabled={pendingRead}
      onClick={() => { if (!pendingRead) setAttempt(value => value + 1); }}>
      Refresh storage
    </button>
  );
  if (!data) {
    return (
      <div className="cx-storage-meter" data-testid="studio-storage-meter">
        <div className="cx-storage-row">
          <span className="cx-storage-title">Wallet storage</span>
          <span className="cx-storage-num" role="status">{pendingRead ? 'Checking quota…' : 'Storage usage could not be checked.'}</span>
          {(!pendingRead || attempt > 0) && refresh}
        </div>
      </div>
    );
  }

  const basePct = Math.min(100, (baseOther / Math.max(1, quotaBytes)) * 100);
  const pendingPct = Math.min(100 - basePct, (pending / Math.max(1, quotaBytes)) * 100);
  const tierLabel = tier === 'FREE' ? 'Free' : tier === 'BUILDER' ? 'Builder' : tier;

  return (
    <div
      className={`cx-storage-meter${blocked ? ' is-over' : ''}`}
      data-testid="studio-storage-meter"
      data-over-quota={blocked ? '1' : '0'}
    >
      <div className="cx-storage-row">
        <span className="cx-storage-title">Wallet storage ({tierLabel})</span>
        <span className="cx-storage-num" role="status">
          {formatDecimalBytes(usedBytes)} / {formatDecimalBytes(quotaBytes)}
        </span>
        {(attempt > 0 || reserved > 0) && refresh}
      </div>
      {reserved > 0 && <p className="cx-storage-note">Uploads have reserved {formatDecimalBytes(reserved)}. The estimate includes this space.</p>}
      <div className="cx-storage-bar" aria-hidden="true">
        <span className="cx-storage-fill" style={{ width: `${basePct.toFixed(1)}%` }} />
        {pending > 0 ? (
          <span
            className={`cx-storage-pending${blocked ? ' is-over' : ''}`}
            style={{ width: `${pendingPct.toFixed(1)}%` }}
          />
        ) : null}
      </div>
      <div className="cx-storage-row cx-storage-sub">
        <span>Estimated after publishing: {formatDecimalBytes(projectedBytes)}</span>
        <span>
          {blocked
            ? `${formatDecimalBytes(bytesOver)} over limit`
            : shrinkingAllowed
              ? 'Shrinking edit allowed'
              : `${formatDecimalBytes(remainingAfter)} left`}
        </span>
      </div>
      {blocked ? (
        <p className="cx-storage-alert" role="alert">
          This estimate exceeds your {tierLabel} limit ({formatDecimalBytes(quotaBytes)}) by {formatDecimalBytes(bytesOver)}.
          {' '}Free up space by removing unused files{tier !== 'MAX' && <> or <Link to="/pricing" className="cx-storage-link">upgrade your plan</Link></>}. Your draft stays saved locally.
        </p>
      ) : null}
    </div>
  );
}
