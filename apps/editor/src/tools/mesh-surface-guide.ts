import type { BodyProxy, MeshSurfaceGuide } from "@pamatcad/sdk";
import { Vector3, type Matrix4 } from "three";
import type { WorldPoint } from "../measure-overlay";

// Only the picked triangle needs a local neighborhood. Keep the compact
// vertex incidence index while the corresponding display proxy is alive.
const incidence = new WeakMap<BodyProxy, {head: Int32Array; next: Int32Array}>();

export function meshSurfaceGuide(proxy: BodyProxy, triangle: number, matrix: Matrix4, point: WorldPoint): MeshSurfaceGuide | undefined {
  const {positions, triangles} = proxy;
  if (triangle < 0 || 3*triangle+2 >= triangles.length) return;
  let index = incidence.get(proxy);
  if (!index) {
    const head = new Int32Array(positions.length/3).fill(-1);
    const next = new Int32Array(triangles.length);
    for (let i = 0; i < triangles.length; ++i) {
      next[i] = head[triangles[i]];
      head[triangles[i]] = i;
    }
    index = {head, next};
    incidence.set(proxy, index);
  }
  const origin = new Vector3(...point);
  const vertex = (i: number) => new Vector3().fromArray(positions, 3*triangles[i]).applyMatrix4(matrix).sub(origin);
  const pending = new Set([triangle]);
  const faces: {center: Vector3; normal: Vector3; weight: number}[] = [];
  let scale = 0;
  const mean = new Vector3();
  for (const f of pending) {
    const a = vertex(f*3), b = vertex(f*3+1), c = vertex(f*3+2);
    const normal = b.clone().sub(a).cross(c.clone().sub(a));
    const area = normal.length();
    if (area === 0) continue;
    normal.divideScalar(area);
    if (!faces.length) scale = (a.distanceToSquared(b)+b.distanceToSquared(c)+c.distanceToSquared(a))/3;
    const center = a.add(b).add(c).divideScalar(3);
    const distance = center.lengthSq()/scale;
    // Do not smooth across a crease or borrow the other side of a thin scan.
    if (distance > 9 || (faces.length && normal.dot(faces[0].normal) < .6)) continue;
    const weight = Math.min(1, area/scale) / (1 + distance);
    mean.addScaledVector(normal, weight);
    faces.push({center, normal, weight});
    for (let i = 3*f; i < 3*f+3 && pending.size < 96; ++i) {
      for (let k = index.head[triangles[i]]; k !== -1 && pending.size < 96; k = index.next[k])
        pending.add(Math.floor(k/3));
    }
  }
  if (!faces.length) return;
  mean.normalize();
  const x = new Vector3(1,0,0);
  if (Math.abs(mean.x) > .8) x.set(0,1,0);
  x.cross(mean).normalize();
  const y = mean.clone().cross(x);

  // Estimate the normal at the pick, including at the edge of a scan where
  // the neighborhood is one-sided. Downweight faces that disagree with
  // this local trend before fitting a second time.
  let normal = mean, confidence = 0;
  for (let pass = 0; pass < 2; pass++) {
    let mass = 0;
    const centroid = new Vector3(), average = new Vector3();
    for (const f of faces) {
      mass += f.weight;
      centroid.addScaledVector(f.center, f.weight);
      average.addScaledVector(f.normal, f.weight);
    }
    centroid.divideScalar(mass);
    average.divideScalar(mass);
    const dx = new Vector3(), dy = new Vector3();
    let xx = 0, yy = 0, xy = 0;
    for (const f of faces) {
      const d = f.center.clone().sub(centroid);
      const u = d.dot(x), v = d.dot(y);
      xx += f.weight*u*u;
      yy += f.weight*v*v;
      xy += f.weight*u*v;
      const delta = f.normal.clone().sub(average);
      dx.addScaledVector(delta, f.weight*u);
      dy.addScaledVector(delta, f.weight*v);
    }
    const det = xx*yy-xy*xy;
    if (faces.length < 4 || det <= 1e-5*(xx+yy)**2) {
      return {normal: mean.toArray(), confidence: .12};
    }
    const nx = dx.clone().multiplyScalar(yy).addScaledVector(dy,-xy).divideScalar(det);
    const ny = dy.clone().multiplyScalar(xx).addScaledVector(dx,-xy).divideScalar(det);
    normal = average.clone().addScaledVector(nx,-centroid.dot(x)).addScaledVector(ny,-centroid.dot(y)).normalize();
    let noise = 0;
    for (const f of faces) {
      const predicted = normal.clone().addScaledVector(nx,f.center.dot(x)).addScaledVector(ny,f.center.dot(y)).normalize();
      const error = predicted.distanceToSquared(f.normal);
      noise += f.weight*error;
      if (!pass) f.weight /= 1+80*error;
    }
    confidence = Math.min(1,faces.length/12) * Math.sqrt(4*det)/(xx+yy) / (1+80*noise/mass);
  }
  return {normal: normal.toArray(), confidence};
}
