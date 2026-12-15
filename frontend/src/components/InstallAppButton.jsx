import { useEffect, useState } from 'react';
import { X } from '../lib/icons.js';
import { Button } from './ui/Button';
import { CovexMark } from './CovexLogo';
import { useDialog } from '../lib/useDialog.js';
import {
  computerInstallPlace,
  detectRelatedApp,
  isIosDevice,
  isStandaloneDisplay,
  launchInstalledApp,
  promptInstall,
  readInstallState,
  subscribeInstallState,
} from '../lib/installApp.js';

function InstallSheet({ open, onClose, promptReady, onInstall }) {
  const dialogRef = useDialog({ open, onClose });
  if (!open) return null;
  const place = computerInstallPlace();
  const ios = isIosDevice();
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/55 p-4 sm:items-center">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="install-covex-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-3xl border border-white/10 bg-[#0c0e14] p-5 shadow-[0_28px_80px_rgba(0,0,0,0.55)] sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <CovexMark size={36} decorative />
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#86868b]">This computer</p>
              <h2 id="install-covex-title" className="text-[17px] font-semibold tracking-tight text-[#f7f8fa]">Install Covex</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#86868b] hover:bg-white/5 hover:text-[#f7f8fa]"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="mt-4 text-[14px] leading-relaxed text-[#c8c8cc]">
          Covex installs as an app on this computer. After that it opens in its own window from {place}.
        </p>
        <ol className="mt-4 space-y-3 text-[13px] leading-relaxed text-[#c8c8cc]">
          <li>
            <span className="font-semibold text-[#f7f8fa]">1. Install. </span>
            Chrome or Edge: click Install in the address bar, or use Install Covex below when this browser offers it.
          </li>
          <li>
            <span className="font-semibold text-[#f7f8fa]">2. Confirm. </span>
            Windows puts Covex in the Start menu. A Mac puts it in Applications and the Dock.
          </li>
          <li>
            <span className="font-semibold text-[#f7f8fa]">3. Open. </span>
            Launch Covex from there. Later, Open app on covex.studio jumps into that window.
          </li>
        </ol>
        {ios ? (
          <p className="mt-4 text-[13px] leading-relaxed text-[#86868b]">
            On iPhone, tap Share, then Add to Home Screen.
          </p>
        ) : (
          <p className="mt-4 text-[13px] leading-relaxed text-[#86868b]">
            Safari on a Mac: File, then Add to Dock. Firefox does not install this app. Chrome or Edge does.
          </p>
        )}
        <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
          {promptReady ? (
            <Button type="button" variant="kaspa" className="w-full sm:w-auto" onClick={onInstall}>
              Install Covex
            </Button>
          ) : null}
          <Button type="button" variant="glass" className="w-full sm:w-auto" onClick={onClose}>
            Stay in the browser
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function InstallAppButton({ variant = 'menu', onInstalled }) {
  const [, force] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => subscribeInstallState(() => force((n) => n + 1)), []);

  if (isStandaloneDisplay()) return null;

  const state = readInstallState();
  const label = 'Open app';

  const finishInstall = async () => {
    const { outcome } = await promptInstall();
    if (outcome === 'accepted') {
      setSheet(false);
      setTimeout(() => { launchInstalledApp(); }, 400);
      onInstalled?.();
    }
  };

  const onClick = async () => {
    setNote('');
    if (state.promptReady) {
      const { outcome } = await promptInstall();
      if (outcome === 'accepted') {
        setSheet(false);
        setTimeout(() => { launchInstalledApp(); }, 400);
        onInstalled?.();
        return;
      }
    }
    const related = state.installed || await detectRelatedApp();
    if (related) launchInstalledApp();
    setSheet(true);
  };

  const control = variant === 'menu' ? (
    <div className="mt-1">
      <Button type="button" onClick={onClick} className="w-full">
        <CovexMark size={16} decorative /> {label}
      </Button>
      {note ? <p className="mt-2 text-[13px] leading-relaxed text-[#c8c8cc]">{note}</p> : null}
    </div>
  ) : (
    <div className="relative">
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#49eacb]/40 bg-[#49eacb]/10 px-3 text-[13px] font-semibold text-[#f7f8fa] outline-none hover:border-[#49eacb] hover:bg-[#49eacb]/16 focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
      >
        <CovexMark size={16} decorative />
        <span>{label}</span>
      </button>
      {note ? (
        <p className="absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl border border-white/10 bg-[#0c0e14] p-3 text-[13px] leading-relaxed text-[#c8c8cc] shadow-xl">
          {note}
        </p>
      ) : null}
    </div>
  );

  return (
    <>
      {control}
      <InstallSheet
        open={sheet}
        onClose={() => setSheet(false)}
        promptReady={state.promptReady}
        onInstall={finishInstall}
      />
    </>
  );
}
