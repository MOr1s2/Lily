import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readWardrobe } from '../shared/wardrobe.mjs';
import { readLocalState, writeLocalState } from './local-state.mjs';

const width = 312;
const height = 944;
const colorPattern = /^#[0-9a-f]{6}$/i;
const empty = { hair: null, outfit: null };
const builtInOutfits = [
  { top: { kind: 'jacket' }, bottom: { kind: 'wide_leg_pants' }, shoes: { kind: 'sneakers' } },
  { top: { kind: 'shirt' }, bottom: { kind: 'pleated_skirt' }, shoes: { kind: 'loafers' } },
  { top: { kind: 'dress' }, bottom: { kind: 'a_line_skirt' }, shoes: { kind: 'boots' } },
].map(outfit => readWardrobe(outfit));
const presetNames = [
  'qipao', 'secretary', 'bunny', 'strapless', 'black-lace', 'ivory-drape',
  'aquamarine-live', 'night-patrol', 'winged-melody', 'golden-encore',
  'frost-veil', 'sun-banner', 'iris-satin', 'velvet-after-dark',
  'ribbon-show', 'coral-boxing', 'flower-run', 'sea-salt-sailor',
  'berry-lolita', 'neon-runner', 'willow-haori', 'starlit-cape',
];
const outfitKey = outfit => typeof outfit === 'string' ? outfit : JSON.stringify(outfit);
const drawnOutfit = wardrobe => wardrobe && Object.values(wardrobe).some(Boolean) ? wardrobe : null;
const baseImage = outfit => typeof outfit === 'string' ? outfit : outfit?.base;
function layeredOutfit(base, wardrobe) {
  const layers = drawnOutfit(wardrobe);
  return base && layers ? { base, wardrobe: layers } : base || layers;
}
const sameAppearance = (a, b) => a.hair === b.hair && outfitKey(a.outfit) === outfitKey(b.outfit);

export class AppearanceError extends Error {}

export class Appearance {
  #nativeImage;
  #file;
  #base;
  #hairMask;
  #presetImages = new Map();
  #current = empty;
  #previous = null;
  #preview = null;
  #savedOutfits = [];
  #png = null;
  #queue = Promise.resolve();

  constructor(nativeImage, file) {
    this.#nativeImage = nativeImage;
    this.#file = file;
  }

  get png() { return this.#png; }
  get previewId() { return this.#preview?.id ?? null; }
  get #displayed() { return this.#preview?.appearance ?? this.#current; }
  get wardrobe() {
    const { outfit } = this.#displayed;
    return outfit?.wardrobe ?? (typeof outfit === 'object' ? outfit : null);
  }
  get baseOutfit() {
    const base = baseImage(this.#displayed.outfit);
    if (!base) return null;
    return this.#presetImages.has(base) ? base.slice('preset:'.length) : 'custom';
  }

  async load(assets) {
    const files = ['moon.png', 'hair-mask.png', ...presetNames.map(name => join('outfits', `${name}.png`))];
    const [base, hairMask, ...presets] = await Promise.all(files.map(name => readFile(join(assets, name))));
    this.#base = this.#readImage(base, width, height);
    this.#hairMask = this.#readImage(hairMask, width, height);
    this.#presetImages = new Map(presetNames.map((name, index) => [`preset:${name}`, this.#readImage(presets[index], width, height)]));
    const saved = await readLocalState(this.#file);
    if (saved) {
      const current = this.#readSnapshot(saved.current);
      const previous = saved.previous ? this.#readSnapshot(saved.previous) : null;
      this.#png = this.#render(current)?.toPNG() ?? null;
      this.#current = current;
      this.#previous = previous;
      for (const value of Array.isArray(saved.savedOutfits) ? saved.savedOutfits : []) {
        try {
          const outfit = this.#readOutfit(value);
          if (outfit) this.#savedOutfits.push(outfit);
        } catch (error) {
          if (!(error instanceof AppearanceError)) throw error;
        }
      }
    }
  }

  #readImage(bytes, expectedWidth, expectedHeight) {
    const image = this.#nativeImage.createFromBuffer(bytes);
    const size = image.getSize();
    if (size.width !== expectedWidth || size.height !== expectedHeight) throw new AppearanceError('形象素材尺寸不匹配。');
    return image;
  }

  #readSnapshot(saved) {
    const hair = typeof saved?.hair === 'string' && colorPattern.test(saved.hair) ? saved.hair : null;
    return { hair, outfit: this.#readOutfit(saved?.outfit) };
  }

  #readOutfit(value) {
    if (this.#presetImages.has(value)) return value;
    if (typeof value === 'string' && value.length && value.length <= 2_000_000) {
      this.#readImage(Buffer.from(value, 'base64'), width, height);
      return value;
    }
    if (typeof value?.base === 'string') {
      const base = this.#readOutfit(value.base);
      const wardrobe = readWardrobe(value.wardrobe);
      if (!base || !wardrobe) throw new AppearanceError('保存的穿搭图层无法读取。');
      return layeredOutfit(base, wardrobe);
    }
    return drawnOutfit(readWardrobe(value));
  }

  #render(snapshot) {
    const raster = baseImage(snapshot.outfit);
    if (!snapshot.hair && !raster) return null;
    const base = raster ? this.#presetImages.get(raster) ?? this.#readImage(Buffer.from(raster, 'base64'), width, height) : this.#base;
    if (!snapshot.hair) return base;
    const pixels = Buffer.from(base.toBitmap());
    const mask = this.#hairMask.toBitmap();
    const colors = [5, 3, 1].map(start => parseInt(snapshot.hair.slice(start, start + 2), 16));
    for (let i = 0; i < pixels.length; i += 4) {
      const weight = mask[i + 3] / 255;
      const alpha = pixels[i + 3] / 255;
      if (!weight || !alpha) continue;
      const light = (pixels[i + 2] * .2126 + pixels[i + 1] * .7152 + pixels[i] * .0722) / alpha;
      const shade = Math.min(2, light / 112);
      for (let channel = 0; channel < colors.length; channel++) {
        const tint = Math.min(255, colors[channel] * shade + Math.max(0, light - 168) * .28);
        pixels[i + channel] = Math.round(pixels[i + channel] * (1 - weight) + tint * alpha * weight);
      }
    }
    return this.#nativeImage.createFromBitmap(pixels, { width, height, scaleFactor: 1 });
  }

  #enqueue(change) {
    const commit = this.#queue.then(change);
    this.#queue = commit.catch(() => {});
    return commit;
  }

  #edited(base, { hair, wardrobe }) {
    return {
      hair: hair ?? base.hair,
      outfit: wardrobe ? layeredOutfit(baseImage(base.outfit), wardrobe) : base.outfit,
    };
  }

  #showPreview(preview) {
    this.#png = this.#render(preview?.appearance ?? this.#current)?.toPNG() ?? null;
    this.#preview = preview;
  }

  async #commit(current, { preview = null, savedOutfits = this.#savedOutfits, signal } = {}) {
    const previous = this.#current;
    const png = this.#render(preview?.appearance ?? current)?.toPNG() ?? null;
    await writeLocalState(this.#file, { current, previous, savedOutfits }, signal);
    this.#current = current;
    this.#previous = previous;
    this.#savedOutfits = savedOutfits;
    this.#preview = preview;
    this.#png = png;
  }

  tryOn(id, change, signal) {
    return this.#enqueue(() => {
      signal?.throwIfAborted();
      const appearance = this.#edited(this.#displayed, change);
      if (!appearance.outfit || outfitKey(appearance.outfit) === outfitKey(this.#displayed.outfit)) return false;
      this.#showPreview({ id, appearance });
      return true;
    });
  }

  resolvePreview(id, keep) {
    return this.#enqueue(async () => {
      if (!this.#preview || this.#preview.id !== id) return false;
      if (keep) {
        const current = this.#preview.appearance;
        const key = outfitKey(current.outfit);
        const savedOutfits = this.#savedOutfits.some(outfit => outfitKey(outfit) === key)
          ? this.#savedOutfits : [...this.#savedOutfits, current.outfit];
        await this.#commit(current, { savedOutfits });
      } else this.#showPreview(null);
      return true;
    });
  }

  randomOutfit() {
    return this.#enqueue(async () => {
      const available = [null, ...builtInOutfits, ...this.#presetImages.keys(), ...this.#savedOutfits];
      const options = new Map(available.map(outfit => [outfitKey(outfit), outfit]));
      options.delete(outfitKey(this.#displayed.outfit));
      const outfits = [...options.values()];
      const outfit = outfits[Math.floor(Math.random() * outfits.length)];
      const next = { ...this.#current, outfit };
      if (sameAppearance(next, this.#current)) this.#showPreview(null);
      else await this.#commit(next);
    });
  }

  apply({ kind, hair }, signal) {
    return this.#enqueue(async () => {
      signal?.throwIfAborted();
      if (kind === 'undo' && this.#preview) {
        this.#showPreview(null);
        return true;
      }
      const next = kind === 'reset' ? empty : kind === 'undo' ? this.#previous
        : this.#edited(this.#current, { hair });
      if (!next) return false;
      const preview = this.#preview && kind === 'edit'
        ? { id: this.#preview.id, appearance: this.#edited(this.#displayed, { hair }) } : null;
      if (sameAppearance(next, this.#current)) {
        if (!this.#preview || sameAppearance(preview?.appearance ?? next, this.#displayed)) return false;
        this.#showPreview(preview);
      } else await this.#commit(next, { preview, signal });
      return true;
    });
  }
}
