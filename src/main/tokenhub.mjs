import { AppearanceError, outfitPrompt, outfitSize } from './appearance.mjs';

const endpoint = 'https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v35-generation';
const unavailable = '腾讯云混元未返回可用的形象。';
const rejected = '腾讯云图像服务未能通过这次换装的内容审核。';

export function outfitBackdrop(request) {
  return /绿|green|lime|teal/i.test(request) ? [255, 0, 255] : [0, 255, 0];
}

async function limitedBody(response, maximum, signal) {
  if (!response.body) throw new AppearanceError(unavailable);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    length += chunk.byteLength;
    if (length > maximum) throw new AppearanceError(unavailable);
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks, length);
}

function imageURL(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (url?.protocol !== 'https:' || url.username || url.password || url.port ||
    !/^[a-z0-9-]+\.cos(?:\.[a-z0-9-]+)?\.myqcloud\.com$/.test(url.hostname)) {
    throw new AppearanceError(unavailable);
  }
  return url.href;
}

export async function editHyOutfit(key, input, request, fetcher, signal) {
  const { width, height } = outfitSize;
  const limit = AbortSignal.timeout(180_000);
  const transport = {
    credentials: 'omit', redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
  };
  const prompt = outfitPrompt(request, '只修改角色的服装区域。背景保持参考图的原有纯色，留白、人物轮廓位置与画面尺寸一致。');
  const response = await fetcher(endpoint, {
    ...transport, method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'hy-image-v3.5-preview', size: `${width}x${height}`, resize_max_pixels: width * height,
      messages: [{ role: 'user', content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${input.image.toString('base64')}` } },
      ] }],
    }),
  });
  if ([401, 403].includes(response.status)) throw new AppearanceError('请检查 TokenHub API Key 和混元图像服务的开通状态。');
  if (response.status === 422) throw new AppearanceError(rejected);
  if (response.status === 429) throw new AppearanceError('腾讯云图像服务当前请求较多，请稍后再试。');
  if (!response.ok) throw new AppearanceError('腾讯云图像服务未能完成这次换装。');

  const payload = await limitedBody(response, 2 * 1024 * 1024, transport.signal);
  let data;
  try {
    data = JSON.parse(payload.toString('utf8'));
  } catch {
    throw new AppearanceError(unavailable);
  }
  const choice = data?.choices?.[0];
  if (data?.error?.code === 'content_filter' || choice?.finish_reason === 'content_filter') throw new AppearanceError(rejected);
  if (data?.error || choice?.finish_reason === 'error') throw new AppearanceError('腾讯云图像服务未能完成这次换装。');
  const url = imageURL(choice?.delta?.image?.url);
  const download = await fetcher(url, transport);
  if (!download.ok) throw new AppearanceError('暂时无法下载腾讯云生成的形象，请再试一次。');
  const bytes = await limitedBody(download, 20 * 1024 * 1024, transport.signal);
  if (bytes.length === 0) throw new AppearanceError(unavailable);
  return bytes;
}
