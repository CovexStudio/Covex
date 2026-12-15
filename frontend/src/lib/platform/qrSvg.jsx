// qrSvg.jsx (runtime stream, owner t308u): a QR code as SVG text for Covex.ui.qr and
// data-covex-qr. Drawn by the Covex page with the same QR library as the rest of Covex.
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';

export function qrSvg(text, size = 192) {
  const value = String(text ?? '');
  if (!value || value.length > 600) throw new Error('A QR code holds 1 to 600 characters.');
  const s = Math.max(64, Math.min(1024, Math.round(Number(size) || 192)));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<QRCodeSVG value={value} size={s} level="M" marginSize={2} bgColor="#ffffff" fgColor="#000000" title={value.slice(0, 80)} />));
    const svg = host.innerHTML;
    if (!/^<svg[\s>]/.test(svg)) throw new Error('The QR code could not be drawn.');
    return svg;
  } finally {
    root.unmount();
  }
}
