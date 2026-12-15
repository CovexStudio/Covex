// gb3final: where a short /c/ link goes. The search and the hash travel with it, so a link such
// as /c/raffle/<id>?tab=create#tickets lands on the same place under /studio/c/.
export function shortSiteTarget({ kind, covenantId, search = '', hash = '' } = {}) {
  const tail = `${search || ''}${hash || ''}`;
  if (!kind) return `/${tail}`;
  const id = covenantId ? `/${encodeURIComponent(covenantId)}` : '';
  return `/studio/c/${encodeURIComponent(kind)}${id}${tail}`;
}
