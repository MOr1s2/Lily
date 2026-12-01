// Coordinates register the painted outfit pieces to the shoulders, waist, hands and feet of moon.png.
const jacketColor = '#75484a';
const shirtColor = '#ead9c7';
const dressColor = '#956778';
const tops = {
  jacket: {
    center: 289,
    color: jacketColor,
    body: [[210, 155, 187, 219], 'M266 166Q274 160 277 155H319Q328 169 344 173L378 181Q398 188 393 210L378 246Q367 285 356 326L357 359Q289 375 219 358L229 324Q215 283 218 241L222 208Q242 181 266 166Z'],
    left: [[156, 210, 86, 137], 'M184 214Q200 214 224 219L242 257L230 319Q212 348 190 345Q160 342 159 309Q159 289 171 267L178 243Z'],
    right: [[347, 177, 83, 310], 'M368 178Q400 179 406 197L408 276Q401 307 402 332Q404 381 417 426L426 479Q409 486 382 486L375 431Q355 399 350 355L347 309Z'],
    hands: [[190, 159, 238, 404], 'M192 224Q191 210 202 200Q225 173 245 162Q257 156 263 168Q266 179 257 187L258 198L251 201L239 199Q226 215 214 227Z M392 481L421 477L428 562H387L392 540L390 513Z'],
  },
  shirt: {
    center: 772,
    color: shirtColor,
    body: [[690, 154, 183, 199], 'M740 158Q745 155 758 156Q777 169 798 155L819 174Q839 176 857 185Q872 193 869 217L851 265L832 335Q781 353 705 344L718 319Q699 280 695 237Q697 207 717 183Z'],
    left: [[629, 207, 112, 140], 'M665 209L699 217L741 266Q733 309 707 336Q686 353 659 343Q635 335 634 296Q634 276 650 260Z'],
    right: [[816, 178, 98, 310], 'M838 178Q878 177 880 213L879 299Q875 331 887 370Q906 392 913 420L905 441L896 450L909 479L860 489L852 462Q834 446 827 418L819 366L819 297Z'],
    hands: [[669, 158, 242, 404], 'M670 219Q675 190 706 169Q720 156 734 162L741 175L738 193L727 199L714 197L698 221Z M870 481L903 475L911 562H869L875 540L870 508Z'],
  },
  dress: {
    center: 1254,
    color: dressColor,
    body: [[1169, 151, 182, 204], 'M1218 164Q1229 156 1238 153Q1256 160 1281 151L1300 171Q1335 171 1347 191L1347 221L1329 268L1309 341Q1261 356 1195 348L1200 319Q1179 285 1172 239L1172 208Z'],
    neckline: 'M1219 181Q1231 172 1236 153Q1259 156 1281 151L1298 176Q1304 177 1305 180Q1287 193 1261 194Q1234 192 1219 181Z',
    left: [[1118, 207, 110, 139], 'M1149 213L1192 217L1224 266Q1212 313 1173 340Q1158 350 1137 338Q1117 323 1118 291Q1128 278 1136 260Z'],
    right: [[1305, 175, 86, 309], 'M1318 176Q1347 177 1361 197L1365 270Q1357 307 1364 341L1380 395Q1392 422 1384 442L1382 455L1388 480Q1375 485 1354 482L1342 446Q1325 420 1321 400L1310 350L1306 300Z'],
    hands: [[1150, 156, 243, 406], 'M1151 222Q1155 196 1183 175Q1198 162 1207 159Q1219 160 1224 174L1221 190L1215 198L1201 195L1188 209L1182 226Z M1357 480L1388 476L1393 561H1353L1357 535L1354 505Z'],
  },
};
const pants = {
  color: '#55516d', art: [[184, 353, 209, 611],
    'M223 353Q290 365 349 356Q378 393 387 471L388 942Q349 964 297 962L286 955L282 958Q246 964 184 944L187 670L185 537Q185 471 196 425Z'],
};
const plaid = {
  color: '#696283', art: [[621, 337, 278, 286],
    'M713 338Q770 348 825 339L838 370L842 415Q852 442 870 447L865 479L874 531L899 594Q840 624 756 624Q681 624 619 594Q642 481 665 429Z'],
};
const satin = {
  color: dressColor, art: [[1072, 336, 360, 449],
    'M1192 337Q1256 350 1308 336Q1326 383 1340 415L1349 467L1353 507Q1355 540 1378 580L1433 747L1421 762Q1352 779 1290 785Q1217 786 1134 774Q1100 768 1071 743Z'],
};
const tights = [[681, 614, 151, 332], 'M684 614H832V946H684Z'];
const footwear = {
  sneakers: { color: '#eee5dc', art: [[230, 955, 116, 56], 'M233 955H344V1011H232Z'] },
  loafers: { color: '#57414a', art: [[709, 939, 112, 72], 'M709 939H821V1011H709Z'] },
  boots: { color: '#433941', art: [[1191, 878, 115, 132], 'M1190 878H1306V1010H1190Z'] },
};

function rgb(color) {
  const value = Number.parseInt(color.slice(1), 16);
  return [16, 8, 0].map(shift => (value >> shift) & 255);
}

function tint(ctx, width, height, reference, color) {
  if (!color || color === reference) return;
  const from = rgb(reference);
  const to = rgb(color);
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;
  for (let index = 0; index < data.length; index += 4) {
    if (!data[index + 3]) continue;
    for (let channel = 0; channel < 3; channel++) {
      const delta = data[index + channel] - from[channel];
      const limit = delta > 0 ? 255 - to[channel] : to[channel];
      const base = delta > 0 ? 255 - from[channel] : from[channel];
      const contrast = (.60 + .40 * Math.sqrt((limit + 16) / (base + 16)));
      data[index + channel] = to[channel] + delta * contrast;
    }
  }
  ctx.putImageData(image, 0, 0);
}

function paintedPiece(atlas, [frame, outline], reference, color, originalTone) {
  const [x, y, width, height] = frame;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.save();
  ctx.translate(-x, -y);
  ctx.clip(new Path2D(outline));
  ctx.drawImage(atlas, 0, 0);
  ctx.restore();
  tint(ctx, width, height, reference, color);
  if (originalTone && reference !== color) {
    ctx.save();
    ctx.translate(-x, -y);
    ctx.clip(new Path2D(outline));
    ctx.clip(new Path2D(originalTone));
    ctx.drawImage(atlas, 0, 0);
    ctx.restore();
  }
  return canvas;
}

function plaidPattern(layer) {
  const ctx = layer.getContext('2d');
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = '#20192220';
  for (let x = 0; x < layer.width; x += 15) ctx.fillRect(x, 0, 4, layer.height);
  for (let y = 0; y < layer.height; y += 18) ctx.fillRect(0, y, layer.width, 5);
  ctx.fillStyle = '#ffffff32';
  for (let x = 5; x < layer.width; x += 15) ctx.fillRect(x, 0, 1, layer.height);
  for (let y = 6; y < layer.height; y += 18) ctx.fillRect(0, y, layer.width, 1);
  ctx.restore();
}

function topPlacement([frame], center) {
  const [x, y, width, height] = frame;
  return [155 + (x - center) * .95, y * .934, width * .95, height * .934];
}

function drawTaper(ctx, image, x, y, width, height, start, end) {
  if (start === end) {
    ctx.drawImage(image, x + width * (1 - start) / 2, y, width * start, height);
    return;
  }
  const rowHeight = height / image.height;
  for (let row = 0; row < image.height; row++) {
    const ratio = start + (end - start) * (row / image.height);
    ctx.drawImage(image, 0, row, image.width, 1,
      x + width * (1 - ratio) / 2, y + row * rowHeight, width * ratio, rowHeight + .35);
  }
}

const bodiceLength = { cropped: 342, waist: 354, hip: 385, long: 465 };
const skirtLength = { short: 469, knee: 568, midi: 672, long: 782 };
const trouserLength = { short: 464, knee: 550, midi: 723, long: 893 };
const armMasks = {
  short: [
    'M91 163H140L125 232Q111 263 87 263L76 250L83 223Z',
    'M203 150H283V248Q252 263 218 242Z',
  ],
  elbow: [
    'M89 165H140L122 262Q105 302 70 311L48 292L48 265L78 250Z',
    'M203 150H283V335Q254 346 216 324Z',
  ],
};
const bentArm = 'M110 181Q98 178 87 197L76 240Q62 250 49 276Q40 295 50 306Q61 317 71 305Q84 285 87 260L100 232L120 208Z';
const liftedForearm = 'M62 197Q76 197 91 209Q85 226 80 249Q77 275 69 295Q63 312 55 312Q39 306 42 287Q45 272 52 250Q61 222 62 197Z';
const loweredArm = 'M229 175Q250 176 256 199Q264 225 255 266Q247 300 252 332Q257 365 268 399L276 442Q267 452 253 450L246 425Q238 397 231 369Q221 335 221 303Q217 271 220 238L211 207Z';

function skin(ctx, data, left, right, angle = 0) {
  const path = new Path2D(data);
  const light = ctx.createLinearGradient(left, 222, right, 222 + angle);
  light.addColorStop(0, '#bb8277');
  light.addColorStop(.26, '#dda394');
  light.addColorStop(.52, '#f2c8b8');
  light.addColorStop(.73, '#edbcab');
  light.addColorStop(1, '#b67d70');
  ctx.fillStyle = light;
  ctx.fill(path);
  ctx.strokeStyle = '#9a615c80';
  ctx.lineWidth = .7;
  ctx.stroke(path);
}

export function drawPaintedTop(ctx, atlas, item) {
  const art = tops[item.kind];
  const masks = armMasks[item.sleeve];
  if (masks) {
    skin(ctx, bentArm, 42, 111, 10);
    skin(ctx, loweredArm, 210, 282, -13);
  }
  for (const [index, sleeve] of [art.left, art.right].entries()) {
    const layer = paintedPiece(atlas, sleeve, art.color, item.color);
    ctx.save();
    if (masks) ctx.clip(new Path2D(masks[index]));
    ctx.drawImage(layer, ...topPlacement(sleeve, art.center));
    ctx.restore();
  }
  const layer = paintedPiece(atlas, art.body, art.color, item.color, art.neckline);
  const [x, y, width] = topPlacement(art.body, art.center);
  const end = item.kind === 'dress' ? 351 : bodiceLength[item.length];
  drawTaper(ctx, layer, x, y, width, end - y, 1, .93 + item.fit * .14);
  if (masks) skin(ctx, liftedForearm, 43, 92, 13);
}

export function drawPaintedHands(ctx, atlas, item) {
  const art = tops[item.kind];
  ctx.drawImage(paintedPiece(atlas, art.hands), ...topPlacement(art.hands, art.center));
}

export function drawPaintedTights(ctx, atlas) {
  ctx.drawImage(paintedPiece(atlas, tights), 83, 445, 145, 459);
}

export function drawPaintedShoes(ctx, atlas, item) {
  const { art, color } = footwear[item.kind];
  const y = { boots: 816, sneakers: 889, loafers: 875 }[item.kind];
  ctx.drawImage(paintedPiece(atlas, art, color, item.color), 105, y, 105, 936 - y);
}

export function drawPaintedBottom(ctx, atlas, item, dress) {
  if (item.kind.endsWith('_skirt')) {
    const sample = item.kind === 'pleated_skirt' && item.pattern === 'plaid' ? plaid : satin;
    const end = skirtLength[item.length];
    const width = Math.min(298, 150 + (end - 320) * .35 + item.flare * 28);
    const layer = paintedPiece(atlas, sample.art, sample.color, item.color);
    if (item.pattern === 'plaid' && sample !== plaid) plaidPattern(layer);
    drawTaper(ctx, layer, 155 - width / 2, dress ? 320 : 322, width, end - 322, 1, .96 + item.flare * .08);
    return;
  }
  const end = item.kind === 'shorts' ? Math.min(565, trouserLength[item.length]) : trouserLength[item.length];
  const layer = paintedPiece(atlas, pants.art, pants.color, item.color);
  if (item.length !== 'long' || item.kind === 'shorts') {
    const crop = document.createElement('canvas');
    crop.width = layer.width;
    crop.height = Math.ceil(layer.height * (end - 322) / (trouserLength.long - 322));
    const cut = crop.getContext('2d');
    cut.drawImage(layer, 0, 0);
    cut.globalCompositeOperation = 'source-atop';
    cut.fillStyle = '#3025302d';
    cut.fillRect(0, crop.height - 7, crop.width, 7);
    drawTaper(ctx, crop, 61, 322, 193, end - 322, .86, .90 + item.flare * .11);
    return;
  }
  const hem = item.kind === 'slim_pants' ? .59 + item.flare * .20 : .88 + item.flare * .19;
  drawTaper(ctx, layer, 61, 322, 193, end - 322, .86, hem);
}
