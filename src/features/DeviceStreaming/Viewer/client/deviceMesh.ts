import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { Group, Mesh, MeshBasicMaterial, RingGeometry, type Texture } from 'three';

import { edgeProfile, loft, raisedProfile } from './deviceGeometry';
import { deviceForm } from './deviceModel';
import {
  buildAntennaBands,
  buildBottom,
  buildButtons,
  buildCameras,
  buildScreen,
  castShadows,
  createMaterials,
  type DeviceModel,
  disposeAll,
  FRONT_EDGE,
  LAYER,
  place,
  RIM,
} from './deviceParts';

/** The device in points, centred on the origin with its screen facing +z and `texture` on it. */
export const buildDevice = (body: DeviceBody, texture: Texture): DeviceModel => {
  const { height, homeButton, model, radius, screen, width } = body;
  const { backEdge, backPanel, glassBack, thickness } = deviceForm(body);
  const materials = createMaterials();
  const picture = new MeshBasicMaterial({ map: texture, toneMapped: false });
  const face = thickness / 2;
  const group = new Group();

  const profile = edgeProfile(thickness, FRONT_EDGE, backEdge);
  const front = { height: height - RIM * 2, radius: radius - RIM, width: width - RIM * 2 };
  group.add(
    new Mesh(loft({ height, radius, width }, profile), materials.aluminum),
    place(loft(front, raisedProfile(1.6, 0.1, 1.4)), materials.black, 0, 0, face),
  );

  const screenZ = face + 1.6 + LAYER;
  const surface = buildScreen(screen, [0, 1], picture);
  surface.mesh.position.set(
    screen.x + screen.width / 2 - width / 2,
    height / 2 - screen.y - screen.height / 2,
    screenZ,
  );
  group.add(surface.mesh);
  if (homeButton) {
    const outer = homeButton.diameter / 2;
    const ring = new RingGeometry(outer - 1.5, outer, 64);
    group.add(place(ring, materials.band, 0, height / 2 - homeButton.y, screenZ));
  }

  const back = new Group();
  back.rotation.y = Math.PI;
  back.position.z = -face;
  if (glassBack) {
    const inset = backPanel ?? {
      bottom: backEdge,
      radius: radius - backEdge,
      side: backEdge,
      top: backEdge,
    };
    const size = {
      height: height - inset.top - inset.bottom,
      radius: inset.radius,
      width: width - inset.side * 2,
    };
    const y = (inset.bottom - inset.top) / 2;
    back.add(place(loft(size, raisedProfile(0.9, 0.1, 0.8)), materials.glass, 0, y, 0));
  }
  const cameras = buildCameras(body, !!backPanel, materials);
  cameras.position.set(-width / 2, height / 2, backPanel ? 0 : 0.9);
  back.add(cameras);
  group.add(back);

  group.add(
    ...buildButtons(body, thickness, materials.aluminum),
    ...buildBottom(body, materials.hole),
  );
  if (!homeButton && !model.startsWith('iPad'))
    group.add(...buildAntennaBands(body, profile, materials.band));

  castShadows(group, [surface]);

  return {
    dispose: () => disposeAll(group, [...Object.values(materials), picture]),
    group,
    lit: [surface],
    occluders: [],
    view: { front: screenZ, height, width },
  };
};
