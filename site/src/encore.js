// What P, L, X, Return at the foot of the page sets off: light runs out from Return, the caps leap
// off and come together as the Parallax mark, and each falls back where it was.
import { Color, Euler, Group, Quaternion, Vector3 } from "three";
import { COBALT, disc, halo, ORANGE } from "./materials.js";
import { clamp, mix, smooth, still } from "./shared.js";

const LASTS = 4.2;
const [LEAP, HANG, FLARE, DROP] = [0.5, 1.55, 1.75, 2.5]; // when each part starts, in seconds
const BLUE = { color: new Color(0x1d4cff), under: new Color(COBALT) };
const WARM = { color: new Color(0xff5512), under: new Color(0xff5a1c) };
const BOTH = { color: new Color(0xb9caff), under: new Color(0x9db6ff) }; // where the discs overlap

/** Each cap's place in the mark, by its place in the row: two discs of seven, which share two caps. */
const MARK = [
  [-0.54, 0.95, BLUE],
  [0.54, 0.95, BLUE],
  [-0.54, -0.95, BLUE],
  [0.54, -0.95, BOTH],
  [-1.08, 0, BLUE],
  [0, 0, BLUE],
  [1.08, 0, BOTH],
  [2.16, -0.95, WARM],
  [2.16, 0, WARM],
  [1.08, -1.9, WARM],
  [2.16, -1.9, WARM],
];
const MIDDLE = [0.81, -0.475];
const FACE = new Quaternion().setFromEuler(new Euler((52 * Math.PI) / 180, 0, 0)); // toward the camera, 38 degrees up
const HOME = new Quaternion();

const swell = (t, rise, fall) => (t < 0 ? 0 : t < rise ? smooth(t / rise) : smooth(clamp(1 - (t - rise) / fall)));
const [place, spin, axis] = [new Vector3(), new Quaternion(), new Vector3()];

export class Encore {
  at = -1;
  /** `row` is the board's keys, left to right, and `from` the x of the one that sets it off. */
  constructor(row, from) {
    Object.assign(this, { row, from });
    this.homes = row.map((key) => ({ color: key.material.color.clone(), under: key.material.with.under.value.clone(), landed: true }));
    this.lights = new Group();
    this.lights.visible = false;
    // Two fronts of light on the bar, one each way.
    this.fronts = [halo(COBALT, 0, 3.4, 2.2), halo(ORANGE, 0, 3.4, 2.2)];
    this.discs = [disc(0x2450ff, 1.62), disc(0xff4d10, 1.62)];
    for (const front of this.fronts) front.material.depthTest = false;
    for (const one of this.discs) one.quaternion.copy(FACE);
    this.lights.add(...this.fronts, ...this.discs);
  }
  get on() {
    return this.at >= 0;
  }
  start() {
    if (this.on) return;
    this.at = 0;
    this.lights.visible = true;
    for (const home of this.homes) home.landed = true;
  }
  /** Where the mark hangs: `up` units above the row, and how large. */
  hang(x, up, size) {
    Object.assign(this, { x, up, size });
  }
  /** Where a spot in the mark is, `near` units out from it toward the reader. */
  spot(x, y, near = 0) {
    const [dx, dy] = [(x - MIDDLE[0]) * this.size, (y - MIDDLE[1]) * this.size + this.up];
    return place.set(this.x + dx, dy * 0.616 - (near + 1.4) * 0.788, dy * 0.788 + (near + 1.4) * 0.616);
  }
  step(seconds) {
    if (!this.on) return false;
    const t = (this.at += seconds);
    const over = t >= LASTS;
    const flare = still ? 0 : swell(t - FLARE, 0.22, 0.75);
    this.fronts.forEach((front, i) => {
      const way = i ? 1 : -1;
      front.visible = !still && t < 1.1;
      front.position.set(this.from + way * t * 9, -0.55, 0.05);
      front.material.uniforms.power.value = 0.9 * swell(t - 0.02, 0.1, 0.9);
    });
    this.discs.forEach((one, i) => {
      one.visible = !still;
      one.position.copy(this.spot(i ? 1.62 : 0, i ? -0.95 : 0, -0.4));
      one.scale.setScalar(this.size * (1 + flare * 0.05));
      one.material.uniforms.power.value = 0.3 * smooth(clamp((t - HANG + 0.25) / 0.4)) * smooth(clamp((DROP + 0.35 - t) / 0.45)) + flare * 0.75;
    });
    this.row.forEach((key, i) => this.move(key, i, t, over, flare));
    if (over) (this.at = -1), (this.lights.visible = false);
    return true;
  }
  move(key, i, t, over, flare) {
    const [home, spot] = [this.homes[i], MARK[i]];
    const { object, material } = key;
    const far = Math.abs(key.x - this.from);
    const tone = spot?.[2] ?? WARM;
    if (still) {
      // Only the light changes, once, and slowly.
      const glow = swell(t, 1.2, LASTS - 1.2);
      material.with.under.value.copy(home.under).lerp(key.what ? home.under : tone.under, glow);
      material.with.hot.value = Math.max(material.with.hot.value, glow * 1.6);
      return;
    }
    // The wave, as it goes by.
    const wave = t - 0.05 - far / 9;
    if (wave > 0 && wave < 0.5) object.position.z += 0.2 * Math.sin((wave / 0.5) * Math.PI * 2) * (1 - wave / 0.5);
    let glow = swell(wave, 0.08, 0.55) * 1.8;
    let tint = 0;
    if (spot) {
      const up = clamp((t - LEAP - far * 0.035) / 0.95);
      const down = clamp((t - DROP - i * 0.075) / 0.6);
      const there = smooth(up) * (1 - down * down); // it falls faster as it goes
      if (there > 0) {
        home.landed = false;
        const [x, z] = [object.position.x, object.position.z];
        const goal = this.spot(spot[0], spot[1], flare * 0.12);
        const arc = Math.sin(Math.PI * smooth(up)) * (down ? 0 : 1);
        object.position.set(mix(x, goal.x, there), mix(0, goal.y, there) - arc * 0.9, mix(z, goal.z, there) + arc * 0.7);
        axis.set(i % 2 ? 0.75 : 0.45, i % 3 ? 0.35 : -0.55, i % 2 ? 0.4 : -0.6).normalize();
        spin.setFromAxisAngle(axis, Math.PI * 2 * smooth(up) * (i % 2 ? 1 : -1));
        object.quaternion.copy(HOME).slerp(FACE, there).multiply(spin);
        object.scale.setScalar(mix(1, this.size, there));
        // An open socket would be the brightest thing here.
        if (key.stem) key.stem.value = mix(1, 0.16, clamp(there * 3));
      } else if (!home.landed && down >= 1) {
        home.landed = true;
        key.down.speed = 5; // back in its socket, with a bounce
      }
      if (!there) this.rest(key);
      tint = there;
      glow = Math.max(glow, there * 0.8 + flare * 5) + (down >= 1 ? 1.2 * (1 - clamp((t - DROP - i * 0.075 - 0.6) / 0.9)) : 0);
    }
    if (over) this.rest(key);
    // Dark caps take the wave's color as it passes, and the mark's while they are in it.
    const lit = over ? 0 : Math.max(tint, key.what ? 0 : clamp(glow));
    material.color.copy(home.color).lerp(tone.color, over ? 0 : tint);
    material.with.under.value.copy(home.under).lerp(tone.under, lit);
    if (!over) material.with.hot.value = Math.max(material.with.hot.value, glow);
  }
  rest({ object, x, stem }) {
    object.position.x = x;
    object.position.y = 0;
    object.quaternion.copy(HOME);
    object.scale.setScalar(1);
    if (stem) stem.value = 1;
  }
}
