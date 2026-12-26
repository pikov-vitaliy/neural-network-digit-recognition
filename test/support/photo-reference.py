"""What the network must get from a few drawn pictures, computed without the code of the project.

    python test/support/photo-reference.py > test/support/photo-reference.json

A digit is a set of upright rectangles that do not overlap: [left, top, right, bottom] in points of the picture.
The rules, taken from the description of the input and not from the program:
- the longer side of the digit becomes 12 cells, the other side keeps the proportion;
- a cell gets the share of its area that the strokes cover, in exact fractions;
- full ink begins at 0.8 of the best covered cell;
- the centre of mass goes to the centre of the 16x16 field.
Strokes of the thick pictures fill whole cells, so any honest way to reduce them gives the same numbers.
"""
import json
import sys
from fractions import Fraction
from math import floor

SIDE = 16
PICTURES = {
    "a zero in a line of 8 points": (640, 640, [[160, 80, 480, 88], [160, 552, 480, 560], [160, 88, 168, 552], [472, 88, 480, 552]]),
    "a seven in a line of 4 points": (640, 640, [[200, 100, 520, 104], [516, 104, 520, 300], [300, 300, 520, 304], [300, 304, 304, 580]]),
    "a two in a line of 3 points, far from the centre": (640, 480, [
        [10, 12, 170, 15], [167, 15, 170, 120], [10, 120, 170, 123], [10, 123, 13, 249], [10, 249, 170, 252]]),
    "a one of 6 points in width": (640, 640, [[317, 70, 323, 550]]),
    "a four in strokes of 16 points": (640, 640, [[180, 100, 196, 340], [196, 324, 420, 340], [404, 100, 420, 324], [404, 340, 420, 580]]),
    # 251 by 467 points: the borders of the cells fall inside the points of the picture.
    "a four in a line of 9 points": (640, 640, [[101, 67, 110, 341], [110, 332, 343, 341], [343, 67, 352, 534]]),
    # Its middle stroke lies between the points that a reduction by separate points looks at.
    "a five of 36 points in the corner of the frame": (640, 640, [
        [320, 160, 640, 196], [320, 196, 356, 382], [320, 382, 640, 418], [604, 418, 640, 604], [320, 604, 640, 640]]),
    # Cells of a broken size: many points belong to two of them.
    "a small four in a line of 9 points": (360, 360, [[40, 30, 49, 146], [49, 137, 182, 146], [182, 30, 191, 240]]),
    "a seven in strokes of 80 points": (640, 640, [[160, 80, 480, 160], [400, 160, 480, 560]]),
    "a five in strokes of 40 points": (640, 640, [
        [200, 80, 440, 120], [200, 120, 240, 280], [200, 280, 440, 320], [400, 320, 440, 520], [200, 520, 440, 560]]),
}


def nearest(value):
    if (value - Fraction(1, 2)).denominator == 1:
        sys.exit(f"{value} lies exactly between two cells, choose another picture")
    return floor(value + Fraction(1, 2))


def cells_of(strokes):
    left, top = min(s[0] for s in strokes), min(s[1] for s in strokes)
    wide, high = max(s[2] for s in strokes) - left, max(s[3] for s in strokes) - top
    longer = max(wide, high)
    columns, rows = max(1, nearest(Fraction(12 * wide, longer))), max(1, nearest(Fraction(12 * high, longer)))

    def common(low, high_, start, size, count, index):
        begin, end = start + Fraction(size * index, count), start + Fraction(size * (index + 1), count)
        return max(Fraction(0), min(Fraction(high_), end) - max(Fraction(low), begin))

    cover = [[sum(common(s[0], s[2], left, wide, columns, x) * common(s[1], s[3], top, high, rows, y) for s in strokes)
              for x in range(columns)] for y in range(rows)]
    full = max(map(max, cover)) * Fraction(4, 5)
    return [[min(Fraction(1), value / full) for value in row] for row in cover]


def network_input(strokes):
    cells = cells_of(strokes)
    mass = sum(map(sum, cells))
    x = sum(value * column for row in cells for column, value in enumerate(row)) / mass
    y = sum(value * line for line, row in enumerate(cells) for value in row) / mass
    middle = Fraction(SIDE - 1, 2)
    # A digit one cell wide always lies between columns 7 and 8 and goes to the right one.
    shift_x = max(0, min(SIDE - len(cells[0]), nearest(middle - x))) if len(cells[0]) > 1 else 8
    shift_y = max(0, min(SIDE - len(cells), nearest(middle - y)))
    field = [[0.0] * SIDE for _ in range(SIDE)]
    for line, row in enumerate(cells):
        for column, value in enumerate(row):
            field[line + shift_y][column + shift_x] = round(float(value), 4)
    return field


sys.stdout.reconfigure(newline="\n")
pictures = []
for name, (width, height, strokes) in PICTURES.items():
    rows = ",\n".join("    " + json.dumps(row) for row in network_input(strokes))
    pictures.append(f'  {{"name": {json.dumps(name)}, "width": {width}, "height": {height}, "strokes": {json.dumps(strokes)},\n   "rows": [\n{rows}]}}')
print("[\n" + ",\n".join(pictures) + "\n]")
