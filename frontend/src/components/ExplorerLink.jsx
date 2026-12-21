import { explorerAddressUrl, explorerBlockUrl, explorerTxUrl } from '../lib/explorer.js';
import { ChainId } from './ChainId.jsx';

// Only these three identifiers have verified detail pages. Always leave the
// original value available when its network or format prevents a link.
export function ExplorerLink({kind, value, network, children, className, label, fallback}) {
  const url = kind === 'address' ? explorerAddressUrl(value, network)
    : kind === 'txid' ? explorerTxUrl(value, network)
    : kind === 'block' ? explorerBlockUrl(value, network) : undefined;
  if (!url) return fallback === undefined ? <ChainId value={value} kind={kind} /> : fallback;
  return <a className={className} href={url} target="_blank" rel="noopener noreferrer" aria-label={label}>{children}</a>;
}
