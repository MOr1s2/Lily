const colors = [
  ['酒红', '#812740'], ['玫瑰红', '#b94564'], ['玫瑰金', '#bf8c82'], ['樱花粉', '#e39bb4'],
  ['薰衣草', '#a083c5'], ['奶茶', '#af8a69'], ['栗棕', '#805943'], ['亚麻', '#af9572'],
  ['银灰', '#a3a9b7'], ['浅灰', '#a4aab8'], ['深灰', '#5a6071'], ['浅金', '#e2c487'],
  ['墨绿', '#365651'], ['深蓝', '#375178'], ['天蓝', '#74a6cd'], ['湖蓝', '#4e9aa2'],
  ['粉', '#db8cab'], ['紫', '#8662aa'], ['棕', '#855b4a'], ['金', '#d1aa68'], ['蓝', '#5383bb'],
  ['绿', '#628b66'], ['红', '#b63c49'], ['黑', '#3b3542'], ['白', '#cbd0d9'], ['灰', '#848898'],
];

const prefix = /^(?:(?:嘿|嗨|你好)[，、,\s]*)?(?:Lily|莉莉|莉丽)?[，、,\s]*(?:(?:我想让你|我想看你|能不能|可不可以|请你|麻烦你|给自己|给你|给莉莉|帮我|帮你|你可以|你能|你的|请|麻烦|你)[，、,\s]*)*/i;
const hair = /^(?:把?(?:你的)?(?:头发|发色).{0,14}(?:染|换|改|调|变)|(?:染|换|改|调整)(?:一下|一下你的|个)?(?:头发|发色)|染成|染发)/;
const clothing = '衣服|服装|穿搭|上衣|下装|裙[子装]?|裤[子装]?|外套|夹克|衬衫|针织衫|毛衣|卫衣|皮衣|西装|礼服|套装|制服|风衣|和服|鞋[子]?|靴[子]?';
const outfit = new RegExp(`^(?:再?换装(?:一下|试试)?吧?$|把?(?:你的)?(?:${clothing}).{0,12}(?:换|改)|再?(?:换|穿).{0,44}(?:一身|一套|${clothing}))`);
const garment = new RegExp(`(?:${clothing})`);
const noClothes = /^(?:(?:(?:不穿|不要穿|不用穿)(?:任何)?(?:衣服|服装)|脱掉(?:衣服|服装)|把(?:你的)?(?:衣服|服装)(?:脱掉|去掉))(?:吧|就行|也可以)?|不穿(?:吧|就行|也可以))$/;
const currentTask = /^(?:它|这个|那个|(?:当前|这次|正在运行的)?任务|进度|结果)$/;

export function knownHairColor(text) {
  const hex = text.match(/#[a-f\d]{6}\b/i)?.[0];
  if (hex) return hex.toLowerCase();
  return colors.find(([name]) => text.includes(name))?.[1] ?? null;
}

export function voiceCommand(text, { pendingOutfit = false } = {}) {
  const request = text.trim().replace(prefix, '');
  if (pendingOutfit) {
    const answer = request.replace(/[。！!？?，、,\s]/g, '');
    if (/^(?:是的?|好的?|可以|需要|要|留着吧?|保留(?:这套)?吧?|(?:是的?|好的?|可以|要|需要|确认)?(?:把这套)?保存(?:这套(?:穿搭|衣服)?|一下)?(?:吧|了)?)$/.test(answer)) {
      return { kind: 'save-outfit' };
    }
    if (/^(?:不|不需要|不用了?|不要了?|算了|先?(?:不|不要|不用|不需要|别)保存(?:这套(?:穿搭|衣服)?)?(?:了|吧)?)$/.test(answer)) {
      return { kind: 'discard-outfit' };
    }
  }
  if (noClothes.test(request.replace(/[。！!]+$/, ''))) {
    return { kind: 'edit', outfit: '不穿衣服' };
  }
  if (!request || /^[“「『"']|^(?:不要|别|不用|先别|先不要|如果)/.test(request)) return null;
  if (/^(?:恢复|还原|回到|换回).{0,8}(?:默认|原来的形象|默认形象)/.test(request)) return { kind: 'reset' };
  if (/^(?:换回|恢复|还原).{0,10}(?:刚才|上一套|上一个|上次那套|原来那套|之前的样子)/.test(request)) return { kind: 'undo' };
  const watch = /^(?:留意(?:一下)?|盯(?:着点?|一下)?|关注(?:一下)?|看着|看住)[，、,\s]*(?:这个|这次|那个)?\s*([^，。！？!?、,；;]*)/.exec(request);
  if (watch) {
    const target = watch[1].trim().replace(/(?:完成|结束|跑完|弄好|好了)(?:后|时)?(?:再)?(?:告诉我|提醒我|叫我)?$/, '').replace(currentTask, '');
    return { kind: 'watch', target: target.slice(0, 36) };
  }
  const reminder = /^(?:等)?(?:这个|这次)?(.{0,24}?)(?:完成|结束|跑完|好了)(?:后|了|时)?[，、,\s]*(?:提醒我|告诉我|叫我一声)/.exec(request);
  if (reminder) return { kind: 'watch', target: reminder[1].replace(currentTask, '') };
  if (/^(?:怎么|为什么|什么时候)|(?:怎么搭|怎么穿|什么样|什么意思|好看吗|重要吗)$/.test(request.replace(/[。？?！!]+$/, ''))) return null;
  const parts = request.split(/[，。！？；,!?;]|并且|然后|再(?=把)/).map(part => part.trim().replace(prefix, '')).filter(Boolean);
  const hairRequest = parts.find(part => hair.test(part));
  const outfitParts = [];
  let describing = false;
  for (const part of parts) {
    describing = outfit.test(part) || noClothes.test(part) ||
      (describing && garment.test(part) && !hair.test(part) && !/怎么|什么|哪里|好看吗|吗$/.test(part));
    if (describing) outfitParts.push(part);
  }
  if (hairRequest || outfitParts.length) {
    return { kind: 'edit', hair: hairRequest?.slice(0, 150), outfit: outfitParts.join('，').slice(0, 240) || undefined };
  }
  return null;
}
