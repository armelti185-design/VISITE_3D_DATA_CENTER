import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { gsap } from 'gsap';
import './style.css';
import './interaction.css';
import './premium.css';

type LayerName = 'building' | 'external' | 'earth' | 'electrical' | 'surge' | 'hvac' | 'cables' | 'cone';
type Equipment = { id: string; name: string; role: string; values: string[] };
type EquipmentData = {
  dimensions: {
    building: { length: number; width: number; height: number; unit: string };
    pda: { mastHeight: number; tipHeight: number; deltaT: number; unit: string };
    protection: { radiusRoof: number; radiusGround: number; level: string; standard: string };
  };
  equipment: Equipment[];
};

const $ = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Élément d’interface introuvable : ${selector}`);
  return element;
};

const container = $('#scene-container');
const loading = $('#loading');
const progress = $('#progress');
const loadingLabel = $('#loading-label');
const equipmentById = new Map<string, Equipment>();
const layers = new Map<LayerName, THREE.Group>();
const clickable: THREE.Object3D[] = [];
const labels = new Map<string, { element: HTMLButtonElement; position: THREE.Vector3 }>();
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const timer = new THREE.Timer();
let equipmentData: EquipmentData;
let renderer: THREE.WebGLRenderer;
let composer: EffectComposer;
let bloom: UnrealBloomPass;
let camera: THREE.PerspectiveCamera;
let controls: OrbitControls;
let scene: THREE.Scene;
let cutaway = false;
let labelsVisible = true;
let impactActive = false;
let impactWithoutProtection = false;
let impactProgress = 0;
let lightningArcProgress = 0;
let impactTween: gsap.core.Tween | undefined;
let frame = 0;
let lastPointer = { x: 0, y: 0 };
let hasDragged = false;
let infoAnchor: { x: number; y: number } | null = null;
let buildingWalls: THREE.Mesh;
let roof: THREE.Mesh;
let arc: THREE.Mesh;
let arcGlow: THREE.Mesh;
let pulse: THREE.Mesh;
let pulseEast: THREE.Mesh;
let lightningLight: THREE.PointLight;
let lightningLightEast: THREE.PointLight;
let cloudFlashLight: THREE.PointLight;
let protectedWestPath: THREE.CurvePath<THREE.Vector3>;
let protectedEastPath: THREE.CurvePath<THREE.Vector3>;
let unprotectedPath: THREE.CurvePath<THREE.Vector3>;
let protectedWestTrace: THREE.Line;
let protectedEastTrace: THREE.Line;
let unprotectedTrace: THREE.Line;
let unprotectedBranchTrace: THREE.Line;
let unprotectedBranchPath: THREE.CurvePath<THREE.Vector3>;
let impactFlash: THREE.Mesh;
let impactRing: THREE.Mesh;
let labelRoot: HTMLDivElement;
const stormClouds: { group: THREE.Group; x: number; y: number; speed: number; phase: number }[] = [];
const cutawayElements = new Map<THREE.Object3D, boolean>();

const colors = {
  building: 0xa5b4bb,
  red: 0xf06e5a,
  earth: 0x9a704e,
  blue: 0x59a9d8,
  cyan: 0x5bc7dc,
  yellow: 0xf0c953,
  violet: 0xb38ae5,
  hvac: 0x7f9b88,
  dark: 0x34434c,
};

const material = (color: THREE.ColorRepresentation, roughness = 0.68, metalness = 0.08) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

function layer(name: LayerName): THREE.Group {
  const group = new THREE.Group();
  group.name = `layer-${name}`;
  scene.add(group);
  layers.set(name, group);
  return group;
}

function addMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  mat: THREE.Material,
  position: THREE.Vector3 | [number, number, number],
  id?: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.position.set(...(position instanceof THREE.Vector3 ? position.toArray() as [number, number, number] : position));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (id) {
    mesh.userData.itemId = id;
    clickable.push(mesh);
  }
  parent.add(mesh);
  return mesh;
}

function addBox(
  parent: THREE.Object3D,
  size: [number, number, number],
  position: [number, number, number],
  color: THREE.ColorRepresentation,
  id?: string,
  options: { opacity?: number; transparent?: boolean; roughness?: number; metalness?: number } = {},
): THREE.Mesh {
  const boxMaterial = material(color, options.roughness ?? 0.65, options.metalness ?? 0.12);
  if (options.opacity !== undefined) {
    boxMaterial.transparent = true;
    boxMaterial.opacity = options.opacity;
    boxMaterial.depthWrite = options.opacity > 0.5;
  }
  return addMesh(parent, new THREE.BoxGeometry(...size), boxMaterial, position, id);
}

function addCutawayBox(
  parent: THREE.Object3D,
  size: [number, number, number],
  position: [number, number, number],
  color: THREE.ColorRepresentation,
  id?: string,
  options: { opacity?: number; transparent?: boolean; roughness?: number; metalness?: number } = {},
): THREE.Mesh {
  const box = addBox(parent, size, position, color, id, options);
  cutawayElements.set(box, box.visible);
  return box;
}

function addLine(
  parent: THREE.Object3D,
  points: THREE.Vector3[],
  color: THREE.ColorRepresentation,
  radius: number,
  id: string,
  tubularSegments = 24,
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const line = new THREE.Mesh(
    new THREE.TubeGeometry(curve, tubularSegments, radius, 6, false),
    new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.42, emissive: color, emissiveIntensity: 0.05 }),
  );
  line.userData.itemId = id;
  line.castShadow = true;
  clickable.push(line);
  parent.add(line);
  return line;
}

function addWireBetween(parent: THREE.Object3D, start: THREE.Vector3, end: THREE.Vector3, color: number, radius: number, id: string): THREE.Mesh {
  const direction = new THREE.Vector3().subVectors(end, start);
  const wire = addMesh(
    parent,
    new THREE.CylinderGeometry(radius, radius, direction.length(), 8),
    new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.5 }),
    start.clone().add(end).multiplyScalar(0.5),
    id,
  );
  wire.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  return wire;
}

function addLabel(_id: string, _text: string, _position: THREE.Vector3): void {
  // Floating scene labels are intentionally disabled; equipment details open from direct 3D selection.
}

function addPillar(parent: THREE.Object3D, x: number, z: number, height: number, color: number, id: string): void {
  const post = addMesh(parent, new THREE.CylinderGeometry(0.045, 0.07, height, 8), material(color, 0.45, 0.65), [x, height / 2, z], id);
  post.castShadow = true;
}

function addCabinet(
  parent: THREE.Object3D,
  id: string,
  title: string,
  position: [number, number, number],
  size: [number, number, number],
  accent: number,
): THREE.Group {
  const group = new THREE.Group();
  group.position.set(...position);
  parent.add(group);
  addBox(group, size, [0, size[1] / 2, 0], 0x53636b, id, { roughness: 0.45, metalness: 0.3 });
  addBox(group, [size[0] * 0.78, size[1] * 0.68, 0.025], [0, size[1] * 0.51, size[2] / 2 + 0.018], 0x34434c, id, { roughness: 0.38, metalness: 0.2 });
  addBox(group, [size[0] * 0.65, 0.07, 0.035], [0, size[1] * 0.78, size[2] / 2 + 0.04], accent, id, { roughness: 0.36, metalness: 0.2 });
  for (let i = 0; i < 3; i++) {
    const indicator = addMesh(group, new THREE.SphereGeometry(0.035, 8, 8), material(i === 0 ? 0x5bc99b : 0xb7c5ca, 0.25, 0.05), [-size[0] * 0.3 + i * 0.12, size[1] * 0.64, size[2] / 2 + 0.045], id);
    indicator.material = new THREE.MeshStandardMaterial({ color: i === 0 ? 0x76e1a8 : 0xb7c5ca, emissive: i === 0 ? 0x276849 : 0x263039, emissiveIntensity: 0.35 });
  }
  const label = addMesh(group, new THREE.BoxGeometry(0.4, 0.1, 0.025), material(0x26343c, 0.8), [0, size[1] * 0.91, size[2] / 2 + 0.025], id);
  label.userData.label = title;
  return group;
}

function createGroundAndBuilding(): void {
  cutawayElements.clear();
  const buildingLayer = layer('building');
  const groundSurface = addMesh(
    buildingLayer,
    new THREE.PlaneGeometry(150, 150),
    new THREE.MeshStandardMaterial({ color: 0x667568, roughness: 0.98, metalness: 0, transparent: true, opacity: 0.34, depthWrite: false, side: THREE.DoubleSide }),
    [5, -0.035, 8],
  );
  groundSurface.rotation.x = -Math.PI / 2;
  addMesh(
    buildingLayer,
    new THREE.BoxGeometry(30, 0.12, 20),
    material(0x89969a, 0.88, 0.02),
    [15, 0.06, 10],
    'building',
  );
  buildingWalls = addMesh(
    buildingLayer,
    new THREE.BoxGeometry(30, 4, 20),
    new THREE.MeshStandardMaterial({ color: colors.building, roughness: 0.82, metalness: 0.03, transparent: true, opacity: 0.13, depthWrite: false, side: THREE.DoubleSide }),
    [15, 2, 10],
    'building',
  );
  cutawayElements.set(buildingWalls, buildingWalls.visible);
  roof = addMesh(
    buildingLayer,
    new THREE.BoxGeometry(30, 0.12, 20),
    new THREE.MeshStandardMaterial({ color: 0xc2cbca, roughness: 0.78, metalness: 0.08, transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide }),
    [15, 8.06, 10],
    'roof',
  );
  cutawayElements.set(roof, roof.visible);
  addCutawayBox(buildingLayer, [30.8, 0.42, 0.42], [15, 8.28, 0.1], 0x71818a, 'building', { roughness: 0.48, metalness: 0.35 });
  addCutawayBox(buildingLayer, [30.8, 0.42, 0.42], [15, 8.28, 19.9], 0x71818a, 'building', { roughness: 0.48, metalness: 0.35 });
  addCutawayBox(buildingLayer, [0.42, 0.42, 20.4], [0.1, 8.28, 10], 0x71818a, 'building', { roughness: 0.48, metalness: 0.35 });
  addCutawayBox(buildingLayer, [0.42, 0.42, 20.4], [29.9, 8.28, 10], 0x71818a, 'building', { roughness: 0.48, metalness: 0.35 });
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(30, 4, 20)),
    new THREE.LineBasicMaterial({ color: 0xd5e1e4, transparent: true, opacity: 0.48 }),
  );
  edges.position.set(15, 2, 10);
  buildingLayer.add(edges);
  cutawayElements.set(edges, edges.visible);

  // Two balanced levels: 4 m ground floor and 4 m R+1.
  addBox(buildingLayer, [30, 0.12, 20], [15, 4.12, 10], 0xb7c1c3, 'reserve-office', { roughness: 0.78, metalness: 0.06 });
  addBox(buildingLayer, [30, 0.12, 20], [15, 4.18, 10], 0x71818a, 'reserve-office', { opacity: 0.12, roughness: 0.82 });
  addBox(buildingLayer, [30, 0.12, 2], [15, 4.24, 1], 0xcbd4d4, 'reserve-office', { roughness: 0.78, metalness: 0.06 });
  addBox(buildingLayer, [30, 0.12, 2], [15, 4.24, 19], 0xcbd4d4, 'reserve-office', { roughness: 0.78, metalness: 0.06 });
  const upperStoreyWalls = addMesh(
    buildingLayer,
    new THREE.BoxGeometry(30, 3.88, 20),
    new THREE.MeshStandardMaterial({ color: 0x9fadb1, roughness: 0.82, metalness: 0.04, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
    [15, 6.12, 10],
    'reserve-office',
  );
  cutawayElements.set(upperStoreyWalls, upperStoreyWalls.visible);
  const reserveEdges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(30, 4, 20)),
    new THREE.LineBasicMaterial({ color: 0xd5e1e4, transparent: true, opacity: 0.52 }),
  );
  reserveEdges.position.set(15, 6.12, 10);
  buildingLayer.add(reserveEdges);
  cutawayElements.set(reserveEdges, reserveEdges.visible);

  // Compact modern staircore: one narrow flight, one side landing and a 2 m hatch.
  const stairX = 5.0;
  const stairWidth = 1.65;
  const lowerStartZ = 15.2;
  const upperEndZ = 9.0;

  for (let step = 0; step < 12; step++) {
    const y = 0.18 + step * (3.72 / 12);
    const z = lowerStartZ - step * ((lowerStartZ - upperEndZ) / 12);
    addBox(buildingLayer, [stairWidth, 0.12, 0.46], [stairX, y, z], 0xb1bbbc, 'staircase', { roughness: 0.48, metalness: 0.28 });
  }

  addBox(buildingLayer, [2.0, 0.14, 1.8], [stairX + 0.18, 4.18, 8.45], 0x718187, 'staircase', { roughness: 0.58, metalness: 0.28 });

  for (const sideX of [3.95, 6.05]) {
    addLine(buildingLayer, [
      new THREE.Vector3(sideX, 0.32, lowerStartZ + 0.2),
      new THREE.Vector3(sideX, 1.2, 13.2),
      new THREE.Vector3(sideX, 2.15, 11.1),
      new THREE.Vector3(sideX, 3.2, 9.2),
      new THREE.Vector3(sideX, 4.28, 8.35),
    ], 0x8fa0a3, 0.028, 'staircase', 20);
  }

  for (let postIndex = 0; postIndex < 5; postIndex++) {
    const z = 9.1 + postIndex * 1.25;
    const y = 0.72 + postIndex * 0.72;
    for (const sideX of [3.95, 6.05]) {
      addPillar(buildingLayer, sideX, z, Math.min(0.62, y * 0.18), 0x9eabad, 'staircase');
    }
  }

  addBox(buildingLayer, [2.15, 0.12, 1.95], [stairX, 4.14, 8.4], 0x26343a, 'staircase', { roughness: 0.62, metalness: 0.26 });
  for (const edge of [-1.08, 1.08]) {
    addBox(buildingLayer, [0.08, 0.1, 1.95], [stairX + edge, 4.26, 8.4], 0xd4dcdb, 'staircase', { roughness: 0.38, metalness: 0.42 });
  }
  addBox(buildingLayer, [2.15, 0.1, 0.08], [stairX, 4.26, 7.42], 0xd4dcdb, 'staircase', { roughness: 0.38, metalness: 0.42 });
  addBox(buildingLayer, [2.15, 0.1, 0.08], [stairX, 4.26, 9.38], 0xd4dcdb, 'staircase', { roughness: 0.38, metalness: 0.42 });

  addLabel('staircase', 'ESCALIER MODERNE R+1', new THREE.Vector3(stairX, 4.9, 9.0));

  // R+1: visible partitions, office desks and circulation.
  addBox(buildingLayer, [12.8, 0.12, 0.16], [15, 4.28, 5.2], 0x9ac0c8, 'reserve-office', { roughness: 0.65, metalness: 0.08 });
  addBox(buildingLayer, [0.16, 2.8, 8.8], [15, 5.68, 9.8], 0x7f9ba3, 'reserve-office', { opacity: 0.52, transparent: true, roughness: 0.72 });
  addBox(buildingLayer, [0.16, 2.8, 8.8], [23.2, 5.68, 9.8], 0xb9a66f, 'reserve-office', { opacity: 0.52, transparent: true, roughness: 0.72 });
  for (const x of [7.2, 11.2, 19.2, 23.2]) {
    addBox(buildingLayer, [2.4, 0.10, 1.15], [x, 4.72, 7.2], 0xa9b7ba, 'reserve-office', { roughness: 0.75, metalness: 0.12 });
    addBox(buildingLayer, [0.14, 0.72, 0.14], [x - 0.85, 4.48, 7.2], 0x59696f, 'reserve-office', { metalness: 0.3 });
    addBox(buildingLayer, [0.14, 0.72, 0.14], [x + 0.85, 4.48, 7.2], 0x59696f, 'reserve-office', { metalness: 0.3 });
  }
  addLabel('reserve-office', 'R+1', new THREE.Vector3(15, 7.65, 10));

  // Modern envelope kept deliberately light: slim mullions frame the view without covering it.
  for (let panel = 0; panel <= 12; panel++) {
    const x = panel * 2.5;
    addCutawayBox(buildingLayer, [0.09, 7.55, 0.055], [x, 4.0, -0.16], 0x93a4a7, 'building', { opacity: 0.48, transparent: true, roughness: 0.38, metalness: 0.38 });
    addCutawayBox(buildingLayer, [0.09, 7.55, 0.055], [x, 4.0, 20.16], 0x93a4a7, 'building', { opacity: 0.48, transparent: true, roughness: 0.38, metalness: 0.38 });
  }
  for (const z of [0, 5, 10, 15, 20]) {
    addCutawayBox(buildingLayer, [0.055, 7.55, 0.09], [-0.16, 4.0, z], 0x93a4a7, 'building', { opacity: 0.48, transparent: true, roughness: 0.38, metalness: 0.38 });
    addCutawayBox(buildingLayer, [0.055, 7.55, 0.09], [30.16, 4.0, z], 0x93a4a7, 'building', { opacity: 0.48, transparent: true, roughness: 0.38, metalness: 0.38 });
  }
  addCutawayBox(buildingLayer, [30.0, 0.18, 0.18], [15, 4.02, -0.24], 0xced8d7, 'building', { roughness: 0.42, metalness: 0.42 });
  addCutawayBox(buildingLayer, [30.0, 0.18, 0.18], [15, 4.02, 20.24], 0xced8d7, 'building', { roughness: 0.42, metalness: 0.42 });

  addCutawayBox(buildingLayer, [30, 4, 0.16], [15, 2, 0.08], 0xa9b4b7, 'building', { opacity: 0.82, transparent: true, roughness: 0.8 });
  addCutawayBox(buildingLayer, [30, 4, 0.16], [15, 6.12, 0.08], 0xa9b4b7, 'building', { opacity: 0.82, transparent: true, roughness: 0.8 });
  addCutawayBox(buildingLayer, [5.0, 4.0, 8.0], [-2.5, 2.0, 12.0], 0x91a0a5, 'building', { opacity: 0.76, transparent: true, roughness: 0.82 });
  addCutawayBox(buildingLayer, [7.0, 4.0, 6.0], [33.5, 2.0, 14.0], 0x9ca9ac, 'building', { opacity: 0.76, transparent: true, roughness: 0.82 });
  addCutawayBox(buildingLayer, [30, 0.16, 0.16], [15, 4.06, 20.08], 0x68777d, 'building', { roughness: 0.82 });
  addCutawayBox(buildingLayer, [3.42, 3.32, 0.10], [15, 1.72, 20.12], 0x26343b, 'building', { roughness: 0.62, metalness: 0.38 });
  addCutawayBox(buildingLayer, [2.72, 3.02, 0.12], [15, 1.66, 20.23], 0xb7c1c3, 'building', { roughness: 0.32, metalness: 0.48 });
  addCutawayBox(buildingLayer, [1.24, 2.72, 0.055], [14.68, 1.62, 20.32], 0x31515f, 'building', { roughness: 0.22, metalness: 0.42 });
  addCutawayBox(buildingLayer, [1.24, 2.72, 0.055], [15.92, 1.62, 20.32], 0x31515f, 'building', { roughness: 0.22, metalness: 0.42 });
  addCutawayBox(buildingLayer, [1.05, 1.12, 0.025], [14.68, 2.16, 20.36], 0x98c0cd, 'building', { roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.72 });
  addCutawayBox(buildingLayer, [1.05, 1.12, 0.025], [15.92, 2.16, 20.36], 0x98c0cd, 'building', { roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.72 });
  const leftDoorHandle = addMesh(buildingLayer, new THREE.SphereGeometry(0.055, 12, 8), material(0xcbd4d4, 0.22, 0.72), [15.42, 1.45, 20.39], 'building');
  cutawayElements.set(leftDoorHandle, leftDoorHandle.visible);
  const rightDoorHandle = addMesh(buildingLayer, new THREE.SphereGeometry(0.055, 12, 8), material(0xcbd4d4, 0.22, 0.72), [15.18, 1.45, 20.39], 'building');
  cutawayElements.set(rightDoorHandle, rightDoorHandle.visible);
  addCutawayBox(buildingLayer, [3.8, 0.16, 0.85], [15, 3.43, 20.52], 0x5f737b, 'building', { roughness: 0.45, metalness: 0.38 });
  addCutawayBox(buildingLayer, [3.35, 0.12, 0.8], [15, 0.10, 20.58], 0x7b898c, 'building', { roughness: 0.82, metalness: 0.08 });
  addCutawayBox(buildingLayer, [2.55, 0.12, 0.22], [15, 3.32, 20.68], 0xeab308, 'building', { roughness: 0.5, metalness: 0.15 });
  addLabel('building', 'ENTRÉE PRINCIPALE', new THREE.Vector3(15, 4.05, 20.15));

  // Exterior entrance markers. Each marker uses the existing itemId / info-card pattern.
  addBox(buildingLayer, [0.22, 1.25, 2.2], [0.08, 5.55, 10], colors.blue, 'entrance-tgbt');
  addBox(buildingLayer, [0.22, 1.25, 2.2], [29.92, 5.55, 10], colors.cyan, 'entrance-servers');
  addBox(buildingLayer, [2.2, 0.22, 1.25], [15, 8.28, 10], colors.yellow, 'entrance-roof');
  addLabel('entrance-tgbt', 'TGBT / ASI', new THREE.Vector3(-0.2, 6.9, 10));
  addLabel('entrance-servers', 'SALLE SERVEURS', new THREE.Vector3(30.2, 6.9, 10));
  addLabel('entrance-roof', 'TOITURE', new THREE.Vector3(15, 8.55, 10));

  addBox(buildingLayer, [13, 0.08, 12], [22.1, 0.24, 10], 0x51616a, 'servers', { opacity: 0.35, roughness: 0.95 });
  addBox(buildingLayer, [0.16, 3.2, 18], [11.4, 1.65, 10], 0xc4cdca, 'building', { opacity: 0.22, roughness: 0.9 });
  addBox(buildingLayer, [10.6, 3.0, 0.14], [5.4, 1.55, 10], 0xc4cdca, 'building', { opacity: 0.18, roughness: 0.9 });
  addBox(buildingLayer, [4.1, 0.12, 9.2], [4.5, 0.32, 10], 0x46555d, 'building', { opacity: 0.55 });

  addCabinet(buildingLayer, 'bep', 'BEP', [2.4, 0.38, 6.4], [0.55, 0.38, 0.16], colors.earth);
  addCabinet(buildingLayer, 'tgbt', 'TGBT RDC', [4.2, 0.32, 6.1], [1.35, 2.0, 0.82], colors.blue);
  addCabinet(buildingLayer, 'ups', 'ASI RDC · 20 kVA', [7.6, 0.32, 6.1], [1.0, 1.8, 0.82], 0x66b8d5);
  addCabinet(buildingLayer, 'td-ups', 'TD OND. RDC', [9.5, 0.32, 6.1], [0.82, 1.72, 0.82], colors.blue);

  // Identical R+1 distribution: TGBT -> ASI -> TD -> PDU / loads.
  addCabinet(buildingLayer, 'r1-tgbt', 'TGBT R+1', [4.2, 4.28, 6.1], [1.35, 1.45, 0.82], colors.blue);
  addCabinet(buildingLayer, 'r1-td-ups', 'TD OND. R+1', [6.0, 4.28, 6.1], [0.82, 1.38, 0.82], colors.blue);
  addCabinet(buildingLayer, 'r1-ups', 'ASI R+1 · 20 kVA', [7.6, 4.28, 6.1], [1.0, 1.35, 0.82], 0x66b8d5);

  const riserX = [4.2, 6.0, 7.6];
  riserX.forEach((x, index) => {
    addLine(buildingLayer, [
      new THREE.Vector3(x, 2.32, 6.1),
      new THREE.Vector3(x, 3.0, 6.1),
      new THREE.Vector3(x, 3.0, 6.1),
      new THREE.Vector3(x, 4.28, 6.1),
    ], index === 1 ? 0x66b8d5 : colors.blue, 0.038, index === 0 ? 'tgbt' : 'td-ups', 16);
  });
  addLine(buildingLayer, [new THREE.Vector3(4.2, 4.94, 6.1), new THREE.Vector3(4.2, 5.28, 6.1), new THREE.Vector3(7.6, 5.28, 6.1), new THREE.Vector3(7.6, 4.94, 6.1)], colors.blue, 0.032, 'r1-tgbt', 20);
  addLine(buildingLayer, [new THREE.Vector3(7.6, 4.78, 6.1), new THREE.Vector3(11.0, 4.78, 6.1), new THREE.Vector3(11.0, 4.78, 12.5), new THREE.Vector3(18.0, 4.78, 12.5)], 0x5bc7dc, 0.035, 'r1-ups', 20);
  addLine(buildingLayer, [new THREE.Vector3(4.2, 0.94, 6.1), new THREE.Vector3(4.2, 1.28, 6.1), new THREE.Vector3(7.6, 1.28, 6.1), new THREE.Vector3(7.6, 0.94, 6.1)], colors.blue, 0.032, 'tgbt', 20);
  addLine(buildingLayer, [new THREE.Vector3(7.6, 0.78, 6.1), new THREE.Vector3(11.0, 0.78, 6.1), new THREE.Vector3(11.0, 0.78, 12.5), new THREE.Vector3(18.0, 0.78, 12.5)], 0x5bc7dc, 0.035, 'ups', 20);
  addLabel('r1-tgbt', 'TGBT R+1', new THREE.Vector3(4.2, 6.3, 6.1));
  addLabel('r1-ups', 'ASI R+1', new THREE.Vector3(7.6, 6.3, 6.1));

  // R+1 raised floor and server/PDU zone.
  addBox(buildingLayer, [12.8, 0.10, 10.8], [21.8, 4.28, 13.2], 0x52646b, 'r1-servers', { roughness: 0.88, metalness: 0.08 });
  for (let x = 17.4; x <= 25.3; x += 2) addWireBetween(buildingLayer, new THREE.Vector3(x, 4.42, 8.1), new THREE.Vector3(x, 4.42, 17.3), 0xd09a62, 0.018, 'r1-servers');
  for (let z = 8.2; z <= 17.2; z += 1.8) addWireBetween(buildingLayer, new THREE.Vector3(16.8, 4.43, z), new THREE.Vector3(26.8, 4.43, z), 0xd09a62, 0.018, 'r1-servers');

  const r1RackPositions: Array<[number, number]> = [[17.4, 9.2], [20.4, 9.2], [23.4, 9.2], [17.4, 14.8], [20.4, 14.8], [23.4, 14.8]];
  r1RackPositions.forEach(([x, z], index) => {
    addBox(buildingLayer, [0.9, 2.35, 0.95], [x, 5.57, z], 0x303b43, 'r1-servers', { roughness: 0.42, metalness: 0.62 });
    addBox(buildingLayer, [0.78, 2.15, 0.035], [x, 5.58, z + 0.49], 0x55646b, 'r1-servers', { roughness: 0.48, metalness: 0.38 });
    const components = [
      ['Répéteur 250 W', 0xdca75d], ['SWITCH 250 W', 0x69a8c9], ['Routeur 450 W', 0x78b98a], ['Modem 350 W', 0xb787c7], ['HUB 1450 W', 0xe8c95a],
    ] as const;
    components.forEach(([label, color], componentIndex) => {
      addBox(buildingLayer, [0.62, 0.22, 0.055], [x, 4.82 + componentIndex * 0.36, z + 0.51], color, 'r1-rack-components', { roughness: 0.42, metalness: 0.28 });
    });
    addBox(buildingLayer, [0.08, 1.6, 0.09], [x + 0.34, 5.58, z + 0.55], colors.yellow, 'r1-spd-t3', { roughness: 0.38, metalness: 0.25 });
    addLine(buildingLayer, [new THREE.Vector3(11.0, 4.78, 12.5), new THREE.Vector3(x, 4.78, z), new THREE.Vector3(x, 5.0, z)], index % 2 ? 0x5bc7dc : colors.blue, 0.025, index % 2 ? 'r1-ups' : 'r1-servers', 12);
  });
  addLabel('r1-servers', 'BAIES R+1 · 6 PDU', new THREE.Vector3(21.8, 7.2, 13.2));

  addCabinet(buildingLayer, 'r1-spd-t1', 'SPD T1 R+1', [4.25, 4.34, 5.61], [0.7, 0.52, 0.24], colors.yellow);
  addCabinet(buildingLayer, 'r1-spd-t2', 'SPD T2 R+1', [9.5, 4.34, 5.61], [0.58, 0.46, 0.24], colors.yellow);
  addCabinet(buildingLayer, 'r1-spd-t3', 'PDU T3 R+1', [18.0, 4.58, 12.5], [0.42, 0.48, 0.3], colors.yellow);

  // Exact interior loads: 32 LED luminaires and 12 fluorescent tubes per level.
  for (const levelY of [3.75, 7.75]) {
    const levelOffset = levelY > 5 ? 4 : 0;
    for (let index = 0; index < 32; index++) {
      const x = 2.0 + (index % 8) * 3.25;
      const z = 3.0 + Math.floor(index / 8) * 4.0;
      addMesh(buildingLayer, new THREE.BoxGeometry(1.0, 0.06, 0.32), new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0xfff2b8, emissiveIntensity: 0.8 }), [x, levelY, z], levelOffset ? 'r1-lighting' : 'lighting');
    }
    for (let index = 0; index < 12; index++) {
      const x = 3.0 + (index % 6) * 4.3;
      const z = 2.0 + Math.floor(index / 6) * 15.0;
      addMesh(buildingLayer, new THREE.CylinderGeometry(0.025, 0.025, 0.6, 8), new THREE.MeshStandardMaterial({ color: 0xeef4ec, emissive: 0xddeeff, emissiveIntensity: 0.55 }), [x, levelY - 0.02, z], levelOffset ? 'r1-lighting' : 'lighting');
    }
  }

  // Monophasic and triphasic wall outlets.
  for (let index = 0; index < 10; index++) {
    const z = 1.8 + (index % 5) * 3.3;
    const y = index < 5 ? 1.5 : 5.5;
    addBox(buildingLayer, [0.08, 0.38, 0.38], [0.5, y, z], 0xdce7ea, 'outlets', { roughness: 0.45, metalness: 0.08 });
  }
  for (let index = 0; index < 5; index++) {
    addBox(buildingLayer, [0.08, 0.48, 0.48], [29.5, 1.5, 2.0 + index * 3.3], 0xeab308, 'outlets-triphasic', { roughness: 0.35, metalness: 0.18 });
  }

  // CCTV 500 W: one visible camera and 500 W data/power feed.
  for (const position of [[2.0, 3.45, 19.5], [28.0, 3.45, 19.5], [2.0, 7.45, 19.5], [28.0, 7.45, 19.5]]) {
    addMesh(buildingLayer, new THREE.SphereGeometry(0.18, 12, 8), new THREE.MeshStandardMaterial({ color: 0xbfcad0, metalness: 0.55, roughness: 0.28 }), position as [number, number, number], 'cctv');
  }

  // Tall precision-cooling cabinets placed in opposite corners on both levels.
  const indoorCoolerLevels = [
    { floorY: 0.12, corners: [[2.4, 2.0], [27.6, 18.0]] },
    { floorY: 4.18, corners: [[2.4, 2.0], [27.6, 18.0]] },
  ];
  for (const { floorY, corners } of indoorCoolerLevels) {
    for (const [x, z] of corners) {
      const frontDirection = z < 10 ? 1 : -1;
      const bodyCenterY = floorY + 1.61;
      const frontZ = z + frontDirection * 0.6;
      addBox(buildingLayer, [1.45, 0.14, 1.25], [x, floorY + 0.09, z], 0x68787d, 'hvac', { roughness: 0.52, metalness: 0.42 });
      for (const dx of [-0.48, 0.48]) {
        addBox(buildingLayer, [0.12, 0.28, 0.12], [x + dx, floorY + 0.3, z], 0x46565c, 'hvac', { roughness: 0.55, metalness: 0.42 });
      }
      addBox(buildingLayer, [1.35, 2.38, 1.15], [x, bodyCenterY, z], 0x9aa9a9, 'hvac', { roughness: 0.62, metalness: 0.24 });
      addBox(buildingLayer, [1.12, 1.88, 0.05], [x, bodyCenterY, frontZ], 0x35454b, 'hvac', { roughness: 0.58, metalness: 0.28 });
      for (const fanOffsetY of [-0.48, 0.48]) {
        addMesh(buildingLayer, new THREE.TorusGeometry(0.29, 0.035, 8, 20), material(0x70a6b0, 0.38, 0.48), [x, bodyCenterY + fanOffsetY, frontZ + frontDirection * 0.045], 'hvac');
        addMesh(buildingLayer, new THREE.SphereGeometry(0.065, 10, 8), material(0xc3d0d0, 0.36, 0.35), [x, bodyCenterY + fanOffsetY, frontZ + frontDirection * 0.055], 'hvac');
      }
      addBox(buildingLayer, [0.24, 0.16, 0.04], [x + 0.35, floorY + 2.62, frontZ + frontDirection * 0.04], 0x66b8d5, 'hvac', { roughness: 0.4, metalness: 0.22 });
      addWireBetween(buildingLayer, new THREE.Vector3(x, floorY + 2.8, z - frontDirection * 0.5), new THREE.Vector3(x, floorY + 3.35, z - frontDirection * 0.5), 0x66b8d5, 0.03, 'hvac');
    }
  }

  const rackBody = new THREE.BoxGeometry(0.9, 2.4, 0.95);
  const rackFront = new THREE.BoxGeometry(0.78, 2.2, 0.035);
  const racks = new THREE.InstancedMesh(rackBody, material(0x303b43, 0.42, 0.62), 6);
  const doors = new THREE.InstancedMesh(rackFront, material(0x55646b, 0.48, 0.38), 6);
  const pdus = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 1.6, 0.09), material(colors.yellow, 0.38, 0.25), 6);
  racks.userData.itemId = 'servers';
  doors.userData.itemId = 'servers';
  pdus.userData.itemId = 'spd-t3';
  clickable.push(racks, doors, pdus);
  const rackPositions: Array<[number, number]> = [[18, 7.4], [21, 7.4], [24, 7.4], [18, 12.5], [21, 12.5], [24, 12.5]];
  const dummy = new THREE.Object3D();
  rackPositions.forEach(([x, z], index) => {
    dummy.position.set(x, 1.46, z);
    dummy.updateMatrix();
    racks.setMatrixAt(index, dummy.matrix);
    dummy.position.set(x, 1.48, z + 0.49);
    dummy.updateMatrix();
    doors.setMatrixAt(index, dummy.matrix);
    dummy.position.set(x + 0.34, 1.48, z + 0.55);
    dummy.updateMatrix();
    pdus.setMatrixAt(index, dummy.matrix);
  });
  buildingLayer.add(racks, doors, pdus);
  addLabel('tgbt', 'TGBT · T1', new THREE.Vector3(4.2, 2.8, 6.2));
  addLabel('ups', 'ASI · 20 kVA', new THREE.Vector3(7.6, 2.4, 6.2));
  addLabel('servers', '6 baies · PDU T3', new THREE.Vector3(21, 3.1, 10));
  addLabel('building', '30 × 20 × 8 m', new THREE.Vector3(15, 7.6, 0));
}

function createSurgeProtections(): void {
  const surge = layer('surge');
  addCabinet(surge, 'spd-t1', 'SPD · T1', [4.25, 0.42, 5.61], [0.7, 0.52, 0.24], colors.yellow);
  addCabinet(surge, 'spd-t2', 'SPD · T2', [9.5, 0.48, 5.61], [0.58, 0.46, 0.24], colors.yellow);
  const signal = addCabinet(surge, 'spd-signal', 'SPD SIGNAL', [10.55, 0.45, 7.1], [0.42, 0.48, 0.3], colors.violet);
  signal.rotation.y = -0.15;
  const signalBar = addBox(surge, [0.85, 0.08, 0.06], [10.35, 0.66, 7.3], colors.violet, 'spd-signal');
  signalBar.rotation.y = Math.PI / 3;
  addLabel('spd-t1', 'TYPE 1', new THREE.Vector3(4.25, 1.12, 5.7));
  addLabel('spd-t2', 'TYPE 2', new THREE.Vector3(9.5, 1.05, 5.7));
  addLabel('spd-signal', 'SIGNAL', new THREE.Vector3(10.55, 1.08, 7.1));
}

function createExternalProtection(): void {
  const external = layer('external');
  const protection = layer('cone');
  protection.visible = false;
  const pdaX = 15;
  const pdaZ = 10;

  const mast = addMesh(external, new THREE.CylinderGeometry(0.075, 0.11, 5, 10), material(0xaaa79a, 0.32, 0.78), [pdaX, 10.5, pdaZ], 'pda');
  mast.castShadow = true;
  addMesh(external, new THREE.SphereGeometry(0.19, 16, 12), new THREE.MeshStandardMaterial({ color: colors.red, metalness: 0.48, roughness: 0.28, emissive: 0x7b1e16, emissiveIntensity: 0.45 }), [pdaX, 12.78, pdaZ], 'pda');
  addMesh(external, new THREE.ConeGeometry(0.06, 0.22, 8), material(0xd0c8b3, 0.28, 0.8), [pdaX, 12.91, pdaZ], 'pda');
  addBox(external, [0.58, 0.2, 0.58], [pdaX, 8.28, pdaZ], 0x747e7d, 'pda', { metalness: 0.65 });

  addLine(external, [new THREE.Vector3(15, 8.08, 10), new THREE.Vector3(7.5, 8.08, 10), new THREE.Vector3(0.12, 8.08, 10)], colors.red, 0.055, 'down-west', 28);
  addLine(external, [new THREE.Vector3(15, 8.08, 10), new THREE.Vector3(22.5, 8.08, 10), new THREE.Vector3(29.88, 8.08, 10)], colors.red, 0.055, 'down-east', 28);
  addBox(external, [1.1, 0.12, 0.12], [15, 8.2, 10], 0xe8ecec, 'pda', { roughness: 0.45, metalness: 0.55 });
  addLine(external, [new THREE.Vector3(0.12, 8.08, 10), new THREE.Vector3(0.12, 5.2, 10), new THREE.Vector3(0.12, 2.1, 10), new THREE.Vector3(0.12, -0.12, 10)], colors.red, 0.065, 'down-west', 28);
  addLine(external, [new THREE.Vector3(29.88, 8.08, 10), new THREE.Vector3(29.88, 5.2, 10), new THREE.Vector3(29.88, 2.1, 10), new THREE.Vector3(29.88, -0.12, 10)], colors.red, 0.065, 'down-east', 28);
  addMesh(external, new THREE.TorusGeometry(0.18, 0.035, 8, 18), material(0xe6a95b, 0.35, 0.55), [0.12, 2.35, 10.08], 'down-west').rotation.x = Math.PI / 2;
  addMesh(external, new THREE.TorusGeometry(0.18, 0.035, 8, 18), material(0xe6a95b, 0.35, 0.55), [29.88, 2.35, 10.08], 'down-east').rotation.x = Math.PI / 2;

  for (const [id, x] of [['down-west', 0.12], ['down-east', 29.88]] as const) {
    addBox(external, [0.17, 1.7, 0.2], [x, 0.9, 10.08], 0x59666b, id, { roughness: 0.75, metalness: 0.16 });
    addBox(external, [0.22, 0.12, 0.2], [x, 2.03, 10.08], 0xe9a46e, id, { roughness: 0.55, metalness: 0.32 });
    addBox(external, [0.23, 0.32, 0.18], [x, 2.35, 10.06], colors.red, id, { roughness: 0.42 });
  }
  const counter = addBox(external, [0.24, 0.34, 0.15], [0.38, 2.42, 10.16], 0x252f35, 'down-west', { roughness: 0.4, metalness: 0.3 });
  counter.name = 'Compteur de coups de foudre';
  addBox(external, [0.14, 0.09, 0.025], [0.38, 2.43, 10.24], 0xf0c953, 'down-west', { roughness: 0.4 });

  const coneBody = new THREE.MeshStandardMaterial({ color: 0xf1d893, roughness: 0.98, metalness: 0, transparent: true, opacity: 0.055, side: THREE.DoubleSide, depthWrite: false });
  addMesh(protection, new THREE.CylinderGeometry(47.7, 49.5, 8, 56, 1, true), coneBody, [15, 4, 10], 'cone');
  addMesh(protection, new THREE.ConeGeometry(47.7, 5, 56, 1, true), coneBody, [15, 10.5, 10], 'cone');
  addLine(protection, [new THREE.Vector3(15, 13, 10), new THREE.Vector3(15, 0, 10)], 0xf1d893, 0.018, 'cone', 12);

  addLabel('pda', 'PDA · ΔT 30 µs', new THREE.Vector3(15, 13.55, 10));
  addLabel('down-west', 'DESCENTE · JOINT · COMPTEUR', new THREE.Vector3(0, 4.9, 9.6));
}

function createEarthSystem(): void {
  const earth = layer('earth');
  const ringId = 'earth-ring';
  const ringX1 = -1.5;
  const ringX2 = 31.5;
  const ringZ1 = -1.5;
  const ringZ2 = 21.5;
  const ringY = -0.6;
  const ringCorners = [
    new THREE.Vector3(ringX1, ringY, ringZ1),
    new THREE.Vector3(ringX2, ringY, ringZ1),
    new THREE.Vector3(ringX2, ringY, ringZ2),
    new THREE.Vector3(ringX1, ringY, ringZ2),
  ];
  ringCorners.forEach((start, index) => {
    const a = ringCorners[index];
    const b = ringCorners[(index + 1) % ringCorners.length];
    addWireBetween(earth, new THREE.Vector3(a.x, 0.02, a.z), new THREE.Vector3(b.x, 0.02, b.z), 0xd09a62, 0.055, ringId);
  });

  const branchY = -0.12;
  const branches = (x: number, id: string, direction: -1 | 1) => {
    const origin = new THREE.Vector3(x, branchY, 10);
    [-35, 0, 35].forEach((angle) => {
      const radians = THREE.MathUtils.degToRad(angle);
      const end = new THREE.Vector3(
        origin.x + direction * Math.cos(radians) * 7,
        branchY,
        origin.z + Math.sin(radians) * 7,
      );
      const conductor = addWireBetween(earth, origin, end, 0xb88757, 0.055, id);
      const conductorMaterial = conductor.material as THREE.MeshStandardMaterial;
      conductorMaterial.emissive.set(0x75471f);
      conductorMaterial.emissiveIntensity = 0.9;
    });
  };
  branches(0.12, 'earth-west', -1);
  branches(29.88, 'earth-east', 1);
  addWireBetween(earth, new THREE.Vector3(0.12, branchY, 10), new THREE.Vector3(0.12, 0.42, 10), 0xd09a62, 0.065, 'earth-west');
  addWireBetween(earth, new THREE.Vector3(29.88, branchY, 10), new THREE.Vector3(29.88, 0.42, 10), 0xd09a62, 0.065, 'earth-east');
  for (const x of [0.12, 29.88]) {
    addBox(earth, [0.24, 0.08, 0.24], [x, 0.08, 10], 0xe5a768, 'earth-ring', { roughness: 0.45, metalness: 0.35 });
  }
  addWireBetween(earth, new THREE.Vector3(2.4, -0.6, 6.4), new THREE.Vector3(2.4, 0.42, 6.4), colors.earth, 0.035, 'bep');
  addWireBetween(earth, new THREE.Vector3(-1.5, -0.6, 6.4), new THREE.Vector3(2.4, -0.6, 6.4), colors.earth, 0.035, 'earth-ring');
  addBox(earth, [0.36, 0.06, 0.36], [0.12, -0.57, 10], 0xb68b68, 'earth-west', { metalness: 0.4 });
  addBox(earth, [0.36, 0.06, 0.36], [29.88, -0.57, 10], 0xb68b68, 'earth-east', { metalness: 0.4 });

  const meshLines = new THREE.Group();
  meshLines.name = 'maillage équipotentiel sous plancher';
  earth.add(meshLines);
  for (let x = 17.4; x <= 25.3; x += 2) addWireBetween(meshLines, new THREE.Vector3(x, 0.34, 6.1), new THREE.Vector3(x, 0.34, 14), colors.earth, 0.018, 'earth-ring');
  for (let z = 6.1; z <= 14; z += 1.95) addWireBetween(meshLines, new THREE.Vector3(17.4, 0.34, z), new THREE.Vector3(25.3, 0.34, z), colors.earth, 0.018, 'earth-ring');
  addLabel('earth-ring', 'TERRE · R = 5,95 Ω', new THREE.Vector3(16, -0.48, -1.5));
  addLabel('earth-west', 'PATTE D’OIE', new THREE.Vector3(-5.4, -0.36, 10));
  addLabel('earth-east', 'DESCENTE → TERRE', new THREE.Vector3(29.88, 1.15, 10));
}

function createPylon(parent: THREE.Object3D): void {
  const id = 'pylon';
  const centerX = -22;
  const centerZ = 10;
  const baseY = 0;
  const topY = 16;
  const halfBase = 1.55;
  const halfTop = 0.42;

  addBox(parent, [3.8, 0.28, 3.8], [centerX, 0.14, centerZ], 0x7d8989, id, { roughness: 0.68, metalness: 0.16 });

  const legs = [
    [centerX - halfBase, centerZ - halfBase, centerX - halfTop, centerZ - halfTop],
    [centerX + halfBase, centerZ - halfBase, centerX + halfTop, centerZ - halfTop],
    [centerX - halfBase, centerZ + halfBase, centerX - halfTop, centerZ + halfTop],
    [centerX + halfBase, centerZ + halfBase, centerX + halfTop, centerZ + halfTop],
  ];
  legs.forEach(([x1, z1, x2, z2]) => {
    addWireBetween(parent, new THREE.Vector3(x1, baseY, z1), new THREE.Vector3(x2, topY, z2), 0x879798, 0.085, id);
  });

  for (let y = 1.8; y <= 14.8; y += 2.3) {
    const fraction = y / topY;
    const half = THREE.MathUtils.lerp(halfBase, halfTop, fraction);
    addWireBetween(parent, new THREE.Vector3(centerX - half, y, centerZ - half), new THREE.Vector3(centerX + half, y, centerZ - half), 0x9aa6a6, 0.055, id);
    addWireBetween(parent, new THREE.Vector3(centerX - half, y, centerZ + half), new THREE.Vector3(centerX + half, y, centerZ + half), 0x9aa6a6, 0.055, id);
    addWireBetween(parent, new THREE.Vector3(centerX - half, y, centerZ - half), new THREE.Vector3(centerX - half, y, centerZ + half), 0x718181, 0.045, id);
    addWireBetween(parent, new THREE.Vector3(centerX + half, y, centerZ - half), new THREE.Vector3(centerX + half, y, centerZ + half), 0x718181, 0.045, id);
  }

  for (let y = 2.2; y < 13.8; y += 2.3) {
    const f1 = y / topY;
    const f2 = (y + 2.3) / topY;
    const h1 = THREE.MathUtils.lerp(halfBase, halfTop, f1);
    const h2 = THREE.MathUtils.lerp(halfBase, halfTop, f2);
    addWireBetween(parent, new THREE.Vector3(centerX - h1, y, centerZ - h1), new THREE.Vector3(centerX - h2, y + 2.3, centerZ + h2), 0x6c7b7c, 0.038, id);
    addWireBetween(parent, new THREE.Vector3(centerX + h1, y, centerZ - h1), new THREE.Vector3(centerX + h2, y + 2.3, centerZ + h2), 0x6c7b7c, 0.038, id);
  }

  const crossarmY = 12.9;
  for (const z of [centerZ - 1.65, centerZ, centerZ + 1.65]) {
    addWireBetween(parent, new THREE.Vector3(centerX - 2.2, crossarmY, z), new THREE.Vector3(centerX + 2.2, crossarmY, z), 0x899898, 0.065, id);
    for (const dx of [-1.9, 0, 1.9]) {
      addMesh(parent, new THREE.CylinderGeometry(0.075, 0.075, 0.38, 10), material(0xd8d1bd, 0.24, 0.08), [centerX + dx, crossarmY - 0.48, z], id);
      addMesh(parent, new THREE.TorusGeometry(0.16, 0.025, 8, 16), material(0xbec8c4, 0.22, 0.18), [centerX + dx, crossarmY - 0.72, z], id);
    }
  }

  const phaseZ = [centerZ - 1.65, centerZ, centerZ + 1.65];
  const phaseColors = [0xd44b42, 0xe0a53a, 0x4f91b4];
  phaseZ.forEach((z, phase) => {
    addLine(parent, [
      new THREE.Vector3(centerX - 1.9, crossarmY - 0.78, z),
      new THREE.Vector3(-15.4, crossarmY - 1.1, z),
      new THREE.Vector3(-11.2, 10.15, z),
      new THREE.Vector3(-9.55, 3.38, z),
    ], phaseColors[phase], 0.028, 'pylon-phase', 32);
  });

  addWireBetween(parent, new THREE.Vector3(centerX, 13.7, centerZ), new THREE.Vector3(centerX, 16.5, centerZ), 0x7f9090, 0.045, id);
  addMesh(parent, new THREE.CylinderGeometry(0.14, 0.14, 0.42, 10), material(0x697879, 0.38, 0.5), [centerX, 16.72, centerZ], id);
  addLabel('pylon', 'ANTENNE HTA · 20 kV', new THREE.Vector3(centerX, 17.4, centerZ));
}

function createElectricalNetwork(): void {
  const electrical = layer('electrical');
  const cables = layer('cables');
  const hvac = layer('hvac');
  const id = 'substation';

  addPillar(electrical, -9.5, 10, 0.8, 0x66757c, id);
  addBox(electrical, [3.2, 2.55, 2.4], [-8, 1.58, 10], 0x7c8889, 'transformer', { roughness: 0.82, metalness: 0.16 });
  addBox(electrical, [2.7, 0.24, 2.15], [-8, 2.94, 10], 0x58686d, 'transformer', { roughness: 0.68 });
  for (let i = 0; i < 5; i++) addBox(electrical, [0.13, 1.65, 1.5], [-9.22 + i * 0.58, 1.48, 11.28], 0x59686d, 'transformer', { roughness: 0.8 });
  addBox(electrical, [0.72, 1.3, 0.82], [-5.7, 1.03, 10], 0x43535b, 'substation', { roughness: 0.68 });
  const transformerRing = addMesh(electrical, new THREE.TorusGeometry(0.31, 0.055, 8, 20), material(colors.blue, 0.36, 0.34), [-7.3, 2.5, 11.24], 'transformer');
  transformerRing.rotation.x = Math.PI / 2;
  addLabel('transformer', 'TRANSFORMATEUR · 630 kVA', new THREE.Vector3(-8, 3.9, 10));
  createPylon(electrical);

  // Connection HTA three-phase from the pylon to the transformer bushings.
  const htaPhaseColors = [0xd44b42, 0xe0a53a, 0x9c72c7];
  const htaPhaseZ = [8.85, 10, 11.15];
  const transformerBushings = [-9.55, -8, -6.45];

  htaPhaseZ.forEach((z, index) => {
    const phaseColor = htaPhaseColors[index];

    for (let disc = 0; disc < 3; disc++) {
      addMesh(
        electrical,
        new THREE.CylinderGeometry(0.13 - disc * 0.018, 0.13 - disc * 0.018, 0.055, 12),
        material(0xcac7b4, 0.28, 0.08),
        [-21.7, 12.8 - disc * 0.16, z],
        'transformer',
      );
    }

    addLine(
      electrical,
      [
        new THREE.Vector3(-21.7, 12.35, z),
        new THREE.Vector3(-17.2, 12.35, z),
        new THREE.Vector3(-14.2, 11.45, z),
        new THREE.Vector3(-11.2, 10.15, z),
        new THREE.Vector3(transformerBushings[index], 4.05, z),
        new THREE.Vector3(transformerBushings[index], 3.38, z),
      ],
      phaseColor,
      0.035,
      'transformer',
      32,
    );

    addPillar(electrical, transformerBushings[index], z, 0.86, 0xbfc6c2, 'transformer');
    addMesh(
      electrical,
      new THREE.CylinderGeometry(0.105, 0.105, 0.28, 10),
      material(0xb9b0a1, 0.3, 0.05),
      [transformerBushings[index], 3.13, z],
      'transformer',
    );
    const clamp = addMesh(
      electrical,
      new THREE.TorusGeometry(0.13, 0.022, 8, 16),
      material(0x64747a, 0.32, 0.62),
      [transformerBushings[index], 3.38, z],
      'transformer',
    );
    clamp.rotation.x = Math.PI / 2;
  });

  addWireBetween(electrical, new THREE.Vector3(-11.2, 10.15, 8.85), new THREE.Vector3(-11.2, 10.15, 11.15), 0x9ba3a3, 0.055, 'transformer');
  addWireBetween(electrical, new THREE.Vector3(-9.55, 3.38, 10), new THREE.Vector3(-6.45, 3.38, 10), 0x9ba3a3, 0.085, 'transformer');
  addWireBetween(electrical, new THREE.Vector3(-9.55, 3.38, 10), new THREE.Vector3(-9.55, 3.38, 8.85), 0x9ba3a3, 0.035, 'transformer');
  addWireBetween(electrical, new THREE.Vector3(-8, 3.38, 10), new THREE.Vector3(-8, 3.38, 10), 0x9ba3a3, 0.035, 'transformer');
  addWireBetween(electrical, new THREE.Vector3(-6.45, 3.38, 10), new THREE.Vector3(-6.45, 3.38, 11.15), 0x9ba3a3, 0.035, 'transformer');
  addLabel('transformer', 'HTA 20 kV · L1 / L2 / L3', new THREE.Vector3(-11.8, 11.8, 10));
  addLine(cables, [new THREE.Vector3(-6.3, 0.55, 9.6), new THREE.Vector3(-4, 0.55, 9.6), new THREE.Vector3(-4, 0.55, 6.55), new THREE.Vector3(4.2, 0.55, 6.55)], colors.blue, 0.075, 'cables');
  addLine(cables, [new THREE.Vector3(4.8, 0.73, 6.2), new THREE.Vector3(7.55, 0.73, 6.2)], colors.blue, 0.055, 'cables');
  addLine(cables, [new THREE.Vector3(8.1, 0.72, 6.2), new THREE.Vector3(9.45, 0.72, 6.2)], colors.blue, 0.05, 'cables');
  addLine(cables, [new THREE.Vector3(10, 0.72, 6.2), new THREE.Vector3(16, 0.72, 6.2), new THREE.Vector3(16, 0.68, 7.4), new THREE.Vector3(18, 0.68, 7.4)], colors.blue, 0.04, 'cables');
  addLine(cables, [new THREE.Vector3(10, 1.15, 6.6), new THREE.Vector3(16.1, 1.15, 6.6), new THREE.Vector3(16.1, 1.2, 12.5), new THREE.Vector3(18, 1.2, 12.5)], colors.cyan, 0.025, 'spd-signal');
  addLine(cables, [new THREE.Vector3(10.3, 1.05, 7.2), new THREE.Vector3(11.9, 1.05, 7.2), new THREE.Vector3(11.9, 1.05, 5.7)], colors.violet, 0.032, 'spd-signal');
  addLabel('cables', 'PUISSANCE · DONNÉES · FIBRE', new THREE.Vector3(15, 2.1, 6.8));

  const rooftopRoom = addBox(hvac, [4.7, 2.2, 4.3], [26.3, 9.22, 15.1], 0x778389, 'roof', { roughness: 0.83, metalness: 0.08 });
  rooftopRoom.material = new THREE.MeshStandardMaterial({ color: 0x778389, roughness: 0.82, metalness: 0.07, transparent: true, opacity: 0.86 });
  addBox(hvac, [4.95, 0.14, 4.55], [26.3, 10.4, 15.1], 0x9ba5a5, 'roof', { roughness: 0.68 });
  rooftopRoom.userData.itemId = 'roof';
  for (const z of [12.8, 17.4]) {
    addBox(hvac, [2.4, 1.45, 1.2], [26.3, 9.05, z], 0x75858b, 'hvac', { roughness: 0.65, metalness: 0.18 });
    addBox(hvac, [1.8, 0.12, 0.82], [26.3, 9.82, z], 0x9ba7a8, 'hvac', { roughness: 0.55 });
  }
  addLabel('hvac', 'UNITÉ INTERIEURE', new THREE.Vector3(26.3, 11.0, 15.1));
  const hvacPositions = [5.2, 10.1, 15, 19.9, 24.8];
  const proceduralUnits: THREE.Group[] = [];
  hvacPositions.forEach((x, index) => {
    const unit = new THREE.Group();
    unit.name = `groupe-climatisation-toiture-${index + 1}`;
    unit.position.set(x, 8.12, 4.2);
    hvac.add(unit);

    addBox(unit, [2.1, 1.2, 2.1], [0, 0.62, 0], 0x89948f, 'hvac', { roughness: 0.7, metalness: 0.22 });
    addMesh(unit, new THREE.TorusGeometry(0.47, 0.055, 8, 20), material(0x56656b, 0.52, 0.4), [0, 1.26, 0], 'hvac');
    addMesh(unit, new THREE.CylinderGeometry(0.4, 0.4, 0.04, 20), material(0x66747a, 0.55, 0.25), [0, 1.27, 0], 'hvac');
    for (let f = 0; f < 4; f++) addBox(unit, [0.035, 0.72, 1.35], [-0.88 + f * 0.2, 0.58, 0], 0x52636a, 'hvac', { metalness: 0.38 });

    addBox(hvac, [2.4, 0.10, 2.4], [x, 8.08, 4.2], 0x66777a, 'hvac', { roughness: 0.48, metalness: 0.42 });
    for (const dx of [-0.82, 0.82]) {
      addPillar(hvac, x + dx, 4.2, 0.32, 0x46565c, 'hvac');
    }

    const trayX = 26.3 - (index % 2) * 0.55;
    addBox(hvac, [0.16, 0.07, 9.0], [trayX, 8.20, 10.3], 0x66777a, 'hvac', { roughness: 0.42, metalness: 0.48 });

    const feedRoute = [
      new THREE.Vector3(x - 0.58, 8.32, 4.2),
      new THREE.Vector3(x - 0.58, 8.32, 5.6),
      new THREE.Vector3(trayX - 0.55, 8.32, 5.6),
      new THREE.Vector3(trayX - 0.55, 8.32, 14.8),
    ];
    addLine(hvac, feedRoute, 0xd3a65d, 0.038, 'hvac', 24);

    const refrigerantRoute = [
      new THREE.Vector3(x - 0.18, 8.36, 4.2),
      new THREE.Vector3(x - 0.18, 8.36, 5.55),
      new THREE.Vector3(trayX - 0.28, 8.36, 5.55),
      new THREE.Vector3(trayX - 0.28, 8.36, 14.8),
    ];
    addLine(hvac, refrigerantRoute, 0x6bc0d6, 0.032, 'hvac', 24);

    const controlRoute = [
      new THREE.Vector3(x + 0.58, 8.28, 4.2),
      new THREE.Vector3(x + 0.58, 8.28, 5.65),
      new THREE.Vector3(trayX + 0.55, 8.28, 5.65),
      new THREE.Vector3(trayX + 0.55, 8.28, 14.8),
    ];
    addLine(hvac, controlRoute, 0x72b78f, 0.025, 'hvac', 24);

    addLine(hvac, [
      new THREE.Vector3(trayX - 0.55, 8.32, 14.8),
      new THREE.Vector3(trayX - 0.55, 8.32, 15.1),
      new THREE.Vector3(26.3, 8.32, 15.1),
      new THREE.Vector3(26.3, 8.32, 12.8),
    ], 0xd3a65d, 0.038, 'hvac', 20);

    addBox(hvac, [0.28, 0.38, 0.12], [x - 0.58, 8.36, 4.06], 0x59666b, 'hvac', { roughness: 0.42, metalness: 0.44 });
    proceduralUnits.push(unit);
  });
  addLabel('hvac', '5 GROUPES DE CLIMATISATION', new THREE.Vector3(15, 10.9, 4.2));

  const loader = new GLTFLoader();
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('/draco/');
  loader.setDRACOLoader(dracoLoader);
  loader.load(
    '/models/exterior_aircon_unit/exterior_aircon_unit_1k.gltf',
    (gltf) => {
      const model = gltf.scene;
      model.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      const scale = 2.15 / Math.max(size.x, size.y, size.z);
      model.scale.setScalar(scale);
      model.position.set(-bounds.getCenter(new THREE.Vector3()).x * scale, -bounds.min.y * scale, -bounds.getCenter(new THREE.Vector3()).z * scale);
      for (const x of hvacPositions) {
        const instance = model.clone(true);
        instance.position.x += x;
        instance.position.y += 8.12;
        instance.position.z += 4.2;
        instance.traverse((object) => {
          if ((object as THREE.Mesh).isMesh) {
            object.userData.itemId = 'hvac';
            const mesh = object as THREE.Mesh;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            clickable.push(mesh);
          }
        });
        hvac.add(instance);
      }
      proceduralUnits.forEach((unit) => (unit.visible = false));
      loadingLabel.textContent = 'Modèle CC0 de climatisation chargé';
      dracoLoader.dispose();
    },
    undefined,
    (error) => {
      console.error('Échec du chargement du modèle Poly Haven exterior_aircon_unit ; les unités procédurales restent actives.', error);
      loadingLabel.textContent = 'Unités de climatisation procédurales (modèle externe indisponible)';
      window.setTimeout(() => {
        if (loading.classList.contains('loaded')) return;
        loading.classList.add('loaded');
      }, 700);
      dracoLoader.dispose();
    },
  );
}

function makeRoute(points: THREE.Vector3[]): THREE.CurvePath<THREE.Vector3> {
  const route = new THREE.CurvePath<THREE.Vector3>();
  for (let index = 1; index < points.length; index++) {
    route.add(new THREE.LineCurve3(points[index - 1], points[index]));
  }
  return route;
}

function createRouteTrace(parent: THREE.Object3D, route: THREE.CurvePath<THREE.Vector3>, color: number): THREE.Line {
  const geometry = new THREE.BufferGeometry().setFromPoints(route.getPoints(240));
  geometry.setDrawRange(0, 0);
  const trace = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  }));
  trace.visible = false;
  trace.renderOrder = 5;
  parent.add(trace);
  return trace;
}

function createStormClouds(): void {
  const cloudGeometry = new THREE.SphereGeometry(1, 20, 14);
  const cloudVertices = cloudGeometry.getAttribute('position');
  for (let index = 0; index < cloudVertices.count; index++) {
    const direction = new THREE.Vector3().fromBufferAttribute(cloudVertices, index).normalize();
    const variation = Math.sin(direction.x * 7.3 + direction.z * 4.9) * 0.07
      + Math.sin(direction.y * 9.1 + direction.x * 3.7) * 0.045;
    direction.multiplyScalar(1 + variation);
    cloudVertices.setXYZ(index, direction.x, direction.y, direction.z);
  }
  cloudVertices.needsUpdate = true;
  cloudGeometry.computeVertexNormals();
  const cloudMaterials = [
    new THREE.MeshStandardMaterial({ color: 0x45535d, roughness: 1, metalness: 0, emissive: 0x111a20, emissiveIntensity: 0.2 }),
    new THREE.MeshStandardMaterial({ color: 0x35434d, roughness: 1, metalness: 0, emissive: 0x0d151b, emissiveIntensity: 0.18 }),
  ];
  const formations = [
    {
      center: [15, 25, 10],
      puffs: [
        [-10, 0, 0, 4.2, 1.8, 3.2], [-6, 0.8, 1, 4.4, 2.2, 3.8],
        [-2, 1.4, 0, 4.8, 2.5, 4.2], [3, 0.7, 1, 5, 2.1, 4],
        [8, 0, 0, 4.6, 1.9, 3.7], [-5, -1.1, -2, 4.8, 1.5, 3.4],
        [1, -1.2, -2, 5.2, 1.6, 3.8], [7, -1, -1, 4.4, 1.5, 3.2],
      ],
      speed: 0.13,
    },
    {
      center: [-5, 23, -7],
      puffs: [
        [-4, 0, 0, 4.5, 1.7, 3.5], [0, 0.8, 1, 4.6, 2, 3.7],
        [4, 0, 0, 4.2, 1.7, 3.4], [0, -0.8, -1, 5, 1.5, 3.8],
      ],
      speed: 0.09,
    },
    {
      center: [37, 24, 19],
      puffs: [
        [-4, 0, 0, 4.4, 1.8, 3.4], [0, 0.8, 1, 4.8, 2.1, 3.8],
        [4, 0, 0, 4.2, 1.7, 3.3], [0, -0.8, -1, 5, 1.5, 3.8],
      ],
      speed: 0.11,
    },
  ];

  formations.forEach((formation, index) => {
    const group = new THREE.Group();
    group.position.set(...formation.center as [number, number, number]);
    formation.puffs.forEach(([x, y, z, scaleX, scaleY, scaleZ], puffIndex) => {
      const puff = new THREE.Mesh(cloudGeometry, cloudMaterials[(puffIndex + index) % cloudMaterials.length]);
      puff.position.set(x, y, z);
      puff.scale.set(scaleX, scaleY, scaleZ);
      puff.castShadow = false;
      puff.receiveShadow = false;
      group.add(puff);
    });
    scene.add(group);
    stormClouds.push({
      group,
      x: group.position.x,
      y: group.position.y,
      speed: formation.speed,
      phase: index * 1.7,
    });
  });
}

function createLightningBoltGeometry(target: THREE.Vector3, radius: number): THREE.TubeGeometry {
  const top = new THREE.Vector3(15, 29.2, 10);
  const points: THREE.Vector3[] = [];
  const segments = 28;
  const seed = target.x * 0.23 + target.y * 3.17 + target.z * 0.73;
  for (let index = 0; index <= segments; index++) {
    const progress = index / segments;
    const jitterX = index === 0 || index === segments ? 0 : Math.sin(index * 12.9898 + seed) * 1.35;
    const jitterZ = index === 0 || index === segments ? 0 : Math.sin(index * 78.233 + seed + 2.4) * 1.35;
    points.push(new THREE.Vector3(
      THREE.MathUtils.lerp(top.x, target.x, progress) + jitterX,
      THREE.MathUtils.lerp(top.y, target.y, progress),
      THREE.MathUtils.lerp(top.z, target.z, progress) + jitterZ,
    ));
  }
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  return new THREE.TubeGeometry(curve, segments, radius, 5, false);
}

function setLightningArc(target: THREE.Vector3): void {
  arc.geometry.dispose();
  arc.geometry = createLightningBoltGeometry(target, 0.065);
  arcGlow.geometry.dispose();
  arcGlow.geometry = createLightningBoltGeometry(target, 0.19);
  arc.geometry.setDrawRange(0, 0);
  arcGlow.geometry.setDrawRange(0, 0);
}

function createLightning(): void {
  const group = new THREE.Group();
  group.name = 'simulation-foudre';
  scene.add(group);
  const boltTarget = new THREE.Vector3(15, 13, 10);
  arc = new THREE.Mesh(
    createLightningBoltGeometry(boltTarget, 0.065),
    new THREE.MeshBasicMaterial({ color: 0xe7f5ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
  );
  arcGlow = new THREE.Mesh(
    createLightningBoltGeometry(boltTarget, 0.19),
    new THREE.MeshBasicMaterial({ color: 0x83c8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
  );
  setLightningArc(new THREE.Vector3(15, 13, 10));
  group.add(arc);
  group.add(arcGlow);
  pulse = addMesh(group, new THREE.SphereGeometry(0.2, 12, 8), new THREE.MeshBasicMaterial({
    color: 0xffc15c,
    depthTest: false,
    toneMapped: false,
  }), [15, 13, 10]);
  pulse.renderOrder = 6;
  pulse.visible = false;
  pulseEast = pulse.clone();
  pulseEast.visible = false;
  group.add(pulseEast);
  lightningLight = new THREE.PointLight(0xb9dcff, 0, 34, 2);
  lightningLight.position.set(15, 20, 10);
  group.add(lightningLight);
  lightningLightEast = new THREE.PointLight(0xb9dcff, 0, 34, 2);
  lightningLightEast.position.set(15, 20, 10);
  group.add(lightningLightEast);
  cloudFlashLight = new THREE.PointLight(0xd9edff, 0, 48, 1.4);
  cloudFlashLight.position.set(15, 27.5, 10);
  group.add(cloudFlashLight);

  protectedWestPath = makeRoute([
    new THREE.Vector3(15, 13, 10),
    new THREE.Vector3(15, 8.08, 10),
    new THREE.Vector3(7.5, 8.08, 10),
    new THREE.Vector3(0.12, 8.08, 10),
    new THREE.Vector3(0.12, 5.2, 10),
    new THREE.Vector3(0.12, 2.1, 10),
    new THREE.Vector3(0.12, -0.12, 10),
    new THREE.Vector3(-6.88, -0.12, 10),
  ]);
  protectedEastPath = makeRoute([
    new THREE.Vector3(15, 13, 10),
    new THREE.Vector3(15, 8.08, 10),
    new THREE.Vector3(22.5, 8.08, 10),
    new THREE.Vector3(29.88, 8.08, 10),
    new THREE.Vector3(29.88, 5.2, 10),
    new THREE.Vector3(29.88, 2.1, 10),
    new THREE.Vector3(29.88, -0.12, 10),
    new THREE.Vector3(36.88, -0.12, 10),
  ]);
  unprotectedPath = makeRoute([
    new THREE.Vector3(15, 8.08, 10),
    new THREE.Vector3(15, 6.2, 10),
    new THREE.Vector3(15, 4.0, 10),
    new THREE.Vector3(14.2, 2.1, 8.8),
    new THREE.Vector3(11.0, 0.55, 7.2),
    new THREE.Vector3(7.6, 0.55, 6.1),
    new THREE.Vector3(4.2, 0.55, 6.1),
  ]);
  unprotectedBranchPath = makeRoute([
    new THREE.Vector3(15, 8.08, 10),
    new THREE.Vector3(17.2, 6.8, 11.4),
    new THREE.Vector3(19.0, 4.2, 12.5),
    new THREE.Vector3(18.0, 1.2, 12.5),
  ]);
  protectedWestTrace = createRouteTrace(group, protectedWestPath, 0xffc15c);
  protectedEastTrace = createRouteTrace(group, protectedEastPath, 0xffc15c);
  unprotectedTrace = createRouteTrace(group, unprotectedPath, 0xff765f);
  unprotectedBranchTrace = createRouteTrace(group, unprotectedBranchPath, 0xff9a67);

  impactFlash = addMesh(group, new THREE.SphereGeometry(0.65, 16, 12), new THREE.MeshBasicMaterial({
    color: 0xff6847,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  }), [15, 8.3, 10]);
  impactFlash.renderOrder = 7;
  impactFlash.visible = false;
  impactRing = addMesh(group, new THREE.RingGeometry(0.35, 0.48, 32), new THREE.MeshBasicMaterial({
    color: 0xffaa55,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  }), [15, 8.22, 10]);
  impactRing.renderOrder = 7;
  impactRing.rotation.x = -Math.PI / 2;
  impactRing.visible = false;
}

function setQuality(value: 'sd' | 'md' | 'hd'): void {
  if (!renderer || !composer) return;
  const pixelRatio = value === 'sd' ? 0.8 : value === 'md' ? 1.25 : Math.min(window.devicePixelRatio, 2);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, pixelRatio));
  renderer.shadowMap.enabled = value !== 'sd';
  renderer.shadowMap.type = value === 'hd' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  bloom.strength = value === 'sd' ? 0.035 : value === 'md' ? 0.075 : 0.13;
  bloom.radius = value === 'hd' ? 0.5 : 0.25;
  resize();
}

function resize(): void {
  if (!renderer || !camera || !composer) return;
  const width = Math.max(1, container.clientWidth);
  const height = Math.max(1, container.clientHeight);
  camera.aspect = width / height;
  camera.fov = window.matchMedia('(max-width: 680px)').matches ? 46 : 40;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  composer.setSize(width, height);
}

function updateLabels(): void {
  camera.updateMatrixWorld();
  const candidates = Array.from(labels.values()).sort(
    (a, b) => camera.position.distanceTo(a.position) - camera.position.distanceTo(b.position),
  );
  let visibleCount = 0;
  for (const { element, position } of candidates) {
    const point = position.clone().project(camera);
    const left = (point.x * 0.5 + 0.5) * container.clientWidth;
    const top = (-point.y * 0.5 + 0.5) * container.clientHeight;
    const isInFront = point.z < 1 && point.z > -1 && left > 0 && top > 0 && left < container.clientWidth && top < container.clientHeight;
    const visible = labelsVisible && isInFront;
    element.classList.toggle('hidden', !visible);
    if (isInFront) {
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
    }
    if (visible) visibleCount++;
  }
}

function animate(): void {
  frame = window.requestAnimationFrame(animate);
  timer.update();
  const delta = Math.min(timer.getDelta(), 0.05);
  controls.update();
  const elapsed = timer.getElapsed();
  stormClouds.forEach(({ group, x, y, speed, phase }) => {
    group.position.x = x + Math.sin(elapsed * speed + phase) * 1.5;
    group.position.y = y + Math.sin(elapsed * speed * 0.8 + phase) * 0.18;
  });
  if (impactActive) {
    const boltSegments = 28;
    const completedBoltSegments = Math.floor(lightningArcProgress * boltSegments);
    const boltDrawCount = completedBoltSegments * 5 * 6;
    arc.geometry.setDrawRange(0, boltDrawCount);
    arcGlow.geometry.setDrawRange(0, boltDrawCount);
    cloudFlashLight.intensity = lightningArcProgress > 0 && lightningArcProgress < 1
      ? Math.sin(Math.PI * lightningArcProgress) * 22
      : 0;
    const progress = Math.min(impactProgress, 1);
    const activeRoutes = impactWithoutProtection
      ? [{ path: unprotectedPath, trace: unprotectedTrace, pulse }]
      : [
          { path: protectedWestPath, trace: protectedWestTrace, pulse },
          { path: protectedEastPath, trace: protectedEastTrace, pulse: pulseEast },
        ];
    for (const route of activeRoutes) {
      route.pulse.position.copy(route.path.getPointAt(progress));
      const pointCount = route.trace.geometry.getAttribute('position').count;
      route.trace.geometry.setDrawRange(0, Math.max(2, Math.floor(progress * (pointCount - 1)) + 1));
    }
    if (impactWithoutProtection) {
      impactFlash.visible = progress < 0.18;
      impactRing.visible = progress < 0.34;
      const flashScale = 0.7 + progress * 3.8;
      impactFlash.scale.setScalar(flashScale);
      impactRing.scale.setScalar(1 + progress * 5);
      (impactFlash.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - progress / 0.18);
      (impactRing.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.72 - progress / 0.48);
      const branchTraceProgress = Math.max(0, (progress - 0.12) / 0.88);
      const branchPoints = unprotectedBranchTrace.geometry.getAttribute('position').count;
      unprotectedBranchTrace.geometry.setDrawRange(0, Math.max(2, Math.floor(branchTraceProgress * (branchPoints - 1)) + 1));
    }
    lightningLight.position.copy(pulse.position);
    const lightIntensity = 2.4 + (1 - progress) * 2.8 + Math.sin(timer.getElapsed() * 32) * 0.45;
    lightningLight.intensity = lightIntensity;
    lightningLightEast.position.copy(pulseEast.position);
    lightningLightEast.intensity = impactWithoutProtection ? 0 : lightIntensity;
  }
  updateLabels();
  if (delta < 0) return;
  composer.render();
}

function selectEquipment(id: string, clientX: number, clientY: number): void {
  const equipment = equipmentById.get(id);
  if (!equipment) {
    console.warn(`Aucune fiche technique enregistrée pour l'élément: ${id}`);
    $('#info-title').textContent = 'Équipement non identifié';
    $('#info-description').textContent = `Aucune description enregistrée pour l'identifiant ${id}.`;
    $('#info-values').replaceChildren();
    positionInfoCard(clientX, clientY);
    return;
  }
  $('#info-title').textContent = equipment.name;
  $('#info-description').textContent = equipment.role;
  const values = $('#info-values');
  values.replaceChildren(...equipment.values.map((value) => {
    const chip = document.createElement('span');
    chip.textContent = value;
    return chip;
  }));
  positionInfoCard(clientX, clientY);
}

function positionInfoCard(clientX: number, clientY: number): void {
  const card = $('#info-card');
  const scene = $('.scene-column');
  const bounds = scene.getBoundingClientRect();
  const edge = 16;
  const gap = 18;
  infoAnchor = {
    x: (clientX - bounds.left) / bounds.width,
    y: (clientY - bounds.top) / bounds.height,
  };
  card.style.right = 'auto';
  card.style.bottom = 'auto';
  card.classList.add('visible');

  const width = card.offsetWidth;
  const height = card.offsetHeight;
  const clickX = clientX - bounds.left;
  const clickY = clientY - bounds.top;
  let left = clickX + gap;
  if (left + width > bounds.width - edge) left = clickX - width - gap;
  let top = clickY - 38;
  left = Math.max(edge, Math.min(left, bounds.width - width - edge));
  top = Math.max(edge, Math.min(top, bounds.height - height - edge));
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function repositionInfoCard(): void {
  if (!infoAnchor || !$('#info-card').classList.contains('visible')) return;
  const bounds = $('.scene-column').getBoundingClientRect();
  positionInfoCard(bounds.left + infoAnchor.x * bounds.width, bounds.top + infoAnchor.y * bounds.height);
}

function openInfo(event: PointerEvent): void {
  if (hasDragged) return;
  const bounds = renderer.domElement.getBoundingClientRect();
  pointer.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(clickable, true);
  for (const hit of hits) {
    let item: THREE.Object3D | null = hit.object;
    while (item && !item.userData.itemId) item = item.parent;
    if (item?.userData.itemId) {
      selectEquipment(item.userData.itemId as string, event.clientX, event.clientY);
      return;
    }
  }
}

const tourPositions = [
  { camera: [51, 36, 55], target: [4, 3.8, 10] },
  { camera: [-12, 17, 30], target: [-8, 5.5, 10] },
  { camera: [24, 22, 30], target: [15, 8.5, 10] },
  { camera: [-1, 12, 28], target: [13, 0.2, 10] },
  { camera: [12, 10.5, 16], target: [6.5, 5.8, 6.2] },
  { camera: [16, 10.5, 16], target: [8.8, 5.8, 6.3] },
  { camera: [34, 14, 28], target: [21, 5.8, 12] },
  { camera: [18, 13, 24], target: [17, 1.4, 9] },
];

function goToStep(index: number): void {
  document.querySelectorAll<HTMLButtonElement>('.step-button').forEach((button) => {
    button.classList.toggle('active', Number(button.dataset.step) === index);
  });
  const step = index === 0 && window.matchMedia('(max-width: 680px)').matches
    ? { camera: [68, 43, 65], target: [15, 3.8, 10] }
    : tourPositions[index];
  if (!step) return;
  gsap.to(camera.position, { x: step.camera[0], y: step.camera[1], z: step.camera[2], duration: 1.4, ease: 'power2.inOut' });
  gsap.to(controls.target, {
    x: step.target[0],
    y: step.target[1],
    z: step.target[2],
    duration: 1.4,
    ease: 'power2.inOut',
    onUpdate: () => controls.update(),
  });
}

function triggerLightning(): void {
  if (impactActive) return;
  impactActive = true;
  impactWithoutProtection = ($('#unprotected') as HTMLInputElement).checked;
  const status = $('#simulation-status');
  status.textContent = impactWithoutProtection
    ? 'Sans protection : impact direct sur la toiture · courant dangereux dans les équipements'
    : 'Impact capté par le PDA · courant réparti sur les deux descentes';
  const traces = impactWithoutProtection
    ? [unprotectedTrace, unprotectedBranchTrace]
    : [protectedWestTrace, protectedEastTrace];
  traces.forEach((trace) => {
    const traceMaterial = trace.material as THREE.LineBasicMaterial;
    gsap.killTweensOf(traceMaterial);
    trace.geometry.setDrawRange(0, 2);
    traceMaterial.opacity = 0.95;
    trace.visible = true;
  });
  const path = impactWithoutProtection ? unprotectedPath : protectedWestPath;
  pulse.position.copy(path.getPointAt(0));
  pulseEast.position.copy((impactWithoutProtection ? unprotectedPath : protectedEastPath).getPointAt(0));
  setLightningArc(impactWithoutProtection
    ? new THREE.Vector3(15, 8.08, 10)
    : new THREE.Vector3(15, 13, 10));
  lightningArcProgress = 0;
  pulse.visible = true;
  pulseEast.visible = !impactWithoutProtection;
  if (impactWithoutProtection) {
    impactFlash.visible = true;
    impactRing.visible = true;
    impactFlash.scale.setScalar(0.7);
    impactRing.scale.setScalar(1);
    (impactFlash.material as THREE.MeshBasicMaterial).opacity = 1;
    (impactRing.material as THREE.MeshBasicMaterial).opacity = 0.72;
  }
  arc.visible = true;
  arcGlow.visible = true;
  const arcMaterial = arc.material as THREE.MeshBasicMaterial;
  const arcGlowMaterial = arcGlow.material as THREE.MeshBasicMaterial;
  gsap.killTweensOf(arcMaterial);
  gsap.killTweensOf(arcGlowMaterial);
  gsap.to({ value: 0 }, {
    value: 1,
    duration: 0.14,
    ease: 'power2.in',
    onUpdate: function () { lightningArcProgress = this.targets()[0].value as number; },
  });
  gsap.fromTo(arcMaterial, { opacity: 0 }, {
    opacity: 1,
    duration: 0.055,
    repeat: 3,
    yoyo: true,
    onComplete: () => gsap.to(arcMaterial, {
      opacity: 0,
      delay: 0.1,
      duration: 0.12,
      onComplete: () => { arc.visible = false; },
    }),
  });
  gsap.fromTo(arcGlowMaterial, { opacity: 0 }, {
    opacity: 0.42,
    duration: 0.055,
    repeat: 3,
    yoyo: true,
    onComplete: () => gsap.to(arcGlowMaterial, {
      opacity: 0,
      delay: 0.1,
      duration: 0.12,
      onComplete: () => { arcGlow.visible = false; },
    }),
  });
  impactProgress = 0;
  impactTween?.kill();
  impactTween = gsap.to({ value: 0 }, {
    value: 1,
    delay: 0.16,
    duration: 1.65,
    ease: 'power2.in',
    onUpdate: function () { impactProgress = this.targets()[0].value as number; },
    onComplete: () => {
      impactActive = false;
      pulse.visible = false;
      pulseEast.visible = false;
      impactFlash.visible = false;
      impactRing.visible = false;
      lightningLight.intensity = 0;
      lightningLightEast.intensity = 0;
      cloudFlashLight.intensity = 0;
      traces.forEach((trace) => {
        const traceMaterial = trace.material as THREE.LineBasicMaterial;
        gsap.to(traceMaterial, {
          opacity: 0,
          delay: 0.7,
          duration: 0.5,
          onComplete: () => { trace.visible = false; },
        });
      });
      status.textContent = impactWithoutProtection
        ? 'Simulation terminée : surtension interne · risque élevé pour les équipements'
        : 'Courant réparti vers les deux prises de terre · R = 5,95 Ω';
    },
  });
}

function wireInterface(): void {
  const workspace = $('.workspace');
  const sidebarToggle = $('#toggle-sidebar');
  sidebarToggle.addEventListener('click', () => {
    const collapsed = workspace.classList.toggle('sidebar-collapsed');
    const label = collapsed ? 'Afficher la barre latérale' : 'Masquer la barre latérale';
    sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
    sidebarToggle.setAttribute('aria-label', label);
    sidebarToggle.title = label;
    requestAnimationFrame(() => {
      resize();
      repositionInfoCard();
    });
  });

  const creditsModal = $('#credits-modal') as HTMLDialogElement;
  const openCredits = () => {
    if (!creditsModal.open) creditsModal.showModal();
  };
  const syncCreditsHash = () => {
    if (window.location.hash === '#credits') openCredits();
    else if (creditsModal.open) creditsModal.close();
  };
  $('#close-credits').addEventListener('click', () => {
    creditsModal.close();
    if (window.location.hash === '#credits') history.replaceState(null, '', window.location.pathname + window.location.search);
  });
  creditsModal.addEventListener('close', () => {
    if (window.location.hash === '#credits') history.replaceState(null, '', window.location.pathname + window.location.search);
  });
  creditsModal.addEventListener('click', (event) => {
    if (event.target === creditsModal) creditsModal.close();
  });
  window.addEventListener('hashchange', syncCreditsHash);
  syncCreditsHash();

  document.querySelectorAll<HTMLInputElement>('[data-layer]').forEach((input) => {
    input.addEventListener('change', () => {
      const group = layers.get(input.dataset.layer as LayerName);
      if (group) group.visible = input.checked;
    });
  });
  document.querySelectorAll<HTMLButtonElement>('.step-button').forEach((button) => {
    button.addEventListener('click', () => goToStep(Number(button.dataset.step)));
  });
  $('#quality').addEventListener('change', (event) => {
    setQuality((event.currentTarget as HTMLSelectElement).value as 'sd' | 'md' | 'hd');
  });
  $('#cutaway').addEventListener('click', (event) => {
    cutaway = !cutaway;
    const button = event.currentTarget as HTMLButtonElement;
    button.classList.toggle('active', cutaway);
    button.setAttribute('aria-pressed', String(cutaway));
    cutawayElements.forEach((initiallyVisible, element) => {
      element.visible = cutaway ? false : initiallyVisible;
    });
  });
  $('#lightning').addEventListener('click', triggerLightning);
  $('#close-info').addEventListener('click', () => $('#info-card').classList.remove('visible'));
  $('#reset-view').addEventListener('click', () => goToStep(0));
  $('#toggle-labels').addEventListener('click', (event) => {
    labelsVisible = !labelsVisible;
    (event.currentTarget as HTMLButtonElement).classList.toggle('selected', labelsVisible);
  });
  renderer.domElement.addEventListener('pointerdown', (event) => {
    lastPointer = { x: event.clientX, y: event.clientY };
    hasDragged = false;
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (Math.hypot(event.clientX - lastPointer.x, event.clientY - lastPointer.y) > 5) hasDragged = true;
  });
  renderer.domElement.addEventListener('pointerup', openInfo);
  window.addEventListener('resize', () => {
    resize();
    repositionInfoCard();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') $('#info-card').classList.remove('visible');
  });
}

async function initialize(): Promise<void> {
  loadingLabel.textContent = 'Lecture des données techniques…';
  progress.style.width = '12%';
  const response = await fetch('./data/equipment.json');
  if (!response.ok) throw new Error(`Impossible de charger equipment.json (${response.status})`);
  equipmentData = await response.json() as EquipmentData;
  if (equipmentData.dimensions.building.length !== 30 || equipmentData.dimensions.building.width !== 20 || equipmentData.dimensions.building.height !== 8) {
    throw new Error('Les dimensions du bâtiment doivent être exactement 30 × 20 × 8 m.');
  }
  equipmentData.equipment.forEach((equipment) => equipmentById.set(equipment.id, equipment));
  labelRoot = $('#scene-labels');

  loadingLabel.textContent = 'Construction de la maquette à l’échelle…';
  progress.style.width = '32%';
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a2831);
  camera = new THREE.PerspectiveCamera(40, 1, 0.1, 260);
  const mobileViewport = window.matchMedia('(max-width: 680px)').matches;
  if (mobileViewport) camera.position.set(68, 43, 65);
  else camera.position.set(51, 36, 55);
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.setAttribute('aria-label', 'Scène 3D du data center : utilisez la souris ou le toucher pour explorer');
  renderer.domElement.tabIndex = 0;
  container.append(renderer.domElement);
  const pmrem = new THREE.PMREMGenerator(renderer);
  // Use a generated studio environment so the visit has no external HDRI dependency.
  const environment = new RoomEnvironment();
  const environmentTarget = pmrem.fromScene(environment, 0.04);
  scene.environment = environmentTarget.texture;
  environment.dispose();
  pmrem.dispose();


  const ambient = new THREE.HemisphereLight(0xd4e7f2, 0x5e6257, 2.05);
  scene.add(ambient);
  const keyLight = new THREE.DirectionalLight(0xffedcf, 3.1);
  keyLight.position.set(-28, 42, 26);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -55;
  keyLight.shadow.camera.right = 55;
  keyLight.shadow.camera.top = 45;
  keyLight.shadow.camera.bottom = -35;
  keyLight.shadow.bias = -0.00025;
  scene.add(keyLight);
  scene.add(new THREE.DirectionalLight(0xa6c9e6, 0.8).translateX(32).translateY(17).translateZ(-25));
  const groundGlow = new THREE.Mesh(
    new THREE.CircleGeometry(54, 64),
    new THREE.MeshBasicMaterial({ color: 0x7d8d77, transparent: true, opacity: 0.13, depthWrite: false }),
  );
  groundGlow.rotation.x = -Math.PI / 2;
  groundGlow.position.set(5, -0.015, 8);
  scene.add(groundGlow);

  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.075, 0.25, 0.91);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(mobileViewport ? 15 : 4, 3.8, 10);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 11;
  controls.maxDistance = 140;
  controls.update();

  createGroundAndBuilding();
  progress.style.width = '48%';
  loadingLabel.textContent = 'Ajout des installations électriques…';
  createSurgeProtections();
  createExternalProtection();
  createEarthSystem();
  createElectricalNetwork();
  createStormClouds();
  createLightning();
  wireInterface();
  const compactLayout = window.matchMedia('(max-width: 980px)');
  const applyCompactLayout = (compact: boolean) => {
    const workspace = $('.workspace');
    workspace.classList.toggle('sidebar-collapsed', compact);
    const sidebarToggle = $('#toggle-sidebar');
    const label = compact ? 'Afficher la barre latérale' : 'Masquer la barre latérale';
    sidebarToggle.setAttribute('aria-expanded', String(!compact));
    sidebarToggle.setAttribute('aria-label', label);
    sidebarToggle.title = label;
  };
  applyCompactLayout(compactLayout.matches);
  compactLayout.addEventListener('change', (event) => applyCompactLayout(event.matches));
  resize();
  const quality = window.matchMedia('(max-width: 680px)').matches ? 'sd' : 'md';
  ($('#quality') as HTMLSelectElement).value = quality;
  setQuality(quality);
  progress.style.width = '82%';
  loadingLabel.textContent = 'Préparation des interactions et de la visite…';
  animate();
  window.setTimeout(() => {
    
    progress.style.width = '100%';
    window.setTimeout(() => loading.classList.add('loaded'), 250);
  }, 450);
}

initialize().catch((error: unknown) => {
  console.error('Impossible de démarrer la visite 3D.', error);
  loadingLabel.textContent = 'Erreur au chargement · ouvrir fallback.html';
  progress.style.width = '100%';
  const link = document.createElement('a');
  link.href = './fallback.html';
  link.textContent = 'Ouvrir la fiche de secours';
  link.style.cssText = 'display:block;margin-top:16px;color:#f0c953;font:12px sans-serif';
  $('.loading-card').append(link);
});
