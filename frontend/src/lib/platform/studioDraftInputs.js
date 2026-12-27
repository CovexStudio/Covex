// Local Studio persists explicitly public scalar constructor fields. Witnesses,
// signatures, runtime values, replay results and authorizations never travel.
export function publicParameter({name,type}) {
  return typeof name==='string' && /^[a-zA-Z_]\w{0,79}$/.test(name) &&
    !/^(?:__proto__|prototype|constructor)$/i.test(name) &&
    !/secret|preimage|password|token|key|mnemonic|seed|signature|witness/i.test(name) &&
    (type==='int' || type==='bool');
}

export function checkedInputs(values) {
  if (!Array.isArray(values) || values.length>64) throw Error('Use up to 64 public constructor inputs.');
  const names=new Set();
  return values.map(row=>{
    if (!row || Object.keys(row).length!==3 || !publicParameter(row) ||
        names.has(row.name) || typeof row.value!=='string' ||
        !(row.type==='int'?/^-?\d{0,20}$/:/^(?:true|false)?$/).test(row.value)) {
      throw Error('Use only public whole numbers and booleans for Studio constructor fields.');
    }
    names.add(row.name);
    return {name:row.name, type:row.type, value:row.value};
  });
}
