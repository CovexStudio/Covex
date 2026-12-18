import { useState } from 'react';

export function parseLayerColor(value) {
  const match = /^#?([a-f0-9]{3}|[a-f0-9]{6})$/i.exec(value.trim());
  if (!match) return '';
  const hex = match[1].toLowerCase();
  return '#' + (hex.length === 3 ? Array.from(hex, c => c + c).join('') : hex);
}

// Keep partial input local until Enter or blur so the preview always receives
// a valid CSS value. Escape restores the last accepted value.
export function useHexField(value, onChange) {
  const [hex, setHex] = useState(value || '');
  const [invalid, setInvalid] = useState(false);
  const [accepted, setAccepted] = useState(value);
  if (accepted !== value) {
    setAccepted(value);
    setHex(value || '');
    setInvalid(false);
  }
  const reset = () => { setHex(value || ''); setInvalid(false); };
  const submit = () => {
    const next = parseLayerColor(hex);
    if (!next) {
      if (!hex && !value) reset();
      else setInvalid(true);
      return;
    }
    setInvalid(false); setHex(next);
    if (next !== value) onChange(next);
  };
  return {
    reset, invalid,
    input: {
      spellCheck: false, value: hex, 'aria-invalid': invalid,
      onChange: (event) => { setHex(event.target.value); setInvalid(false); },
      onBlur: submit,
      onKeyDown: (event) => {
        if (event.key === 'Enter') { event.preventDefault(); submit(); }
        if (event.key === 'Escape') { event.stopPropagation(); reset(); }
      },
    },
  };
}

export async function copyDesignValue(text, notify, clipboard) {
  try {
    await (clipboard ?? navigator.clipboard).writeText(text);
  } catch {
    notify?.('Clipboard unavailable. Select and copy the value manually.');
    return false;
  }
  notify?.('Copied.');
  return true;
}
