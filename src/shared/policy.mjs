export const SCREEN_WIDTH = 1920;
export const SCREEN_HEIGHT = 1080;
export const CAPTURE_INTERVAL_MS = 1000;
export const ANALYSIS_INTERVAL_MS = 5000;
export const RETENTION_MS = 30 * 60 * 1000;
export const BATCH_SIZE = ANALYSIS_INTERVAL_MS / CAPTURE_INTERVAL_MS;
export const PCM_RATE = 24000;
export const MODEL = 'deepseek-flash';

export function fitCapture(width, height) {
  if (!(width > 0 && height > 0)) throw new RangeError('Invalid capture size');
  const scale = Math.min(SCREEN_WIDTH / width, SCREEN_HEIGHT / height);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  return { x: Math.floor((SCREEN_WIDTH - w) / 2), y: Math.floor((SCREEN_HEIGHT - h) / 2), w, h };
}
