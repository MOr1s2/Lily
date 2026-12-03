import { renderWardrobe } from './wardrobe.mjs';

// Based on the approved Moon artwork and face animation in the design draft.
// Playback supplies a live open, round and spread pose rather than mock audio.
export function startAvatar(canvas, speechPose) {
  const sprite = new Image();
  const hairMask = new Image();
  const wardrobeArt = new Image();
  let source = sprite;
  let portrait = sprite;
  let wardrobe = null;
  let baseOutfit = null;
  let revision = null;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const ctx = canvas.getContext('2d');
  const eyePositions = [
    { x: 133.7, y: 104.9, angle: -.25, left: -16.2, right: 15.0, upper: 8.5, lower: 6.6, delay: 10 },
    { x: 178.5, y: 92.5, angle: -.24, left: -14.9, right: 15.8, upper: 9.0, lower: 6.3, delay: 0 },
  ];
  const mouthPosition = { x: 162.5, y: 127.2, angle: -.255 };
  const scale = 3;
  let eyes;
  let lipSkin;
  let autoBlink = performance.now() + 1500;
  let previousFrame = '';
  const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
  const mix = (from, to, amount) => from + (to - from) * amount;
  function smooth(value) {
    const x = clamp(value);
    return x * x * (3 - 2 * x);
  }

  function readPatch(position, width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
    ctx.rotate(-position.angle);
    ctx.drawImage(sprite, -position.x, -position.y);
    ctx.resetTransform();
    return { canvas, ctx, width, height, samples: ctx.getImageData(0, 0, canvas.width, canvas.height) };
  }

  function paintSkinSamples(patch, x, y) {
    const column = Math.round((x + patch.width / 2) * scale);
    const row = Math.round((y + patch.height / 2) * scale);
    const colors = [0, 0, 0];
    let total = 0;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -7; dx <= 7; dx++) {
        const i = (clamp(column + dx, 0, patch.canvas.width - 1) + clamp(row + dy, 0, patch.canvas.height - 1) * patch.canvas.width) * 4;
        const red = patch.samples.data[i];
        const blue = patch.samples.data[i + 2];
        if (red < 151 || red - blue < 22) continue;
        const weight = 1 / (1 + Math.abs(dx) + Math.abs(dy));
        for (let channel = 0; channel < 3; channel++) colors[channel] += patch.samples.data[i + channel] * weight;
        total += weight;
      }
    }
    return total > 0 ? colors.map(channel => channel / total) : null;
  }

  function eyeCurves(eye, x) {
    const across = clamp((x - eye.left) / (eye.right - eye.left));
    const arch = Math.sin(across * Math.PI) ** .71;
    const corner = mix(1.1, -1.2, across);
    return {
      upper: corner - eye.upper * arch,
      lower: corner + eye.lower * arch,
      closed: corner + 2.6 * arch,
    };
  }

  function prepareEye(eye) {
    const patch = readPatch(eye, 40, 32);
    const w = patch.canvas.width;
    const h = patch.canvas.height;
    const clean = patch.ctx.createImageData(w, h);
    const aperture = new Float32Array(w * h);
    const curves = [];
    const defaultSkin = paintSkinSamples(patch, 0, 12) ?? [231, 182, 164];
    for (let column = 0; column < w; column++) {
      const x = (column + .5) / scale - patch.width / 2;
      const curve = eyeCurves(eye, x);
      curves.push(curve);
      const lowerSkin = paintSkinSamples(patch, x * .76, curve.lower + 4.5) ?? defaultSkin;
      const upperSkin = paintSkinSamples(patch, x * .78, curve.upper - 3.4) ?? lowerSkin.map(channel => channel * .96);
      for (let row = 0; row < h; row++) {
        const y = (row + .5) / scale - patch.height / 2;
        const index = row * w + column;
        const tone = smooth((y - curve.upper + 1.4) / (curve.lower - curve.upper + 2.8));
        aperture[index] = smooth((Math.min(x - eye.left + .9, eye.right - x + .9, y - curve.upper + 1.7, curve.lower - y + 2.85)) / 1.5);
        for (let channel = 0; channel < 3; channel++) clean.data[index * 4 + channel] = mix(upperSkin[channel], lowerSkin[channel], tone);
      }
    }
    return { eye, patch, clean, aperture, curves };
  }

  function prepareLipSkin() {
    const patch = readPatch(mouthPosition, 36, 25);
    const w = patch.canvas.width;
    const clean = patch.ctx.createImageData(w, patch.canvas.height);
    const fallback = paintSkinSamples(patch, 0, 6.5) ?? [235, 181, 162];
    for (let column = 0; column < w; column++) {
      const x = (column + .5) / scale - patch.width / 2;
      const upper = paintSkinSamples(patch, x, -5.9) ?? fallback;
      const lower = paintSkinSamples(patch, x, 7.1) ?? upper;
      for (let row = 0; row < patch.canvas.height; row++) {
        const y = (row + .5) / scale - patch.height / 2;
        const index = (row * w + column) * 4;
        for (let channel = 0; channel < 3; channel++) clean.data[index + channel] = mix(upper[channel], lower[channel], smooth((y + 6.1) / 13.2));
        clean.data[index + 3] = 255 * smooth((1 - Math.hypot(x / 14.5, (y - .9) / 5.85)) * 3.8);
      }
    }
    patch.ctx.putImageData(clean, 0, 0);
    return patch;
  }

  function refreshPortrait() {
    if (!source.naturalWidth || (wardrobe && (!hairMask.naturalWidth || !wardrobeArt.naturalWidth))) return;
    portrait = wardrobe ? renderWardrobe(source, hairMask, wardrobeArt, wardrobe, baseOutfit) : source;
    previousFrame = '';
  }

  sprite.addEventListener('load', () => {
    eyes = eyePositions.map(prepareEye);
    lipSkin = prepareLipSkin();
    refreshPortrait();
  }, {once: true});
  hairMask.addEventListener('load', refreshPortrait, {once: true});
  wardrobeArt.addEventListener('load', refreshPortrait, {once: true});
  function drawBlink(ctx, lid, amount) {
    const {eye, patch, clean, aperture, curves} = lid;
    const w = patch.canvas.width;
    const h = patch.canvas.height;
    const strength = smooth(amount / .31);
    for (let col = 0; col < w; col++) {
      const curve = curves[col];
      const top = mix(curve.upper, curve.closed, amount);
      const bottom = mix(curve.lower, curve.closed, amount ** .8);
      for (let row = 0; row < h; row++) {
        const y = (row + .5) / scale - patch.height / 2;
        const index = row * w + col;
        const visibleIris = smooth((Math.min(y - top, bottom - y) + .20) / .91);
        clean.data[index * 4 + 3] = 255 * aperture[index] * (1 - visibleIris) * strength;
      }
    }
    patch.ctx.putImageData(clean, 0, 0);
    ctx.save();
    ctx.translate(eye.x, eye.y);
    ctx.rotate(eye.angle);
    ctx.drawImage(patch.canvas, -patch.width / 2, -patch.height / 2, patch.width, patch.height);
    const lashes = [];
    for (let segment = 0; segment <= 26; segment++) {
      const relative = segment / 26;
      const x = mix(eye.left + .2, eye.right + .3, relative);
      const curve = eyeCurves(eye, x);
      const y = mix(curve.upper, curve.closed, amount) - .7 * Math.max(0, (relative - .9) / .1);
      const width = Math.sin(relative * Math.PI) ** .55 * (.72 + .95 * relative);
      lashes.push({ x, y, width });
    }
    ctx.beginPath();
    ctx.moveTo(lashes[0].x, lashes[0].y);
    for (const point of lashes) ctx.lineTo(point.x, point.y - point.width * .75);
    for (let index = lashes.length - 1; index >= 0; index--) {
      const point = lashes[index];
      ctx.lineTo(point.x, point.y + point.width * .30);
    }
    ctx.closePath();
    ctx.fillStyle = '#553638';
    ctx.globalAlpha = strength * .95;
    ctx.fill();
    ctx.restore();
  }

  function drawMouth(ctx, [open, round, spread]) {
    const width = mix(10.2 + spread * 1.58, 6.05, round);
    const upper = open * (.9 + round * 3.8) + .36;
    const lower = open * (6.1 + round * 1.55 - spread * 1.5) + .17;
    const corner = mix(-1.02 - spread * .75, .30, round);
    const opacity = smooth((open - .060) / .24);
    ctx.save();
    ctx.translate(mouthPosition.x, mouthPosition.y);
    ctx.rotate(mouthPosition.angle);
    ctx.globalAlpha = opacity;
    ctx.drawImage(lipSkin.canvas, -lipSkin.width / 2, -lipSkin.height / 2, lipSkin.width, lipSkin.height);
    ctx.beginPath();
    ctx.moveTo(-width, corner + .12);
    ctx.bezierCurveTo(-width * mix(.55, .97, round), -upper * mix(.52, 1.12, round), width * mix(.13, .83, round), -upper * 1.14, width, corner - .31);
    ctx.bezierCurveTo(width * mix(.76, .99, round), lower * .60, width * .34, lower * 1.13, -.65 + round * .65, lower);
    ctx.bezierCurveTo(-width * .68, lower * mix(.75, 1, round), -width * .94, lower * .37, -width, corner + .12);
    const shadow = ctx.createLinearGradient(0, -upper, 0, lower);
    shadow.addColorStop(0, '#633a42');
    shadow.addColorStop(.57, '#865057');
    shadow.addColorStop(1, '#a7686c');
    ctx.fillStyle = shadow;
    ctx.fill();
    ctx.strokeStyle = '#8f5a56';
    ctx.lineWidth = .55;
    ctx.stroke();
    ctx.clip();
    ctx.fillStyle = '#c88280';
    ctx.beginPath();
    ctx.ellipse(width * .07, lower * .91, width * .49, lower * .37, .03, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha *= open * (.16 + spread * .63) * (1 - round * .74);
    ctx.fillStyle = '#f6ded3';
    ctx.beginPath();
    ctx.ellipse(.05, -upper * .87, width * .74, .67 + open * .71, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function blinkAmount(age) {
    if (age < 0 || age >= 273) return 0;
    if (age < 88) return smooth(age / 88);
    if (age < 132) return 1;
    return smooth(1 - (age - 132) / 141);
  }


  sprite.src = new URL('./assets/moon.png', import.meta.url).href;
  hairMask.src = new URL('./assets/hair-mask.png', import.meta.url).href;
  wardrobeArt.src = new URL('./assets/wardrobe.png', import.meta.url).href;

  function draw(now) {
    requestAnimationFrame(draw);
    if (!eyes) return;
    if (now - autoBlink > 310) autoBlink = now + 3000 + Math.random() * 2100;
    const start = reducedMotion.matches ? Infinity : autoBlink;
    const closures = eyes.map(({ eye }) => blinkAmount(now - start - eye.delay));
    const mouth = speechPose();
    const frame = [...closures, ...mouth].map(value => value.toFixed(2)).join('|');
    if (frame === previousFrame) return;
    previousFrame = frame;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(portrait, 0, 0);
    closures.forEach((amount, index) => {
      if (amount > .014) drawBlink(ctx, eyes[index], amount);
    });
    if (mouth[0] > .068) drawMouth(ctx, mouth);
    canvas.dataset.ready = 'true';
  }

  requestAnimationFrame(draw);
  return next => {
    const target = next?.revision ?? null;
    if (target === revision) return;
    revision = target;
    if (!next?.png) {
      source = sprite;
      wardrobe = next?.wardrobe ?? null;
      baseOutfit = null;
      refreshPortrait();
      return;
    }
    const image = new Image();
    image.onload = () => {
      if (revision !== target || image.naturalWidth !== canvas.width || image.naturalHeight !== canvas.height) return;
      source = image;
      wardrobe = next.wardrobe;
      baseOutfit = next.baseOutfit;
      refreshPortrait();
    };
    image.src = new URL(`/appearance.png?revision=${target}`, import.meta.url).href;
  };
}
