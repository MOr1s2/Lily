import assert from 'node:assert/strict';
import test from 'node:test';
import { editOutfit } from '../src/main/appearance.mjs';
import { DeepSeek } from '../src/main/deepseek.mjs';
import { Proactive, readObservation } from '../src/main/proactive.mjs';
import { knownHairColor, voiceCommand } from '../src/main/voice-command.mjs';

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
