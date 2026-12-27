import { currentKit, recoveryArchive, recoveryGuide, recoveryManifest } from '../lib/recoveryReleases.js';

// The link is fixed by the release. Never put a project, coin or participant
// into the download URL or the third-party documentation link.
export default function RecoveryDownload({ partial = false }) {
  return <div className="mt-3 text-sm leading-relaxed">
    <a className="inline-flex min-h-11 items-center text-kaspa-green light:text-teal-700 underline underline-offset-4"
      href={'/tools/'+recoveryArchive} download>Save offline recovery tools (ZIP)</a>
    <p className="text-sm text-[#b8c5cc] light:text-slate-700">
      <a className="underline underline-offset-4" href={recoveryGuide}
        target="_blank" rel="noopener noreferrer">Verify the download</a> against a copy of the{' '}
      <a className="underline underline-offset-4" href={recoveryManifest}
        target="_blank" rel="noopener noreferrer">{currentKit} checksums</a> you trust independently.
      If the checksums match, open{' '}
      <code className="inline-block max-w-full [overflow-wrap:anywhere]">{partial ? 'partial-recovery.html' : 'project-recovery.html'}</code> offline.
      Keep your {partial ? 'Co-sign file' : 'project'} and coin records separately.
    </p>
  </div>;
}
