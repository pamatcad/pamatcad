import * as T from "three";
import { editorTheme } from "./theme";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { MaterialAppearance } from "@pamatcad/sdk";

// Bind reflections to physical solids only. The grid, sketches, mesh facets and
// selection overlays keep their independent theme colors.
export function studioMap(renderer: T.WebGLRenderer) {
  const room = new RoomEnvironment();
  const generator = new T.PMREMGenerator(renderer);
  try {
    return generator.fromScene(room, 0.04, 0.1, 100, {size: 128});
  } finally {
    room.dispose();
    generator.dispose();
  }
}

export function shadeSolid(material: T.MeshPhysicalMaterial, geometry: T.BufferGeometry,
  environment: T.Texture, appearance: MaterialAppearance) {
  const a = appearance;
  // BREP tessellations have normals but no texture UVs. Supply a local brushing
  // direction so anisotropy also works on cylindrical and vertical faces.
  if (a.anisotropy && !geometry.hasAttribute("tangent")) {
    const normals = geometry.getAttribute("normal");
    const tangents = new T.BufferAttribute(new Float32Array(normals.count * 4), 4);
    const v = new T.Vector3();
    for (let i=0; i<normals.count; ++i) {
      const x=normals.getX(i), y=normals.getY(i), z=normals.getZ(i);
      if (Math.abs(z) < 0.999) v.set(-y,x,0);
      else v.set(z,0,-x);
      v.normalize();
      tangents.setXYZW(i,v.x,v.y,v.z,1);
    }
    geometry.setAttribute("tangent", tangents);
  }
  if (material.envMap !== environment) {
    material.envMap = environment;
    material.needsUpdate = true;
  }
  material.envMapIntensity = 0.35 + a.metalness * 0.65;
  // Roll off bright reflections in linear space before the framebuffer clamps
  // each channel. Scale RGB together to keep colored metals recognizable.
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      float peak = max(max(outgoingLight.r, outgoingLight.g), outgoingLight.b);
      if (peak > 0.45) {
        float excess = peak - 0.45;
        outgoingLight *= (0.45 + 0.43 * excess / (0.43 + excess)) / peak;
      }
      #include <opaque_fragment>
    `);
  };
  material.color.set(a.color);
  material.metalness = a.metalness;
  material.roughness = a.roughness;
  material.anisotropy = a.anisotropy;
  material.clearcoat = a.clearcoat;
  material.transmission = a.transmission;
  material.ior = a.ior;
}

// The swatch uses the viewport shader and only renders on interaction.
export function materialPreview(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({canvas, antialias:true, alpha:true});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const map = studioMap(renderer);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(32, 1, 0.01, 30);
  camera.position.z = 4.2;
  const surface = new T.MeshPhysicalMaterial();
  const sample = new T.Mesh(new T.SphereGeometry(1, 72, 48), surface);
  const colors = editorTheme.definition.colors;
  const light = new T.DirectionalLight(colors.materialLight, 2.1);
  const hemisphere = new T.HemisphereLight(colors.materialLight, colors.materialGround, 2);
  light.position.set(3,5,4);
  let backdrop = new T.GridHelper(12, 24, colors.materialMajorGrid, colors.materialGrid);
  backdrop.position.y = -1.05;
  camera.position.y = 1.1;
  camera.lookAt(0,0,0);
  scene.add(sample, light, hemisphere, backdrop);
  const draw = () => {
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w,h,false);
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
    renderer.render(scene,camera);
  };
  canvas.onpointerdown = e => canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove = e => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    sample.rotation.y += e.movementX * 0.018;
    sample.rotation.x += e.movementY * 0.018;
    surface.envMapRotation.y += e.movementX * 0.018;
    light.position.x = Math.cos(surface.envMapRotation.y + 0.8)*5;
    light.position.z = Math.sin(surface.envMapRotation.y + 0.8)*5;
    draw();
  };
  const unsubscribe = editorTheme.subscribe(({colors}) => {
    light.color.set(colors.materialLight);
    hemisphere.color.set(colors.materialLight);
    hemisphere.groundColor.set(colors.materialGround);
    scene.remove(backdrop);
    backdrop.material.dispose();
    backdrop.geometry.dispose();
    backdrop = new T.GridHelper(12, 24, colors.materialMajorGrid, colors.materialGrid);
    backdrop.position.y = -1.05;
    scene.add(backdrop);
    draw();
  });
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  return {
    show(a: MaterialAppearance) { shadeSolid(surface,sample.geometry,map.texture,a); draw(); },
    dispose() {
      unsubscribe();
      observer.disconnect();
      sample.geometry.dispose(); surface.dispose();
      backdrop.material.dispose(); backdrop.geometry.dispose();
      map.dispose(); renderer.dispose(); renderer.forceContextLoss();
    },
  };
}
