import { useEffect, useMemo, useRef, useState } from "react";
import type { Tree } from "../api";
import type { Flash } from "../feed";
import { NODE_HEIGHT, layoutTree } from "../layout";
import type { ReplayMarker } from "./Timeline";
import { TreeCaption, TreeTabs, pickTree, visibleKeyColumns } from "./TreeTabs";

interface Props {
  trees: Tree[];
  selected: string | null;
  onSelect: (name: string) => void;
  nodeFlash: Map<number, Flash>;
  flashMs: number;
  /** While replaying a query: the node it is at and the nodes it visited so far. */
  marker?: ReplayMarker | null;
}

const ZOOMS = [0.5, 0.75, 1, 1.25];
const MARGIN = 24;

const READABLE = 0.75; // Fit never shrinks the tree below this: keys stay legible, and a wide tree scrolls

export function TreeView({ trees, selected, onSelect, nodeFlash, flashMs, marker }: Props) {
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const scroller = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState({ width: 800, height: 420 });
  const focusCentreRef = useRef(0);
  const tree = pickTree(trees, selected);
  const hasTree = tree !== undefined;

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setAvailable({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [hasTree]);

  const visibleColumns = tree ? visibleKeyColumns(trees, tree) : 1;
  const layout = useMemo(() => (tree ? layoutTree(tree, visibleColumns) : null), [tree, visibleColumns]);

  // When the tree is wider than the panel, keep the action in view: the node that split last, or
  // else the root. Centred again whenever the tree, its shape, the zoom or the latest split changes.
  const split = latestSplit(nodeFlash);
  const viewKey = tree ? `${tree.name}:${tree.nodes.length}:${zoom}:${split?.at ?? 0}` : "";
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, focusCentreRef.current - el.clientWidth / 2);
  }, [viewKey]);

  if (!tree || !layout) return <section className="panel tree-panel" aria-label="B+tree" />;

  const now = performance.now();
  const levels = Math.max(...layout.nodes.map((p) => p.depth)) + 1;
  const margin = MARGIN;
  const fullWidth = layout.width + margin * 2;
  const fullHeight = layout.height + margin * 2;
  // Fit fills the panel both ways, but never shrinks below the size where keys stay readable; past
  // that it scrolls.
  const fit = Math.min((available.width - 4) / fullWidth, (available.height - 4) / fullHeight, 1.8);
  const scale = zoom === "fit" ? Math.max(READABLE, fit) : zoom;
  const focus =
    layout.nodes.find((p) => p.node.page === split?.page) ?? layout.nodes.find((p) => p.node.page === tree.root);
  focusCentreRef.current = focus ? (focus.x + focus.width / 2 + margin) * scale : 0;

  return (
    <section className="panel tree-panel" aria-label="B+tree">
      <header className="panel-head">
        <TreeTabs trees={trees} current={tree} onSelect={onSelect} />
        <div className="zoom" role="group" aria-label="Zoom">
          <button className={`chip ${zoom === "fit" ? "active" : ""}`} onClick={() => setZoom("fit")}>
            Fit
          </button>
          {ZOOMS.map((z) => (
            <button key={z} className={`chip ${zoom === z ? "active" : ""}`} onClick={() => setZoom(z)}>
              {Math.round(z * 100)}%
            </button>
          ))}
        </div>
      </header>
      <TreeCaption tree={tree} visibleColumns={visibleColumns} levels={levels} />
      <div className="tree-scroll" ref={scroller}>
        <svg
          className="tree-svg"
          width={fullWidth * scale}
          height={fullHeight * scale}
          viewBox={`${-margin} ${-margin} ${layout.width + margin * 2} ${layout.height + margin * 2}`}
          role="img"
          aria-label={`B+tree of ${tree.name} with ${tree.nodes.length} nodes`}
        >
          <defs>
            <linearGradient id="node-internal" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="grad-internal-top" />
              <stop offset="1" className="grad-internal-bottom" />
            </linearGradient>
            <linearGradient id="node-leaf" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="grad-leaf-top" />
              <stop offset="1" className="grad-leaf-bottom" />
            </linearGradient>
            <filter id="node-glow" x="-30%" y="-60%" width="160%" height="220%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0 0 8 4 0 8z" className="arrow-head" />
            </marker>
          </defs>
          {layout.edges.map((e) => {
            const lit = isLit(nodeFlash.get(e.to), now, flashMs);
            return (
              <path
                key={`${e.from}-${e.to}`}
                className={`edge ${lit ? "lit" : ""}`}
                d={`M${e.x1} ${e.y1} C${e.x1} ${(e.y1 + e.y2) / 2} ${e.x2} ${(e.y1 + e.y2) / 2} ${e.x2} ${e.y2}`}
              />
            );
          })}
          {layout.links.map((e) => (
            <path key={`link-${e.from}`} className="leaf-link" d={`M${e.x1} ${e.y1} L${e.x2} ${e.y2}`} markerEnd="url(#arrow)" />
          ))}
          {layout.nodes.map((p) => {
            const flash = nodeFlash.get(p.node.page);
            const active = flash && now - flash.at < flashMs ? flash : undefined;
            return (
              <g
                key={p.node.page}
                className={`node ${marker?.trail.has(p.node.page) ? "trail" : ""} ${marker?.node === p.node.page ? "current" : ""}`}
                style={{ transform: `translate(${p.x}px, ${p.y}px)` }}
              >
                <title>
                  {`page ${p.node.page} · ${p.node.leaf ? "leaf" : "internal"} · ${p.node.keys.length} keys`}
                </title>
                <rect className={`node-box ${p.node.leaf ? "leaf" : "internal"}`} width={p.width} height={NODE_HEIGHT} rx={9} />
                {active && (
                  <rect
                    key={active.at}
                    className={`node-flash ${active.kind}`}
                    width={p.width}
                    height={NODE_HEIGHT}
                    rx={9}
                    filter="url(#node-glow)"
                  />
                )}
                {p.labels.map((label, i) => {
                  const left = p.slots[i]!;
                  const right = p.slots[i + 1]!;
                  return (
                    <g key={i}>
                      {i > 0 && <line className="key-divider" x1={left} x2={left} y1={7} y2={NODE_HEIGHT - 7} />}
                      <text className="key-text" x={(left + right) / 2} y={NODE_HEIGHT / 2 + 4} textAnchor="middle">
                        {label}
                      </text>
                    </g>
                  );
                })}
                {p.labels.length === 0 && (
                  <text className="key-text empty" x={p.width / 2} y={NODE_HEIGHT / 2 + 4} textAnchor="middle">
                    empty
                  </text>
                )}
                <text className="page-tag" x={0} y={-5}>
                  p{p.node.page}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <footer className="legend">
        <span><i className="swatch internal" /> internal node</span>
        <span><i className="swatch leaf" /> leaf</span>
        <span><i className="swatch visit" /> visited</span>
        <span><i className="swatch split" /> split / merge</span>
        <span><i className="swatch link" /> leaf chain</span>
      </footer>
    </section>
  );
}

function isLit(flash: Flash | undefined, now: number, ms: number) {
  return flash !== undefined && flash.kind === "visit" && now - flash.at < ms;
}

/** The page that split most recently, if any. */
function latestSplit(flashes: Map<number, Flash>): { page: number; at: number } | null {
  let latest: { page: number; at: number } | null = null;
  for (const [page, flash] of flashes) {
    if (flash.kind === "split" && (!latest || flash.at > latest.at)) latest = { page, at: flash.at };
  }
  return latest;
}
