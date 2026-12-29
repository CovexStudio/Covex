import { useEffect, useState } from 'react';
import { getCurrentNetwork, onNetworkChange } from '../WalletContext';
import { normalizeNetworkId } from '../../lib/kaspaNetworkIds.js';
import { fetchNowDaa, NOW_DAA_PENDING, NOW_DAA_REFRESH_MS, NOW_DAA_MAX_AGE_MS } from '../../lib/composer/nowDaa.js';

/** One poller for a mounted workspace. Never carry a tip across a network switch or suspension. */
export function watchCurrentDaa(setReading, expectedNetwork, refreshMs = NOW_DAA_REFRESH_MS) {
  let seq = 0;
  let active;
  // A device's connectivity hint cannot establish chain availability.
  // Use the time-limited status read and invalidate it on disconnect.
  let disconnected = false;
  let expiry;
  let network = normalizeNetworkId(getCurrentNetwork());
  function reset() {
    seq += 1;
    active?.abort();
    active = undefined;
    clearTimeout(expiry);
    setReading(NOW_DAA_PENDING);
  }
  async function load() {
    if (active || document.hidden || disconnected) return;
    if (expectedNetwork && expectedNetwork !== network) {
      setReading({ state: 'unavailable', network, reason: 'Switch to the network this covenant uses.' });
      return;
    }
    const ticket = ++seq;
    active = new AbortController();
    const read = await fetchNowDaa(network, { signal: active.signal, requireIdentity: true });
    if (ticket === seq) {
      active = undefined;
      clearTimeout(expiry);
      setReading(read);
      if (read.state === 'live') {
        const deadline = read.expiresAt ?? read.fetchedAtMs + NOW_DAA_MAX_AGE_MS;
        expiry = setTimeout(() => {
          setReading({ state: 'unavailable', network, reason: 'The node reading expired. Checking again…' });
          load();
        }, Math.max(1, deadline - Date.now() + 1));
      }
    }
  }
  const switchNetwork = (next) => {
    const nextNet = normalizeNetworkId(next);
    if (nextNet === network) return;
    network = nextNet;
    reset();
    load();
  };
  const resume = () => {
    if (disconnected) return;
    if (document.hidden) { reset(); return; }
    const current = normalizeNetworkId(getCurrentNetwork());
    if (current !== network) { switchNetwork(current); return; }
    if (!active) { reset(); load(); }
  };
  const online = () => { disconnected = false; resume(); };
  const offline = () => {
    disconnected = true;
    reset();
    setReading({ state: 'unavailable', network, reason: 'Reconnect to check the chain.' });
  };
  const offNetworkChange = onNetworkChange(switchNetwork);
  const events = [
    [window, 'online', online], [window, 'offline', offline],
    [window, 'pageshow', resume], [window, 'pagehide', reset],
    [window, 'focus', resume], [document, 'visibilitychange', resume],
  ];
  for (const [target, name, fn] of events) target.addEventListener(name, fn);
  const timer = setInterval(load, refreshMs);
  load();
  return () => {
    seq += 1;
    active?.abort();
    clearInterval(timer);
    clearTimeout(expiry);
    offNetworkChange();
    for (const [target, name, fn] of events) target.removeEventListener(name, fn);
  };
}

export default function useNowDaa(enabled = true, expectedNetwork = null, refreshMs = NOW_DAA_REFRESH_MS) {
  const net = normalizeNetworkId(expectedNetwork);
  const [reading, setReading] = useState(NOW_DAA_PENDING);
  useEffect(() => {
    if (enabled) return watchCurrentDaa(setReading, net, refreshMs);
  }, [enabled, net, refreshMs]);
  if (!enabled || (net && net !== reading.network && reading.state === 'live')) return NOW_DAA_PENDING;
  return reading;
}
