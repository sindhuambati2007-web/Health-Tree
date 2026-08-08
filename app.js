import { db, liveCollection, addRow, updateRow, deleteRow, setRow, DEFAULT_CATEGORY_RULES, categorizeTransaction, detectSelfTransferCandidates, parseStatementFile, computeHealthTree } from "./core.js";

// ---------------- CONSTANTS ----------------
const ACCOUNTS = ["Sunitha", "Ashok", "Boutique", "Cash"];
const PASS = "197976";
const SESSION_KEY = "bht_auth";

// ---------------- STATE ----------------
const state = {
  transactions: [],
  category_rules: [],
  pending_items: [],
  tailor_ledger: [],
  pendingUpload: [],      // parsed rows awaiting self-transfer confirmation
  selfTransferCandidates: [],
  currentPage: "ledger",
};

// ---------------- AUTH ----------------
window.checkPassword = function () {
  const val = document.getElementById("pw-input").value;
  const err = document.getElementById("login-err");
  if (val === PASS) {
    sessionStorage.setItem(SESSION_KEY, "1");
    err.style.display = "none";
    boot();
  } else {
    err.style.display = "block";
    document.getElementById("pw-input").value = "";
  }
};
window.signOutUser = function () {
  sessionStorage.removeItem(SESSION_KEY);
  document.getElementById("app-wrapper").style.display = "none";
  document.getElementById("login-screen").style.display = "flex";
};

if (sessionStorage.getItem(SESSION_KEY) === "1") boot();

function boot() {
  document.getElementById("login-screen").style.display = "none";
  document.getElementById("app-wrapper").style.display = "flex";

  liveCollection("transactions", (rows) => { state.transactions = rows; render(); });
  liveCollection("category_rules", async (rows) => {
    if (rows.length === 0) {
      // First run: seed the default rules so the app works immediately
      for (const rule of DEFAULT_CATEGORY_RULES) await addRow("category_rules", rule);
      return; // the listener will fire again with the seeded rules
    }
    state.category_rules = rows;
    render();
  });
  liveCollection("pending_items", (rows) => { state.pending_items = rows; render(); });
  liveCollection("tailor_ledger", (rows) => { state.tailor_ledger = rows; render(); });
}

// ---------------- NAV ----------------
const PAGES = [
  { id: "ledger", label: "Ledger", icon: "📒", ready: true },
  { id: "upload", label: "Statement Upload", icon: "⬆️", ready: true },
  { id: "manual", label: "Manual Entry", icon: "✍️", ready: true },
  { id: "dashboard", label: "Dashboard", icon: "🌳", ready: true },
  { id: "boutique", label: "Boutique", icon: "🧵", ready: false },
  { id: "uniformline", label: "Uniform Orders", icon: "👔", ready: false },
  { id: "staff", label: "Staff & Tailors", icon: "👥", ready: false },
  { id: "explorer", label: "Category Explorer", icon: "🔍", ready: false },
  { id: "household", label: "Household", icon: "🏠", ready: false },
  { id: "pending", label: "Pending & Dues", icon: "⏳", ready: false },
  { id: "fabric", label: "Fabric Prices", icon: "🧾", ready: false },
];

function renderNav() {
  const nav = document.getElementById("nav-list");
  nav.innerHTML = PAGES.map(p => `
    <div class="nav-item ${state.currentPage === p.id ? "active" : ""}" data-page="${p.id}">
      <span>${p.icon}</span><span>${p.label}</span>
      ${!p.ready ? '<span class="soon">soon</span>' : ""}
    </div>
  `).join("");
  nav.querySelectorAll(".nav-item").forEach(el => {
    el.addEventListener("click", () => {
      state.currentPage = el.dataset.page;
      render();
    });
  });
}

function render() {
  renderNav();
  const main = document.getElementById("main-content");
  const page = PAGES.find(p => p.id === state.currentPage);
  if (!page.ready) {
    main.innerHTML = placeholderPage(page.label);
    return;
  }
  if (page.id === "ledger") return renderLedgerPage(main);
  if (page.id === "upload") return renderUploadPage(main);
  if (page.id === "manual") return renderManualEntryPage(main);
  if (page.id === "dashboard") return renderDashboardPage(main);
}

function placeholderPage(label) {
  return `
    <h2 class="page-title">${label}</h2>
    <p class="page-sub">Coming in the next build phase.</p>
    <div class="placeholder">
      <div>This tab is scaffolded in the nav but not built yet.</div>
      <div class="tag">Phase 4+</div>
    </div>`;
}

// ================= LEDGER =================
function renderLedgerPage(main) {
  const txns = [...state.transactions].sort((a, b) => new Date(b.date) - new Date(a.date));
  const needsFabricAssignment = txns.filter(t => t.business_line === "unclassified_fabric");

  main.innerHTML = `
    <h2 class="page-title">Ledger</h2>
    <p class="page-sub">${txns.length} transaction${txns.length === 1 ? "" : "s"} across all accounts + cash</p>

    ${needsFabricAssignment.length > 0 ? `
      <div class="card" style="border-color:#f3d19e;background:#fffaf0;">
        <h3>⚠️ ${needsFabricAssignment.length} Fabric/Lining transaction${needsFabricAssignment.length === 1 ? "" : "s"} need a business line</h3>
        <p style="font-size:13px;color:var(--text-light);margin-top:-8px;">A "Fabric" tag alone doesn't say which line it belongs to — assign each one below.</p>
        ${needsFabricAssignment.map(t => `
          <div class="confirm-row">
            <div>
              <strong>${t.description || "(no description)"}</strong>
              <div class="meta">${t.date} · ${t.account_source} · ₹${Math.abs(t.amount).toLocaleString("en-IN")}</div>
            </div>
            <div class="actions">
              <button class="btn small" data-assign="${t.id}" data-line="boutique">Boutique</button>
              <button class="btn small secondary" data-assign="${t.id}" data-line="uniform">Uniform</button>
            </div>
          </div>
        `).join("")}
      </div>
    ` : ""}

    <div class="card">
      <div class="filters">
        <select id="filter-account"><option value="">All Accounts</option>${ACCOUNTS.map(a => `<option>${a}</option>`).join("")}</select>
        <select id="filter-line">
          <option value="">All Business Lines</option>
          <option value="boutique">Boutique</option>
          <option value="uniform">Uniform</option>
          <option value="household">Household</option>
          <option value="shared">Shared</option>
          <option value="unclassified_fabric">Needs Fabric Assignment</option>
          <option value="unclassified">Uncategorized</option>
        </select>
      </div>
      <div id="ledger-table"></div>
    </div>
  `;

  main.querySelectorAll("[data-assign]").forEach(btn => {
    btn.addEventListener("click", () => updateRow("transactions", btn.dataset.assign, { business_line: btn.dataset.line }));
  });

  function draw() {
    const accF = document.getElementById("filter-account").value;
    const lineF = document.getElementById("filter-line").value;
    const filtered = txns.filter(t =>
      (!accF || t.account_source === accF) &&
      (!lineF || t.business_line === lineF)
    );
    document.getElementById("ledger-table").innerHTML = filtered.length === 0
      ? `<div class="empty-state">No transactions match these filters yet.</div>`
      : `<table>
          <thead><tr><th>Date</th><th>Account</th><th>Description</th><th>Remark</th><th>Category</th><th>Line</th><th style="text-align:right;">Amount</th></tr></thead>
          <tbody>${filtered.map(rowHtml).join("")}</tbody>
        </table>`;
  }

  function rowHtml(t) {
    const amtClass = t.amount >= 0 ? "amt-pos" : "amt-neg";
    const linePill = t.business_line ? `<span class="pill ${t.business_line.replace("unclassified_fabric", "unclassified")}">${lineLabel(t.business_line)}</span>` : "";
    return `<tr>
      <td>${t.date}</td>
      <td>${t.account_source}</td>
      <td>${t.description || "—"}</td>
      <td>${t.remark_tag || "—"}</td>
      <td>${t.category || "—"}</td>
      <td>${linePill}</td>
      <td style="text-align:right;" class="${amtClass}">${t.amount >= 0 ? "+" : "−"}₹${Math.abs(t.amount).toLocaleString("en-IN")}</td>
    </tr>`;
  }

  document.getElementById("filter-account").addEventListener("change", draw);
  document.getElementById("filter-line").addEventListener("change", draw);
  draw();
}

function lineLabel(line) {
  return {
    boutique: "Boutique", uniform: "Uniform", household: "Household", shared: "Shared",
    unclassified_fabric: "Needs Line", unclassified: "Uncategorized",
    household_excluded_self: "Self Transfer",
  }[line] || line;
}

// ================= MANUAL ENTRY =================
function renderManualEntryPage(main) {
  main.innerHTML = `
    <h2 class="page-title">Manual Entry</h2>
    <p class="page-sub">Quick-add cash transactions or anything not on a bank statement.</p>
    <div class="card">
      <div class="form-grid">
        <div><label>Date</label><input type="date" id="me-date" value="${new Date().toISOString().slice(0, 10)}"></div>
        <div><label>Amount (+ income / − expense)</label><input type="number" step="0.01" id="me-amount" placeholder="-500"></div>
        <div><label>Account</label><select id="me-account">${ACCOUNTS.map(a => `<option>${a}</option>`).join("")}</select></div>
      </div>
      <div class="form-grid">
        <div><label>Description</label><input type="text" id="me-desc" placeholder="e.g. Cash paid for buttons"></div>
        <div><label>Category</label><input type="text" id="me-category" placeholder="e.g. Fabric"></div>
        <div><label>Business Line</label>
          <select id="me-line">
            <option value="boutique">Boutique</option>
            <option value="uniform">Uniform</option>
            <option value="shared">Shared (Salaries/Rent/Utilities etc.)</option>
            <option value="household">Household</option>
          </select>
        </div>
      </div>
      <button class="btn" id="me-submit">Add Transaction</button>
      <div id="me-status" style="margin-top:10px;font-size:13px;color:var(--teal-dark);display:none;">✓ Added</div>
    </div>
  `;

  document.getElementById("me-submit").addEventListener("click", async () => {
    const amount = parseFloat(document.getElementById("me-amount").value);
    if (isNaN(amount) || amount === 0) return alert("Enter a non-zero amount (negative for expenses).");
    await addRow("transactions", {
      date: document.getElementById("me-date").value,
      amount,
      account_source: document.getElementById("me-account").value,
      description: document.getElementById("me-desc").value,
      remark_tag: "",
      category: document.getElementById("me-category").value || "Miscellaneous",
      business_line: document.getElementById("me-line").value,
      is_self_transfer: false,
      source_type: "manual_entry",
    });
    document.getElementById("me-status").style.display = "block";
    document.getElementById("me-amount").value = "";
    document.getElementById("me-desc").value = "";
    setTimeout(() => { document.getElementById("me-status").style.display = "none"; }, 2000);
  });
}

// ================= STATEMENT UPLOAD =================
function renderUploadPage(main) {
  main.innerHTML = `
    <h2 class="page-title">Statement Upload</h2>
    <p class="page-sub">Upload a CSV or Excel export for one account at a time.</p>
    <div class="card">
      <div class="form-grid" style="grid-template-columns:200px 1fr;">
        <div><label>Which account is this?</label><select id="up-account">${ACCOUNTS.filter(a => a !== "Cash").map(a => `<option>${a}</option>`).join("")}</select></div>
      </div>
      <label id="drop-label" class="upload-drop">
        <div>📄 Click to choose a .csv or .xlsx file</div>
        <input type="file" id="up-file" accept=".csv,.xlsx,.xls">
      </label>
      <div id="up-status" style="margin-top:12px;font-size:13px;"></div>
    </div>
    <div id="upload-review"></div>
  `;

  document.getElementById("up-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const account = document.getElementById("up-account").value;
    const statusEl = document.getElementById("up-status");
    statusEl.textContent = "Parsing…";
    try {
      const parsed = await parseStatementFile(file, account);
      if (parsed.length === 0) {
        statusEl.textContent = "No transaction rows found — check this is the right file/format.";
        return;
      }
      statusEl.textContent = `Parsed ${parsed.length} rows. Checking for self-transfers…`;
      runSelfTransferReview(parsed, account);
    } catch (err) {
      statusEl.textContent = "⚠️ " + err.message;
    }
  });
}

function runSelfTransferReview(newRows, account) {
  // Combine with existing transactions from OTHER accounts so cross-account
  // self-transfer pairs can be found even if the other side was uploaded earlier.
  const combined = [...state.transactions, ...newRows.map((r, i) => ({ ...r, id: `__new_${i}` }))];
  const candidates = detectSelfTransferCandidates(
    combined.filter(t => t.account_source !== undefined),
    ACCOUNTS
  ).filter(c => c.txn_a.id?.toString().startsWith("__new_") || c.txn_b.id?.toString().startsWith("__new_"));

  state.pendingUpload = newRows;
  state.selfTransferCandidates = candidates;
  renderUploadReview(account);
}

function renderUploadReview(account) {
  const el = document.getElementById("upload-review");
  const candidates = state.selfTransferCandidates;

  el.innerHTML = `
    <div class="card">
      <h3>Review before saving</h3>
      ${candidates.length === 0
        ? `<p style="font-size:13.5px;color:var(--text-light);">No possible self-transfers detected beyond ones already tagged "Self".</p>`
        : `<p style="font-size:13.5px;color:var(--text-light);">We think these ${candidates.length} pair(s) might be transfers between your own accounts — confirm or reject each one. Confirmed pairs are excluded from your business totals.</p>
           <div id="st-list">${candidates.map((c, i) => selfTransferRowHtml(c, i)).join("")}</div>`
      }
      <button class="btn" id="save-upload" style="margin-top:14px;">Save ${state.pendingUpload.length} Transactions</button>
    </div>
  `;

  candidates.forEach((c, i) => {
    el.querySelector(`[data-confirm="${i}"]`)?.addEventListener("click", () => { c.decision = "confirm"; renderUploadReview(account); });
    el.querySelector(`[data-reject="${i}"]`)?.addEventListener("click", () => { c.decision = "reject"; renderUploadReview(account); });
  });

  document.getElementById("save-upload").addEventListener("click", () => saveUploadedTransactions());
}

function selfTransferRowHtml(c, i) {
  const decided = c.decision;
  return `
    <div class="confirm-row">
      <div>
        <strong>${c.txn_a.account_source} ↔ ${c.txn_b.account_source}</strong> · ₹${Math.abs(c.txn_a.amount).toLocaleString("en-IN")}
        <div class="meta">${c.txn_a.date} / ${c.txn_b.date} ${c.name_match ? "· account name matched in Details" : ""}</div>
      </div>
      <div class="actions">
        <button class="btn small ${decided === "confirm" ? "" : "secondary"}" data-confirm="${i}">${decided === "confirm" ? "✓ Confirmed" : "Confirm transfer"}</button>
        <button class="btn small ${decided === "reject" ? "danger" : "secondary"}" data-reject="${i}">${decided === "reject" ? "✓ Rejected" : "Not a transfer"}</button>
      </div>
    </div>`;
}

async function saveUploadedTransactions() {
  const confirmedIds = new Set();
  state.selfTransferCandidates.forEach(c => {
    if (c.decision === "confirm") {
      if (c.txn_a.id?.toString().startsWith("__new_")) confirmedIds.add(c.txn_a.id);
      if (c.txn_b.id?.toString().startsWith("__new_")) confirmedIds.add(c.txn_b.id);
    }
  });

  for (let i = 0; i < state.pendingUpload.length; i++) {
    const row = state.pendingUpload[i];
    const isSelf = row.remark_tag?.toLowerCase() === "self" || confirmedIds.has(`__new_${i}`);
    const catResult = isSelf
      ? { category: "Self Transfer", business_line: "household_excluded_self", is_self_transfer: true }
      : categorizeTransaction(row, state.category_rules);

    await addRow("transactions", {
      ...row,
      category: catResult.category,
      business_line: catResult.business_line,
      is_self_transfer: catResult.is_self_transfer,
    });
  }

  document.getElementById("up-status").textContent = `✓ Saved ${state.pendingUpload.length} transactions.`;
  document.getElementById("upload-review").innerHTML = "";
  state.pendingUpload = [];
  state.selfTransferCandidates = [];
}

// ================= DASHBOARD / BUSINESS HEALTH TREE =================
const STATUS_LABEL = { green: "Healthy", yellow: "Watch", red: "Action needed", gray: "No data yet" };
const STATUS_GLYPH = { green: "✓", yellow: "!", red: "✕", gray: "…" };
const TAB_LABEL = { boutique: "Boutique", uniformline: "Uniform Orders", staff: "Staff & Tailors", pending: "Pending & Dues" };

function renderDashboardPage(main) {
  const health = computeHealthTree(state.transactions);

  const branches = [
    { id: "boutique", label: "Boutique Margin", cx: 170, cy: 118, pathD: "M316,300 Q230,190 178,126", metric: health.boutique },
    { id: "uniformline", label: "Uniform Margin", cx: 470, cy: 118, pathD: "M324,300 Q410,190 462,126", metric: health.uniform },
    { id: "staff", label: "Staffing Cost", cx: 95, cy: 262, pathD: "M312,320 Q200,300 110,268", metric: health.staffing },
    { id: "pending", label: "Cash Reserves", cx: 545, cy: 262, pathD: "M328,320 Q440,300 530,268", metric: health.cash },
  ];

  main.innerHTML = `
    <h2 class="page-title">Dashboard · Business Health Tree</h2>
    <p class="page-sub">One glance at how Boutique, Uniform, staffing, and cash are doing. Click any branch to open that tab.</p>

    <div class="card tree-card">
      <div class="tree-legend">
        <span><i class="dot green"></i>Healthy</span>
        <span><i class="dot yellow"></i>Watch</span>
        <span><i class="dot red"></i>Action needed</span>
        <span><i class="dot gray"></i>Not enough data yet</span>
      </div>
      <svg viewBox="0 0 640 460" class="tree-svg" role="img" aria-label="Business health tree — click a branch to open that tab">
        <ellipse cx="320" cy="452" rx="120" ry="14" class="ground"/>
        <path class="trunk" d="M300,450 C294,378 306,338 312,300 L328,300 C334,338 346,378 340,450 Z"/>
        ${branches.map(branchGroup).join("")}
      </svg>
    </div>

    <div class="metric-grid">
      ${branches.map(metricCard).join("")}
    </div>
  `;

  main.querySelectorAll("[data-nav]").forEach(el => {
    el.addEventListener("click", () => { state.currentPage = el.dataset.nav; render(); });
  });
}

function branchGroup(b) {
  const status = b.metric.status;
  return `
    <g class="tree-branch" data-nav="${b.id}">
      <path class="branch-path" d="${b.pathD}"/>
      ${leafCluster(b.cx, b.cy, status)}
      <circle class="badge-ring ${status}" cx="${b.cx + 20}" cy="${b.cy - 18}" r="11"/>
      <text class="badge-glyph" x="${b.cx + 20}" y="${b.cy - 14}" text-anchor="middle">${STATUS_GLYPH[status]}</text>
      <text class="branch-label" x="${b.cx}" y="${b.cy + 46}" text-anchor="middle">${b.label}</text>
      <text class="branch-value" x="${b.cx}" y="${b.cy + 62}" text-anchor="middle">${b.metric.value}</text>
    </g>`;
}

function leafCluster(cx, cy, status) {
  const offsets = [
    [0, -6, 17], [-17, 6, 14], [17, 6, 14],
    [-9, 20, 12], [10, 21, 12], [0, 10, 16],
  ];
  return offsets.map(([dx, dy, r]) => `<circle class="leaf ${status}" cx="${cx + dx}" cy="${cy + dy}" r="${r}"/>`).join("");
}

function metricCard(b) {
  const m = b.metric;
  return `
    <div class="metric-card status-${m.status}" data-nav="${b.id}">
      <div class="metric-top">
        <span class="metric-name">${b.label}</span>
        <span class="metric-status status-${m.status}">${STATUS_LABEL[m.status]}</span>
      </div>
      <div class="metric-value">${m.value}</div>
      <div class="metric-detail">${m.detail}</div>
      <div class="metric-link">View in ${TAB_LABEL[b.id]} →</div>
    </div>`;
}
