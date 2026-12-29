// Append releases only. Each archive name is bound to an immutable manifest
// under tools/checksums and in the matching covex-recovery release folder.
export const recoveryReleases = Object.freeze(['20261219', '20261219-r2', '20261220', '20261221', '20261226', '20261227', '20261227-r2']);
export const currentKit = recoveryReleases.at(-1);
export const recoveryArchive = 'covex-recovery-' + currentKit + '.zip';

// Pin the matching archive, verification instructions and reference checksums
// together. A cached application can outlive a change to the default branch.
const recoverySource = 'https://github.com/CovexStudio/covex-recovery/blob/c07c8905e038e575dabe00680ca666242cb6e269/';
export const recoveryGuide = recoverySource + 'docs/offline-kit.md';
export const recoveryManifest = recoverySource + 'releases/' + currentKit + '/SHA256SUMS';
