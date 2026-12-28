// The light every scene stands in: a dark room with softboxes around it. art/models.py's `studio` has the
// same ones, and renders them to art/models/studio.hdr. They are flat panels that only shine, so the page
// draws them itself instead of downloading that, and test/models.test.mjs holds the two together.
import { Camera, HalfFloatType, Mesh, PlaneGeometry, PMREMGenerator, ShaderMaterial, Vector3, WebGLRenderTarget } from "three";

const [WHITE, COOL, BLUE] = [[1, 0.98, 0.96], [0.74, 0.83, 1], [0.05, 0.16, 1]];
export const DARK = [0.016, 0.02, 0.036];
/** Each one's middle, with z up, its width and height, its power and color, and how much of its width it takes to come up to full. */
export const BOXES = [
  [[-3, -4, 6.5], [6, 3], 8, WHITE, 0.35],
  [[0, 6, 5], [10, 1.1], 16, COOL, 0.35],
  [[0, 8, 1.3], [11, 1.4], 4, COOL, 0.35],
  [[-7, 1.5, 2.2], [1.2, 5], 9, COOL, 0.35],
  [[7, 1.5, 2.2], [1.2, 5], 9, COOL, 0.35],
  [[0, -6, -4.4], [9, 0.55], 5, COOL, 0.35],
  [[0, -6.6, -2.6], [10, 0.35], 2.2, COOL, 0.35],
  [[5, -5.5, 3.4], [1, 3.4], 3.5, COOL, 0.35],
  [[-6, 5, -1.5], [3, 3], 2.5, BLUE, 0.35],
  [[6, 5, -1.5], [3, 3], 2.5, BLUE, 0.35],
  [[0, 0, -6.5], [9, 6], 0.5, BLUE, 0.5],
];

/** The room as three.js takes it: filtered for every roughness. */
export function lightRoom(renderer) {
  const all = BOXES.map(([at, [wide, tall], power, color, fade]) => {
    // Each faces the middle of the room, upright.
    const middle = new Vector3(...at);
    const face = middle.clone().negate().normalize();
    const across = new Vector3(0, 0, 1).cross(face);
    if (across.lengthSq() < 1e-9) across.set(1, 0, 0);
    across.normalize();
    const up = face.clone().cross(across);
    return { middle, face, across: across.divideScalar(wide), up: up.divideScalar(tall), glow: new Vector3(...color).multiplyScalar(power), fade };
  });
  const list = (key) => ({ value: all.map((box) => box[key]) });
  const count = all.length;
  const material = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { middle: list("middle"), face: list("face"), across: list("across"), up: list("up"), glow: list("glow"), fade: list("fade") },
    vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = vec4(position, 1.); }",
    fragmentShader: `
      uniform vec3 middle[${count}], face[${count}], across[${count}], up[${count}], glow[${count}]; uniform float fade[${count}];
      varying vec2 at;
      vec3 seen(vec3 way) {
        float near = 1e9; vec3 color = vec3(${DARK.join(", ")});
        for (int i = 0; i < ${count}; i++) {
          float t = dot(middle[i], face[i]) / dot(way, face[i]);
          if (!(t > 0. && t < near)) continue;
          vec3 on = way * t - middle[i];
          vec2 edge = .5 - abs(vec2(dot(on, across[i]), dot(on, up[i])));
          if (min(edge.x, edge.y) < 0.) continue;
          near = t;
          edge = min(edge / fade[i], 1.);
          color = glow[i] * edge.x * edge.y;
        }
        return color;
      }
      void main() {
        // All the way round from left to right, and from straight down to straight up.
        vec3 sum = vec3(0.);
        for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
          vec2 spot = at + (vec2(x, y) - 1.5) / 4. / vec2(512., 256.);
          float turn = (spot.x + .75) * 6.283185307, rise = (spot.y - .5) * 3.141592654;
          sum += seen(vec3(cos(rise) * sin(turn), cos(rise) * cos(turn), sin(rise)));
        }
        gl_FragColor = vec4(sum / 16., 1.);
      }`,
  });
  const wall = new WebGLRenderTarget(512, 256, { type: HalfFloatType, depthBuffer: false });
  const sheet = new Mesh(new PlaneGeometry(2, 2), material);
  sheet.frustumCulled = false;
  renderer.setRenderTarget(wall);
  renderer.render(sheet, new Camera());
  renderer.setRenderTarget(null);
  const filter = new PMREMGenerator(renderer);
  const { texture } = filter.fromEquirectangular(wall.texture);
  filter.dispose();
  for (const used of [wall, material, sheet.geometry]) used.dispose();
  return texture;
}
