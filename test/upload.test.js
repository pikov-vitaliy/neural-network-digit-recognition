import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { GLYPHS } from '../src/shared/glyphs.js';
import { normalizePixels } from '../src/shared/image.js';
import { extractInk, isOpaque, readPicture, toGray } from '../src/shared/upload.js';

/** A digit made of round-cornered cells: 1 inside the strokes, 0 outside. `height` is the share of the picture. */
function mask(label, { size = 256, width = size, height = 0.6, x = 0.5, y = 0.5, angle = 0 } = {}) {
  const cell = size * height / 7;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return Float32Array.from({ length: width * size }, (_, index) => {
    const px = index % width + 0.5 - x * width;
    const py = Math.floor(index / width) + 0.5 - y * size;
    const column = Math.floor((px * cosine + py * sine) / cell + 2.5);
    const row = Math.floor((-px * sine + py * cosine) / cell + 3.5);
    return Number(GLYPHS[label][row]?.[column] === '1');
  });
}

/** Noise that is the same on every run. */
function noise(seed = 7) {
  let state = seed;
  const uniform = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

function picture(count, gray, alpha = () => 1) {
  const rgba = new Uint8ClampedArray(count * 4);
  for (let index = 0; index < count; index += 1) {
    rgba.fill(Math.round(gray(index) * 255), index * 4, index * 4 + 3);
    rgba[index * 4 + 3] = Math.round(alpha(index) * 255);
  }
  return rgba;
}

/** How alike two inputs of the network are: 1 for the same picture. */
function likeness(a, b) {
  let product = 0, left = 0, right = 0;
  for (let index = 0; index < 256; index += 1) {
    product += a[index] * b[index];
    left += a[index] ** 2;
    right += b[index] ** 2;
  }
  return product / Math.sqrt(left * right || 1);
}

const paper = (digit, size = 256, width = size) => normalizePixels(digit, width, size);
const alike = (actual, digit, size, width, limit = 0.93) => {
  const value = likeness(actual, paper(digit, size, width));
  assert.ok(value >= limit, `likeness is ${value.toFixed(3)}, expected at least ${limit}`);
};

test('a photo with a shadow, grain and a pale pen gives the digit without the background', () => {
  const random = noise();
  for (const label of [0, 2, 4, 5, 8]) {
    const digit = mask(label, { angle: 0.08 });
    const rgba = picture(digit.length, (index) => {
      const shade = 0.82 - 0.35 * (index % 256) / 256 - 0.1 * index / digit.length;
      return shade * (1 - 0.55 * digit[index]) + 0.02 * random();
    });
    alike(readPicture(rgba, 256, 256).pixels, digit);
  }
});

test('a small digit in the corner of a large sheet is found', () => {
  const digit = mask(7, { height: 0.09, x: 0.86, y: 0.12 });
  alike(readPicture(picture(digit.length, (index) => 1 - 0.8 * digit[index]), 256, 256).pixels, digit, 256, 256, 0.88);
});

test('white chalk on a dark board and dark ink on light paper give the same input', () => {
  const digit = mask(3);
  const chalk = readPicture(picture(digit.length, (index) => 0.15 + 0.75 * digit[index]), 256, 256).pixels;
  const pen = readPicture(picture(digit.length, (index) => 0.9 - 0.75 * digit[index]), 256, 256).pixels;
  alike(chalk, digit);
  assert.ok(likeness(chalk, pen) > 0.999);
});

test('a digit on a transparent background is read whatever its colour and size', () => {
  for (const [size, limit] of [[256, 0.93], [16, 0.8]]) {
    const digit = mask(6, { size, height: size === 16 ? 0.875 : 0.6 });
    for (const colour of [1, 0]) {
      const { pixels } = readPicture(picture(digit.length, () => colour, (index) => digit[index]), size, size);
      alike(pixels, digit, size, size, limit);
    }
  }
});

test('a tight crop keeps the strokes even when they fill the frame', () => {
  for (const [label, height] of [[0, 1], [2, 1], [5, 1], [8, 1], [8, 1.1]]) {
    for (const [background, ink] of [[1, 0.1], [0, 0.9]]) {
      const digit = mask(label, { size: 280, width: 200, height });
      const rgba = picture(digit.length, (index) => background + (ink - background) * digit[index]);
      alike(readPicture(rgba, 200, 280).pixels, digit, 280, 200);
    }
  }
});

test('the digit is read from a sheet that lies on a dark table', () => {
  const digit = mask(4, { size: 300, height: 0.4, angle: 0.12 });
  const rgba = picture(digit.length, (index) => {
    const px = index % 300 - 150;
    const py = Math.floor(index / 300) - 150;
    const turnedX = px * Math.cos(0.12) + py * Math.sin(0.12);
    const turnedY = -px * Math.sin(0.12) + py * Math.cos(0.12);
    return Math.abs(turnedX) < 100 && Math.abs(turnedY) < 120 ? 0.88 - 0.7 * digit[index] : 0.12;
  });
  alike(readPicture(rgba, 300, 300).pixels, digit, 300, 300);
});

test('the digit is read from a sheet that takes a quarter of the picture', () => {
  const digit = mask(4, { height: 0.25 });
  const rgba = picture(digit.length, (index) => {
    const onSheet = Math.abs(index % 256 - 128) < 65 && Math.abs(Math.floor(index / 256) - 128) < 65;
    return onSheet ? 0.88 - 0.7 * digit[index] : 0.12;
  });
  alike(readPicture(rgba, 256, 256).pixels, digit);
});

test('a pale digit is read when the dark table shows along one edge', () => {
  const digit = mask(2, { height: 0.5 });
  alike(readPicture(picture(digit.length, (index) => (index % 256 < 12 ? 0.2 : 0.92 * (1 - 0.4 * digit[index]))), 256, 256).pixels, digit);
});

test('a pale digit is read beside a table that shows as a wedge or along two sides', () => {
  const digit = mask(5, { height: 0.5, y: 0.55 });
  const wedge = (x, y) => y < 30 * (1 - x / 256);
  const corner = (x, y) => x < 14 || y < 20;
  for (const isTable of [wedge, corner]) {
    const rgba = picture(digit.length, (index) => (
      isTable(index % 256, Math.floor(index / 256)) ? 0.15 : 0.9 * (1 - 0.3 * digit[index])));
    alike(readPicture(rgba, 256, 256).pixels, digit);
  }
});

test('a digit that stands along the edge is not given up for a pale stain', () => {
  const stroke = Float32Array.from({ length: 65536 }, (_, index) => {
    const x = index % 256;
    const y = Math.floor(index / 256);
    return Number(x < 24 && y > 30 && y < 226);
  });
  const rgba = picture(stroke.length, (index) => {
    const stain = Math.hypot(index % 256 - 150, Math.floor(index / 256) - 120) < 20;
    return 0.9 - 0.7 * stroke[index] - (stain ? 0.12 : 0);
  });
  alike(readPicture(rgba, 256, 256).pixels, stroke);
});

test('a pale pencil is read, a stain that is paler still is not', () => {
  const digit = mask(5);
  const drawn = (contrast) => readPicture(picture(digit.length, (index) => 0.9 - contrast * digit[index]), 256, 256).pixels;
  alike(drawn(0.12), digit);
  assert.ok(drawn(0.05).every((value) => value === 0));
});

test('a grainy photo of a pale digit is read', () => {
  const random = noise(3);
  const digit = mask(5);
  alike(readPicture(picture(digit.length, (index) => 0.75 - 0.15 * digit[index] + 0.05 * random()), 256, 256).pixels, digit);
});

test('a black speck does not outshine a pale digit', () => {
  const digit = mask(5);
  const rgba = picture(digit.length, (index) => {
    const x = index % 256;
    const y = Math.floor(index / 256);
    return x > 20 && x < 26 && y > 20 && y < 26 ? 0.02 : 0.9 - 0.25 * digit[index];
  });
  alike(readPicture(rgba, 256, 256).pixels, digit);
});

test('a digit that touches the edge is not given up for a speck', () => {
  const digit = mask(7, { y: 0.3 });
  const rgba = picture(digit.length, (index) => {
    const x = index % 256;
    const y = Math.floor(index / 256);
    return x >= 200 && x < 205 && y >= 200 && y < 205 ? 0.1 : 0.9 - 0.7 * digit[index];
  });
  assert.ok(digit.subarray(0, 256).includes(1), 'the digit touches the edge');
  alike(readPicture(rgba, 256, 256).pixels, digit);
});

test('a dark strip below a sheet in the shadow does not tilt the background', () => {
  const digit = mask(7, { height: 0.56, y: 0.41 });
  const rgba = picture(digit.length, (index) => (Math.floor(index / 256) >= 230 ? 0.2 : (0.88 - 0.17 * (index % 256) / 256) * (1 - 0.66 * digit[index])));
  alike(readPicture(rgba, 256, 256).pixels, digit);
});

test('the digit is read when the dark table shows along three edges', () => {
  const digit = mask(9, { height: 0.68, y: 0.45 });
  const rgba = picture(digit.length, (index) => {
    const x = index % 256;
    const y = Math.floor(index / 256);
    return x < 29 || x >= 210 || y >= 219 ? 0.2 : Math.min(1, 0.95 - 0.11 * x / 256 + 0.23 * y / 256) * (1 - 0.85 * digit[index]);
  });
  alike(readPicture(rgba, 256, 256).pixels, digit);
});

test('one thick chalk stroke is a digit, not a blank sheet', () => {
  const stroke = Float32Array.from({ length: 65536 }, (_, index) => Number(Math.abs(index % 256 - 128) < 60 && Math.abs(Math.floor(index / 256) - 128) < 118));
  alike(readPicture(picture(65536, (index) => 0.1 + 0.8 * stroke[index]), 256, 256).pixels, stroke);
});

test('the ink shown to the reader lies where the digit is in the picture', () => {
  const digit = mask(4, { height: 0.4, x: 0.6, y: 0.4 });
  const sheet = (index) => index % 256 > 40 && index % 256 < 240 && index > 256 * 10 && index < 256 * 236;
  const pictures = {
    'a plain sheet': (index) => 0.9 - 0.75 * digit[index],
    'a sheet on a dark table': (index) => (sheet(index) ? 0.88 - 0.7 * digit[index] : 0.12),
  };
  for (const [name, gray] of Object.entries(pictures)) {
    const { ink } = readPicture(picture(65536, gray), 256, 256);
    assert.equal(ink.length, 65536, name);
    const differs = ink.reduce((count, value, index) => count + Number((value >= 0.5) !== (digit[index] === 1)), 0);
    const strokes = digit.reduce((sum, value) => sum + value, 0);
    assert.ok(differs < strokes * 0.1, `${name}: ${differs} points differ, the strokes have ${strokes}`);
  }
  assert.equal(readPicture(picture(256, (index) => 1 - mask(4, { size: 16, height: 0.875 })[index]), 16, 16).ink, null, 'a 16×16 file goes to the network as it is');
});

test('a blank sheet stays blank: no digit appears from a speck, a shadow or grain', () => {
  const random = noise(11);
  const blank = {
    'one point a shade darker': (index) => (index === 30000 ? 254 / 255 : 1),
    'a shadow across the sheet': (index) => 0.9 - 0.5 * (index % 256) / 256,
    'fine grain': () => 0.7 + 0.02 * random(),
    'coarse grain': () => 0.6 + 0.09 * random(),
  };
  for (const [name, gray] of Object.entries(blank)) {
    const { pixels, ink } = readPicture(picture(65536, gray), 256, 256);
    assert.ok(pixels.every((value) => value === 0), `${name}: the input must be empty`);
    assert.ok(ink.every((value) => value === 0), `${name}: no ink must be shown`);
  }
  assert.ok(readPicture(picture(65536, () => 1, () => 0), 256, 256).pixels.every((value) => value === 0));
});

test('specks and a dark strip along the edge do not shift the digit', () => {
  const digit = mask(2, { height: 0.5 });
  const rgba = picture(digit.length, (index) => {
    const x = index % 256;
    const y = Math.floor(index / 256);
    const speck = (x > 20 && x < 24 && y > 20 && y < 24) || (x > 230 && x < 233 && y > 200 && y < 203);
    return x < 12 ? 0.2 : speck ? 0.2 : 0.92 - 0.75 * digit[index];
  });
  alike(readPicture(rgba, 256, 256).pixels, digit);
});

test('a saved example of the gallery gives exactly the numbers of the gallery', async () => {
  const manifest = JSON.parse(await readFile(new URL('../public/samples/manifest.json', import.meta.url), 'utf8'));
  const inputs = createHash('sha256');
  assert.equal(manifest.samples.length, 100);
  for (const sample of manifest.samples) {
    const bytes = Buffer.from(sample.pixels, 'base64');
    const rgba = new Uint8ClampedArray(1024).fill(255);
    bytes.forEach((value, index) => rgba.fill(value, index * 4, index * 4 + 3));
    const { pixels } = readPicture(rgba, 16, 16);
    const gallery = normalizePixels(Float32Array.from(bytes, (value) => value / 255), 16, 16);
    assert.deepEqual(pixels, gallery, sample.id);
    inputs.update(new Uint8Array(pixels.buffer));
  }
  // The same hundred inputs as version 1.1.0 computed them: 25,600 numbers of the type Float32.
  assert.equal(inputs.digest('hex'), 'aa4fd119af18e318dd1c82bb71d8c6b01fe9a56dad07f3db1d6fd4103f21bbd2');
});

test('brightness is counted from all three colours and from transparency', () => {
  const close = (actual, expected, name) => {
    assert.equal(actual.length, expected.length, name);
    expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) < 1e-6, `${name}, point ${index}: ${actual[index]}`));
  };
  const solid = Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  close(toGray(solid, 4), [0.2126, 0.7152, 0.0722, 1], 'colours (Rec. 709)');
  // The background is the opposite of the visible part: white behind black ink, black behind white ink.
  close(toGray(Uint8ClampedArray.from([0, 0, 0, 255, 0, 0, 0, 51, 0, 0, 0, 0]), 3), [0, 0.8, 1], 'black ink');
  close(toGray(Uint8ClampedArray.from([255, 255, 255, 255, 255, 255, 255, 51, 0, 0, 0, 0]), 3), [1, 0.2, 0], 'white ink');
});

test('a red and a blue pen are read as well as a black one', () => {
  const digit = mask(3);
  for (const pen of [[220, 30, 30], [30, 30, 200], [0, 0, 0]]) {
    const rgba = new Uint8ClampedArray(digit.length * 4).fill(255);
    digit.forEach((value, index) => { if (value) rgba.set(pen, index * 4); });
    alike(readPicture(rgba, 256, 256).pixels, digit);
  }
});

/** A picture where the dark strokes are upright rectangles [left, top, right, bottom]. */
function rectangles(strokes, width, height) {
  const ink = new Uint8Array(width * height);
  for (const [left, top, right, bottom] of strokes) {
    for (let y = top; y < bottom; y += 1) ink.fill(1, y * width + left, y * width + right);
  }
  return picture(ink.length, (index) => (ink[index] ? 0.2 : 0.9));
}

test('drawn digits give the numbers of a separate computation (test/support/photo-reference.py)', async () => {
  const pictures = JSON.parse(await readFile(new URL('./support/photo-reference.json', import.meta.url), 'utf8'));
  assert.equal(pictures.length, 10);
  for (const { name, width, height, strokes, rows } of pictures) {
    const { pixels } = readPicture(rectangles(strokes, width, height), width, height);
    rows.flat().forEach((value, index) => assert.ok(Math.abs(pixels[index] - value) < 0.03,
      `${name}: row ${Math.floor(index / 16)}, column ${index % 16} is ${pixels[index]}, expected ${value}`));
  }
});

test('a cell of a thin digit is the mean of the ink over the area of the cell', () => {
  for (const [width, height] of [[37, 51], [52, 41], [61, 100]]) {
    const strokes = [[30, 20, 32, 20 + height], [32, 40, 30 + width, 42], [28 + width, 42, 30 + width, 60]];
    const { pixels, ink } = readPicture(rectangles(strokes, 140, 140), 140, 140);
    const points = [...ink].map((value, index) => [index % 140, Math.floor(index / 140), value]);
    // The paler rim outside this box is not a part of the digit.
    const box = points.filter(([, , value]) => value > 0.12);
    const [left, top] = [0, 1].map((axis) => Math.min(...box.map((point) => point[axis])));
    const [wide, high] = [0, 1].map((axis) => Math.max(...box.map((point) => point[axis])) + 1 - [left, top][axis]);
    assert.ok(Math.abs(wide - width) <= 2 && Math.abs(high - height) <= 2, `the ink takes ${wide}×${high} points`);
    const step = Math.max(wide, high) / 12;
    const [columns, rows] = [Math.round(wide / step), Math.round(high / step)];
    // The common part of a point and a cell, one axis at a time.
    const common = (point, cell, size) => Math.max(0, Math.min(point + 1, (cell + 1) * size) - Math.max(point, cell * size));
    const cells = Array.from({ length: rows * columns }, (_, index) => points.reduce((sum, [x, y, value]) => sum +
      value * common(x - left, index % columns, wide / columns) * common(y - top, Math.floor(index / columns), high / rows), 0));
    const strongest = Math.max(...cells);
    const expected = cells.map((value) => Math.min(1, value / (0.8 * strongest)));
    const mass = expected.reduce((sum, value) => sum + value, 0);
    const middle = (coordinate) => expected.reduce((sum, value, index) => sum + value * coordinate(index), 0) / mass;
    const shiftX = Math.min(16 - columns, Math.round(7.5 - middle((index) => index % columns)));
    const shiftY = Math.min(16 - rows, Math.round(7.5 - middle((index) => Math.floor(index / columns))));
    pixels.forEach((value, index) => {
      const [x, y] = [index % 16 - shiftX, Math.floor(index / 16) - shiftY];
      const wanted = x >= 0 && x < columns && y >= 0 && y < rows ? expected[y * columns + x] : 0;
      assert.ok(Math.abs(value - wanted) < 1e-5, `${width}×${height}: row ${y}, column ${x} is ${value}, expected ${wanted}`);
    });
  }
});

test('a large zero is a closed ring of the same size and place in a line of any thickness', () => {
  // The digit takes 320×480 points: 8 columns and 12 rows, columns 4–11 and rows 2–13 of the field.
  const onRing = (column, row) => column >= 4 && column <= 11 && row >= 2 && row <= 13 &&
    (column === 4 || column === 11 || row === 2 || row === 13);
  for (const thick of [2, 3, 4, 8, 16, 40]) {
    for (const [left, top] of [[160, 80], [0, 0], [320, 160], [7, 151]]) {
      const [right, bottom] = [left + 320, top + 480];
      const { pixels } = readPicture(rectangles([[left, top, right, top + thick], [left, bottom - thick, right, bottom],
        [left, top, left + thick, bottom], [right - thick, top, right, bottom]], 640, 640), 640, 640);
      pixels.forEach((value, index) => {
        const [column, row] = [index % 16, Math.floor(index / 16)];
        const fits = onRing(column, row) ? value >= 0.5 && value <= 1 : value < 0.02;
        assert.ok(fits, `${thick} points at ${left}, ${top}: row ${row}, column ${column} is ${value}`);
      });
    }
  }
});

test('a long one is an unbroken stroke from top to bottom, upright and slanted', () => {
  for (const thick of [2, 3, 4, 8, 16, 40]) {
    for (const angle of [0, 0.2, -0.2]) {
      const stroke = (index) => {
        const x = index % 640 - 319.5;
        const y = Math.floor(index / 640) - 319.5;
        return Math.abs(x * Math.cos(angle) + y * Math.sin(angle)) < thick / 2 &&
          Math.abs(-x * Math.sin(angle) + y * Math.cos(angle)) < 240;
      };
      const { pixels } = readPicture(picture(409600, (index) => (stroke(index) ? 0.2 : 0.9)), 640, 640);
      const rows = Array.from({ length: 16 }, (_, row) => pixels.subarray(row * 16, row * 16 + 16));
      const name = `${thick} points, angle ${angle}`;
      const middles = rows.slice(2, 14).map((row, index) => {
        const mass = row.reduce((sum, value) => sum + value, 0);
        assert.ok(mass > 0.4 && mass < 3, `${name}: the ink of row ${index + 2} is ${mass}`);
        return row.reduce((sum, value, column) => sum + value * column, 0) / mass;
      });
      for (const row of [0, 1, 14, 15]) assert.ok(rows[row].every((value) => value === 0), `${name}: row ${row} is empty`);
      // The stroke moves by 12 rows × tan(angle) sideways, less at its cut ends.
      const lean = middles[0] - middles[11];
      assert.ok(Math.abs(lean - 11 * Math.tan(angle)) < 0.9, `${name}: the top is ${lean} columns to the right of the bottom`);
    }
  }
});

/** The table is darker than the pen; `isTable` gets the point of a 640×640 photo. */
const besideTable = (isTable, digit, pen = 0.63) => picture(409600, (index) => (
  isTable(index % 640, Math.floor(index / 640)) ? 0.16 : digit(index) ? pen : 0.9));
const TABLES = {
  'a strip on the left': (x) => x < 32,
  'a strip on the right': (x) => x >= 600,
  'a strip with a rough edge': (x, y) => x < (y % 40 < 20 ? 37 : 32),
  'a strip below': (x, y) => y >= 608,
  'a wedge': (x, y) => y < 70 * (1 - x / 640),
  'two sides': (x, y) => x < 40 || y < 50,
};

test('a small pale digit is found beside a table, and the table is not taken for it', () => {
  for (const [name, isTable] of Object.entries(TABLES)) {
    for (const [label, height] of [[7, 0.06], [7, 0.05], [2, 0.05], [8, 0.05]]) {
      const digit = mask(label, { size: 640, height, x: 0.6, y: 0.4 });
      const { pixels, ink } = readPicture(besideTable(isTable, (index) => digit[index]), 640, 640);
      let missed = 0, extra = 0, size = 0;
      ink.forEach((value, index) => {
        size += digit[index];
        if (digit[index] && value < 0.5) missed += 1;
        if (!digit[index] && value >= 0.5) extra += 1;
      });
      assert.ok(size > 200 && missed < size * 0.2 && extra < size * 0.2, `${name}, ${label}: ${missed} of ${size} points missed, ${extra} extra`);
      assert.ok(pixels.some((value) => value > 0.9), name);
    }
  }
});

test('a sheet without a digit beside a table is an empty sheet', () => {
  const specks = (index) => index % 640 > 100 && index % 80 < 8 && Math.floor(index / 640) % 160 < 8;
  const stain = (index) => Math.hypot(index % 640 - 300, Math.floor(index / 640) - 300) < 40;
  for (const [name, isTable] of Object.entries(TABLES)) {
    for (const [what, digit, pen] of [['a clean sheet', () => false], ['specks of 64 points', specks], ['a stain paler than a pencil', stain, 0.85]]) {
      const { pixels, ink } = readPicture(besideTable(isTable, digit, pen), 640, 640);
      assert.ok(pixels.every((value) => value === 0), `${name}, ${what}: the input must be empty`);
      assert.ok(ink.every((value) => value === 0), `${name}, ${what}: no ink must be shown`);
    }
  }
});

test('a digit that fills a tight crop is not taken for a table because of a speck beside it', () => {
  for (const label of [2, 5]) {
    const digit = mask(label, { size: 280, width: 200, height: 1 });
    const speck = (index) => Math.abs(index % 200 - 100) < 5 && Math.abs(Math.floor(index / 200) - 60) < 5;
    const clean = readPicture(picture(56000, (index) => (digit[index] ? 0.1 : 1)), 200, 280);
    const spotted = readPicture(picture(56000, (index) => (digit[index] || speck(index) ? 0.1 : 1)), 200, 280);
    alike(clean.pixels, digit, 280, 200);
    alike(spotted.pixels, digit, 280, 200);
  }
  // A one with a foot: only its rows show that a stroke stands between two parts of the sheet.
  const one = [[80, 0, 120, 260], [0, 260, 200, 300]];
  const { ink } = readPicture(rectangles([...one, [30, 100, 40, 110]], 200, 300), 200, 300);
  const clean = readPicture(rectangles(one, 200, 300), 200, 300).ink;
  for (const [x, y] of [[100, 5], [100, 130], [10, 290], [190, 290]]) {
    assert.deepEqual([ink[y * 200 + x], clean[y * 200 + x]], [1, 1], `the one has ink at ${x}, ${y}`);
  }
});

test('a digit in thick strokes goes to the network as it did before thin ones were reduced', () => {
  for (let label = 0; label <= 9; label += 1) {
    const digit = mask(label, { angle: 0.1, height: 0.5 });
    const { pixels, ink } = readPicture(picture(65536, (index) => 0.9 - 0.5 * digit[index]), 256, 256);
    assert.deepEqual(pixels, normalizePixels(ink, 256, 256), `digit ${label}`);
  }
  // A line of 41 points on a digit of 480: a cell takes 40.
  const line = readPicture(rectangles([[160, 80, 480, 121], [160, 519, 480, 560], [160, 121, 201, 519], [439, 121, 480, 519]], 640, 640), 640, 640);
  assert.deepEqual(line.pixels, normalizePixels(line.ink, 640, 640));
});

test('only an opaque 16×16 file goes to the network as it is', () => {
  const five = mask(5, { size: 16, height: 0.875 });
  const strokes = five.reduce((sum, value) => sum + value, 0);
  assert.equal(isOpaque(picture(256, () => 1)), true);
  for (const at of [0, 255]) assert.equal(isOpaque(picture(256, () => 1, (index) => (index === at ? 254 / 255 : 1))), false);
  for (const colour of [1, 0]) {
    const { pixels, ink } = readPicture(picture(256, () => colour, (index) => five[index] * 30 / 255), 16, 16);
    assert.equal(ink.length, 256);
    const active = pixels.filter((value) => value > 0.5).length;
    assert.ok(active > strokes * 0.5 && active < strokes * 1.5, `${active} active cells, the glyph has ${strokes}`);
  }
});

test('wrong sizes are refused', () => {
  assert.throws(() => toGray(new Uint8ClampedArray(8), 3), /RGBA length must match/);
  assert.throws(() => extractInk(new Uint8ClampedArray(4), 0, 1), /size must be positive/);
});
