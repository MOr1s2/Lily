import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readWardrobe } from '../shared/wardrobe.mjs';
import { readLocalState, writeLocalState } from './local-state.mjs';

const width = 312;
const height = 944;
export const outfitSize = Object.freeze({ width: 1024, height: 1536 });
const { width: editWidth, height: editHeight } = outfitSize;
const portraitWidth = Math.round(width * editHeight / height);
const portraitX = (editWidth - portraitWidth) / 2;
const colorPattern = /^#[0-9a-f]{6}$/i;
const empty = { hair: null, outfit: null };
const builtInOutfits = [
  { top: { kind: 'jacket' }, bottom: { kind: 'wide_leg_pants' }, shoes: { kind: 'sneakers' } },
  { top: { kind: 'shirt' }, bottom: { kind: 'pleated_skirt' }, shoes: { kind: 'loafers' } },
  { top: { kind: 'dress' }, bottom: { kind: 'a_line_skirt' }, shoes: { kind: 'boots' } },
].map(outfit => readWardrobe(outfit));
const presetNames = ['qipao', 'secretary', 'bunny', 'strapless', 'black-lace', 'ivory-drape'];
const outfitKey = outfit => typeof outfit === 'string' ? outfit : JSON.stringify(outfit);
const drawnOutfit = wardrobe => wardrobe && Object.values(wardrobe).some(Boolean) ? wardrobe : null;
const sameAppearance = (a, b) => a.hair === b.hair && outfitKey(a.outfit) === outfitKey(b.outfit);

export class AppearanceError extends Error {}

function closeColor(pixels, offset, color, tolerance) {
  return color.every((value, channel) => Math.abs(pixels[offset + channel] - value) <= tolerance);
}

function restoreTransparency(pixels, original, backdrop) {
  const corners = [0, (width - 1) * 4, (height - 1) * width * 4, pixels.length - 4];
  if (corners.every(offset => pixels[offset + 3] <= 8)) return;

  const background = [...pixels.subarray(0, 3)];
  if (!corners.every(offset => closeColor(pixels, offset, backdrop, 70) && closeColor(pixels, offset, background, 32))) {
    // Without a reliable background color, reuse the original silhouette.
    for (let i = 0; i < pixels.length; i += 4) {
      const alpha = original[i + 3] / 255;
      for (let channel = 0; channel < 4; channel++) pixels[i + channel] = Math.round(pixels[i + channel] * alpha);
    }
    return;
  }

  // Remove the flat background connected to the border and preserve garment colors enclosed by it.
  const queue = new Int32Array(width * height);
  let tail = 0;
  function clear(index) {
    const offset = index * 4;
    if (pixels[offset + 3] === 0 || !closeColor(pixels, offset, background, 48)) return;
    pixels.fill(0, offset, offset + 4);
    queue[tail++] = index;
  }
  for (let x = 0; x < width; x++) {
    clear(x);
    clear((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    clear(y * width);
    clear((y + 1) * width - 1);
  }
  for (let head = 0; head < tail; head++) {
    const index = queue[head];
    const x = index % width;
    if (x > 0) clear(index - 1);
    if (x < width - 1) clear(index + 1);
    if (index >= width) clear(index - width);
    if (index < queue.length - width) clear(index + width);
  }
}

export class Appearance {
  #nativeImage;
  #file;
  #base;
  #hairMask;
  #outfitMask;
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
    return typeof outfit === 'object' ? outfit : null;
  }

  async load(assets) {
    const files = ['moon.png', 'hair-mask.png', 'outfit-mask.png', ...presetNames.map(name => join('outfits', `${name}.png`))];
    const [base, hairMask, outfitMask, ...presets] = await Promise.all(files.map(name => readFile(join(assets, name))));
    this.#base = this.#readImage(base, width, height);
    this.#hairMask = this.#readImage(hairMask, width, height);
    this.#outfitMask = this.#readImage(outfitMask, width, height);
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
    return drawnOutfit(readWardrobe(value));
  }

  #bitmap(image, dimensions) {
    const bytes = dimensions ? image.resize(dimensions).toBitmap() : image.toBitmap();
    return Buffer.from(bytes);
  }

  #image(bitmap, dimensions = { width, height }) {
    return this.#nativeImage.createFromBitmap(bitmap, { ...dimensions, scaleFactor: 1 });
  }

  #render(snapshot) {
    const raster = typeof snapshot.outfit === 'string' && snapshot.outfit;
    if (!snapshot.hair && !raster) return null;
    const base = raster ? this.#presetImages.get(raster) ?? this.#readImage(Buffer.from(raster, 'base64'), width, height) : this.#base;
    if (!snapshot.hair) return base;
    const pixels = this.#bitmap(base);
    const mask = this.#bitmap(this.#hairMask);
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
    return this.#image(pixels);
  }

  editInput(backdrop) {
    const current = this.#render(this.#displayed) ?? this.#base;
    const scaled = { width: portraitWidth, height: editHeight };
    const source = this.#bitmap(current, scaled);
    const image = Buffer.alloc(editWidth * editHeight * 4, backdrop ? Buffer.from([...backdrop, 255]) : 0);
    const mask = backdrop ? null : Buffer.alloc(image.length, Buffer.from([0, 0, 0, 255]));
    const areas = mask && this.#bitmap(this.#outfitMask, scaled);
    for (let y = 0; y < editHeight; y++) {
      const start = y * portraitWidth * 4;
      const next = (y * editWidth + portraitX) * 4;
      if (mask) {
        source.copy(image, next, start, start + portraitWidth * 4);
        for (let x = 0; x < portraitWidth * 4; x += 4) mask[next + x + 3] = 255 - areas[start + x + 3];
      } else {
        for (let x = 0; x < portraitWidth * 4; x += 4) {
          const uncovered = 1 - source[start + x + 3] / 255;
          for (let channel = 0; channel < 3; channel++) {
            image[next + x + channel] = Math.round(source[start + x + channel] + backdrop[channel] * uncovered);
          }
        }
      }
    }
    return {
      image: this.#image(image, outfitSize).toPNG(),
      mask: mask && this.#image(mask, outfitSize).toPNG(),
    };
  }

  #merge(result, backdrop) {
    const edited = this.#readImage(result, editWidth, editHeight);
    const crop = edited.crop({ x: portraitX, y: 0, width: portraitWidth, height: editHeight });
    const change = this.#bitmap(crop, { width, height });
    const image = this.#bitmap(this.#base);
    if (backdrop) restoreTransparency(change, image, backdrop);
    const mask = this.#bitmap(this.#outfitMask);
    let area = 0;
    let visible = 0;
    for (let i = 0; i < image.length; i += 4) {
      const weight = mask[i + 3] / 255;
      if (weight === 0) continue;
      area += weight;
      visible += weight * (change[i + 3] / 255);
      for (let channel = 0; channel < 4; channel++) {
        image[i + channel] = Math.round(image[i + channel] * (1 - weight) + change[i + channel] * weight);
      }
    }
    if (visible < area * .15) throw new AppearanceError('生成结果不完整，请再试一次。');
    return this.#image(image).toPNG().toString('base64');
  }

  #enqueue(change) {
    const commit = this.#queue.then(change);
    this.#queue = commit.catch(() => {});
    return commit;
  }

  #edited(base, { hair, result, backdrop, wardrobe }) {
    return {
      hair: hair ?? base.hair,
      outfit: result ? this.#merge(result, backdrop) : wardrobe ? drawnOutfit(wardrobe) : base.outfit,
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

  apply({ kind, hair, result, backdrop, wardrobe }, signal) {
    return this.#enqueue(async () => {
      signal?.throwIfAborted();
      if (kind === 'undo' && this.#preview) {
        this.#showPreview(null);
        return true;
      }
      const next = kind === 'reset' ? empty : kind === 'undo' ? this.#previous
        : this.#edited(this.#current, { hair, result, backdrop, wardrobe });
      if (!next) return false;
      const preview = this.#preview && kind === 'edit' && !result && !wardrobe
        ? { id: this.#preview.id, appearance: this.#edited(this.#displayed, { hair }) } : null;
      if (sameAppearance(next, this.#current)) {
        if (!this.#preview || sameAppearance(preview?.appearance ?? next, this.#displayed)) return false;
        this.#showPreview(preview);
      } else await this.#commit(next, { preview, signal });
      return true;
    });
  }
}

export function outfitPrompt(request, backgroundRules) {
  const clothing = request === '不穿衣服' ? '允许按用户的明确要求不穿衣服。' : '';
  return `编辑参考图中同一位成年动漫角色的穿搭，任何明确要求的服装风格均可。${clothing}用户只说「换装」或「换一套」时，直接生成与参考图不同的完整穿搭。保持原画构图、光线画风、脸部、发型、手部、姿势、比例及角色位置。${backgroundRules}不要加入额外文字或其他人物。\n本次用户指令：${request}`;
}

export async function editOutfit(key, input, request, fetcher, signal) {
  const body = new FormData();
  body.set('model', 'gpt-image-1');
  body.set('image', new Blob([input.image], { type: 'image/png' }), 'Lily.png');
  body.set('mask', new Blob([input.mask], { type: 'image/png' }), 'outfit.png');
  body.set('prompt', outfitPrompt(request, '只编辑遮罩指定区域，透明背景和留白位置保持一致。'));
  body.set('size', `${editWidth}x${editHeight}`);
  body.set('background', 'transparent');
  body.set('output_format', 'png');
  body.set('input_fidelity', 'high');
  body.set('quality', 'medium');
  const timeout = AbortSignal.timeout(180_000);
  const response = await fetcher('https://api.openai.com/v1/images/edits', {
    method: 'POST', body, headers: { Authorization: `Bearer ${key}` }, redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if ([401, 403].includes(response.status)) throw new AppearanceError('请检查设置中的 OpenAI 图像编辑 API Key。');
  if (response.status === 429) throw new AppearanceError('图像服务当前无法处理请求，请稍后再试。');
  if (!response.ok) throw new AppearanceError('图像服务未能完成这次换装。');
  const { data } = await response.json();
  const value = data?.[0]?.b64_json;
  if (typeof value !== 'string' || !value.length || value.length > 24_000_000) throw new AppearanceError('图像服务未返回可用的形象。');
  return Buffer.from(value, 'base64');
}
