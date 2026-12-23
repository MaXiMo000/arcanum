// The vault's surroundings: a graphite floor ruled like a modelling tool's viewport, a soft studio
// environment, and a warm key light with a cool fill, so the slabs read as matte card.
import { useThree } from "@react-three/fiber";
import { memo, useEffect, useMemo } from "react";
import { CircleGeometry, GridHelper, MeshStandardMaterial, PMREMGenerator } from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { COLORS, FLOOR_Y } from "./world";

const FLOOR_RADIUS = 140; // wide enough that its edge is lost in the fog
const GRID_SIZE = 160;
const GRID_CELL = 2; // world units per grid square

export const Scenery = memo(function Scenery() {
  const { gl, scene } = useThree();

  // A neutral studio, prefiltered, so the slabs and tiles catch soft highlights.
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = environment;
    scene.environmentIntensity = 0.35;
    return () => {
      scene.environment = null;
      environment.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);

  const floor = useMemo(
    () => ({
      geometry: new CircleGeometry(FLOOR_RADIUS, 96),
      material: new MeshStandardMaterial({ color: COLORS.floor, roughness: 0.9, metalness: 0 }),
      grid: new GridHelper(GRID_SIZE, GRID_SIZE / GRID_CELL, COLORS.gridAxis, COLORS.grid),
    }),
    [],
  );

  useEffect(
    () => () => {
      floor.geometry.dispose();
      floor.material.dispose();
      floor.grid.dispose();
    },
    [floor],
  );

  return (
    <group>
      <hemisphereLight args={["#e9ecf2", "#0c0d0d", 0.7]} />
      <directionalLight position={[6, 16, 12]} intensity={2.3} color="#fff6ea" />
      <directionalLight position={[-12, 8, -8]} intensity={0.7} color="#d6deff" />
      <mesh geometry={floor.geometry} material={floor.material} rotation={[-Math.PI / 2, 0, 0]} position={[0, FLOOR_Y - 0.12, 0]} raycast={() => undefined} />
      <primitive object={floor.grid} position={[0, FLOOR_Y - 0.11, 0]} raycast={() => undefined} />
    </group>
  );
});
