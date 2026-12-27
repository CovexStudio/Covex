// Append releases only. Each archive name is bound to an immutable manifest
// under tools/checksums and in the matching covex-recovery release folder.
export const recoveryReleases = Object.freeze(['20261219', '20261219-r2', '20261220', '20261221', '20261226']);
export const currentKit = recoveryReleases.at(-1);
export const recoveryArchive = 'covex-recovery-' + currentKit + '.zip';
