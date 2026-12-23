// Where everything sits in the 3D vault, and its colours.
// The crystal tree reuses the 2D layout (so both views agree on node order) and bends it into a
// chandelier: the root at the centre, each deeper level on a wider ring, nodes around the ring in key
// order. A small tree stays almost flat; a wide one curves round so it fills the view. The page floor
// lies beneath and the log river spirals down beside it.
import { Color } from "three";
import type { Flash } from "../feed";
import type { Layout } from "../layout";

export const PX = 0.016; // world units per layout pixel
export const LEVEL_GAP = 2.6;
export const TREE_TOP = 6;
export const SLAB_HEIGHT = 0.5;
export const SLAB_DEPTH = 0.42;
export const FLOOR_Y = -3.2;
export const TILE_GAP = 0.34;
export const RIVER_RADIUS = 0.75;
const FLAT_WIDTH = 14; // trees narrower than this stay flat, like the 2D view
const ARC_PER_UNIT = 1 / 8; // radians of ring per world unit of flat width
const MAX_ARC = Math.PI * 1.7; // never close the ring completely, so the key order keeps a start and end

// A graphite viewport in both themes, like a modelling tool's: nodes are matte card, leaves manila,
// and colour is kept for what the engine does, as in the 2D view.
export const COLORS = {
  background: new Color("#141716"),
  internal: new Color("#c4c9d1"),
  leaf: new Color("#dcc184"),
  floor: new Color("#121514"),
  platform: new Color("#1c201f"),
  grid: new Color("#262b29"),
  gridAxis: new Color("#343a37"),
  visit: new Color("#f5c842"),
  split: new Color("#ff7ac0"),
  edge: new Color("#5d646c"),
  link: new Color("#8a7440"),
  edgeLit: new Color("#f2c94c"),
  spark: new Color("#fff3c4"),
  hit: new Color("#5fc48c"),
  miss: new Color("#e8a33d"),
  write: new Color("#ff7b5c"),
  evict: new Color("#262a29"),
  free: new Color("#1b1e1d"),
  header: new Color("#c9c7bf"),
  synced: new Color("#5cc8bb"),
  pending: new Color("#2c5f5a"),
  commit: new Color("#f2c94c"),
  danger: new Color("#ff5a3c"),
};

// Matches the page owners in the 2D view: one colour per table or index, grey for the catalog.
export const OWNER_COLORS = ["#6d8fe0", "#d39a4a", "#4fb983", "#cf73a6", "#9a86d6", "#4fb3b9", "#c9b04c", "#7a776f"].map(
  (hex) => new Color(hex),
);

export interface CrystalNode {
  page: number;
  leaf: boolean;
  labels: string[];
  x: number;
  y: number;
  z: number;
  angle: number; // rotation about the vertical axis, so the crystal follows its ring
  length: number;
}

export interface TreeEdge {
  from: number; // parent's position in nodes
  to: number; // child's position in nodes
  offset: number; // where along the parent the pointer leaves: the gap between the keys it separates
}

export interface Placement {
  nodes: CrystalNode[];
  index: Map<number, number>; // page -> position in nodes
  parent: Map<number, number>; // child page -> parent page
  edges: TreeEdge[];
  links: [number, number][]; // leaf chain: each leaf to the next, by position in nodes
  halfWidth: number; // farthest reach from the centre, sideways
  curved: boolean; // bent into a ring, so best seen from higher up
}

export function placeTree(layout: Layout): Placement {
  const flatWidth = layout.width * PX;
  const deepest = Math.max(1, ...layout.nodes.map((p) => p.depth));
  // Deep trees close their levels up so the leaves always stay above the page floor.
  const levelGap = Math.min(LEVEL_GAP, (TREE_TOP - FLOOR_Y - 1.6) / deepest);
  const arc = flatWidth <= FLAT_WIDTH ? 0 : Math.min(MAX_ARC, flatWidth * ARC_PER_UNIT);
  const radius = arc > 0 ? flatWidth / arc : 0; // the leaf ring keeps the flat layout's length
  const nodes = layout.nodes.map((p) => {
    const flatX = (p.x + p.width / 2 - layout.width / 2) * PX;
    const y = TREE_TOP - p.depth * levelGap;
    const length = Math.max(p.width * PX, 0.5);
    if (arc === 0) return { page: p.node.page, leaf: p.node.leaf, labels: p.labels, x: flatX, y, z: 0, angle: 0, length };
    const angle = (flatX / flatWidth) * arc;
    const r = radius * (p.depth / deepest);
    return {
      page: p.node.page,
      leaf: p.node.leaf,
      labels: p.labels,
      x: r * Math.sin(angle),
      y,
      z: r * Math.cos(angle) - radius / 2,
      angle,
      length,
    };
  });
  const index = new Map(nodes.map((n, i) => [n.page, i]));
  const parent = new Map<number, number>();
  const edges: TreeEdge[] = [];
  const links: [number, number][] = [];
  for (const p of layout.nodes) {
    p.node.children.forEach((child, i) => {
      const c = index.get(child);
      if (c === undefined) return;
      parent.set(child, p.node.page);
      const gap = p.slots[i] ?? p.width - 8;
      edges.push({ from: index.get(p.node.page)!, to: c, offset: (gap - p.width / 2) * PX });
    });
    const next = p.node.leaf && p.node.next ? index.get(p.node.next) : undefined;
    if (next !== undefined) links.push([index.get(p.node.page)!, next]);
  }
  const halfWidth = Math.max(3, ...nodes.map((n) => Math.abs(n.x) + n.length / 2));
  return { nodes, index, parent, edges, links, halfWidth, curved: arc > 0 };
}

/** Where page `page` sits on the floor grid. */
export function tilePosition(page: number, columns: number, rows: number): [number, number, number] {
  const col = page % columns;
  const row = Math.floor(page / columns);
  return [(col - (columns - 1) / 2) * TILE_GAP, FLOOR_Y, (row - (rows - 1) / 2) * TILE_GAP + 1];
}

export function floorShape(pageCount: number): { columns: number; rows: number } {
  const columns = Math.max(10, Math.min(48, Math.ceil(Math.sqrt(pageCount * 3))));
  return { columns, rows: Math.max(1, Math.ceil(pageCount / columns)) };
}

/** How strongly a flash still glows: 1 when it starts, 0 once `ms` have passed. */
export function glow(flash: Flash | undefined, now: number, ms: number): number {
  if (!flash) return 0;
  const age = now - flash.at;
  return age < 0 || age >= ms ? 0 : 1 - age / ms;
}

export function nextPowerOfTwo(n: number): number {
  let size = 16;
  while (size < n) size *= 2;
  return size;
}

export interface Motion {
  shatter: number; // 0 = whole; 1 = blown apart by a crash
  reduced: boolean; // the viewer asked for less motion
}
