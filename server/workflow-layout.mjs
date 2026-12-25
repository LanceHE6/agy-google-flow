const DEFAULT_NODE_WIDTH = 288;

const ESTIMATED_NODE_HEIGHT = Object.freeze({
  prompt: 190,
  output: 210,
  template: 245,
  frame_extract: 245,
  bgm_gen: 260,
  sfx_gen: 255,
  video_matting: 265,
  media: 290,
  video_input: 290,
  picker: 300,
  video_upscale: 300,
  tts_lipsync: 310,
  image_gen: 340,
  video_gen: 350,
  video_concat: 340,
  motion_script: 350,
  motion_transfer: 430,
});

export function estimateNodeSize(node, measuredSizes = null) {
  const measured =
    measuredSizes && typeof measuredSizes.get === "function"
      ? measuredSizes.get(node?.id)
      : measuredSizes?.[node?.id];
  const width =
    Number.isFinite(Number(measured?.width)) && Number(measured.width) > 0
      ? Number(measured.width)
      : DEFAULT_NODE_WIDTH;
  const height =
    Number.isFinite(Number(measured?.height)) && Number(measured.height) > 0
      ? Number(measured.height)
      : ESTIMATED_NODE_HEIGHT[node?.type] || 260;
  return { width, height };
}

function layoutSingleComponent(
  compNodes,
  compEdges,
  orderIndex,
  { startX, startY, colGap, rowGap, measuredSizes }
) {
  const nodeMap = new Map(compNodes.map((n) => [n.id, n]));
  const parents = new Map();
  const children = new Map();
  const inDegree = new Map();
  for (const n of compNodes) {
    parents.set(n.id, []);
    children.set(n.id, []);
    inDegree.set(n.id, 0);
  }

  for (const e of compEdges) {
    if (!e || !nodeMap.has(e.source) || !nodeMap.has(e.target) || e.source === e.target) {
      continue;
    }
    const ch = children.get(e.source);
    if (!ch.includes(e.target)) {
      ch.push(e.target);
      parents.get(e.target).push(e.source);
      inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
    }
  }

  // Kahn's topological sort (fallback appends any cyclic leftovers gracefully)
  const queue = [];
  for (const n of compNodes) {
    if ((inDegree.get(n.id) || 0) === 0) {
      queue.push(n.id);
    }
  }
  const topo = [];
  const visited = new Set();
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    topo.push(id);
    for (const nextId of children.get(id) || []) {
      const deg = (inDegree.get(nextId) || 0) - 1;
      inDegree.set(nextId, deg);
      if (deg <= 0 && !visited.has(nextId)) {
        queue.push(nextId);
      }
    }
  }
  for (const n of compNodes) {
    if (!visited.has(n.id)) {
      topo.push(n.id);
    }
  }

  // Longest-path column assignment
  const layerOf = new Map();
  for (const id of topo) {
    const ps = parents.get(id) || [];
    if (ps.length === 0) {
      layerOf.set(id, 0);
    } else {
      let maxParentLayer = 0;
      for (const p of ps) {
        const pl = layerOf.get(p) ?? 0;
        if (pl > maxParentLayer) maxParentLayer = pl;
      }
      layerOf.set(id, maxParentLayer + 1);
    }
  }

  // Reverse-topological right-pull for auxiliary source branches so leaf inputs sit next to consumers
  for (let i = topo.length - 1; i >= 0; i -= 1) {
    const id = topo[i];
    const cs = children.get(id) || [];
    if (cs.length === 0) continue;
    const ps = parents.get(id) || [];
    let minChildLayer = Infinity;
    for (const c of cs) {
      const cl = layerOf.get(c) ?? 1;
      if (cl < minChildLayer) minChildLayer = cl;
    }
    if (Number.isFinite(minChildLayer) && minChildLayer > (layerOf.get(id) ?? 0) + 1) {
      const targetLayer = minChildLayer - 1;
      // Only shift if all parents remain strictly to the left
      const parentsOk = ps.every((p) => (layerOf.get(p) ?? 0) < targetLayer);
      if (parentsOk) {
        layerOf.set(id, targetLayer);
      }
    }
  }

  // Normalize non-empty layers sequentially (skip empty columns even on degraded cycles)
  const rawLayerNums = [...new Set(layerOf.values())].sort((a, b) => a - b);
  const compactLayerIdx = new Map(rawLayerNums.map((rawL, idx) => [rawL, idx]));
  const layers = Array.from({ length: rawLayerNums.length }, () => []);
  for (const n of compNodes) {
    const l = compactLayerIdx.get(layerOf.get(n.id) ?? 0) ?? 0;
    layers[l].push(n.id);
  }

  // Initial tie-break ordering by existing y coordinate, then original index
  for (const col of layers) {
    col.sort((a, b) => {
      const na = nodeMap.get(a);
      const nb = nodeMap.get(b);
      const ya = Number(na?.position?.y ?? 0);
      const yb = Number(nb?.position?.y ?? 0);
      if (ya !== yb) return ya - yb;
      return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0);
    });
  }

  // 2 passes of normalized barycenter ordering (forward + backward) with stable tie-breaking
  const buildNormPos = () => {
    const pos = new Map();
    const rawPos = new Map();
    for (const col of layers) {
      const denom = Math.max(1, col.length - 1);
      col.forEach((id, i) => {
        pos.set(id, col.length === 1 ? 0.5 : i / denom);
        rawPos.set(id, i);
      });
    }
    return { pos, rawPos };
  };

  for (let pass = 0; pass < 2; pass += 1) {
    for (let l = 1; l < layers.length; l += 1) {
      const { pos, rawPos } = buildNormPos();
      layers[l].sort((a, b) => {
        const pa = parents.get(a) || [];
        const pb = parents.get(b) || [];
        const ba =
          pa.length > 0
            ? pa.reduce((sum, p) => sum + (pos.get(p) ?? 0.5), 0) / pa.length
            : pos.get(a) ?? 0.5;
        const bb =
          pb.length > 0
            ? pb.reduce((sum, p) => sum + (pos.get(p) ?? 0.5), 0) / pb.length
            : pos.get(b) ?? 0.5;
        if (Math.abs(ba - bb) > 1e-6) return ba - bb;
        return (rawPos.get(a) ?? 0) - (rawPos.get(b) ?? 0);
      });
    }
    for (let l = layers.length - 2; l >= 0; l -= 1) {
      const { pos, rawPos } = buildNormPos();
      layers[l].sort((a, b) => {
        const ca = children.get(a) || [];
        const cb = children.get(b) || [];
        const ba =
          ca.length > 0
            ? ca.reduce((sum, c) => sum + (pos.get(c) ?? 0.5), 0) / ca.length
            : pos.get(a) ?? 0.5;
        const bb =
          cb.length > 0
            ? cb.reduce((sum, c) => sum + (pos.get(c) ?? 0.5), 0) / cb.length
            : pos.get(b) ?? 0.5;
        if (Math.abs(ba - bb) > 1e-6) return ba - bb;
        return (rawPos.get(a) ?? 0) - (rawPos.get(b) ?? 0);
      });
    }
  }

  // Compute column heights and center shorter columns vertically against tallest column in this component
  const colHeights = layers.map((col) => {
    if (col.length === 0) return 0;
    let total = 0;
    col.forEach((id, i) => {
      total += estimateNodeSize(nodeMap.get(id), measuredSizes).height;
      if (i > 0) total += rowGap;
    });
    return total;
  });
  const maxColHeight = colHeights.reduce((m, h) => Math.max(m, h), 0);

  const horizontalMargin = Math.max(72, colGap - DEFAULT_NODE_WIDTH);
  const colX = [];
  let cursorX = startX;
  for (let l = 0; l < layers.length; l += 1) {
    colX.push(cursorX);
    let colMaxW = DEFAULT_NODE_WIDTH;
    for (const id of layers[l]) {
      const { width } = estimateNodeSize(nodeMap.get(id), measuredSizes);
      if (width > colMaxW) colMaxW = width;
    }
    cursorX += colMaxW + horizontalMargin;
  }

  const posMap = new Map();
  for (let l = 0; l < layers.length; l += 1) {
    const col = layers[l];
    if (col.length === 0) continue;
    const offsetY = Math.max(0, Math.round((maxColHeight - colHeights[l]) / 2));
    let cursorY = startY + offsetY;
    for (const id of col) {
      posMap.set(id, { x: Math.round(colX[l]), y: Math.round(cursorY) });
      cursorY += estimateNodeSize(nodeMap.get(id), measuredSizes).height + rowGap;
    }
  }

  return { posMap, height: maxColHeight };
}

/**
 * Pure, zero-dependency layered DAG auto-layout (WCC splitting + longest-path ranking + normalized barycenter ordering).
 * Keeps node data untouched and returns cloned nodes with clean non-overlapping { x, y } positions.
 */
export function autoLayoutWorkflowNodes(
  nodes = [],
  edges = [],
  {
    startX = 60,
    startY = 80,
    colGap = 360,
    rowGap = 48,
    measuredSizes = null,
  } = {}
) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return [];
  }

  const nodeMap = new Map();
  const orderIndex = new Map();
  const undirected = new Map();
  nodes.forEach((n, idx) => {
    nodeMap.set(n.id, n);
    orderIndex.set(n.id, idx);
    undirected.set(n.id, []);
  });

  const validEdges = [];
  for (const e of Array.isArray(edges) ? edges : []) {
    if (!e || !nodeMap.has(e.source) || !nodeMap.has(e.target) || e.source === e.target) {
      continue;
    }
    validEdges.push(e);
    undirected.get(e.source).push(e.target);
    undirected.get(e.target).push(e.source);
  }

  // Split into Weakly Connected Components so independent pipelines never interleave/cross
  const seen = new Set();
  const components = [];
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const compIds = new Set();
    const bfs = [n.id];
    seen.add(n.id);
    while (bfs.length > 0) {
      const cur = bfs.shift();
      compIds.add(cur);
      for (const nb of undirected.get(cur) || []) {
        if (!seen.has(nb)) {
          seen.add(nb);
          bfs.push(nb);
        }
      }
    }
    const compNodes = nodes.filter((item) => compIds.has(item.id));
    const compEdges = validEdges.filter((e) => compIds.has(e.source) && compIds.has(e.target));
    const minY = Math.min(...compNodes.map((item) => Number(item?.position?.y ?? 0)));
    const minIdx = Math.min(...compNodes.map((item) => orderIndex.get(item.id) ?? 0));
    components.push({ compNodes, compEdges, minY, minIdx });
  }

  // Multi-node pipelines first, sorted by vertical anchor then original order
  components.sort((a, b) => {
    const aIso = a.compNodes.length === 1 ? 1 : 0;
    const bIso = b.compNodes.length === 1 ? 1 : 0;
    if (aIso !== bIso) return aIso - bIso;
    if (a.minY !== b.minY) return a.minY - b.minY;
    return a.minIdx - b.minIdx;
  });

  const nextPosMap = new Map();
  let curStartY = startY;
  const compGap = Math.round(rowGap * 1.5);
  for (const comp of components) {
    const { posMap, height } = layoutSingleComponent(comp.compNodes, comp.compEdges, orderIndex, {
      startX,
      startY: curStartY,
      colGap,
      rowGap,
      measuredSizes,
    });
    for (const [id, pos] of posMap.entries()) {
      nextPosMap.set(id, pos);
    }
    curStartY += height + compGap;
  }

  return nodes.map((n) => ({
    ...n,
    position: nextPosMap.get(n.id) || {
      x: Math.round(Number(n.position?.x ?? startX)),
      y: Math.round(Number(n.position?.y ?? startY)),
    },
  }));
}

/**
 * Place newly added nodes that omitted explicit positions without moving existing nodes.
 * Uses real AABB collision detection and neighbor-first frontier ordering (handles multi-hop upstream/downstream chains).
 */
export function placeUnpositionedNodes(
  nodes = [],
  edges = [],
  unpositionedIds = new Set(),
  {
    startX = 60,
    startY = 80,
    colGap = 360,
    rowGap = 48,
  } = {}
) {
  if (!Array.isArray(nodes) || nodes.length === 0 || !unpositionedIds || unpositionedIds.size === 0) {
    return nodes;
  }

  const placedMap = new Map();
  let maxBottomY = startY;
  let minAnchoredX = Infinity;

  for (const n of nodes) {
    if (!unpositionedIds.has(n.id)) {
      const px = Math.round(Number(n.position?.x ?? 0));
      const py = Math.round(Number(n.position?.y ?? 0));
      const { width, height } = estimateNodeSize(n);
      placedMap.set(n.id, { x: px, y: py, width, height });
      if (py + height > maxBottomY) maxBottomY = py + height;
      if (px < minAnchoredX) minAnchoredX = px;
    }
  }

  const baseAnchorX = Number.isFinite(minAnchoredX) ? minAnchoredX : startX;
  const padX = 36;
  const padY = 24;

  const findCollidingBox = (x, y, width, height) => {
    for (const box of placedMap.values()) {
      const overlapX = x < box.x + box.width + padX && x + width + padX > box.x;
      const overlapY = y < box.y + box.height + padY && y + height + padY > box.y;
      if (overlapX && overlapY) {
        return box;
      }
    }
    return null;
  };

  const validEdges = (Array.isArray(edges) ? edges : []).filter(
    (e) => e && e.source && e.target && e.source !== e.target
  );

  const remaining = new Map(
    nodes.filter((n) => unpositionedIds.has(n.id)).map((n) => [n.id, n])
  );

  const placeOne = (n, parentBoxes, childBoxes) => {
    const { width, height } = estimateNodeSize(n);
    let candX;
    let candY;
    if (parentBoxes.length > 0 && childBoxes.length > 0) {
      const minLeft = Math.max(...parentBoxes.map((b) => b.x + b.width + 72));
      const maxRight = Math.min(...childBoxes.map((b) => b.x - width - 72));
      candX = minLeft <= maxRight ? Math.round((minLeft + maxRight) / 2) : minLeft;
      const allNb = [...parentBoxes, ...childBoxes];
      candY = Math.round(allNb.reduce((sum, b) => sum + b.y, 0) / allNb.length);
    } else if (parentBoxes.length > 0) {
      candX = Math.max(...parentBoxes.map((b) => Math.max(b.x + colGap, b.x + b.width + 72)));
      candY = Math.round(
        parentBoxes.reduce((sum, b) => sum + b.y, 0) / parentBoxes.length
      );
    } else if (childBoxes.length > 0) {
      candX = Math.min(...childBoxes.map((b) => Math.min(b.x - colGap, b.x - width - 72)));
      candY = Math.round(
        childBoxes.reduce((sum, b) => sum + b.y, 0) / childBoxes.length
      );
    } else {
      candX = baseAnchorX;
      candY = placedMap.size > 0 ? maxBottomY + rowGap : startY;
    }

    // Guaranteed termination: jump strictly past the colliding box's bottom edge (at least padY)
    const stepGap = Math.max(Number(rowGap) || 0, padY);
    let colliding = findCollidingBox(candX, candY, width, height);
    let safety = 0;
    const maxSteps = placedMap.size + 4;
    while (colliding && safety < maxSteps) {
      candY = colliding.y + colliding.height + stepGap;
      colliding = findCollidingBox(candX, candY, width, height);
      safety += 1;
    }

    const finalBox = { x: Math.round(candX), y: Math.round(candY), width, height };
    placedMap.set(n.id, finalBox);
    if (finalBox.y + height > maxBottomY) {
      maxBottomY = finalBox.y + height;
    }
    remaining.delete(n.id);
  };

  // Neighbor-first frontier loop:
  // 1) Nodes anchored by already-placed parents (walks forward through downstream chains)
  // 2) Nodes anchored by already-placed children (walks backward through multi-hop upstream chains!)
  // 3) Truly disconnected unpositioned components (laid out cleanly via autoLayoutWorkflowNodes below existing graph)
  while (remaining.size > 0) {
    let progressed = false;

    // Pass A: prefer nodes with at least one placed parent (and all unpositioned parents placed if possible)
    let bestParentAnchored = null;
    for (const n of remaining.values()) {
      const parentBoxes = [];
      const childBoxes = [];
      let unplacedParentCount = 0;
      for (const e of validEdges) {
        if (e.target === n.id) {
          if (placedMap.has(e.source)) parentBoxes.push(placedMap.get(e.source));
          else if (remaining.has(e.source)) unplacedParentCount += 1;
        } else if (e.source === n.id && placedMap.has(e.target)) {
          childBoxes.push(placedMap.get(e.target));
        }
      }
      if (parentBoxes.length > 0 && unplacedParentCount === 0) {
        bestParentAnchored = { n, parentBoxes, childBoxes };
        break;
      }
      if (parentBoxes.length > 0 && !bestParentAnchored) {
        bestParentAnchored = { n, parentBoxes, childBoxes };
      }
    }
    if (bestParentAnchored) {
      placeOne(bestParentAnchored.n, bestParentAnchored.parentBoxes, bestParentAnchored.childBoxes);
      progressed = true;
      continue;
    }

    // Pass B: walk backward from already-placed children (handles new_p -> new_tpl -> existing_img)
    let bestChildAnchored = null;
    for (const n of remaining.values()) {
      const childBoxes = [];
      let unplacedChildCount = 0;
      for (const e of validEdges) {
        if (e.source === n.id) {
          if (placedMap.has(e.target)) childBoxes.push(placedMap.get(e.target));
          else if (remaining.has(e.target)) unplacedChildCount += 1;
        }
      }
      if (childBoxes.length > 0 && unplacedChildCount === 0) {
        bestChildAnchored = { n, childBoxes };
        break;
      }
      if (childBoxes.length > 0 && !bestChildAnchored) {
        bestChildAnchored = { n, childBoxes };
      }
    }
    if (bestChildAnchored) {
      placeOne(bestChildAnchored.n, [], bestChildAnchored.childBoxes);
      progressed = true;
      continue;
    }

    // Pass C: remaining nodes are completely disconnected from already-placed nodes -> layout together below graph
    if (!progressed) {
      const remNodes = [...remaining.values()];
      const remIds = new Set(remNodes.map((n) => n.id));
      const remEdges = validEdges.filter((e) => remIds.has(e.source) && remIds.has(e.target));
      const laidOutRem = autoLayoutWorkflowNodes(remNodes, remEdges, {
        startX: baseAnchorX,
        startY: placedMap.size > 0 ? maxBottomY + Math.round(rowGap * 1.5) : startY,
        colGap,
        rowGap,
      });
      for (const item of laidOutRem) {
        const { width, height } = estimateNodeSize(item);
        placedMap.set(item.id, {
          x: item.position.x,
          y: item.position.y,
          width,
          height,
        });
        if (item.position.y + height > maxBottomY) {
          maxBottomY = item.position.y + height;
        }
        remaining.delete(item.id);
      }
    }
  }

  return nodes.map((n) => {
    if (!unpositionedIds.has(n.id)) return n;
    const placed = placedMap.get(n.id);
    return {
      ...n,
      position: placed ? { x: placed.x, y: placed.y } : { x: startX, y: startY },
    };
  });
}
