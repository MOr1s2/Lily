import { drawPaintedBottom, drawPaintedHands, drawPaintedShoes, drawPaintedTights, drawPaintedTop } from './wardrobe-art.mjs';

const originalTop = 'M0 0H312V300H256 Q255 346 271 386 Q282 399 275 412 L279 452 L252 460 Q246 430 236 406 Q218 384 210 322 H0Z';
const originalSkirt = 'M100 321H208 Q225 368 238 411 Q248 452 254 520 L312 696V731H0V690 Q42 475 61 406 Q79 354 100 321Z';
const face = 'M101 83 Q126 44 163 46 Q189 37 211 63 L222 92 Q217 108 207 119 Q199 140 173 149 Q153 156 129 138 Q108 126 101 108Z';
const restingHand = 'M250 449 Q263 447 277 448 Q280 463 282 479 Q288 507 263 525 Q257 525 259 518 L253 519 Q249 517 254 511 Q248 514 249 508 L254 499 Q251 489 253 475Z';
// The raster outfits share the same pose. Include the lowered sleeve and hand
// in the upper body so changing a skirt keeps them in front of the new fabric.
const upperBody = 'M0 0H312V322H266 Q270 366 280 448 Q293 505 272 526 L246 528 Q245 499 250 480 L248 451 Q235 395 221 372 L209 322H0Z';
const footwearStart = {
  'aquamarine-live': 900, 'coral-boxing': 900, 'neon-runner': 894, 'night-patrol': 894,
  'berry-lolita': 875, 'golden-encore': 875, 'sea-salt-sailor': 875, 'willow-haori': 875,
  'black-lace': 887, bunny: 893, 'ivory-drape': 884, qipao: 845, secretary: 893, strapless: 893,
};

function copyPart(ctx, source, data) {
  ctx.save();
  ctx.clip(new Path2D(data));
  ctx.drawImage(source, 0, 0);
  ctx.restore();
}

function drawRasterLower(ctx, portrait, atlas, { top, bottom, shoes }, baseOutfit) {
  const { width, height } = ctx.canvas;
  const feetY = footwearStart[baseOutfit] ?? 816;
  const feet = new Path2D();
  feet.rect(0, feetY, width, height - feetY);
  if (bottom) {
    drawPaintedTights(ctx, atlas);
    if (!shoes) {
      ctx.clearRect(0, feetY, width, height - feetY);
      copyPart(ctx, portrait, feet);
    }
  } else {
    ctx.save();
    if (top) {
      const lower = new Path2D(upperBody);
      lower.rect(0, 0, width, height);
      ctx.clip(lower, 'evenodd');
    }
    if (shoes) {
      ctx.beginPath();
      ctx.rect(0, 0, width, feetY);
      ctx.clip();
    }
    ctx.drawImage(portrait, 0, 0);
    ctx.restore();
    if (shoes) {
      ctx.save();
      ctx.clip(feet);
      drawPaintedTights(ctx, atlas);
      ctx.restore();
    }
  }
  if (shoes) drawPaintedShoes(ctx, atlas, shoes);
}

export function renderWardrobe(portrait, hairMask, atlas, wardrobe, baseOutfit) {
  const canvas = document.createElement('canvas');
  canvas.width = portrait.naturalWidth;
  canvas.height = portrait.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const { top, bottom, shoes } = wardrobe;

  if (baseOutfit) drawRasterLower(ctx, portrait, atlas, wardrobe, baseOutfit);
  else {
    if (bottom) drawPaintedTights(ctx, atlas);
    else copyPart(ctx, portrait, 'M0 722H312V832H0Z');
    if (shoes) drawPaintedShoes(ctx, atlas, shoes);
    else copyPart(ctx, portrait, 'M100 814H216V944H100Z');
  }

  if (bottom) {
    const dress = top?.kind === 'dress';
    drawPaintedBottom(ctx, atlas, dress ? { ...bottom, color: top.color } : bottom, dress);
  } else if (!baseOutfit) copyPart(ctx, portrait, originalSkirt);

  if (top) {
    drawPaintedTop(ctx, atlas, top);
    if (baseOutfit) copyPart(ctx, portrait, 'M0 0H312V145H0Z');
    const hair = document.createElement('canvas');
    hair.width = canvas.width;
    hair.height = canvas.height;
    const layer = hair.getContext('2d');
    layer.drawImage(portrait, 0, 0);
    layer.globalCompositeOperation = 'destination-in';
    layer.drawImage(hairMask, 0, 0);
    ctx.drawImage(hair, 0, 0);
    copyPart(ctx, portrait, face);
    drawPaintedHands(ctx, atlas, top);
  } else if (baseOutfit) {
    if (bottom) copyPart(ctx, portrait, upperBody);
  } else {
    copyPart(ctx, portrait, originalTop);
    copyPart(ctx, portrait, restingHand);
  }
  return canvas;
}
