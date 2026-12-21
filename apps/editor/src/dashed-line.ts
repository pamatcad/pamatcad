import * as T from "three";
import { LineMaterial, type LineMaterialParameters } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

export function dashedLine(positions: number[] | Float32Array, options: LineMaterialParameters) {
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  // Only draw the central quad. The line shader normally discards the two end caps.
  geometry.setDrawRange(6, 6);
  geometry.setAttribute("instanceDistanceStart", new T.InstancedBufferAttribute(new Float32Array(geometry.instanceCount), 1));
  const material = new LineMaterial({
    dashed: true, transparent: true, depthWrite: false, dashSize: 1, gapSize: 3, ...options,
  });
  // LineMaterial already projects and clips the endpoints. Measure their separation
  // in CSS pixels and undo perspective interpolation in the fragment shader.
  material.vertexShader = material.vertexShader.replace("gl_Position = clip;", `
    gl_Position = clip;
    float pixels = length((ndcEnd.xy - ndcStart.xy) * resolution * 0.5);
    vLineDistance = (instanceDistanceStart + (position.y < 0.5 ? 0.0 : pixels)) * clip.w;
  `);
  material.fragmentShader = material.fragmentShader.replace(
    "if ( mod( vLineDistance + dashOffset, dashSize + gapSize ) > dashSize ) discard;", `
    float pixels = vLineDistance * gl_FragCoord.w + dashOffset;
    float halfPixel = 0.5 * length(vec2(dFdx(pixels), dFdy(pixels)));
    float center = mod(pixels + gapSize * 0.5, dashSize + gapSize) - (dashSize + gapSize) * 0.5;
    alpha *= 1.0 - smoothstep(-halfPixel, halfPixel, abs(center) - dashSize * 0.5);
  `);
  const stroke = new LineSegments2(geometry, material);
  stroke.raycast = () => {};
  return stroke;
}

// Carry the pattern across curve segments. Straight lines and independent plane
// edges start at zero. Update before Three uploads the instance attributes.
export function updateDashOffsets(group: T.Group, camera: T.Camera, width: number, height: number) {
  const projection = new T.Matrix4().makeScale(width / 2, height / 2, 1)
    .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  const matrix = new T.Matrix4(), point = new T.Vector4();
  group.traverseVisible(stroke => {
    if (!(stroke instanceof LineSegments2) || !stroke.material.dashed || stroke.geometry.instanceCount < 2) return;
    matrix.multiplyMatrices(projection, stroke.matrixWorld);
    // Geometry is immutable for the lifetime of a stroke. Hover and selection
    // change its style without changing any projected distances.
    const previous = stroke.userData.dashProjection as T.Matrix4 | undefined;
    if (previous?.equals(matrix)) return;
    stroke.userData.dashProjection = (previous ?? new T.Matrix4()).copy(matrix);
    const { instanceStart: start, instanceDistanceStart: offsets } = stroke.geometry.attributes;
    const period = stroke.material.dashSize + stroke.material.gapSize;
    let offset = 0, x = 0, y = 0, inFront = false;
    for (let i = 0; i < start.count; i++) {
      point.set(start.getX(i), start.getY(i), start.getZ(i), 1).applyMatrix4(matrix);
      // Restart after crossing the eye plane, where projected length is unbounded.
      if (point.w <= 0) {
        inFront = false;
        offsets.setX(i, 0);
        continue;
      }
      const nextX = point.x / point.w, nextY = point.y / point.w;
      offset = inFront ? (offset + Math.hypot(nextX - x, nextY - y)) % period : 0;
      offsets.setX(i, offset);
      x = nextX;
      y = nextY;
      inFront = true;
    }
    offsets.needsUpdate = true;
  });
}
