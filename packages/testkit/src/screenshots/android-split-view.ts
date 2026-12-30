import assert from "node:assert/strict";
import { glob, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";

// Maestro can see the selected chat but not the width of the draggable list. Find a
// continuous vertical edge across the body without assuming a color or a fixed density.
function divider(image: PNG) {
  const { width, height, data } = image;
  const top = Math.floor(height * 0.15);
  const end = Math.floor(height * 0.9);
  for (let x = Math.floor(width * 0.15); x < width * 0.8; x++) {
    let edges = 0;
    for (let y = top; y < end; y += 4) {
      const offset = (y * width + x) * 4;
      if (data.readUInt32LE(offset) !== data.readUInt32LE(offset - 4)) edges++;
    }
    if (edges * 4 > (end - top) * 0.8) return x;
  }
  return null;
}

export async function checkSplitView(report: string) {
  const positions = [];
  for (const frame of ["32-split-switched", "33-split-list-hidden", "34-split-list-widened"]) {
    const matches = [];
    const pattern = `debug/split-view/*/takeScreenshot/${frame}.png`;
    for await (const file of glob(pattern, { cwd: report })) matches.push(file);
    assert.equal(matches.length, 1, `Missing or ambiguous split view frame ${frame}`);
    const image = PNG.sync.read(await readFile(path.join(report, matches[0]!)));
    positions.push({ frame, width: image.width, height: image.height, divider: divider(image) });
  }
  await writeFile(path.join(report, "split-view.json"), JSON.stringify(positions, null, 2));
  const [before, hidden, after] = positions.map((position) => position.divider);
  assert.equal(new Set(positions.map(({ width, height }) => `${width}x${height}`)).size, 1);
  assert.equal(hidden, null, "The list must collapse");
  assert.ok(
    before != null && after != null && after > before,
    "Dragging right must widen the list",
  );
}
