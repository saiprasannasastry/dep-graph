import { readFile, writeFile } from "fs/promises";

interface GraphNode {
  id: string;
  name: string;
  description: string;
  toolkit: string;
  tags: string[];
  requiredInputs: string[];
}

interface GraphEdge {
  source: string;
  target: string;
  sharedParam: string;
  sourceOutputPath: string;
}

interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: Record<string, number>;
}

function getCategory(slug: string): string {
  const s = slug.replace("GOOGLESUPER_", "").replace("GITHUB_", "");
  const categories: Record<string, string[]> = {
    Gmail: ["GMAIL_", "EMAIL", "THREAD", "DRAFT", "MESSAGE", "SEND_EMAIL", "REPLY_TO"],
    Calendar: ["CALENDAR", "EVENT", "ACL_", "FREEBUSY"],
    Drive: ["DRIVE", "FILE_", "FOLDER", "PERMISSION", "REVISION"],
    Sheets: ["SPREADSHEET", "SHEET", "CELL", "ROW", "COLUMN", "RANGE"],
    Docs: ["DOCUMENT", "DOC_", "FOOTNOTE", "HEADER", "NAMED_RANGE"],
    Tasks: ["TASK"],
    Contacts: ["CONTACT", "PEOPLE"],
    Analytics: ["GA_", "ANALYTICS", "PROPERTY"],
    Issues: ["ISSUE", "LABEL", "MILESTONE", "ASSIGNEE"],
    "Pull Requests": ["PULL", "REVIEW", "MERGE"],
    Repos: ["REPO", "BRANCH", "COMMIT", "TAG", "RELEASE", "TREE", "BLOB", "GIT_"],
    Actions: ["WORKFLOW", "RUN", "ARTIFACT", "JOB", "RUNNER"],
    Packages: ["PACKAGE"],
    Organizations: ["ORG_", "TEAM", "MEMBER", "INVITATION", "HOOK"],
    Users: ["USER", "SSH_", "GPG_", "CODESPACE"],
    Projects: ["PROJECT"],
    Gists: ["GIST"],
    Notifications: ["NOTIFICATION", "SUBSCRIPTION", "STAR", "WATCH"],
    Security: ["SECRET", "DEPENDABOT", "CODE_SCANNING", "VULNERABILITY"],
  };
  for (const [cat, patterns] of Object.entries(categories)) {
    for (const p of patterns) {
      if (s.includes(p)) return cat;
    }
  }
  return "Other";
}

function categorizeTools(nodes: GraphNode[]): Record<string, GraphNode[]> {
  const cats: Record<string, GraphNode[]> = {};
  for (const n of nodes) {
    const cat = getCategory(n.id);
    if (!cats[cat]) cats[cat] = [];
    cats[cat].push(n);
  }
  return cats;
}

async function main() {
  const graph: Graph = JSON.parse(await readFile("dep-graph.json", "utf-8"));

  const edgesByParam: Record<string, number> = {};
  for (const e of graph.edges) {
    edgesByParam[e.sharedParam] = (edgesByParam[e.sharedParam] || 0) + 1;
  }
  const paramList = Object.entries(edgesByParam)
    .sort((a, b) => b[1] - a[1])
    .map(([p, c]) => ({ param: p, count: c }));

  const categories = categorizeTools(graph.nodes);

  const html = generateHTML(graph, paramList, categories);
  await writeFile("dep-graph.html", html, "utf-8");
  console.log("Visualization written to dep-graph.html");
}

function generateHTML(
  graph: Graph,
  paramList: { param: string; count: number }[],
  categories: Record<string, GraphNode[]>
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Composio Tool Dependency Graph</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0d1117; color: #c9d1d9; overflow: hidden; }
  #app { display: flex; height: 100vh; }
  #sidebar {
    width: 320px; min-width: 320px;
    background: #161b22; border-right: 1px solid #30363d;
    display: flex; flex-direction: column; overflow: hidden;
  }
  #sidebar h1 { font-size: 16px; padding: 16px; border-bottom: 1px solid #30363d; color: #58a6ff; }
  .stats {
    padding: 12px 16px; border-bottom: 1px solid #30363d;
    font-size: 12px; color: #8b949e;
    display: grid; grid-template-columns: 1fr 1fr; gap: 6px;
  }
  .stats .stat-val { color: #58a6ff; font-weight: 600; font-size: 18px; }
  .stats .stat-label { font-size: 11px; }
  .filter-section { padding: 12px 16px; border-bottom: 1px solid #30363d; }
  .filter-section label { font-size: 12px; color: #8b949e; display: block; margin-bottom: 6px; }
  input[type="text"], select {
    width: 100%; padding: 6px 10px; background: #0d1117; border: 1px solid #30363d;
    color: #c9d1d9; border-radius: 6px; font-size: 13px; outline: none;
  }
  input[type="text"]:focus, select:focus { border-color: #58a6ff; }
  .toolkit-filters { display: flex; gap: 8px; margin-top: 8px; }
  .toolkit-btn {
    flex: 1; padding: 6px; border: 1px solid #30363d; background: #0d1117;
    color: #8b949e; border-radius: 6px; cursor: pointer; font-size: 12px; text-align: center;
    transition: all 0.2s;
  }
  .toolkit-btn.active { border-color: #58a6ff; color: #58a6ff; background: #161b22; }
  .toolkit-btn.google.active { border-color: #3fb950; color: #3fb950; }
  .toolkit-btn.github.active { border-color: #bc8cff; color: #bc8cff; }
  .param-filter-section { flex: 1; overflow-y: auto; padding: 12px 16px; }
  .param-filter-section h3 { font-size: 12px; color: #8b949e; margin-bottom: 8px; }
  .param-chip {
    display: inline-block; padding: 3px 8px; margin: 2px;
    background: #21262d; border: 1px solid #30363d; border-radius: 12px;
    font-size: 11px; cursor: pointer; transition: all 0.2s;
  }
  .param-chip:hover { border-color: #58a6ff; }
  .param-chip.active { background: #1f6feb; border-color: #1f6feb; color: #fff; }
  .param-chip .count { color: #8b949e; margin-left: 3px; }
  .param-chip.active .count { color: rgba(255,255,255,0.7); }
  #visible-count {
    padding: 8px 16px; border-bottom: 1px solid #30363d;
    font-size: 12px; color: #8b949e;
  }
  #visible-count span { color: #58a6ff; font-weight: 600; }
  #detail-panel {
    position: absolute; bottom: 16px; left: 336px; right: 16px;
    background: #161b22ee; border: 1px solid #30363d; border-radius: 8px;
    padding: 16px; max-height: 220px; overflow-y: auto;
    display: none; z-index: 10; backdrop-filter: blur(8px);
  }
  #detail-panel.visible { display: block; }
  #detail-panel h3 { color: #58a6ff; font-size: 14px; margin-bottom: 4px; }
  #detail-panel .tool-slug { color: #8b949e; font-size: 11px; font-family: monospace; }
  #detail-panel .tool-desc { margin-top: 6px; font-size: 13px; color: #c9d1d9; }
  #detail-panel .dep-list { margin-top: 8px; }
  #detail-panel .dep-list h4 { font-size: 12px; color: #8b949e; margin-bottom: 4px; }
  #detail-panel .dep-item {
    font-size: 12px; padding: 2px 0; font-family: monospace; color: #c9d1d9; cursor: pointer;
  }
  #detail-panel .dep-item:hover { color: #58a6ff; }
  #detail-panel .dep-item .param-tag {
    background: #1f6feb33; color: #58a6ff; padding: 1px 5px;
    border-radius: 3px; font-size: 10px; margin-left: 4px;
  }
  #graph-container { flex: 1; position: relative; }
  canvas { display: block; }
  .legend {
    position: absolute; top: 16px; right: 16px;
    background: #161b22; border: 1px solid #30363d; border-radius: 8px;
    padding: 12px; font-size: 12px;
  }
  .legend-item { display: flex; align-items: center; gap: 8px; margin: 4px 0; }
  .legend-dot { width: 12px; height: 12px; border-radius: 50%; }
  .zoom-controls {
    position: absolute; bottom: 16px; right: 16px;
    display: flex; flex-direction: column; gap: 4px;
  }
  .zoom-btn {
    width: 36px; height: 36px; border: 1px solid #30363d; background: #161b22;
    color: #c9d1d9; border-radius: 6px; cursor: pointer; font-size: 18px;
    display: flex; align-items: center; justify-content: center;
  }
  .zoom-btn:hover { border-color: #58a6ff; color: #58a6ff; }
</style>
</head>
<body>
<div id="app">
  <div id="sidebar">
    <h1>Tool Dependency Graph</h1>
    <div class="stats">
      <div><div class="stat-val">${graph.stats.connectedTools}</div><div class="stat-label">Connected Tools</div></div>
      <div><div class="stat-val">${graph.stats.totalEdges}</div><div class="stat-label">Dependencies</div></div>
      <div><div class="stat-val">${graph.stats.googleSuperConnected}</div><div class="stat-label">Google Super</div></div>
      <div><div class="stat-val">${graph.stats.githubConnected}</div><div class="stat-label">GitHub</div></div>
    </div>
    <div class="filter-section">
      <label>Search tools</label>
      <input type="text" id="search" placeholder="e.g. gmail, issue, spreadsheet...">
      <div class="toolkit-filters">
        <div class="toolkit-btn active" data-toolkit="all">All</div>
        <div class="toolkit-btn google" data-toolkit="googlesuper">Google Super</div>
        <div class="toolkit-btn github" data-toolkit="github">GitHub</div>
      </div>
    </div>
    <div class="filter-section">
      <label>Filter by category</label>
      <select id="category-filter">
        <option value="all">All categories</option>
        ${Object.keys(categories)
          .sort()
          .map((c) => `<option value="${c}">${c} (${categories[c].length})</option>`)
          .join("\n        ")}
      </select>
    </div>
    <div id="visible-count">Showing <span id="node-count">${graph.nodes.length}</span> tools, <span id="edge-count">${graph.edges.length}</span> edges</div>
    <div class="param-filter-section">
      <h3>Filter by dependency parameter</h3>
      <div id="param-chips">
        ${paramList
          .slice(0, 30)
          .map(
            (p) =>
              `<span class="param-chip" data-param="${p.param}">${p.param}<span class="count">${p.count}</span></span>`
          )
          .join("\n        ")}
      </div>
    </div>
  </div>
  <div id="graph-container">
    <canvas id="canvas"></canvas>
    <div class="legend">
      <div class="legend-item"><div class="legend-dot" style="background:#3fb950"></div> Google Super</div>
      <div class="legend-item"><div class="legend-dot" style="background:#bc8cff"></div> GitHub</div>
      <div class="legend-item" style="font-size:11px;color:#8b949e;margin-top:4px;">Click node for details</div>
      <div class="legend-item" style="font-size:11px;color:#8b949e;">Scroll to zoom, drag to pan</div>
    </div>
    <div class="zoom-controls">
      <button class="zoom-btn" id="zoom-in">+</button>
      <button class="zoom-btn" id="zoom-out">&minus;</button>
      <button class="zoom-btn" id="zoom-fit" style="font-size:12px">&target;</button>
    </div>
  </div>
  <div id="detail-panel"></div>
</div>

<script>
const GRAPH_DATA = ${JSON.stringify({ nodes: graph.nodes, edges: graph.edges })};

const COLORS = {
  googlesuper: '#3fb950',
  github: '#bc8cff',
};

function getCategory(slug) {
  const s = slug.replace('GOOGLESUPER_', '').replace('GITHUB_', '');
  const cats = {
    'Gmail': ['GMAIL_','EMAIL','THREAD','DRAFT','MESSAGE','SEND_EMAIL','REPLY_TO'],
    'Calendar': ['CALENDAR','EVENT','ACL_','FREEBUSY'],
    'Drive': ['DRIVE','FILE_','FOLDER','PERMISSION','REVISION'],
    'Sheets': ['SPREADSHEET','SHEET','CELL','ROW','COLUMN','RANGE'],
    'Docs': ['DOCUMENT','DOC_','FOOTNOTE','HEADER','NAMED_RANGE'],
    'Tasks': ['TASK'],
    'Contacts': ['CONTACT','PEOPLE'],
    'Analytics': ['GA_','ANALYTICS','PROPERTY'],
    'Issues': ['ISSUE','LABEL','MILESTONE','ASSIGNEE'],
    'Pull Requests': ['PULL','REVIEW','MERGE'],
    'Repos': ['REPO','BRANCH','COMMIT','TAG','RELEASE','TREE','BLOB','GIT_'],
    'Actions': ['WORKFLOW','RUN','ARTIFACT','JOB','RUNNER'],
    'Packages': ['PACKAGE'],
    'Organizations': ['ORG_','TEAM','MEMBER','INVITATION','HOOK'],
    'Users': ['USER','SSH_','GPG_','CODESPACE'],
    'Projects': ['PROJECT'],
    'Gists': ['GIST'],
    'Notifications': ['NOTIFICATION','SUBSCRIPTION','STAR','WATCH'],
    'Security': ['SECRET','DEPENDABOT','CODE_SCANNING','VULNERABILITY'],
  };
  for (const [cat, pats] of Object.entries(cats)) {
    for (const p of pats) { if (s.includes(p)) return cat; }
  }
  return 'Other';
}

class DepGraph {
  constructor(canvasEl, data) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.allNodes = data.nodes.map(n => ({ ...n, x: 0, y: 0 }));
    this.allEdges = data.edges;
    this.nodeMap = new Map();
    this.allNodes.forEach(n => this.nodeMap.set(n.id, n));

    this.nodes = [];
    this.edges = [];
    this.transform = { x: 0, y: 0, k: 1 };
    this.selectedNode = null;
    this.hoveredNode = null;
    this.highlightedNodes = new Set();
    this.dragging = false;
    this.dragStart = null;
    this.lastMouse = { x: 0, y: 0 };

    this.activeToolkit = 'all';
    this.activeParam = null;
    this.searchTerm = '';
    this.activeCategory = 'all';

    this.resize();
    this.setupEvents();
    this.applyFilters();
    this.renderLoop();
  }

  resize() {
    const container = this.canvas.parentElement;
    const dpr = window.devicePixelRatio || 1;
    this.width = container.clientWidth;
    this.height = container.clientHeight;
    this.canvas.width = this.width * dpr;
    this.canvas.height = this.height * dpr;
    this.canvas.style.width = this.width + 'px';
    this.canvas.style.height = this.height + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // Layout: category-clustered placement + spatial-grid force sim.
  // Previous: O(I * N^2). Optimized: O(I * (N*K + E)), K = avg neighbors per cell.
  layout() {
    const nodes = this.nodes;
    const edges = this.edges;
    if (nodes.length === 0) return;

    const nodeSet = new Set(nodes.map(n => n.id));

    const degree = new Map();
    for (const n of nodes) degree.set(n.id, 0);
    for (const e of edges) {
      if (nodeSet.has(e.source) && nodeSet.has(e.target)) {
        degree.set(e.source, (degree.get(e.source) || 0) + 1);
        degree.set(e.target, (degree.get(e.target) || 0) + 1);
      }
    }

    const catGroups = new Map();
    for (const n of nodes) {
      const cat = getCategory(n.id);
      if (!catGroups.has(cat)) catGroups.set(cat, []);
      catGroups.get(cat).push(n);
    }

    const catKeys = [...catGroups.keys()].sort();
    const numCats = catKeys.length;
    const radius = Math.max(200, nodes.length * 1.5);

    catKeys.forEach((cat, ci) => {
      const group = catGroups.get(cat);
      const angle = (ci / numCats) * 2 * Math.PI;
      const cx = Math.cos(angle) * radius;
      const cy = Math.sin(angle) * radius;

      group.sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0));

      const subRadius = Math.max(40, group.length * 4);
      group.forEach((n, i) => {
        const subAngle = (i / group.length) * 2 * Math.PI;
        n.x = cx + Math.cos(subAngle) * subRadius;
        n.y = cy + Math.sin(subAngle) * subRadius;
      });
    });

    const cellSize = 60;
    const iterations = Math.min(80, Math.max(30, Math.floor(800 / Math.sqrt(nodes.length))));

    for (let iter = 0; iter < iterations; iter++) {
      const alpha = 0.15 * (1 - iter / iterations);
      if (alpha < 0.001) break;

      // Spatial grid for O(N*K) repulsion instead of O(N^2)
      const grid = new Map();
      for (const n of nodes) {
        const gx = Math.floor(n.x / cellSize);
        const gy = Math.floor(n.y / cellSize);
        const key = gx + ',' + gy;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(n);
      }

      for (const n of nodes) {
        const gx = Math.floor(n.x / cellSize);
        const gy = Math.floor(n.y / cellSize);
        let fx = 0, fy = 0;

        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const neighbors = grid.get((gx+dx) + ',' + (gy+dy));
            if (!neighbors) continue;
            for (const m of neighbors) {
              if (m === n) continue;
              let ddx = n.x - m.x;
              let ddy = n.y - m.y;
              let d2 = ddx * ddx + ddy * ddy;
              if (d2 < 1) { ddx = Math.random() - 0.5; ddy = Math.random() - 0.5; d2 = 1; }
              const f = 400 / d2;
              fx += ddx * f;
              fy += ddy * f;
            }
          }
        }
        n.x += fx * alpha;
        n.y += fy * alpha;
      }

      for (const e of edges) {
        const s = this.nodeMap.get(e.source);
        const t = this.nodeMap.get(e.target);
        if (!s || !t || !nodeSet.has(s.id) || !nodeSet.has(t.id)) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - 80) * 0.008 * alpha;
        s.x += (dx / d) * f;
        s.y += (dy / d) * f;
        t.x -= (dx / d) * f;
        t.y -= (dy / d) * f;
      }
    }
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.transform.x) / this.transform.k,
      y: (sy - this.transform.y) / this.transform.k,
    };
  }

  setupEvents() {
    window.addEventListener('resize', () => {
      this.resize();
      this.draw();
    });

    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      this.transform.x = mx - (mx - this.transform.x) * factor;
      this.transform.y = my - (my - this.transform.y) * factor;
      this.transform.k *= factor;
      this.draw();
    }, { passive: false });

    this.canvas.addEventListener('mousedown', e => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      this.dragging = true;
      this.dragStart = { x: mx, y: my, tx: this.transform.x, ty: this.transform.y };
      this.lastMouse = { x: mx, y: my };
    });

    this.canvas.addEventListener('mousemove', e => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (this.dragging && this.dragStart) {
        this.transform.x = this.dragStart.tx + (mx - this.dragStart.x);
        this.transform.y = this.dragStart.ty + (my - this.dragStart.y);
        this.draw();
      } else {
        const world = this.screenToWorld(mx, my);
        const node = this.findNode(world.x, world.y);
        if (node !== this.hoveredNode) {
          this.hoveredNode = node;
          this.canvas.style.cursor = node ? 'pointer' : 'grab';
          if (node && !this.selectedNode) {
            this.updateHighlights(node);
          } else if (!node && !this.selectedNode) {
            this.highlightedNodes.clear();
          }
          this.draw();
        }
      }
      this.lastMouse = { x: mx, y: my };
    });

    this.canvas.addEventListener('mouseup', e => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const moved = this.dragStart && (Math.abs(mx - this.dragStart.x) > 3 || Math.abs(my - this.dragStart.y) > 3);
      this.dragging = false;
      this.dragStart = null;

      if (!moved) {
        const world = this.screenToWorld(mx, my);
        const node = this.findNode(world.x, world.y);
        if (node) {
          this.selectedNode = node;
          this.updateHighlights(node);
          this.showDetail(node);
        } else {
          this.selectedNode = null;
          this.highlightedNodes.clear();
          document.getElementById('detail-panel').classList.remove('visible');
        }
        this.draw();
      }
    });

    this.canvas.addEventListener('mouseleave', () => {
      if (!this.selectedNode) {
        this.hoveredNode = null;
        this.highlightedNodes.clear();
        this.draw();
      }
    });

    document.getElementById('zoom-in').addEventListener('click', () => {
      this.transform.k *= 1.3;
      this.transform.x = this.width/2 - (this.width/2 - this.transform.x) * 1.3;
      this.transform.y = this.height/2 - (this.height/2 - this.transform.y) * 1.3;
      this.draw();
    });
    document.getElementById('zoom-out').addEventListener('click', () => {
      this.transform.k *= 0.7;
      this.transform.x = this.width/2 - (this.width/2 - this.transform.x) * 0.7;
      this.transform.y = this.height/2 - (this.height/2 - this.transform.y) * 0.7;
      this.draw();
    });
    document.getElementById('zoom-fit').addEventListener('click', () => {
      this.fitView();
      this.draw();
    });
  }

  findNode(wx, wy) {
    const hitRadius = Math.max(6, 8 / this.transform.k);
    let closest = null;
    let closestDist = hitRadius;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - wx, n.y - wy);
      if (d < closestDist) {
        closest = n;
        closestDist = d;
      }
    }
    return closest;
  }

  updateHighlights(node) {
    this.highlightedNodes.clear();
    this.highlightedNodes.add(node.id);
    for (const e of this.edges) {
      if (e.source === node.id || e.target === node.id) {
        this.highlightedNodes.add(e.source);
        this.highlightedNodes.add(e.target);
      }
    }
  }

  showDetail(node) {
    const panel = document.getElementById('detail-panel');
    const incoming = this.edges.filter(e => e.target === node.id);
    const outgoing = this.edges.filter(e => e.source === node.id);

    const uniqueIn = new Map();
    for (const e of incoming) {
      if (!uniqueIn.has(e.source)) uniqueIn.set(e.source, []);
      uniqueIn.get(e.source).push(e.sharedParam);
    }
    const uniqueOut = new Map();
    for (const e of outgoing) {
      if (!uniqueOut.has(e.target)) uniqueOut.set(e.target, []);
      uniqueOut.get(e.target).push(e.sharedParam);
    }

    let html = '<h3>' + node.name + '</h3>';
    html += '<div class="tool-slug">' + node.id + ' &middot; ' + node.toolkit + '</div>';
    html += '<div class="tool-desc">' + node.description + '</div>';
    html += '<div style="display:flex;gap:24px;margin-top:8px;">';

    if (uniqueIn.size > 0) {
      html += '<div class="dep-list"><h4>Depends on (' + uniqueIn.size + ' tools):</h4>';
      let count = 0;
      for (const [src, params] of uniqueIn) {
        if (count++ >= 15) break;
        const sn = this.nodeMap.get(src);
        html += '<div class="dep-item" data-node="' + src + '">' + (sn?.name || src);
        for (const p of params) html += '<span class="param-tag">' + p + '</span>';
        html += '</div>';
      }
      if (uniqueIn.size > 15) html += '<div style="color:#8b949e;font-size:11px">... and ' + (uniqueIn.size - 15) + ' more</div>';
      html += '</div>';
    }

    if (uniqueOut.size > 0) {
      html += '<div class="dep-list"><h4>Depended on by (' + uniqueOut.size + ' tools):</h4>';
      let count = 0;
      for (const [tgt, params] of uniqueOut) {
        if (count++ >= 15) break;
        const tn = this.nodeMap.get(tgt);
        html += '<div class="dep-item" data-node="' + tgt + '">' + (tn?.name || tgt);
        for (const p of params) html += '<span class="param-tag">' + p + '</span>';
        html += '</div>';
      }
      if (uniqueOut.size > 15) html += '<div style="color:#8b949e;font-size:11px">... and ' + (uniqueOut.size - 15) + ' more</div>';
      html += '</div>';
    }

    html += '</div>';
    panel.innerHTML = html;
    panel.classList.add('visible');

    panel.querySelectorAll('.dep-item').forEach(el => {
      el.addEventListener('click', () => {
        const n = this.nodeMap.get(el.dataset.node);
        if (n && this.nodes.includes(n)) {
          this.selectedNode = n;
          this.updateHighlights(n);
          this.showDetail(n);
          this.draw();
        }
      });
    });
  }

  applyFilters() {
    const visibleIds = new Set();

    for (const n of this.allNodes) {
      if (this.activeToolkit !== 'all' && n.toolkit !== this.activeToolkit) continue;
      if (this.searchTerm && !n.id.toLowerCase().includes(this.searchTerm) && !n.name.toLowerCase().includes(this.searchTerm)) continue;
      if (this.activeCategory !== 'all' && getCategory(n.id) !== this.activeCategory) continue;
      visibleIds.add(n.id);
    }

    if (this.activeParam) {
      const paramNodes = new Set();
      for (const e of this.allEdges) {
        if (e.sharedParam === this.activeParam) {
          paramNodes.add(e.source);
          paramNodes.add(e.target);
        }
      }
      for (const id of [...visibleIds]) {
        if (!paramNodes.has(id)) visibleIds.delete(id);
      }
    }

    this.nodes = this.allNodes.filter(n => visibleIds.has(n.id));
    this.edges = this.allEdges.filter(e => visibleIds.has(e.source) && visibleIds.has(e.target));
    if (this.activeParam) {
      this.edges = this.edges.filter(e => e.sharedParam === this.activeParam);
    }

    this.selectedNode = null;
    this.highlightedNodes.clear();
    document.getElementById('detail-panel').classList.remove('visible');

    document.getElementById('node-count').textContent = this.nodes.length;
    document.getElementById('edge-count').textContent = this.edges.length;

    this.layout();
    this.fitView();
    this.draw();
  }

  fitView() {
    if (this.nodes.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x);
      maxY = Math.max(maxY, n.y);
    }
    const pad = 80;
    const w = maxX - minX || 1;
    const h = maxY - minY || 1;
    const k = Math.min((this.width - pad * 2) / w, (this.height - pad * 2) / h, 2);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    this.transform.k = k;
    this.transform.x = this.width / 2 - cx * k;
    this.transform.y = this.height / 2 - cy * k;
  }

  renderLoop() {
    this.draw();
  }

  draw() {
    const ctx = this.ctx;
    const { x: tx, y: ty, k } = this.transform;

    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, this.width, this.height);

    if (this.nodes.length === 0) {
      ctx.fillStyle = '#8b949e';
      ctx.font = '14px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No tools match the current filters', this.width / 2, this.height / 2);
      return;
    }

    ctx.save();
    ctx.translate(tx, ty);
    ctx.scale(k, k);

    const hasHL = this.highlightedNodes.size > 0;

    for (const e of this.edges) {
      const s = this.nodeMap.get(e.source);
      const t = this.nodeMap.get(e.target);
      if (!s || !t) continue;

      const isHL = hasHL && this.highlightedNodes.has(e.source) && this.highlightedNodes.has(e.target)
        && (e.source === this.selectedNode?.id || e.source === this.hoveredNode?.id
         || e.target === this.selectedNode?.id || e.target === this.hoveredNode?.id);

      if (hasHL && !isHL) {
        ctx.strokeStyle = 'rgba(48,54,61,0.15)';
        ctx.lineWidth = 0.3;
      } else if (isHL) {
        ctx.strokeStyle = 'rgba(88,166,255,0.7)';
        ctx.lineWidth = 2 / k;
      } else {
        ctx.strokeStyle = 'rgba(88,166,255,0.12)';
        ctx.lineWidth = 0.5;
      }

      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(t.x, t.y);
      ctx.stroke();

      if (isHL) {
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const d = Math.sqrt(dx*dx + dy*dy) || 1;
        const arrowLen = 6 / k;
        const mx = t.x - (dx/d) * 8;
        const my = t.y - (dy/d) * 8;
        const angle = Math.atan2(dy, dx);
        ctx.fillStyle = 'rgba(88,166,255,0.7)';
        ctx.beginPath();
        ctx.moveTo(mx + arrowLen*Math.cos(angle), my + arrowLen*Math.sin(angle));
        ctx.lineTo(mx + arrowLen*Math.cos(angle+2.5), my + arrowLen*Math.sin(angle+2.5));
        ctx.lineTo(mx + arrowLen*Math.cos(angle-2.5), my + arrowLen*Math.sin(angle-2.5));
        ctx.closePath();
        ctx.fill();
      }
    }

    for (const n of this.nodes) {
      const isHL = this.highlightedNodes.has(n.id);
      const isSel = n === this.selectedNode;
      const isDim = hasHL && !isHL;

      let r = 4;
      if (isSel) r = 7;
      else if (isHL) r = 5.5;

      const color = isDim ? '#21262d' : (COLORS[n.toolkit] || '#8b949e');

      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      if (isSel || (isHL && !isDim)) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = isSel ? 2 : 1;
        ctx.stroke();
      }

      const showLabel = (k > 0.5 && !isDim) || isHL;
      if (showLabel) {
        ctx.fillStyle = isDim ? '#484f58' : (isHL ? '#ffffff' : '#c9d1d9');
        ctx.font = (isHL ? 'bold ' : '') + Math.max(8, Math.min(11, 10/k)) + 'px -apple-system,sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(n.name, n.x, n.y - r - 3);
      }
    }

    ctx.restore();
  }
}

const graph = new DepGraph(document.getElementById('canvas'), GRAPH_DATA);

document.querySelectorAll('.toolkit-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.toolkit-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    graph.activeToolkit = btn.dataset.toolkit;
    graph.applyFilters();
  });
});

document.querySelectorAll('.param-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    const wasActive = chip.classList.contains('active');
    document.querySelectorAll('.param-chip').forEach(c => c.classList.remove('active'));
    if (!wasActive) {
      chip.classList.add('active');
      graph.activeParam = chip.dataset.param;
    } else {
      graph.activeParam = null;
    }
    graph.applyFilters();
  });
});

document.getElementById('search').addEventListener('input', e => {
  graph.searchTerm = e.target.value.toLowerCase();
  graph.applyFilters();
});

document.getElementById('category-filter').addEventListener('change', e => {
  graph.activeCategory = e.target.value;
  graph.applyFilters();
});
<` + `/script>
</body>
</html>`;
}

main().catch(console.error);
