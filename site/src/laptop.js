// The laptop that several scenes have, and what the cable from the hero needs to know of the one it goes
// into. The cable is on a phone's first screen and that laptop isn't, so it finds the port without the model.
import { DoubleSide, Group, Mesh, PerspectiveCamera } from "three";
import { glare } from "./materials.js";
import { clamp, onPage, pixels } from "./shared.js";

export const LAPTOP = 10.24; // the laptop's file is in meters

/** Puts glass over a lid's screen. */
export function glaze(lid, power) {
  const face = lid.getObjectByName("screen_mesh").children[0];
  face.material.side = DoubleSide;
  // The picture and its black corners lie on the glass, so they are lifted off it by a hair.
  for (const name of ["screen", "menubar"]) lid.getObjectByName(name).position.y = -0.0002;
  const sheen = new Mesh(face.geometry, glare(power));
  sheen.position.y = -0.0004;
  sheen.material.side = DoubleSide;
  lid.add(sheen);
}

/** Where the cable's two ends go on the page, once their scenes are there, and what the laptop knows of it. */
export const joint = { bar: undefined, port: undefined, lit: false, jolt: 0 };

// Along a plug from its origin, in its own width: where its shoulder stops against the laptop's side, and
// where the cable starts.
export const FLUSH = 1.12;
export const NECK = 0.86;
export const HOVER = 0.72; // how far off the laptop it lines up before it goes in
export const RUN = HOVER + 0.3; // the straight stretch before the plug, which takes that move
export const BEND = 1.25; // the radius of the turn into it

/** How wide a plug is, and how much room the cable needs beside the laptop's port. */
export const plugged = () => clamp(document.documentElement.clientWidth / 1440, 0.4, 1) * 46;
export const margin = () => {
  const wide = document.documentElement.clientWidth;
  return clamp(wide * 0.022, 9, 34) + Math.max(0, (wide - 1480) * 0.39);
};
const room = (unit) => (FLUSH + NECK + RUN + BEND) * unit + margin();

/** How the laptop beside the phone is looked at. */
export const LOOK = { fov: 10, pad: { x: 0.1, y: 0.16 } };
export const TIP = 0.1; // how far it is tipped to the reader
/** From the laptop's file, in meters: where its hinge is, and its port on the left. */
export const HINGE = [0, 0.01185, -0.1096];
export const PORT = { position: [-0.1563, 0.00735, -0.0493], quaternion: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] };

/** Stands `all`, the laptop and what is beside it, in its box, with room for the cable. Gives its size. */
export function settle(camera, all, port, box, area) {
  pixels(camera, area.height);
  const unit = Math.min(box.width * (box.width < 700 ? 0.23 : 0.238), box.height * 0.385);
  all.scale.setScalar(unit);
  all.position.set(-unit * 0.15, -box.height * 0.5 + unit * 0.5, 0);
  all.rotation.set(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  // It makes room for the cable at its side.
  all.position.x += Math.max(room(plugged()) - port().x, 0);
  return unit;
}

/** The port of a laptop that isn't there yet, in the box `element` leaves for it. */
export function awaited(element) {
  const view = { camera: new PerspectiveCamera(LOOK.fov, 1, 1, 100) };
  const [all, laptop, socket] = [new Group(), new Group(), new Group()];
  laptop.scale.setScalar(LAPTOP);
  laptop.position.fromArray(HINGE).multiplyScalar(-LAPTOP);
  socket.position.fromArray(PORT.position);
  socket.quaternion.fromArray(PORT.quaternion);
  all.add(laptop.add(socket));
  const port = (out = 0) => onPage(view, 0, 0, out, socket);
  return {
    port,
    layout() {
      const { left, top, width, height } = element.getBoundingClientRect();
      const { x, y } = LOOK.pad;
      view.area = { x: left - width * x, y: top + scrollY - height * y, width: width * (1 + 2 * x), height: height * (1 + 2 * y) };
      view.camera.aspect = view.area.width / view.area.height;
      settle(view.camera, all, port, { width, height }, view.area);
      all.rotation.x = TIP;
    },
  };
}
