import sharp from 'sharp';

/** A solid-colour test image. `alpha: true` gives a semi-transparent one. */
export async function makePng(
  w: number,
  h: number,
  o: { alpha?: boolean; format?: 'png' | 'jpeg' } = {},
): Promise<Buffer> {
  const img = sharp({
    create: {
      width: w,
      height: h,
      channels: o.alpha ? 4 : 3,
      background: o.alpha ? { r: 10, g: 120, b: 90, alpha: 0.5 } : { r: 10, g: 120, b: 90 },
    },
  });
  return (o.format === 'jpeg' ? img.jpeg() : img.png()).toBuffer();
}
