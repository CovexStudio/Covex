// Append releases only. Each archive name is bound to an immutable manifest
// under tools/checksums and in the matching covex-recovery release folder.
export const recoveryReleases = Object.freeze(['20261219', '20261219-r2', '20261220', '20261221', '20261226']);
export const currentKit = recoveryReleases.at(-1);
export const recoveryArchive = 'covex-recovery-' + currentKit + '.zip';

// Pin the matching archive, verification instructions and reference checksums
// together. A cached application can outlive a change to the default branch.
const recoverySource = 'https://github.com/CovexStudio/covex-recovery/blob/87a30df9a3fa4f94fc79910e40655104879ad42e/';
export const recoveryGuide = recoverySource + 'docs/offline-kit.md';
export const recoveryManifest = recoverySource + 'releases/' + currentKit + '/SHA256SUMS';
