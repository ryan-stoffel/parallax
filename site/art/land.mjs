// Works out the dots the globe shows as land, and writes assets/models/land.bin.
//
//   node art/land.mjs path/to/ne_110m_land.geojson
//
// The map is Natural Earth's 1:110m land, which is in the public domain (naturalearthdata.com):
// geojson/ne_110m_land.geojson of github.com/nvkelso/natural-earth-vector at commit
// ca96624a56bd078437bca8184e78163e5039ad19. It isn't in this repository.
//
// The dots are a spiral of DOTS points spread evenly over the sphere, so they don't bunch at the
// poles. The file holds the places in that spiral that are on land, as little-endian Uint16s, and
// src/globe.js works each out again with the same two lines as `place`.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const DOTS = 16000;
const SUM = "9e0729ee253ca7d7a5c4ae9395fb1902264c5377c52e224d13dd85010e2835d9";

const text = readFileSync(process.argv[2]);
const sum = createHash("sha256").update(text).digest("hex");
if (sum !== SUM) throw new Error(`not the map this was made from: ${sum}`);

const polygons = JSON.parse(text).features.flatMap(({ geometry: { type, coordinates } }) => (type === "Polygon" ? [coordinates] : coordinates));

/** Where point `i` is, as its height from -1 to 1 and its turn about the axis. */
const place = (i) => ({ up: 1 - (2 * i + 1) / DOTS, turn: i * Math.PI * (3 - Math.sqrt(5)) });

/** Whether a line east from the point crosses the ring an odd number of times. */
const inside = (ring, x, y) =>
  ring.reduce((odd, [ax, ay], i) => {
    const [bx, by] = ring[(i || ring.length) - 1];
    return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !odd : odd;
  }, false);

const land = [];
for (let i = 0; i < DOTS; i++) {
  const { up, turn } = place(i);
  const lat = (Math.asin(up) * 180) / Math.PI;
  const lon = ((((turn * 180) / Math.PI + 180) % 360) + 360) % 360 - 180;
  if (polygons.some(([edge, ...holes]) => inside(edge, lon, lat) && !holes.some((hole) => inside(hole, lon, lat)))) land.push(i);
}
const bytes = Buffer.alloc(land.length * 2);
land.forEach((i, n) => bytes.writeUInt16LE(i, n * 2));
writeFileSync(new URL("../assets/models/land.bin", import.meta.url), bytes);
console.log(`${land.length} of ${DOTS} dots are land`);
