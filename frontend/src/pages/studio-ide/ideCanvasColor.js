import { useLayoutEffect, useMemo, useState } from 'react';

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

export async function copyDesignValue(text, notify, clipboard, { success, failure } = {}) {
  let copied = false;
  try {
    const target = clipboard === undefined ? globalThis.navigator?.clipboard : clipboard;
    if (typeof text === 'string' && typeof target?.writeText === 'function') {
      const request = target.writeText(text);
      if (typeof request?.then === 'function') copied = await request !== false;
    }
  } catch { /* Clipboard access can fail before or after the write begins. */ }
  notify?.(copied ? success ?? 'Copied.' : failure ?? 'Clipboard unavailable. Select and copy the value manually.');
  return copied;
}

// A browser may leave a permission request open as the user switches tools.
// Only the latest request for this panel can update its confirmation or fallback.
export function studioCopyController(report) {
  let version = 0;
  let timer;
  const reset = () => {
    version += 1;
    clearTimeout(timer);
  };
  const copy = async value => {
    reset();
    const current = version;
    report('pending', value);
    const ok = await copyDesignValue(value);
    if (current !== version) return false;
    report(ok ? 'copied' : 'blocked', value);
    if (ok) timer = setTimeout(() => report('idle', ''), 1500);
    return ok;
  };
  return { copy, reset };
}

export function useStudioCopy(text) {
  const [result, report] = useState(null);
  const source = useMemo(() => ({ text }), [text]);
  const action = useMemo(() => studioCopyController((phase, value) => {
    report({ source, phase, value });
  }), [source]);
  useLayoutEffect(() => action.reset, [action]);
  const current = result?.source === source ? result : null;
  return {
    copy: () => action.copy(text), copyValue: action.copy, value: current?.value,
    pending: current?.phase === 'pending', copied: current?.phase === 'copied',
    blocked: current?.phase === 'blocked',
  };
}
