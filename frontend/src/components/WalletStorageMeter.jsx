import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getWalletStorage } from '../lib/platform/api.js';

export function formatDecimalBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1_000_000) {
    const mb = n / 1_000_000;
    return n % 1_000_000 === 0 ? `${n / 1_000_000} MB` : `${mb.toFixed(2)} MB`;
  }
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} KB`;
  return `${n} B`;
}

/**
 * Compact per-wallet reusable storage meter for Covex Studio upload & publish panels.
 * Shows current used / quota, projected total after publishing the current draft,
 * and an exact-byte over-limit notice that keeps the local draft intact.
 */
/**
 * Exact byte size of one Studio file entry. Studio keeps text files as { text },
 * binary assets as { bytes } (Uint8Array), and upload bundles as raw bytes or strings.
 */
export function entryByteLength(v) {
  if (v == null) return 0;
  if (typeof v === 'string') return new TextEncoder().encode(v).byteLength;
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (ArrayBuffer.isView(v)) return v.byteLength;
  if (typeof Blob !== 'undefined' && v instanceof Blob) return v.size;
  if (typeof v === 'object') {
    if (v.bytes != null && v.bytes !== v) return entryByteLength(v.bytes);
    if (typeof v.text === 'string') return new TextEncoder().encode(v.text).byteLength;
    if (Number.isFinite(Number(v.size)) && Number(v.size) > 0) return Number(v.size);
  }
  return 0;
}

/**
 * Bytes the current Studio draft would store: every site file plus the chosen cover.
 * Never throws on missing files or a missing cover.
 */
export function draftStorageBytes(files, cover = null) {
  let total = 0;
  const values = files && typeof files === 'object' ? Object.values(files) : [];
  for (const v of values) total += entryByteLength(v);
  if (cover && !cover.removed && !cover.problem) total += entryByteLength(cover);
  return total;
}

export default function WalletStorageMeter({
  address = '',
  pendingBytes = 0,
  existingProjectId = null,
  refreshKey = 0,
  onQuotaState = null,
}) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    const addr = String(address || '').trim();
    if (!addr) {
      setData(null);
      setErr('');
      return;
    }
    let live = true;
    getWalletStorage(addr, 'mainnet')
      .then((res) => {
        if (!live) return;
        setData(res && res.ok ? res : null);
        setErr('');
      })
      .catch(() => {
        if (!live) return;
        setErr('Storage usage could not be checked right now.');
      });
    return () => { live = false; };
  }, [address, refreshKey]);

  const usedBytes = data?.used_bytes ?? 0;
  const quotaBytes = data?.quota_bytes ?? 5_000_000;
  const tier = data?.tier || 'FREE';
  const existingRow = existingProjectId && Array.isArray(data?.per_event_breakdown)
    ? data.per_event_breakdown.find((r) => r.project_id === existingProjectId && !r.returned)
    : null;
  const existingEventBytes = existingRow ? Number(existingRow.billable_bytes || 0) : 0;
  const pending = Math.max(0, Number(pendingBytes) || 0);
  const projectedBytes = Math.max(0, usedBytes - existingEventBytes) + pending;
  const overQuota = projectedBytes > quotaBytes;
  const shrinkingAllowed = Boolean(existingProjectId && overQuota && projectedBytes <= usedBytes);
  const blocked = overQuota && !shrinkingAllowed;
  const bytesOver = Math.max(0, projectedBytes - quotaBytes);
  const remainingAfter = Math.max(0, quotaBytes - projectedBytes);

  useEffect(() => {
    if (typeof onQuotaState === 'function') {
      onQuotaState({ blocked, overQuota, shrinkingAllowed, bytesOver, usedBytes, projectedBytes, quotaBytes, tier });
    }
  }, [onQuotaState, blocked, overQuota, shrinkingAllowed, bytesOver, usedBytes, projectedBytes, quotaBytes, tier]);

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

  if (err && !data) {
    return (
      <div className="cx-storage-meter" data-testid="studio-storage-meter">
        <div className="cx-storage-row">
          <span className="cx-storage-title">Wallet storage</span>
          <span className="cx-storage-num">{err}</span>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="cx-storage-meter" data-testid="studio-storage-meter">
        <div className="cx-storage-row">
          <span className="cx-storage-title">Wallet storage</span>
          <span className="cx-storage-num">Checking quota...</span>
        </div>
      </div>
    );
  }

  const baseOther = Math.max(0, usedBytes - existingEventBytes);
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
        <span className="cx-storage-num">
          {formatDecimalBytes(usedBytes)} / {formatDecimalBytes(quotaBytes)}
        </span>
      </div>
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
        <span>After publish: {formatDecimalBytes(projectedBytes)}</span>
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
          This update exceeds your {tierLabel} limit ({formatDecimalBytes(quotaBytes)}) by {formatDecimalBytes(bytesOver)} ({bytesOver.toLocaleString()} bytes). Free up at least {bytesOver.toLocaleString()} bytes or{' '}
          <Link to="/pricing" className="cx-storage-link">upgrade your plan</Link>. Your draft stays saved locally.
        </p>
      ) : null}
    </div>
  );
}
