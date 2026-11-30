import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readLocalState, writeLocalState } from './local-state.mjs';

const width = 312;
const height = 944;
const editWidth = 1024;
const editHeight = 1536;
const portraitWidth = Math.round(width * editHeight / height);
const portraitX = (editWidth - portraitWidth) / 2;
const colorPattern = /^#[0-9a-f]{6}$/i;
const empty = { hair: null, outfit: null };

export class AppearanceError extends Error {}

export class Appearance {
  #nativeImage;
  #file;
  #base;
  #hairMask;
  #outfitMask;
  #current = empty;
  #previous = null;
  #png = null;
  #queue = Promise.resolve();

  constructor(nativeImage, file) {
    this.#nativeImage = nativeImage;
    this.#file = file;
  }

  get png() { return this.#png; }

  async load(assets) {
    const [base, hairMask, outfitMask] = await Promise.all(['moon.png', 'hair-mask.png', 'outfit-mask.png']
      .map(name => readFile(join(assets, name))));
    this.#base = this.#readImage(base, width, height);
    this.#hairMask = this.#readImage(hairMask, width, height);
    this.#outfitMask = this.#readImage(outfitMask, width, height);
    const saved = await readLocalState(this.#file);
    if (saved) {
      const current = this.#readSnapshot(saved.current);
      const previous = saved.previous ? this.#readSnapshot(saved.previous) : null;
      this.#png = this.#render(current)?.toPNG() ?? null;
      this.#current = current;
      this.#previous = previous;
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
    const outfit = typeof saved?.outfit === 'string' && saved.outfit.length <= 2_000_000 ? saved.outfit : null;
    if (outfit) this.#readImage(Buffer.from(outfit, 'base64'), width, height);
    return { hair, outfit };
  }

  #bitmap(image, dimensions) {
    const bytes = dimensions ? image.resize(dimensions).toBitmap() : image.toBitmap();
    return Buffer.from(bytes);
  }

  #image(bitmap, dimensions = { width, height }) {
    return this.#nativeImage.createFromBitmap(bitmap, { ...dimensions, scaleFactor: 1 });
  }

  #render(snapshot) {
    if (!snapshot.hair && !snapshot.outfit) return null;
    const base = snapshot.outfit ? this.#readImage(Buffer.from(snapshot.outfit, 'base64'), width, height) : this.#base;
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

  editInput() {
    const current = this.#render(this.#current) ?? this.#base;
    const dimensions = { width: editWidth, height: editHeight };
    const scaled = { width: portraitWidth, height: editHeight };
    const source = this.#bitmap(current, scaled);
    const areas = this.#bitmap(this.#outfitMask, scaled);
    const image = Buffer.alloc(editWidth * editHeight * 4);
    const mask = Buffer.alloc(image.length);
    for (let i = 3; i < mask.length; i += 4) mask[i] = 255;
    for (let y = 0; y < editHeight; y++) {
      const start = y * portraitWidth * 4;
      const next = (y * editWidth + portraitX) * 4;
      source.copy(image, next, start, start + portraitWidth * 4);
      for (let x = 0; x < portraitWidth; x++) mask[next + x * 4 + 3] = 255 - areas[start + x * 4 + 3];
    }
    return { image: this.#image(image, dimensions).toPNG(), mask: this.#image(mask, dimensions).toPNG() };
  }

  #merge(result) {
    const edited = this.#readImage(result, editWidth, editHeight);
    const crop = edited.crop({ x: portraitX, y: 0, width: portraitWidth, height: editHeight });
    const change = this.#bitmap(crop, { width, height });
    const image = this.#bitmap(this.#base);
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

  apply({ kind, hair, result }, signal) {
    const commit = this.#queue.then(async () => {
      signal?.throwIfAborted();
      const next = kind === 'reset' ? empty : kind === 'undo' ? this.#previous : {
        hair: hair ?? this.#current.hair,
        outfit: result ? this.#merge(result) : this.#current.outfit,
      };
      if (!next || (next.hair === this.#current.hair && next.outfit === this.#current.outfit)) return false;
      const png = this.#render(next)?.toPNG() ?? null;
      await writeLocalState(this.#file, { current: next, previous: this.#current }, signal);
      this.#previous = this.#current;
      this.#current = next;
      this.#png = png;
      return true;
    });
    this.#queue = commit.catch(() => {});
    return commit;
  }
}

const outfitRules = `编辑参考图中同一位成年动漫角色的穿搭，任何明确要求的服装风格均可，包括用户明确要求不穿衣服。用户只说换一套时，选择一套与当前衣服不一样的搭配。保持原画构图、光线画风、脸部、发型、手部、姿势、比例及角色位置。只编辑遮罩指定区域，透明背景和留白位置保持一致。避免文字、水印或其他人物。`;

export async function editOutfit(key, input, request, fetcher, signal) {
  const body = new FormData();
  body.set('model', 'gpt-image-1');
  body.set('image', new Blob([input.image], { type: 'image/png' }), 'Lily.png');
  body.set('mask', new Blob([input.mask], { type: 'image/png' }), 'outfit.png');
  body.set('prompt', `${outfitRules}\n本次用户指令：${request}`);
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
