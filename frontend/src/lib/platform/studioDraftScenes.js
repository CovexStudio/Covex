// Fixed state IDs mirror the Studio lifecycle labels. Values are presentation
// fixtures. There is deliberately no field for a transaction or wallet call.
export const sceneNames = ['draft','pending','upcoming','waiting','active','signature','oracle','settling','completed','claimable','claimed','expired','refund','refunded','cancelled','error'];
export function checkedFlow(value) {
  if (!Array.isArray(value) || value.length>sceneNames.length) throw Error('Use up to one rehearsal action per screen.');
  const used=new Set();
  return value.map(row=>{
    if (!row || Object.keys(row).length!==4 || !sceneNames.includes(row.from) ||
        !sceneNames.includes(row.to) || !sceneNames.includes(row.fallback) || used.has(row.from) ||
        typeof row.label!=='string' || row.label.length>48 ||
        /[\p{Cc}\p{Cf}<>]|-----BEGIN |(?:private.key|mnemonic|seed.phrase|secret|access.token)\s*[:=]/iu.test(row.label)) {
      throw Error('Check the rehearsal action names and screens.');
    }
    used.add(row.from);
    return {from:row.from,label:row.label,to:row.to,fallback:row.fallback};
  });
}
