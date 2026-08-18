'use strict';

/* ==========================================================================
   漫画ロゴ 納品キット & 視認性チェッカー
   ライブラリ非依存 / ビルド不要 / 完全オフライン動作
   ========================================================================== */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const NORM_W = 1024;                 // 解析用の正規化幅
const STORE_SIZES = [200, 140, 96];  // 電子書店のサムネイル実寸（幅px）
const PREVIEW_W = 560;               // カードプレビューの内部解像度

const state = {
  name: 'logo',
  srcType: null,   // 'svg' | 'raster'
  svgText: null,
  raw: null,       // 読み込み直後のキャンバス（前処理前）
  base: null,      // 前処理適用後の原本キャンバス
  report: null,
};

const opts = {
  trim: true,
  keyWhite: false,
  keyTh: 235,
  exportW: 2000,
  outlineRatio: 3.0,   // 基準幅に対するフチの太さ（%）
};

/* ==========================================================================
   1. キャンバス基本ユーティリティ
   ========================================================================== */

function mkCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const ctxOf = c => c.getContext('2d');

function cloneCanvas(src) {
  const c = mkCanvas(src.width, src.height);
  ctxOf(c).drawImage(src, 0, 0);
  return c;
}

function scaleTo(src, w) {
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(src.height * (width / src.width)));
  const c = mkCanvas(width, height);
  const x = ctxOf(c);
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, width, height);
  return c;
}

function mapPixels(src, fn) {
  const c = cloneCanvas(src);
  const x = ctxOf(c);
  const img = x.getImageData(0, 0, c.width, c.height);
  const p = img.data;
  for (let i = 0; i < p.length; i += 4) fn(p, i);
  x.putImageData(img, 0, 0);
  return c;
}

function hex2rgb(hex) {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('画像を読み込めませんでした。'));
    img.src = src;
  });
}

const canvasToBlob = (c, type, q) =>
  new Promise((res, rej) =>
    c.toBlob(b => (b ? res(b) : rej(new Error('画像を書き出せませんでした。'))), type, q));

/* ==========================================================================
   2. 画像加工
   ========================================================================== */

/** 透明の余白を切り落とす */
function trim(src) {
  const d = ctxOf(src).getImageData(0, 0, src.width, src.height).data;
  let minX = src.width, minY = src.height, maxX = -1, maxY = -1;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      if (d[(y * src.width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return cloneCanvas(src);           // 全面透明なら何もしない
  const c = mkCanvas(maxX - minX + 1, maxY - minY + 1);
  ctxOf(c).drawImage(src, -minX, -minY);
  return c;
}

/** 白背景を透過に抜く（線画・スキャン向け／白に対するアンプリマルチプライで色を復元） */
function keyWhite(src, th) {
  return mapPixels(src, (p, i) => {
    if (p[i + 3] === 0) return;
    const lum = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    let a = 1 - lum / th;
    if (a <= 0) { p[i + 3] = 0; return; }
    if (a > 1) a = 1;
    for (let k = 0; k < 3; k++) {
      const v = (p[i + k] - 255 * (1 - a)) / a;
      p[i + k] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    p[i + 3] = Math.round(a * p[i + 3]);
  });
}

function grayscale(src) {
  return mapPixels(src, (p, i) => {
    const l = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    p[i] = p[i + 1] = p[i + 2] = l;
  });
}

function tint(src, hex) {
  const [r, g, b] = hex2rgb(hex);
  return mapPixels(src, (p, i) => { p[i] = r; p[i + 1] = g; p[i + 2] = b; });
}

/** 本誌モノクロ掲載を想定した 1bit 二値化（白地に載せてから閾値処理） */
function bitonal(src, th = 128) {
  const c = mkCanvas(src.width, src.height);
  const x = ctxOf(c);
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(src, 0, 0);
  const img = x.getImageData(0, 0, c.width, c.height);
  const p = img.data;
  for (let i = 0; i < p.length; i += 4) {
    const lum = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    if (lum < th) { p[i] = p[i + 1] = p[i + 2] = 0; p[i + 3] = 255; }
    else { p[i + 3] = 0; }
  }
  x.putImageData(img, 0, 0);
  return c;
}

/** アルファを膨張させてフチ（袋文字）を作る */
function outline(src, radius, color) {
  const r = Math.max(1, Math.round(radius));
  const c = mkCanvas(src.width + r * 2, src.height + r * 2);
  const x = ctxOf(c);
  for (const rr of [r, r * 0.66, r * 0.33]) {
    const steps = Math.min(64, Math.max(12, Math.ceil(rr * 1.6)));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      x.drawImage(src, r + Math.cos(a) * rr, r + Math.sin(a) * rr);
    }
  }
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color;
  x.fillRect(0, 0, c.width, c.height);
  x.globalCompositeOperation = 'source-over';
  x.drawImage(src, r, r);
  return c;
}

/** 背景（色文字列 or キャンバス）の上に載せる。pad は幅に対する余白比率 */
function onBackground(src, bg, pad = 0.08) {
  const m = Math.round(src.width * pad);
  const c = mkCanvas(src.width + m * 2, src.height + m * 2);
  const x = ctxOf(c);
  if (typeof bg === 'string') {
    x.fillStyle = bg;
    x.fillRect(0, 0, c.width, c.height);
  } else {
    x.drawImage(bg, 0, 0, c.width, c.height);
  }
  x.drawImage(src, m, m);
  return c;
}

function blurCanvas(src, px) {
  const c = mkCanvas(src.width, src.height);
  const x = ctxOf(c);
  x.filter = `blur(${px}px)`;
  x.drawImage(src, 0, 0);
  x.filter = 'none';
  return c;
}

/** 表紙イラストに載せた状態を想定した、情報量の多い背景 */
function busyBackground(w, h) {
  const c = mkCanvas(w, h);
  const x = ctxOf(c);
  const g = x.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#2b4a7d');
  g.addColorStop(0.5, '#c96b3f');
  g.addColorStop(1, '#1d2b3a');
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);

  // 集中線
  x.save();
  x.translate(w * 0.5, h * 0.45);
  x.strokeStyle = 'rgba(255,255,255,.22)';
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    x.lineWidth = 1 + (i % 5);
    x.beginPath();
    x.moveTo(Math.cos(a) * w * 0.12, Math.sin(a) * w * 0.12);
    x.lineTo(Math.cos(a) * w, Math.sin(a) * w);
    x.stroke();
  }
  x.restore();

  // ハーフトーン
  x.fillStyle = 'rgba(0,0,0,.28)';
  const step = Math.max(8, Math.round(w / 46));
  for (let y = 0; y < h; y += step) {
    for (let xx = 0; xx < w; xx += step) {
      const rr = (step / 2) * (0.25 + 0.6 * (xx / w));
      x.beginPath();
      x.arc(xx, y, rr, 0, Math.PI * 2);
      x.fill();
    }
  }
  return c;
}

/* ==========================================================================
   3. 視認性の解析
   ========================================================================== */

/** 各評価項目の説明文（タップ時のモーダルに表示） */
const METRIC_INFO = {
  survival96: {
    title: 'サムネ残存率 (96px)',
    what: '原寸の画像を電子書店の一覧サムネイル相当（幅96px）まで縮小したとき、線の「濃さ」がどれだけ保たれているかを示す割合です。',
    why: '96px は検索結果一覧やランキングなど、作品が最も小さく表示される場面を想定しています。ここで潰れると、内容を見てもらう前に読者の目から外れてしまいます。',
    how: '原寸でのインクの濃さの合計に対する、96px に縮小した後のインクの濃さの合計の比率として計算しています。',
    target: '目安は 80% 以上。60% を下回ると一覧で判読が難しくなります。',
  },
  survival200: {
    title: 'サムネ残存率 (200px)',
    what: '幅200px 相当（単行本一覧や検索結果でよく使われるサイズ）まで縮小したときの、線の濃さの残存率です。',
    why: '96px ほど極端ではないものの、実際にユーザーが最初に目にする機会が多いサイズです。ここが弱いと「詳細ページまで開けば読めるが、一覧では気づかれない」状態になります。',
    how: '原寸でのインクの濃さの合計に対する、200px に縮小した後のインクの濃さの合計の比率です。',
    target: '目安は 85% 以上。70% を下回ると注意が必要です。',
  },
  stroke96: {
    title: '96px 時の平均線幅',
    what: 'ロゴを構成する線が、96px 幅まで縮小したときに何ピクセルの太さとして残るかの推定値です。',
    why: 'ディスプレイは 1px 未満の線を正確に描けません。1px を切ったあたりから線が霞んだりアンチエイリアスで消えたりし始めます。',
    how: '線の内側 1px を削った状態と比較して実効的な太さを画素換算し、96px 幅相当に縮小した場合の値に換算しています。',
    target: '目安は 1.5px 以上。1px を切ると危険域です。',
  },
  contrastWhite: {
    title: '白背景コントラスト',
    what: 'ロゴの平均インク色と、白背景との明るさの差を表す比率です（WCAG のコントラスト比と同じ考え方）。',
    why: '薄い色・淡いグラデーションのロゴは、単体では綺麗でも白いページや帯の上では埋もれて見えなくなることがあります。',
    how: '平均インク色の相対輝度と、白（輝度1.0）との比を計算しています。数値が大きいほど白地の上でくっきり見えます。',
    target: '目安は 4.5 : 1 以上。3 : 1 を下回ると白背景でかなり沈みます。',
  },
  contrastBlack: {
    title: '黒背景コントラスト',
    what: 'ロゴの平均インク色と、濃色（黒に近い）背景との明るさの差を表す比率です。',
    why: '単行本カバーや帯は濃い色のデザインも多く、暗い背景に乗せたときに文字が沈まないかを別途確認する必要があります。',
    how: '平均インク色の相対輝度と、黒（輝度0）との比を計算しています。',
    target: '目安は 4.5 : 1 以上。暗い箔色・紺色などは特に注意してください。',
  },
  size: {
    title: '原本サイズ',
    what: '前処理（余白トリム・白地抜き）を適用した後の画素サイズと、画面全体の平均インク色です。',
    why: '書き出しの基準幅を決めるときの目安になります。原寸が小さいまま大きく引き伸ばすと、書き出し後の画質が荒れます。',
    how: '',
    target: '',
  },
};

/** 0〜100 のスコアに変換する（value が target 以上で満点、0 で0点、線形補間） */
function scoreLinear(value, min, target) {
  const s = (value - min) / (target - min);
  return Math.max(0, Math.min(100, s * 100));
}

const SCORE_WEIGHTS = {
  survival96: 30,
  survival200: 15,
  stroke96: 25,
  contrastWhite: 15,
  contrastBlack: 15,
};

/** 視認性レポートを 100 点満点のスコアと、良い点・改善点のコメントに変換する */
function computeScore(rep) {
  const parts = {
    survival96: scoreLinear(rep.survival, 0, 0.8),
    survival200: scoreLinear(rep.survival200, 0, 0.85),
    stroke96: scoreLinear(rep.strokeAtThumb, 0, 1.5),
    contrastWhite: scoreLinear(rep.cWhite, 1, 4.5),
    contrastBlack: scoreLinear(rep.cBlack, 1, 4.5),
  };

  let total = 0;
  for (const key in SCORE_WEIGHTS) total += parts[key] * SCORE_WEIGHTS[key];
  total = Math.round(total / 100);

  const COMMENTS = {
    survival96: {
      good: 'サムネ残存率(96px)が高く、電子書店の一覧サイズでも文字の濃さがしっかり残ります。',
      bad: 'サムネ残存率(96px)が低く、一覧サイズでは線が潰れて読みにくくなります。線を太らせるか要素を減らしてください。',
    },
    survival200: {
      good: 'サムネ残存率(200px)が高く、単行本一覧や検索結果でも視認性が保たれます。',
      bad: 'サムネ残存率(200px)が低めです。よく使われる200px幅で確認し、細部を太らせることを検討してください。',
    },
    stroke96: {
      good: '96px時の線幅に余裕があり、縮小しても線が消えません。',
      bad: '96px時の線幅が細く、縮小すると線が視認できなくなる恐れがあります。装飾線・副題まわりを太らせてください。',
    },
    contrastWhite: {
      good: '白背景でのコントラストが十分で、明るい帯やページの上でもくっきり見えます。',
      bad: '白背景でのコントラストが弱く、明るい背景の上で沈んで見える可能性があります。インク色を濃くするか縁取りを検討してください。',
    },
    contrastBlack: {
      good: '黒背景でのコントラストが十分で、濃色カバーの上でも視認できます。',
      bad: '黒背景でのコントラストが弱く、濃色カバーの上で沈んで見える可能性があります。白フチや明るい版を用意してください。',
    },
  };

  const good = [], improve = [];
  for (const key in SCORE_WEIGHTS) {
    const s = parts[key];
    if (s >= 80) good.push(COMMENTS[key].good);
    else if (s < 65) improve.push(COMMENTS[key].bad);
  }
  if (!good.length) good.push('際立って優れている項目は現時点ではありません。');
  if (!improve.length) improve.push('数値上、大きな改善点は見つかりませんでした。');

  return { total, parts, good, improve };
}

function relLum(r, g, b) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** インクの「濃さの確かさ」＝ しっかり残ったアルファ / 全アルファ */
function solidity(c) {
  const d = ctxOf(c).getImageData(0, 0, c.width, c.height).data;
  let strong = 0, total = 0;
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i] / 255;
    total += a;
    if (d[i] >= 128) strong += a;
  }
  return total > 0 ? strong / total : 0;
}

function analyze(base) {
  const norm = base.width > NORM_W ? scaleTo(base, NORM_W) : cloneCanvas(base);
  const W = norm.width, H = norm.height;
  const d = ctxOf(norm).getImageData(0, 0, W, H).data;

  // インク面積・平均インク色
  const mask = new Uint8Array(W * H);
  let ink = 0, rs = 0, gs = 0, bs = 0, aw = 0;
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    const a = d[p + 3];
    if (a >= 128) { mask[i] = 1; ink++; }
    if (a > 0) {
      const w = a / 255;
      rs += d[p] * w; gs += d[p + 1] * w; bs += d[p + 2] * w; aw += w;
    }
  }

  // 1px 収縮して「輪郭に占められている割合」＝ 線の細さを測る
  let eroded = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (mask[i] && mask[i - 1] && mask[i + 1] && mask[i - W] && mask[i + W]) eroded++;
    }
  }
  const thinRatio = ink ? Math.min(1, (ink - eroded) / ink) : 1;

  // 平均線幅（正規化幅基準）→ 96px サムネ換算
  const strokeNorm = thinRatio > 0 ? 2 / thinRatio : W;
  const strokeAtThumb = strokeNorm * (96 / W);

  // サムネイル残存率
  const s0 = solidity(norm) || 1;
  const survival = Math.min(1, solidity(scaleTo(base, 96)) / s0);
  const survival200 = Math.min(1, solidity(scaleTo(base, 200)) / s0);

  // コントラスト
  const r = aw ? rs / aw : 0, g = aw ? gs / aw : 0, b = aw ? bs / aw : 0;
  const L = relLum(r, g, b);
  const cWhite = 1.05 / (L + 0.05);
  const cBlack = (L + 0.05) / 0.05;

  // 総合判定
  let level, message;
  if (survival >= 0.80 && thinRatio <= 0.35) {
    level = 'ok';
    message = '電子書店のサムネイルサイズでも形が保たれます。モノクロ・小サイズともに問題は見つかりませんでした。';
  } else if (survival >= 0.60 && thinRatio <= 0.60) {
    level = 'warn';
    message = '細い部分が縮小でやや潰れます。装飾線や副題まわりを 1〜2 割太らせるか、サムネ用に簡略版を別に用意することを勧めます。';
  } else {
    level = 'ng';
    message = '96px 相当まで縮小すると細部が消えます。このままでは電子書店の一覧で読めません。線幅の底上げ、または要素を減らしたサムネ専用版が必要です。';
  }

  return {
    level, message,
    survival, survival200, thinRatio,
    strokeAtThumb, cWhite, cBlack,
    inkColor: `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`,
    coverage: ink / (W * H),
    size: { w: base.width, h: base.height },
  };
}

/* ==========================================================================
   4. ZIP 書き出し（無圧縮 store 方式・依存ライブラリなし）
   ========================================================================== */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** files: [{ name, data: Uint8Array }] → Blob */
function buildZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.data);
    const size = f.data.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const v = new DataView(lh.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);        // version needed
    v.setUint16(6, 0x0800, true);    // UTF-8 ファイル名フラグ
    v.setUint16(8, 0, true);         // 無圧縮
    v.setUint16(10, 0, true);        // time
    v.setUint16(12, 0, true);        // date
    v.setUint32(14, crc, true);
    v.setUint32(18, size, true);
    v.setUint32(22, size, true);
    v.setUint16(26, nameBytes.length, true);
    v.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    parts.push(lh, f.data);
    central.push({ nameBytes, crc, size, offset });
    offset += lh.length + size;
  }

  const cd = [];
  let cdSize = 0;
  for (const c of central) {
    const h = new Uint8Array(46 + c.nameBytes.length);
    const v = new DataView(h.buffer);
    v.setUint32(0, 0x02014b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 20, true);
    v.setUint16(8, 0x0800, true);
    v.setUint16(10, 0, true);
    v.setUint16(12, 0, true);
    v.setUint16(14, 0, true);
    v.setUint32(16, c.crc, true);
    v.setUint32(20, c.size, true);
    v.setUint32(24, c.size, true);
    v.setUint16(28, c.nameBytes.length, true);
    v.setUint16(30, 0, true);
    v.setUint16(32, 0, true);
    v.setUint16(34, 0, true);
    v.setUint16(36, 0, true);
    v.setUint32(38, 0, true);
    v.setUint32(42, c.offset, true);
    h.set(c.nameBytes, 46);
    cd.push(h);
    cdSize += h.length;
  }

  const eocd = new Uint8Array(22);
  const v = new DataView(eocd.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, central.length, true);
  v.setUint16(10, central.length, true);
  v.setUint32(12, cdSize, true);
  v.setUint32(16, offset, true);

  return new Blob([...parts, ...cd, eocd], { type: 'application/zip' });
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ==========================================================================
   5. 納品バリエーションの定義
   ========================================================================== */

const VARIANTS = [
  {
    dir: '01_カラー', suffix: 'color', label: 'カラー（原本）', bg: 'check',
    note: '透過PNG。等倍・1/2・1/4 の3サイズを書き出します。',
    scales: [1, 0.5, 0.25],
    make: b => b,
  },
  {
    dir: '02_モノクロ', suffix: 'gray', label: 'グレースケール', bg: 'check',
    note: '色数を落とした確認用。透過を保持。',
    scales: [1],
    make: b => grayscale(b),
  },
  {
    dir: '02_モノクロ', suffix: 'mono1bit', label: '1bit モノクロ', bg: 'light',
    note: '本誌モノクロ掲載を想定した二値化。中間調が飛ぶので形の破綻がすぐ分かります。',
    scales: [1],
    make: b => bitonal(b),
  },
  {
    dir: '03_白版・黒版', suffix: 'white', label: '白版', bg: 'dark',
    note: '濃い色のカバーや帯に乗せる用途。',
    scales: [1],
    make: b => tint(b, '#ffffff'),
  },
  {
    dir: '03_白版・黒版', suffix: 'black', label: '黒版', bg: 'light',
    note: '明るい背景・モノクロ資料用。',
    scales: [1],
    make: b => tint(b, '#000000'),
  },
  {
    dir: '04_フチ付き', suffix: 'outline-white', label: '白フチ付き', bg: 'dark',
    note: '情報量の多いイラストの上に乗せる用。フチの分だけ天地左右が広がります。',
    scales: [1],
    make: (b, o) => outline(b, o, '#ffffff'),
  },
  {
    dir: '04_フチ付き', suffix: 'outline-black', label: '黒フチ付き', bg: 'light',
    note: '明るい背景で輪郭を締める用。',
    scales: [1],
    make: (b, o) => outline(b, o, '#000000'),
  },
];

const THUMB_EXPORT = [400, 200, 96];

const sanitize = s =>
  (s || 'logo').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 60) || 'logo';

/* ==========================================================================
   6. 画面描画
   ========================================================================== */

function card(canvasEl, name, desc, bgClass, extra) {
  const el = document.createElement('div');
  el.className = 'card';
  const stage = document.createElement('div');
  stage.className = `stage ${bgClass}`;
  stage.appendChild(canvasEl);
  const meta = document.createElement('div');
  meta.className = 'meta';
  const txt = document.createElement('div');
  txt.className = 'txt';
  txt.innerHTML = `<div class="name"></div><div class="desc"></div>`;
  $('.name', txt).textContent = name;
  $('.desc', txt).textContent = desc;
  meta.appendChild(txt);
  if (extra) meta.appendChild(extra);
  el.append(stage, meta);
  return el;
}

/** カードに入れる用の複製。表示サイズは CSS（ステージ高）側で揃える */
const forCard = src => cloneCanvas(src);

function renderCheck() {
  const box = $('#check-body');
  const base = state.base;
  const rep = state.report;
  box.innerHTML = '';

  const pct = v => Math.round(v * 100) + ' %';
  const lv = (good, warn) => v => (v >= good ? 'ok' : v >= warn ? 'warn' : 'ng');

  // --- 総合判定 ---
  const verdictLabel = { ok: '合格', warn: '注意', ng: '危険' }[rep.level];
  const v = document.createElement('div');
  v.className = `verdict ${rep.level}`;
  v.innerHTML = `<div class="badge"></div><div class="msg"></div>`;
  $('.badge', v).textContent = verdictLabel;
  $('.msg', v).textContent = rep.message;
  box.appendChild(v);

  // --- 総合スコア（100点満点）---
  const score = computeScore(rep);
  const scoreLevel = score.total >= 85 ? 'ok' : score.total >= 60 ? 'warn' : 'ng';
  const sc = document.createElement('div');
  sc.className = `scorecard ${scoreLevel}`;
  sc.innerHTML = `
    <div class="scorecard-head">
      <div class="scorecard-num"><span class="n"></span><span class="max">/ 100点</span></div>
      <div class="scorecard-bar"><div class="scorecard-fill"></div></div>
    </div>
    <div class="scorecard-lists">
      <div class="scorecard-col good">
        <h3>👍 評価できる点</h3>
        <ul></ul>
      </div>
      <div class="scorecard-col improve">
        <h3>📝 改善点</h3>
        <ul></ul>
      </div>
    </div>`;
  $('.scorecard-num .n', sc).textContent = score.total;
  $('.scorecard-fill', sc).style.width = score.total + '%';
  $('.scorecard-col.good ul', sc).append(...score.good.map(t => { const li = document.createElement('li'); li.textContent = t; return li; }));
  $('.scorecard-col.improve ul', sc).append(...score.improve.map(t => { const li = document.createElement('li'); li.textContent = t; return li; }));
  box.appendChild(sc);

  // --- 数値（タップで各項目の説明を表示）---
  const strokeLevel = rep.strokeAtThumb >= 1.5 ? 'ok' : rep.strokeAtThumb >= 1.0 ? 'warn' : 'ng';
  const metrics = [
    ['survival96', 'サムネ残存率 (96px)', pct(rep.survival), '縮小しても濃さを保った線の割合。80% 以上が目安。', lv(0.8, 0.6)(rep.survival)],
    ['survival200', 'サムネ残存率 (200px)', pct(rep.survival200), '単行本一覧・検索結果でよく使われる幅。', lv(0.85, 0.7)(rep.survival200)],
    ['stroke96', '96px 時の平均線幅', rep.strokeAtThumb.toFixed(2) + ' px', '1px を切ると線が消えはじめます。', strokeLevel],
    ['contrastWhite', '白背景コントラスト', rep.cWhite.toFixed(1) + ' : 1', '平均インク色と白との比。4.5 以上が目安。', lv(4.5, 3)(rep.cWhite)],
    ['contrastBlack', '黒背景コントラスト', rep.cBlack.toFixed(1) + ' : 1', '濃色カバーに乗せたときの比。', lv(4.5, 3)(rep.cBlack)],
    ['size', '原本サイズ', `${rep.size.w}×${rep.size.h}`, `平均インク色 ${rep.inkColor}`, ''],
  ];
  const mg = document.createElement('div');
  mg.className = 'metrics';
  for (const [key, k, val, n, cls] of metrics) {
    const m = document.createElement('button');
    m.type = 'button';
    m.className = `metric ${cls}`;
    m.innerHTML = `<div class="k"></div><div class="v"></div><div class="n"></div><div class="tap">詳しく見る ›</div>`;
    $('.k', m).textContent = k;
    $('.v', m).textContent = val;
    $('.n', m).textContent = n;
    m.onclick = () => openMetricModal(key);
    mg.appendChild(m);
  }
  box.appendChild(mg);

  const section = (title, note) => {
    const h = document.createElement('div');
    h.className = 'section-title';
    h.textContent = title;
    box.appendChild(h);
    if (note) {
      const p = document.createElement('div');
      p.className = 'section-note';
      p.textContent = note;
      box.appendChild(p);
    }
  };

  // --- A. 電子書店 実寸サムネイル ---
  section('電子書店 実寸サムネイル',
    '下の画像は原寸表示です（ディスプレイの拡大率により多少前後します）。この大きさで作品名が読めるかを見てください。');
  const row = document.createElement('div');
  row.className = 'actual-row';
  for (const w of STORE_SIZES) {
    for (const [bgCls, bgName] of [['light', '白背景'], ['dark', '濃色背景']]) {
      const c = scaleTo(base, w);
      c.style.width = w + 'px';
      const wrap = document.createElement('div');
      wrap.className = 'actual';
      const stage = document.createElement('div');
      stage.className = `stage ${bgCls}`;
      stage.appendChild(c);
      const cap = document.createElement('div');
      cap.className = 'cap';
      cap.textContent = `${w}px / ${bgName}`;
      wrap.append(stage, cap);
      row.appendChild(wrap);
    }
  }
  box.appendChild(row);

  const p = scaleTo(base, Math.min(PREVIEW_W, base.width));
  const onBusy = src => onBackground(
    src, busyBackground(Math.round(src.width * 1.16), Math.round(src.height * 1.16)), 0.08);

  // --- B. 印刷・配信シミュレーション（4枚 = 2列でも4列でも端が揃う）---
  section('印刷・配信シミュレーション',
    '本誌モノクロ掲載や、ストア側の再圧縮でどう崩れるかを再現します。');
  const gridB = document.createElement('div');
  gridB.className = 'grid cols-4';
  gridB.appendChild(card(forCard(grayscale(p)), 'グレースケール', '色を落とした状態', 'check'));
  gridB.appendChild(card(forCard(bitonal(p)), '1bit モノクロ', '本誌掲載想定・中間調なし', 'light'));
  gridB.appendChild(card(forCard(blurCanvas(scaleTo(base, 200), 1.6)), '細目テスト', '目を細めた状態。塊として読めるか', 'light'));

  // JPEG 劣化だけは非同期。先に枠を置いて、列の並びがずれないようにする
  const jpegSlot = card(mkCanvas(1, 1), 'JPEG 圧縮劣化', '320px / 品質25% 相当', 'light');
  gridB.appendChild(jpegSlot);
  box.appendChild(gridB);

  canvasToBlob(onBackground(scaleTo(base, 320), '#ffffff', 0.1), 'image/jpeg', 0.25)
    .then(b => loadImage(URL.createObjectURL(b)))
    .then(img => {
      const c = mkCanvas(img.naturalWidth, img.naturalHeight);
      ctxOf(c).drawImage(img, 0, 0);
      $('.stage', jpegSlot).replaceChildren(c);
    })
    .catch(() => { /* 劣化プレビューは失敗しても致命的ではない */ });

  // --- C. 背景差し替え（6枚 = 2列でも3列でも端が揃う）---
  section('背景差し替え', '帯・カバー・表紙イラストに乗せたときの見え方。');
  const oPx = Math.max(1, p.width * opts.outlineRatio / 100);
  const oPct = `フチ ${opts.outlineRatio.toFixed(1)}%`;
  const gridC = document.createElement('div');
  gridC.className = 'grid cols-3';
  gridC.appendChild(card(forCard(p), '白背景', '#ffffff', 'light'));
  gridC.appendChild(card(forCard(p), '黒背景', '#12121a', 'dark'));
  gridC.appendChild(card(forCard(p), '中間グレー', '#808080 / 明度が近いと沈みます', 'gray'));
  gridC.appendChild(card(onBusy(p), '情報量の多い背景', 'フチなしで成立するかの確認', 'dark'));
  gridC.appendChild(card(onBusy(outline(p, oPx, '#ffffff')), '同上 + 白フチ', oPct, 'dark'));
  gridC.appendChild(card(onBusy(outline(p, oPx, '#000000')), '同上 + 黒フチ', oPct, 'dark'));
  box.appendChild(gridC);

  box.hidden = false;
  $('#empty-check').style.display = 'none';
}

function renderKit() {
  const box = $('#kit-body');
  box.innerHTML = '';

  const h = document.createElement('div');
  h.className = 'section-title';
  h.textContent = `納品セット（基準幅 ${opts.exportW}px）`;
  box.appendChild(h);

  const n = document.createElement('div');
  n.className = 'section-note';
  const total = VARIANTS.reduce((s, v) => s + v.scales.length, 0)  // 各バリエーション
    + THUMB_EXPORT.length                                          // サムネイル
    + 3                                                            // 確認用カンプ
    + 1                                                            // 視認性レポート
    + (state.svgText ? 1 : 0);                                     // SVG 原本
  n.textContent = `合計 ${total} ファイルをフォルダ分けして書き出します。個別に保存することもできます。`;
  box.appendChild(n);

  const grid = document.createElement('div');
  grid.className = 'grid cols-4';   // 8枚 = 2列でも4列でも端が揃う
  const p = scaleTo(state.base, Math.min(PREVIEW_W, state.base.width));
  const previewOutline = Math.max(1, p.width * opts.outlineRatio / 100);

  for (const spec of VARIANTS) {
    const made = spec.make(p, previewOutline);
    const btn = document.createElement('button');
    btn.className = 'btn mini';
    btn.textContent = 'PNG';
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const full = scaleTo(state.base, opts.exportW);
        const o = Math.max(1, opts.exportW * opts.outlineRatio / 100);
        const blob = await canvasToBlob(spec.make(full, o), 'image/png');
        download(blob, `${sanitize(state.name)}_${spec.suffix}_${opts.exportW}.png`);
      } catch (e) {
        showWarn(e);
      } finally {
        btn.disabled = false;
      }
    };
    grid.appendChild(card(forCard(made), spec.label, spec.note, spec.bg, btn));
  }

  // サムネイル
  const tw = THUMB_EXPORT.map(s => `${s}px`).join(' / ');
  grid.appendChild(card(scaleTo(state.base, 200), 'サムネイル', `${tw} を別途書き出します`, 'light'));

  box.appendChild(grid);
  box.hidden = false;
  $('#empty-kit').style.display = 'none';
}

/* ==========================================================================
   7. ZIP 一括書き出し
   ========================================================================== */

function reportText(rep) {
  const pct = v => (v * 100).toFixed(0) + '%';
  return '﻿' + [
    '視認性チェック レポート',
    '==========================================',
    `対象            : ${state.name}`,
    `原本サイズ      : ${rep.size.w} x ${rep.size.h} px`,
    `平均インク色    : ${rep.inkColor}`,
    '',
    `総合判定        : ${{ ok: '合格', warn: '注意', ng: '危険' }[rep.level]}`,
    `${rep.message}`,
    '',
    '--- 数値 ---------------------------------',
    `サムネ残存率 (96px)   : ${pct(rep.survival)}   （目安 80% 以上）`,
    `サムネ残存率 (200px)  : ${pct(rep.survival200)}   （目安 85% 以上）`,
    `96px 時の平均線幅     : ${rep.strokeAtThumb.toFixed(2)} px （1px を切ると消えはじめます）`,
    `細線率                : ${pct(rep.thinRatio)}`,
    `白背景コントラスト    : ${rep.cWhite.toFixed(2)} : 1`,
    `黒背景コントラスト    : ${rep.cBlack.toFixed(2)} : 1`,
    '',
    '--- 書き出し設定 -------------------------',
    `基準幅   : ${opts.exportW} px`,
    `フチ太さ : ${opts.outlineRatio.toFixed(1)} %  (= ${Math.round(opts.exportW * opts.outlineRatio / 100)} px)`,
    `前処理   : 余白トリム ${opts.trim ? 'あり' : 'なし'} / 白地抜き ${opts.keyWhite ? `あり (閾値 ${opts.keyTh})` : 'なし'}`,
    '',
    '生成: 漫画ロゴ 納品キット & 視認性チェッカー',
  ].join('\r\n');
}

async function exportZip() {
  const btn = $('#btn-zip');
  const bar = $('#exportbar');
  btn.disabled = true;
  hideWarn();

  try {
    const name = sanitize(state.name);
    const W = opts.exportW;
    const o = Math.max(1, W * opts.outlineRatio / 100);
    const base = scaleTo(state.base, W);
    const files = [];
    const enc = new TextEncoder();

    const push = async (path, canvas, type = 'image/png', q) => {
      const blob = await canvasToBlob(canvas, type, q);
      files.push({ name: path, data: new Uint8Array(await blob.arrayBuffer()) });
    };

    let done = 0;
    const totalSteps = VARIANTS.reduce((s, v) => s + v.scales.length, 0) + THUMB_EXPORT.length + 3;
    const tick = () => { bar.textContent = `書き出し中… ${++done} / ${totalSteps}`; };

    // 各バリエーション
    for (const spec of VARIANTS) {
      const made = spec.make(base, o);
      for (const s of spec.scales) {
        const c = s === 1 ? made : scaleTo(made, made.width * s);
        await push(`${name}/${spec.dir}/${name}_${spec.suffix}_${c.width}.png`, c);
        tick();
        await new Promise(r => setTimeout(r, 0));   // UI を固めない
      }
    }

    // サムネイル
    for (const s of THUMB_EXPORT) {
      await push(`${name}/05_サムネイル/${name}_thumb_${s}.png`, scaleTo(state.base, s));
      tick();
    }

    // 確認用カンプ
    await push(`${name}/06_確認用/${name}_on-white.jpg`,
      onBackground(scaleTo(state.base, 1200), '#ffffff', 0.1), 'image/jpeg', 0.92);
    tick();
    await push(`${name}/06_確認用/${name}_on-black.jpg`,
      onBackground(scaleTo(state.base, 1200), '#12121a', 0.1), 'image/jpeg', 0.92);
    tick();
    const b12 = scaleTo(state.base, 1200);
    await push(`${name}/06_確認用/${name}_on-busy.jpg`,
      onBackground(b12, busyBackground(Math.round(b12.width * 1.2), Math.round(b12.height * 1.2)), 0.1),
      'image/jpeg', 0.92);
    tick();

    // レポートと SVG 原本
    files.push({ name: `${name}/視認性レポート.txt`, data: enc.encode(reportText(state.report)) });
    if (state.svgText) {
      files.push({ name: `${name}/${name}_original.svg`, data: enc.encode(state.svgText) });
    }

    bar.textContent = 'ZIP を作成中…';
    download(buildZip(files), `${name}_納品セット.zip`);
    bar.textContent = `完了：${files.length} ファイルを書き出しました。`;
  } catch (e) {
    bar.textContent = '';
    showWarn(e);
  } finally {
    btn.disabled = false;
  }
}

function showWarn(e) {
  const w = $('#warnbox');
  const isSecurity = e && (e.name === 'SecurityError' || /tainted|insecure/i.test(String(e.message)));
  w.textContent = isSecurity
    ? 'ブラウザのセキュリティ制限で画像を書き出せませんでした。フォルダ内で「python -m http.server」などのローカルサーバを起動し、http://localhost:8000 から開き直してください。'
    : `書き出しに失敗しました：${e && e.message ? e.message : e}`;
  w.classList.add('show');
  console.error(e);
}

const hideWarn = () => $('#warnbox').classList.remove('show');

/* ==========================================================================
   8. 読み込み
   ========================================================================== */

async function rasterizeSvg(text, targetW) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('SVG を解析できませんでした。');
  const svg = doc.documentElement;

  const num = a => {
    const v = svg.getAttribute(a);
    if (!v || v.includes('%')) return 0;
    const n = parseFloat(v);
    return isFinite(n) && n > 0 ? n : 0;
  };
  let w = num('width'), h = num('height');
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const hasVb = vb.length === 4 && vb.every(n => isFinite(n)) && vb[2] > 0 && vb[3] > 0;
  if ((!w || !h) && hasVb) { w = vb[2]; h = vb[3]; }
  if (!w || !h) { w = 1000; h = 1000; }
  if (!hasVb) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const s = targetW / w;
  const outW = Math.round(w * s), outH = Math.round(h * s);
  svg.setAttribute('width', String(outW));
  svg.setAttribute('height', String(outH));

  const url = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(url);
    const c = mkCanvas(outW, outH);
    ctxOf(c).drawImage(img, 0, 0, outW, outH);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function applyPreprocess() {
  let c = cloneCanvas(state.raw);
  if (opts.keyWhite) c = keyWhite(c, opts.keyTh);
  if (opts.trim) c = trim(c);
  state.base = c;
}

/** モバイルでは読み込み直後に結果までスクロールして、探す手間をなくす */
function revealResults() {
  if (!isMobile()) return;
  requestAnimationFrame(() => {
    document.querySelector('.tabs').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function refresh() {
  if (!state.raw) return;
  applyPreprocess();
  state.report = analyze(state.base);
  renderCheck();
  renderKit();
  $('#btn-zip').disabled = false;
  $('#chip-meta').textContent =
    `${state.srcType === 'svg' ? 'SVG' : 'ラスター'} · 原本 ${state.raw.width}×${state.raw.height} · 加工後 ${state.base.width}×${state.base.height}`;
}

async function loadFile(file) {
  hideWarn();
  $('#exportbar').textContent = '読み込み中…';
  try {
    const stem = file.name.replace(/\.[^.]+$/, '');
    if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') {
      const text = await file.text();
      state.svgText = text;
      state.srcType = 'svg';
      state.raw = await rasterizeSvg(text, 2400);
    } else {
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImage(url);
        const w = Math.min(img.naturalWidth || 1000, 4000);
        const c = mkCanvas(w, (img.naturalHeight || 1000) * (w / (img.naturalWidth || 1000)));
        ctxOf(c).drawImage(img, 0, 0, c.width, c.height);
        state.raw = c;
      } finally {
        URL.revokeObjectURL(url);
      }
      state.svgText = null;
      state.srcType = 'raster';
    }
    state.name = stem;
    $('#opt-name').value = stem;
    $('#chip-name').textContent = file.name;
    $('#chip').classList.add('show');
    $('#exportbar').textContent = '';
    refresh();
    revealResults();
  } catch (e) {
    $('#exportbar').textContent = '';
    showWarn(e);
  }
}

/* ==========================================================================
   9. 内蔵サンプル（合格 / 注意 / 危険 の 3 パターン）
   ========================================================================== */

/** 合格例：極太ゴシック＋ベタ帯。細い要素を一切持たせない */
function sampleOK() {
  const c = mkCanvas(1600, 640);
  const x = ctxOf(c);
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.lineJoin = 'round';
  x.lineCap = 'round';

  // 主題：塗りの外側を太い線で縁取りして、字画そのものを太らせる
  x.font = '900 235px "Yu Gothic UI", "Meiryo", "Hiragino Kaku Gothic ProN", sans-serif';
  x.strokeStyle = '#1a1005';
  x.lineWidth = 30;
  x.strokeText('鉄拳無双', 800, 235);

  const g = x.createLinearGradient(0, 110, 0, 360);
  g.addColorStop(0, '#ffe07a');
  g.addColorStop(0.55, '#ffa621');
  g.addColorStop(1, '#e2600d');
  x.fillStyle = g;
  x.fillText('鉄拳無双', 800, 235);

  // 副題：白ヌキのベタ帯（縮小しても塊として残る）
  x.fillStyle = '#b81228';
  x.fillRect(470, 400, 660, 104);
  x.fillStyle = '#ffffff';
  x.font = '800 58px "Yu Gothic UI", "Meiryo", sans-serif';
  x.fillText('TEKKEN MUSOU', 800, 454);

  return c;
}

/** 注意例：主題は太いが、装飾罫と副題が細い */
function sampleWarn() {
  const c = mkCanvas(1600, 640);
  const x = ctxOf(c);
  x.textAlign = 'center';
  x.textBaseline = 'middle';

  const g = x.createLinearGradient(0, 120, 0, 420);
  g.addColorStop(0, '#ffd15c');
  g.addColorStop(0.55, '#ff3b5c');
  g.addColorStop(1, '#8c1230');

  x.font = '900 210px "Yu Mincho", "Hiragino Mincho ProN", serif';
  x.fillStyle = g;
  x.fillText('蒼穹のカナリア', 800, 300);

  // 細い罫線（縮小で消える要素）
  x.strokeStyle = '#ff3b5c';
  x.lineWidth = 3;
  x.beginPath();
  x.moveTo(300, 430);
  x.lineTo(1300, 430);
  x.stroke();

  // 副題（細い）
  x.font = '400 46px "Yu Gothic UI", sans-serif';
  x.fillStyle = '#d8455f';
  x.fillText('S O U K Y U   N O   C A N A R I A', 800, 500);

  return c;
}

/** 危険例：細い明朝の輪郭線のみ＋細い飾り罫＋白地に対して低コントラストな箔色 */
function sampleNG() {
  const c = mkCanvas(1600, 640);
  const x = ctxOf(c);
  x.textAlign = 'center';
  x.textBaseline = 'middle';

  const ink = '#c9b083';   // 箔押し風の淡い金。白地だとコントラストが稼げない

  // 主題：塗らずに細い輪郭線だけで組む
  x.font = '200 195px "Yu Mincho", "Hiragino Mincho ProN", serif';
  x.strokeStyle = ink;
  x.lineWidth = 2.5;
  x.strokeText('月光の残響', 800, 265);

  // 細い飾り罫と角飾り
  x.lineWidth = 1.5;
  x.beginPath();
  x.moveTo(250, 128); x.lineTo(1350, 128);
  x.moveTo(250, 402); x.lineTo(1350, 402);
  for (const cx of [250, 1350]) {
    x.moveTo(cx, 128); x.lineTo(cx, 152);
    x.moveTo(cx, 402); x.lineTo(cx, 378);
  }
  x.stroke();

  // 細い小さな英字
  x.fillStyle = ink;
  x.font = '300 26px "Yu Gothic UI", sans-serif';
  x.fillText('G E K K O U   N O   Z A N K Y O U', 800, 470);

  return c;
}

const SAMPLES = {
  ok:   { name: 'sample_gokaku',  label: '内蔵サンプル：合格例（極太ゴシック）',       draw: sampleOK },
  warn: { name: 'sample_chui',    label: '内蔵サンプル：注意例（細い装飾線あり）',     draw: sampleWarn },
  ng:   { name: 'sample_kiken',   label: '内蔵サンプル：危険例（細線・低コントラスト）', draw: sampleNG },
};

function loadSample(id) {
  hideWarn();
  const s = SAMPLES[id];
  state.raw = s.draw();
  state.srcType = 'raster';
  state.svgText = null;
  state.name = s.name;
  $('#opt-name').value = state.name;
  $('#chip-name').textContent = s.label;
  $('#chip').classList.add('show');
  $$('.sample-group .btn').forEach(b => b.classList.toggle('on', b.dataset.sample === id));
  refresh();
  revealResults();
}

/* ==========================================================================
   10. 評価項目モーダル
   ========================================================================== */

let modalReturnFocus = null;

function openMetricModal(key) {
  const info = METRIC_INFO[key];
  const rep = state.report;
  if (!info || !rep) return;

  const rows = [];
  if (info.what) rows.push(['これは何か', info.what]);
  if (info.why) rows.push(['なぜ重要か', info.why]);
  if (info.how) rows.push(['計算方法', info.how]);
  if (info.target) rows.push(['目安', info.target]);

  const body = $('#modalBody');
  body.innerHTML = `
    <h2></h2>
    ${rows.map(([h]) => `<h3></h3><p></p>`).join('')}
  `;
  $('h2', body).textContent = info.title;
  const hs = $$('h3', body), ps = $$('p', body);
  rows.forEach(([h, t], i) => { hs[i].textContent = h; ps[i].textContent = t; });

  modalReturnFocus = document.activeElement;
  $('#modalOverlay').hidden = false;
  document.body.classList.add('modal-open');
  $('#modalClose').focus();
}

function closeMetricModal() {
  $('#modalOverlay').hidden = true;
  document.body.classList.remove('modal-open');
  if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus();
  modalReturnFocus = null;
}

/* ==========================================================================
   11. UI 配線
   ========================================================================== */

/** 折りたたんだ状態でも今の設定が分かるように、見出しへ要約を出す */
function updateSettingsHint() {
  const bits = [`基準幅 ${opts.exportW}px`, `フチ ${opts.outlineRatio.toFixed(1)}%`];
  if (!opts.trim) bits.push('トリムなし');
  if (opts.keyWhite) bits.push('白地抜き');
  $('#settings-hint').textContent = bits.join(' · ');
}

const isMobile = () => window.matchMedia('(max-width: 860px)').matches;

function bind() {
  const drop = $('#drop');
  const fileInput = $('#file');

  // 画面が狭いときは設定を畳んでおき、結果までのスクロールを減らす
  $('#settings').open = !isMobile();

  drop.onclick = () => fileInput.click();
  fileInput.onchange = e => {
    if (e.target.files[0]) loadFile(e.target.files[0]);
    e.target.value = '';   // 同じファイルを続けて選び直せるようにする
  };

  ['dragenter', 'dragover'].forEach(t =>
    drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('hot'); }));
  ['dragleave', 'drop'].forEach(t =>
    drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('hot'); }));
  drop.addEventListener('drop', e => {
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  // ページ全体へのドロップも受ける
  ['dragover', 'drop'].forEach(t =>
    document.addEventListener(t, e => {
      e.preventDefault();
      if (t === 'drop' && e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
    }));

  $$('.tab').forEach(t => {
    t.onclick = () => {
      $$('.tab').forEach(o => o.classList.toggle('active', o === t));
      $$('.pane').forEach(p => p.classList.toggle('active', p.id === t.dataset.pane));
    };
  });

  $('#opt-trim').onchange = e => {
    opts.trim = e.target.checked;
    updateSettingsHint();
    refresh();
  };

  $('#opt-key').onchange = e => {
    opts.keyWhite = e.target.checked;
    $('#field-key').hidden = !e.target.checked;
    updateSettingsHint();
    refresh();
  };

  $('#opt-key-th').oninput = e => {
    opts.keyTh = +e.target.value;
    $('#val-key').textContent = opts.keyTh;
  };
  $('#opt-key-th').onchange = () => refresh();

  $('#opt-w').oninput = e => {
    opts.exportW = +e.target.value;
    $('#val-w').textContent = `${opts.exportW} px`;
    updateSettingsHint();
  };
  $('#opt-w').onchange = () => { if (state.base) renderKit(); };

  $('#opt-o').oninput = e => {
    opts.outlineRatio = +e.target.value;
    $('#val-o').textContent = `${opts.outlineRatio.toFixed(1)} %`;
    updateSettingsHint();
  };
  $('#opt-o').onchange = () => { if (state.base) { renderCheck(); renderKit(); } };

  $('#opt-name').oninput = e => { state.name = e.target.value || 'logo'; };

  $('#btn-zip').onclick = exportZip;
  $$('.sample-group .btn').forEach(b => { b.onclick = () => loadSample(b.dataset.sample); });

  $('#modalClose').onclick = closeMetricModal;
  $('#modalOverlay').addEventListener('click', e => { if (e.target.id === 'modalOverlay') closeMetricModal(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#modalOverlay').hidden) closeMetricModal();
  });

  updateSettingsHint();
}

bind();
