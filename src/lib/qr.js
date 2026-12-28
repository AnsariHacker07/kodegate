/**
 * Renders a QR code as an inline SVG string.
 * Uses the optional `qrcode-generator` package (loaded lazily) so the core stays dependency-free.
 */
export async function qrSvg(text, { scale = 6, margin = 2, dark = '#0b0f14', light = '#ffffff' } = {}) {
  const module = await import('qrcode-generator');
  const qrcode = module.default || module;
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  const count = qr.getModuleCount();
  const size = (count + margin * 2) * scale;
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (!qr.isDark(row, col)) continue;
      const x = (col + margin) * scale;
      const y = (row + margin) * scale;
      path += `M${x} ${y}h${scale}v${scale}h-${scale}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="WhatsApp pairing QR code"><rect width="${size}" height="${size}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}
