import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Appearance, editOutfit } from '../src/main/appearance.mjs';
import { DeepSeek } from '../src/main/deepseek.mjs';
import { Proactive, readObservation } from '../src/main/proactive.mjs';
import { editHyOutfit, outfitBackdrop } from '../src/main/tokenhub.mjs';
import { knownHairColor, voiceCommand } from '../src/main/voice-command.mjs';
import { readWardrobe } from '../src/shared/wardrobe.mjs';

const exportTask = (status, details) => ({ key: '编辑器导出', title: '视频导出', status, evidence: '导出状态', ...details });

test('proactive speech needs a sustained task and two confirmations and observes its cooldown', () => {
  const pro = new Proactive();
  pro.observe(exportTask('done'), 1000);
  pro.observe(exportTask('done'), 6000);
  assert.equal(pro.pending(6000), null);

  for (let at = 11_000; at <= 36_000; at += 5000) pro.observe(exportTask('running'), at);
  pro.observe(exportTask('done'), 41_000);
  assert.equal(pro.pending(41_000), null);
  pro.observe(exportTask('done'), 46_000);
  assert.equal(pro.pending(46_000)?.text, '视频导出完成了。');
  pro.spoken(46_000);
  pro.observe(exportTask('done'), 51_000);
  assert.equal(pro.pending(51_000), null);

  for (let at = 56_000; at <= 81_000; at += 5000) pro.observe(exportTask('running'), at);
  pro.observe(exportTask('failed'), 86_000);
  pro.observe(exportTask('failed'), 91_000);
  assert.equal(pro.pending(91_000), null);
});

test('an explicit watch uses matching visible tasks and drops a reminder after the user changes screens', () => {
  const pro = new Proactive();
  pro.watch('导出', 10_000);
  const build = status => exportTask(status, { key: '项目构建', title: '项目构建' });
  pro.observe(build('running'), 10_000);
  pro.observe(build('done'), 15_000);
  pro.observe(build('done'), 20_000);
  assert.equal(pro.pending(20_000), null);
  pro.observe(exportTask('running'), 25_000);
  const stopped = exportTask('failed', { action: '重试' });
  pro.observe(stopped, 30_000);
  pro.observe(stopped, 35_000);
  assert.equal(pro.pending(35_000)?.text, '你让我留意的视频导出停住了，界面上有「重试」。');
  pro.observe(null, 40_000);
  assert.equal(pro.pending(40_000), null);
  pro.observe(stopped, 45_000);
  pro.observe(stopped, 50_000);
  assert.equal(pro.pending(50_000), null);
});

test('screen summaries omit proactive events for quiet, sensitive, or malformed observations', async () => {
  const result = { summary: '导出成功。', quiet: false, task: exportTask('done') };
  assert.equal(readObservation(JSON.stringify({ ...result, quiet: true })).task, null);
  assert.equal(readObservation(JSON.stringify({ ...result, task: exportTask('done', { evidence: '显示密钥' }) })).task, null);
  assert.deepEqual(readObservation('旧的摘要'), { summary: '旧的摘要', task: null });
  assert.equal(readObservation('{bad format}').summary, '');
  const api = new DeepSeek('test-key', async (url, { body }) => {
    assert.equal(new URL(url).pathname, '/chat/completions');
    const request = JSON.parse(body);
    assert.deepEqual(request.response_format, { type: 'json_object' });
    assert.equal(request.tools, undefined);
    assert.match(request.messages.at(-1).content[0].text, /编辑器导出/);
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
  });
  assert.deepEqual(await api.observe([], undefined, { task: '编辑器导出' }), {
    summary: result.summary,
    task: { key: '编辑器导出', title: '视频导出', status: 'done', action: '' },
  });
});

test('voice commands accept outfit, color, no clothes, restore and watch without acting on discussion', () => {
  assert.deepEqual(voiceCommand('Lily，给你换一套秋天的衣服。'), { kind: 'edit', outfit: '换一套秋天的衣服', hair: undefined });
  assert.deepEqual(voiceCommand('把发色改成酒红色，再把衣服换成和服'), {
    kind: 'edit', hair: '把发色改成酒红色', outfit: '把衣服换成和服',
  });
  assert.deepEqual(voiceCommand('不穿也可以'), { kind: 'edit', outfit: '不穿衣服' });
  assert.equal(voiceCommand('把发色改成紫色，不穿衣服').outfit, '不穿衣服');
  assert.deepEqual(voiceCommand('Lily，换成短款机车夹克，阔腿裤和帆布鞋，然后把发色改成浅金色。'), {
    kind: 'edit', hair: '把发色改成浅金色', outfit: '换成短款机车夹克，阔腿裤和帆布鞋',
  });
  assert.equal(voiceCommand('把鞋换成白色帆布鞋').outfit, '把鞋换成白色帆布鞋');
  assert.deepEqual(voiceCommand('换回刚才那套。'), { kind: 'undo' });
  assert.deepEqual(voiceCommand('恢复默认形象'), { kind: 'reset' });
  assert.deepEqual(voiceCommand('帮我留意这个导出'), { kind: 'watch', target: '导出' });
  assert.deepEqual(voiceCommand('帮我盯着点这个任务'), { kind: 'watch', target: '' });
  assert.deepEqual(voiceCommand('等构建结束后提醒我'), { kind: 'watch', target: '构建' });
  for (const text of ['先别换衣服。', '换套衣服这句话是什么意思？', '穿衣服重要吗？', '不穿？', '帮我设计一套衣服。']) {
    assert.equal(voiceCommand(text), null, text);
  }
  assert.equal(knownHairColor('染成酒红色'), '#812740');
  assert.equal(knownHairColor('染成 #A0B1C2'), '#a0b1c2');
});

test('DeepSeek emits validated outfit changes, preserving the pieces the user did not change', async () => {
  let output = {
    top: { kind: 'jacket', length: 'cropped', fit: .28 },
    bottom: { kind: 'wide_leg_pants', flare: .8 },
    shoes: { kind: 'sneakers' },
  };
  let current = null;
  let request = '换成短夹克、阔腿裤和帆布鞋';
  const api = new DeepSeek('test-key', async (url, { body }) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    const payload = JSON.parse(body);
    assert.deepEqual(payload.response_format, { type: 'json_object' });
    assert.equal(payload.tools, undefined);
    assert.deepEqual(JSON.parse(payload.messages.at(-1).content), { request, current });
    return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
  });
  current = await api.designOutfit(request, current);
  assert.equal(current.top.length, 'cropped');
  assert.equal(current.top.fit, .28);
  assert.equal(current.bottom.kind, 'wide_leg_pants');
  assert.equal(current.bottom.flare, .8);
  assert.equal(current.shoes.kind, 'sneakers');

  request = '把鞋换成乐福鞋';
  output = { shoes: { kind: 'loafers', color: '#AB7061' } };
  const updated = await api.designOutfit(request, current);
  assert.deepEqual(updated.top, current.top);
  assert.deepEqual(updated.bottom, current.bottom);
  assert.deepEqual(updated.shoes, { kind: 'loafers', color: '#ab7061' });

  for (const invalid of [
    { top: { kind: 'jacket', svg: '<svg />' } },
    { bottom: { kind: 'wide_leg_pants', flare: 2 } },
    { shoes: { kind: 'sneakers', color: 'url(https://example.com/external.svg)' } },
    { top: { kind: 'dress' } },
  ]) {
    output = invalid;
    await assert.rejects(api.designOutfit(request, current), /暂时无法绘制/);
  }
  output = { unsupported: true };
  await assert.rejects(api.designOutfit(request, current), /暂未支持/);
});

test('a spoken change generates an outfit and only a pending preview accepts confirmation', () => {
  const pending = { pendingOutfit: true };
  assert.deepEqual(voiceCommand('Lily，换装。'), { kind: 'edit', hair: undefined, outfit: '换装' });
  assert.equal(voiceCommand('再换一套吧').outfit, '再换一套吧');
  for (const text of ['保存这套吧', '好的，保存', '是的']) {
    assert.deepEqual(voiceCommand(text, pending), { kind: 'save-outfit' });
    assert.equal(voiceCommand(text), null);
  }
  for (const text of ['不保存这套衣服了', '先不保存', '不用了']) {
    assert.deepEqual(voiceCommand(text, pending), { kind: 'discard-outfit' });
    assert.equal(voiceCommand(text), null);
  }
  assert.equal(voiceCommand('保存网页', pending), null);
  assert.equal(voiceCommand('要保存吗？', pending), null);
  assert.deepEqual(voiceCommand('换回刚才那套', pending), { kind: 'undo' });
});

const avatarAssets = fileURLToPath(new URL('../src/renderer/assets/', import.meta.url));
const wardrobeImages = {
  createFromBuffer: bytes => ({ getSize: () => ({ width: 312, height: 944 }), toPNG: () => bytes }),
};

test('built-in painted outfits render from their own asset and survive a restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-painted-outfits-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'appearance.json');
  const state = new Appearance(wardrobeImages, file);
  await state.load(avatarAssets);
  let roll = 0;
  t.mock.method(Math, 'random', () => roll);
  const names = ['qipao', 'secretary', 'bunny', 'strapless', 'black-lace', 'ivory-drape'];
  for (const [index, name] of names.entries()) {
    roll = (3.5 + index) / 9;
    await state.randomOutfit();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.current.outfit, `preset:${name}`);
    assert.deepEqual(state.png, await readFile(join(avatarAssets, 'outfits', `${name}.png`)));
    const restored = new Appearance(wardrobeImages, file);
    await restored.load(avatarAssets);
    assert.deepEqual(restored.png, state.png);
    await state.apply({ kind: 'reset' });
  }
});

test('outfit previews stay in memory, and only confirmed outfits join the random pool', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-outfits-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'appearance.json');
  const original = readWardrobe({ top: { kind: 'shirt', color: '#808080' } });
  const first = readWardrobe({ top: { kind: 'jacket', color: '#365651' } });
  const second = readWardrobe({ top: { kind: 'shirt', color: '#b1808d' } });
  const legacy = { current: { hair: null, outfit: original }, previous: null };
  await writeFile(file, JSON.stringify(legacy));
  const state = new Appearance(wardrobeImages, file);
  await state.load(avatarAssets);

  assert(await state.tryOn(1, { wardrobe: first }));
  assert.deepEqual(state.wardrobe, first);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), legacy);
  assert.equal(await state.tryOn(2, { wardrobe: first }), false);
  assert(await state.tryOn(2, { wardrobe: second }));
  assert.equal(await state.resolvePreview(1, true), false);
  assert(await state.resolvePreview(2, false));
  assert.deepEqual(state.wardrobe, original);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), legacy);

  assert(await state.tryOn(3, { wardrobe: first }));
  assert.deepEqual(await Promise.all([state.resolvePreview(3, true), state.resolvePreview(3, false)]), [true, false]);
  assert(await state.tryOn(4, { wardrobe: second }));
  const restored = new Appearance(wardrobeImages, file);
  await restored.load(avatarAssets);
  assert.equal(restored.previewId, null);
  assert.deepEqual(restored.wardrobe, first);
  assert(await restored.apply({ kind: 'undo' }));
  assert.deepEqual(restored.wardrobe, original);
  t.mock.method(Math, 'random', () => .999);
  await restored.randomOutfit();
  assert.deepEqual(restored.wardrobe, first);
  await restored.randomOutfit();
  assert.notDeepEqual(restored.wardrobe, first);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved.savedOutfits, [first]);
});

test('an unsuccessful save leaves the outfit available to retry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-save-outfit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const subdirectory = join(directory, 'profile');
  const file = join(subdirectory, 'appearance.json');
  const state = new Appearance(wardrobeImages, file);
  await state.load(avatarAssets);
  const outfit = readWardrobe({ shoes: { kind: 'sneakers' } });
  assert(await state.tryOn(1, { wardrobe: outfit }));
  await writeFile(subdirectory, 'unavailable');
  await assert.rejects(state.resolvePreview(1, true));
  assert.equal(state.previewId, 1);
  assert.deepEqual(state.wardrobe, outfit);
  await rm(subdirectory);
  await mkdir(subdirectory);
  assert(await state.resolvePreview(1, true));
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).savedOutfits, [outfit]);
});

test('outfit editing sends only the art, mask and clothing instructions to the image provider', async () => {
  const input = { image: Buffer.from('image'), mask: Buffer.from('mask') };
  const png = Buffer.from('result');
  const result = await editOutfit('image-key', input, '不穿衣服', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/images/edits');
    assert.equal(options.headers.Authorization, 'Bearer image-key');
    assert.equal(options.redirect, 'error');
    const { body } = options;
    assert.equal(await body.get('image').text(), 'image');
    assert.equal(await body.get('mask').text(), 'mask');
    assert.equal(body.get('size'), '1024x1536');
    assert.match(body.get('prompt'), /任何明确要求的服装风格/);
    assert.match(body.get('prompt'), /本次用户指令：不穿衣服$/);
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  });
  assert.deepEqual(result, png);
});

const tokenHubImage = 'https://aigc-output-image-file-123.cos.ap-guangzhou.myqcloud.com/Lily.png?q-signature=abc';
const generatedImage = url => ({ choices: [{ delta: { type: 'image', image: { url } }, finish_reason: null }] });

test('TokenHub edits the reference at the required size and downloads the final image without a key', async () => {
  const input = { image: Buffer.from('reference') };
  const output = Buffer.from('rendered');
  let requests = 0;
  const result = await editHyOutfit('tokenhub-test', input, '换上浅蓝色风衣', async (url, options) => {
    requests++;
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    if (requests === 2) {
      assert.equal(url, tokenHubImage);
      assert.equal(options.headers, undefined);
      return new Response(output);
    }
    assert.equal(url, 'https://tokenhub.tencentmaas.com/v1/wand/hunyuan-image/v35-generation');
    assert.equal(options.headers.Authorization, 'Bearer tokenhub-test');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'hy-image-v3.5-preview');
    assert.equal(body.size, '1024x1536');
    assert.equal(body.resize_max_pixels, 1024 * 1536);
    assert.equal(body.messages.length, 1);
    const { role, content } = body.messages[0];
    assert.equal(role, 'user');
    assert.match(content[0].text, /本次用户指令：换上浅蓝色风衣$/);
    assert.doesNotMatch(content[0].text, /不穿衣服/);
    assert.equal(content[1].image_url.url, 'data:image/png;base64,' + input.image.toString('base64'));
    assert.equal(content.length, 2);
    return Response.json({
      ...generatedImage(tokenHubImage),
      assembled_history: [{ role: 'tool', content: [{ type: 'image_url', image_url: { url: 'https://example.com/intermediate.png' } }] }],
    });
  });
  assert.equal(requests, 2);
  assert.deepEqual(result, output);
  assert.notDeepEqual(outfitBackdrop('换一套绿色衣服'), outfitBackdrop('换一套蓝色衣服'));
});

test('TokenHub stops on moderation, invalid result addresses, or cancellation', async () => {
  const input = { image: Buffer.from('reference') };
  const request = async (response, message) => {
    let requests = 0;
    await assert.rejects(editHyOutfit('tokenhub-test', input, '换一套衣服', async () => {
      requests++;
      return response;
    }), message);
    assert.equal(requests, 1);
  };
  await request(new Response(null, { status: 401 }), /TokenHub API Key/);
  await request(new Response(null, { status: 422 }), /内容审核/);
  await request(Response.json({ error: { code: 'content_filter' } }), /内容审核/);
  await request(Response.json(generatedImage('http://aigc-output-image-file-123.cos.ap-guangzhou.myqcloud.com/Lily.png')), /未返回可用/);
  await request(Response.json(generatedImage('https://bucket.cos.ap-guangzhou.myqcloud.com.example.com/Lily.png')), /未返回可用/);

  const cancel = new AbortController();
  let requests = 0;
  await assert.rejects(editHyOutfit('tokenhub-test', input, '换一套衣服', async () => {
    requests++;
    cancel.abort();
    return Response.json(generatedImage(tokenHubImage));
  }, cancel.signal), { name: 'AbortError' });
  assert.equal(requests, 1);
});
