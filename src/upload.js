// Shrinks an image in the browser to a small JPEG before it is uploaded.
// With `ratio` (width / height) the picture is centre-cropped to that shape.
export async function toJpeg(file, { width, height, ratio }) {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (JPG or PNG).');
  if (file.size > 10 * 1024 * 1024) throw new Error('The image must be under 10 MB.');
  const img = await createImageBitmap(file).catch(() => { throw new Error('That image could not be read. Try a JPG or PNG.'); });
  let sx = 0, sy = 0, sw = img.width, sh = img.height;
  if (ratio) {
    if (sw / sh > ratio) { sw = sh * ratio; sx = (img.width - sw) / 2; } else { sh = sw / ratio; sy = (img.height - sh) / 2; }
  }
  const scale = Math.min(1, width / sw, height / sh);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent PNG signatures would otherwise turn black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.82);
}
