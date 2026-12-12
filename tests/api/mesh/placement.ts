import assert from "node:assert/strict";
import {test} from "node:test";
import {unzipSync,zipSync,strToU8} from "fflate";
import type {BodyRef, Scene} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";

const ascii="solid sheet\nfacet normal 0 0 1\nouter loop\nvertex 10 5 2\nvertex 12 5 2\nvertex 10 7 2\nendloop\nendfacet\nendsolid sheet";
const obj="v 10 5 2\nv 12 5 2\nv 10 7 2\nv 20 5 2\nv 22 5 2\nv 20 7 2\no Left\nf 1 2 3\no Right\nf -3 -2 -1";
async function bounds(scene:Scene,ref:BodyRef){
  const p=await scene.getProxyFor({...ref,sceneId:scene.id});
  return [0,1,2].map(i=>{const values=p.positions.filter((_,k)=>k%3===i);return [Math.min(...values),Math.max(...values)];});
}
test("mesh placement previews, copy, timeline edit, archive cleanup and replay",async t=>{
  const {core,scene}=await startCore(t,"Mesh objects");
  const input={sceneId:scene.id,filename:"pair.obj",format:"obj" as const,base64:Buffer.from(obj).toString("base64"),center:true};
  const preview=await core.mesh.import(input,{preview:true});
  assert.ok("revision" in preview && preview.operation.type==="meshImport");
  assert.equal(preview.newMeshes?.length,2);
  assert.deepEqual(await scene.timeline.list(),[]);
  const commit=await core.mesh.import({...preview.operation.inputs,translation:[0,0,3]});
  assert.ok("id" in commit && commit.operation.type==="meshImport");
  const left=commit.newMeshes![0]!, right=commit.newMeshes![1]!;
  assert.deepEqual(await bounds(scene,left),[[-6,-4],[-1,1],[3,3]]);
  assert.deepEqual(await bounds(scene,right),[[4,6],[-1,1],[3,3]]);
  assert.equal((await scene.getProxyFor(left)).meshName,"Left");
  const command={sceneId:scene.id,translation:[0,0,5] as [number,number,number],rotation:[0,0,0] as [number,number,number],bodies:[right]};
  const placed=await core.mesh.move(command);
  assert.ok("id" in placed && placed.operation.type==="meshMove");
  assert.deepEqual(await bounds(scene,right),[[4,6],[-1,1],[8,8]]);
  const copied=await core.mesh.move({...command,copy:true,rotation:[0,0,90],translation:[0,0,0]});
  const copy=copied.newMeshes![0]!;
  assert.deepEqual(await bounds(scene,copy),[[-1,1],[4,6],[8,8]]);
  await core.mesh.move({...command,translation:[0,0,9]},{editFeature:placed.id});
  assert.deepEqual(await bounds(scene,copy),[[-1,1],[4,6],[12,12]]);
  const pivot=await scene.getProxyFor(left);
  const turned=await core.mesh.move({...command,bodies:[left],copy:true,translation:[0,0,0],rotation:[0,0,90],
    pivot:{type:"vertex",vertex:{sceneId:scene.id,bodyId:left.id,vertexId:0,revision:pivot.revision}}},{preview:true});
  assert.ok("revision" in turned);
  const ghost=await scene.getProxyFor(turned.newMeshes![0]!,{preview:true,revision:turned.revision});
  assert.deepEqual([...ghost.positions].slice(0,6),[-6,-1,3,-6,1,3]);
  await scene.discardPreview();
  const meshFile=await scene.export({format:"obj",scope:{type:"selected",targets:[{type:"body",id:right.id}]}});
  assert.match(new TextDecoder().decode(meshFile.bytes), /o Right/);
  const saved=await scene.save();
  const archive=unzipSync(Buffer.from(saved.file.base64,"base64"));
  const assets=Object.keys(archive).filter(k=>k.startsWith("imports/"));
  assert.equal(assets.length,1);assert.equal(Buffer.from(archive[assets[0]!]!).subarray(0,5).toString(),"PMESH");
  for(const cache of [true,false]){
    if(!cache)delete archive["scene.json"];
    const {scene:opened}=await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    try{
      assert.deepEqual(await bounds(opened,copy),[[-1,1],[4,6],[12,12]]);
      const all=await opened.timeline.list();
      assert.deepEqual(all.map(e=>e.type),["meshImport","meshMove","meshMove"]);
      for(const entry of all.reverse()){
        const action={type:"delete"} as const;
        const impact=await opened.timeline.inspectChange(entry.id,action);
        await opened.timeline.applyChange(entry.id,action,impact.revision);
      }
      const empty=unzipSync(Buffer.from((await opened.save()).file.base64,"base64"));
      assert.equal(Object.keys(empty).some(k=>k.startsWith("imports/")),false);
    }finally{await opened.close();}
  }
});
test("mesh import decodes both STL encodings and honors source units",async t=>{
  const {core,scene}=await startCore(t,"STL sheets");
  const binary=Buffer.alloc(134);
  binary.writeUInt32LE(1,80);
  [10,5,2,12,5,2,10,7,2].forEach((v,i)=>binary.writeFloatLE(v,96+i*4));
  for(const bytes of [binary,Buffer.from(ascii)]){
    const imported=await core.mesh.import({sceneId:scene.id,filename:"open.stl",format:"stl",sourceUnit:"cm",base64:bytes.toString("base64")});
    assert.deepEqual(await bounds(scene,imported.newMeshes![0]!),[[100,120],[50,70],[20,20]]);
  }
  await assert.rejects(core.mesh.import({sceneId:scene.id,filename:"bad.obj",format:"obj",base64:Buffer.from("v 0 0 0\nf 1 2 9").toString("base64")}));
  assert.equal((await scene.timeline.list()).length,2);
});
test("3MF build items preserve model units and nested component transforms",async t=>{
  const {core,scene}=await startCore(t,"3MF instances");
  const mesh='<object id="1" name="Plate"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>';
  const bytes=zipSync({"_rels/.rels":strToU8('<Relationships><Relationship Target="/3D/shape.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    "3D/shape.model":strToU8('<model unit="centimeter"><resources>'+mesh+'<object id="2" name="Placed"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></components></object></resources><build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 3"/></build></model>')});
  const imp=await core.mesh.import({sceneId:scene.id,filename:"frames.3mf",format:"3mf",base64:Buffer.from(bytes).toString("base64")});
  assert.equal(imp.newMeshes?.length,2);
  assert.deepEqual(await bounds(scene,imp.newMeshes![1]!),[[20,30],[0,10],[30,30]]);
});
