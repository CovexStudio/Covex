// Fully ready means Covex can write every covenant Kaspa accepts and build a
// website on that covenant and its logic. Created events are not part of this.
// The nine parts are the authoring lane, the script lane, a P2SH address,
// the refusal to fund a state template as that address, Claim, Design the page,
// several locks on one page, the Studio layout, and copy off this device.
export const BUILDER_READY_TOTAL = 9;

export function builderReadinessPercent(done, total = BUILDER_READY_TOTAL) {
  if (!Number.isInteger(done) || !Number.isInteger(total) || total !== BUILDER_READY_TOTAL || done < 0 || done > total) {
    throw new Error('Builder readiness counts the nine parts.');
  }
  return Math.floor((done * 100) / total);
}

// The fraction below is the retired measurement. It is not the definition of ready.
export function communityReadinessPercent(points, total = 90) {
  if (!Number.isInteger(points) || !Number.isInteger(total) || total <= 0 || points < 0 || points > total) {
    throw new Error('Readiness points must be a whole number inside the total.');
  }
  return Math.floor((points * 100) / total);
}

export function communityReadinessLead(points, total = 90) {
  const percent = communityReadinessPercent(points, total);
  return `Community readiness is ${percent} percent, ${points} of ${total}.`;
}
