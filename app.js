import { db, liveCollection, addRow, updateRow, deleteRow, setRow, CATEGORIES, categoryFields, categorizeTransaction, migrateLegacyTransaction, detectSelfTransferCandidates, parseStatementFile, parseAshokFile, duplicateCheck, computeHealthTree, lineFinancialsByMonth, lineExpenseBreakdown, WARNING_THRESHOLDS } from "./core.js";
// ---------------- CONSTANTS ----------------
const ACCOUNTS = ["Sunitha", "Ashok", "Boutique", "Cash"];
const PASS = "197976";
const SESSION_KEY = "bht_auth";

// ---------------- STATE ----------------
let stopListeners = [];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

const state = {
  transactions: [],
  pendingUpload: [],      // parsed rows awaiting self-transfer confirmation
  selfTransferCandidates: [],
  exactDuplicateCount: 0,
  cashOpeningBalance: 0,
  currentPage: "ledger",
  lineMonth: {},          // selected month per line tab (boutique, uniform)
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
  stopListeners.forEach(stop => stop());
  stopListeners = [];
  sessionStorage.removeItem(SESSION_KEY);
  document.getElementById("app-wrapper").style.display = "none";
  document.getElementById("login-screen").style.display = "flex";
};

if (sessionStorage.getItem(SESSION_KEY) === "1") boot();

function boot() {
  stopListeners.forEach(stop => stop());
  stopListeners = [];
  document.getElementById("login-screen").style.display = "none";
  document.getElementById("app-wrapper").style.display = "flex";

  const migrating = new Set();
  stopListeners.push(liveCollection("app_settings", rows => {
    const cash = rows.find(row => row.id === "cash_balance");
    state.cashOpeningBalance = Number(cash?.opening_balance) || 0;
    if (state.currentPage === "dashboard") render();
  }));
  stopListeners.push(liveCollection("transactions", (rows) => {
    state.transactions = rows;
    render();
    rows.forEach(async row => {
      if (!row.id || migrating.has(row.id)) return;
      const patch = migrateLegacyTransaction(row);
      if (!patch) return;
      migrating.add(row.id);
      try { await updateRow("transactions", row.id, patch); }
      catch (error) { console.error("Category migration failed:", error); }
      finally { migrating.delete(row.id); }
    });
  }));
}

// ---------------- NAV ----------------
const PAGES = [
  { id: "ledger", label: "Ledger", icon: "📒", ready: true },
  { id: "upload", label: "Statement Upload", icon: "⬆️", ready: true },
  { id: "manual", label: "Manual Entry", icon: "✍️", ready: true },
  { id: "dashboard", label: "Dashboard", icon: "🌳", ready: true },
  { id: "boutique", label: "Boutique", icon: "🧵", ready: true },
  { id: "uniformline", label: "Uniform Orders", icon: "👔", ready: true },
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
  if (page.id === "boutique") return renderLinePage(main, "boutique");
  if (page.id === "uniformline") return renderLinePage(main, "uniform");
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

  main.innerHTML = `
    <h2 class="page-title">Ledger</h2>
    <p class="page-sub">${txns.length} transaction${txns.length === 1 ? "" : "s"} across all accounts + cash</p>


    <div class="card">
      <div class="filters">
        <select id="filter-account"><option value="">All Accounts</option>${[...ACCOUNTS, "Ashok records"].map(a => `<option>${a}</option>`).join("")}</select>
        <select id="filter-category"><option value="">All Categories</option>${CATEGORIES.map(category => `<option>${category}</option>`).join("")}</select>
      </div>
      <div id="ledger-table"></div>
    </div>
  `;

  function draw() {
    const accF = document.getElementById("filter-account").value;
    const categoryF = document.getElementById("filter-category").value;
    const filtered = txns.filter(t => (!accF || t.account_source === accF) && (!categoryF || t.category === categoryF));
    document.getElementById("ledger-table").innerHTML = filtered.length === 0
      ? `<div class="empty-state">No transactions match these filters yet.</div>`
      : `<table>
          <thead><tr><th>Date</th><th>Source</th><th>Description</th><th>Category</th><th style="text-align:right;">Amount</th><th>Actions</th></tr></thead>
          <tbody>${filtered.map(rowHtml).join("")}</tbody>
        </table>`;
    document.querySelectorAll("[data-edit-category]").forEach(select => select.addEventListener("change", async () => {
      await updateRow("transactions", select.dataset.editCategory, { ...categoryFields(select.value, Number(select.dataset.amount)), needs_review: false, possible_transfer: false, review_reason: null });
    }));
    document.querySelectorAll("[data-edit-transaction]").forEach(button => button.addEventListener("click", async () => {
      const txn = txns.find(item => item.id === button.dataset.editTransaction);
      if (!txn) return;
      const date = prompt("Transaction date (YYYY-MM-DD):", txn.date || "");
      if (date === null) return;
      const description = prompt("Description:", txn.description || "");
      if (description === null) return;
      const amountText = prompt("Amount (positive income, negative expense):", String(txn.amount));
      if (amountText === null) return;
      const amount = Number(amountText);
      if (!date || !description.trim() || !Number.isFinite(amount) || amount === 0) return alert("Please enter a valid date, description and non-zero amount.");
      await updateRow("transactions", txn.id, { date, description: description.trim(), amount, ...categoryFields(txn.category, amount) });
    }));
    document.querySelectorAll("[data-delete-transaction]").forEach(button => button.addEventListener("click", async () => {
      if (confirm("Delete this transaction permanently?")) await deleteRow("transactions", button.dataset.deleteTransaction);
    }));
  }

  function rowHtml(t) {
    const amtClass = t.amount >= 0 ? "amt-pos" : "amt-neg";
    return `<tr>
      <td>${escapeHtml(t.date || "—")}</td>
      <td>${escapeHtml(t.source_label || t.account_source || "—")}${t.needs_review ? ' <span class="pill unclassified">Review</span>' : ""}</td>
      <td>${escapeHtml(t.description || "—")}</td>
      <td><select data-edit-category="${t.id}" data-amount="${Number(t.amount)}">${CATEGORIES.map(category => `<option ${t.category === category ? "selected" : ""}>${category}</option>`).join("")}</select></td>
      <td style="text-align:right;" class="${amtClass}">${t.amount >= 0 ? "+" : "−"}₹${Math.abs(t.amount).toLocaleString("en-IN")}</td>
      <td><button class="btn small secondary" data-edit-transaction="${t.id}">Edit</button> <button class="btn small danger" data-delete-transaction="${t.id}">Delete</button></td>
    </tr>`;
  }

  document.getElementById("filter-account").addEventListener("change", draw);
  document.getElementById("filter-category").addEventListener("change", draw);
  draw();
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
        <div><label>Category</label><select id="me-category">${CATEGORIES.map(category => `<option>${category}</option>`).join("")}</select></div>
      </div>
      <button class="btn" id="me-submit">Add Transaction</button>
      <div id="me-status" style="margin-top:10px;font-size:13px;color:var(--teal-dark);display:none;">✓ Added</div>
    </div>
    <div class="card">
      <h3>Opening cash balance</h3>
      <p class="page-sub">Set the cash amount already on hand at the start of tracking. This is a balance, not revenue.</p>
      <div class="form-grid"><div><label>Opening balance (₹)</label><input type="number" step="0.01" id="cash-opening" value="${state.cashOpeningBalance}"></div></div>
      <button class="btn" id="save-cash-opening">Save opening balance</button>
    </div>
  `;

  document.getElementById("save-cash-opening").addEventListener("click", async () => {
    const value = Number(document.getElementById("cash-opening").value);
    if (!Number.isFinite(value) || value < 0) return alert("Enter a valid non-negative opening balance.");
    await setRow("app_settings", "cash_balance", { opening_balance: value, updated_at: Date.now() });
    state.cashOpeningBalance = value;
    alert("Opening cash balance saved.");
  });

  document.getElementById("me-submit").addEventListener("click", async () => {
    const amount = parseFloat(document.getElementById("me-amount").value);
    if (isNaN(amount) || amount === 0) return alert("Enter a non-zero amount (negative for expenses).");
    await addRow("transactions", {
      date: document.getElementById("me-date").value,
      amount,
      account_source: document.getElementById("me-account").value,
      description: document.getElementById("me-desc").value,
      remark_tag: "",
      ...categoryFields(document.getElementById("me-category").value, amount),
      source_type: "manual_entry",
    });
    document.getElementById("me-status").style.display = "block";
    document.getElementById("me-amount").value = "";
    document.getElementById("me-desc").value = "";
    setTimeout(() => { document.getElementById("me-status").style.display = "none"; }, 2000);
  });
}

// ================= IMPORTS =================
function renderUploadPage(main) {
  main.innerHTML = `
    <h2 class="page-title">Statement Upload</h2>
    <p class="page-sub">Import bank statements or Ashok's existing two-section Excel sheet into the same ledger.</p>
    <div class="card">
      <div class="form-grid">
        <div><label>What are you uploading?</label><select id="up-type"><option value="bank">Bank statement</option><option value="ashok">Ashok's spreadsheet</option></select></div>
        <div id="up-account-wrap"><label>Bank account</label><select id="up-account">${ACCOUNTS.filter(a => a !== "Cash").map(a => `<option>${a}</option>`).join("")}</select></div>
        <div id="up-year-wrap" style="display:none"><label>Year for dates without a year</label><input id="up-year" type="number" min="2000" max="2100" value="${new Date().getFullYear()}"></div>
      </div>
      <label class="upload-drop"><div>📄 Choose a .csv or .xlsx file</div><input type="file" id="up-file" accept=".csv,.xlsx,.xls"></label>
      <div id="up-status" style="margin-top:12px;font-size:13px;"></div>
    </div>
    <div id="upload-review"></div>
  `;
  const type = document.getElementById("up-type");
  type.addEventListener("change", () => {
    const ashok = type.value === "ashok";
    document.getElementById("up-account-wrap").style.display = ashok ? "none" : "block";
    document.getElementById("up-year-wrap").style.display = ashok ? "block" : "none";
  });
  document.getElementById("up-file").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file) return;
    const ashok = type.value === "ashok";
    const account = ashok ? "Ashok records" : document.getElementById("up-account").value;
    const status = document.getElementById("up-status");
    status.textContent = "Reading and checking the file…";
    try {
      const year = Number(document.getElementById("up-year").value);
      if (ashok && (!Number.isInteger(year) || year < 2000 || year > 2100)) throw new Error("Enter a valid year for Ashok's spreadsheet.");
      const parsed = ashok
        ? await parseAshokFile(file, year)
        : await parseStatementFile(file, account);
      if (!parsed.length) { status.textContent = "No transaction rows found. Check the file format."; return; }
      const duplicates = duplicateCheck(parsed, state.transactions);
      state.exactDuplicateCount = duplicates.exact.length;
      const exactSet = new Set(duplicates.exact);
      const possibleSet = new Set(duplicates.possible.map(item => item.index));
      state.pendingUpload = parsed.filter((row, index) => !exactSet.has(index)).map((row, index) => ({ ...row, _importIndex: parsed.indexOf(row), _possibleDuplicate: possibleSet.has(parsed.indexOf(row)) }));
      runSelfTransferReview(state.pendingUpload, account);
      status.textContent = `Read ${parsed.length} rows. ${duplicates.exact.length} exact duplicate(s) will be skipped; ${duplicates.possible.length} possible duplicate(s) need review.`;
    } catch (error) { status.textContent = "⚠️ " + error.message; }
  });
}

function runSelfTransferReview(newRows, account) {
  // Combine with existing transactions from OTHER accounts so cross-account
  // self-transfer pairs can be found even if the other side was uploaded earlier.
  const combined = [...state.transactions, ...newRows.map((r, i) => ({ ...r, id: `__new_${i}` }))];
  const candidates = detectSelfTransferCandidates(
    combined.filter(t => t.account_source !== undefined),
    [...ACCOUNTS, "Ashok Ambati", "Sunitha Vengala"]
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
      <p style="font-size:13.5px;color:var(--text-light);">Exact duplicates skipped: ${state.exactDuplicateCount || 0}. Potential duplicates are excluded unless you tick Keep.</p>
      ${state.pendingUpload.some(row => row._possibleDuplicate) ? `<div class="confirm-row"><div><strong>Potential duplicate records</strong><div class="meta">Tick Keep to import a flagged row anyway.</div></div><div>${state.pendingUpload.filter(row => row._possibleDuplicate).map(row => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-keep-duplicate="${row._importIndex}" ${row._keepDuplicate ? "checked" : ""}> Keep ${escapeHtml(row.date)} · ${escapeHtml(row.description)}</label>`).join("")}</div></div>` : ""}
      ${state.pendingUpload.some(row => row.possible_transfer || row.needs_review) ? `<div class="confirm-row"><div><strong>Records needing category review</strong><div class="meta">These remain under Other unless you edit their category in the ledger. Possible payments to Sunitha/Ashok are not automatically treated as transfers.</div></div><div>${state.pendingUpload.filter(row => row.possible_transfer || row.needs_review).map(row => `<div>${escapeHtml(row.date)} · ${escapeHtml(row.description)} · ${escapeHtml(row.review_reason || "Review category")}</div>`).join("")}</div></div>` : ""}
      ${candidates.length === 0
        ? `<p style="font-size:13.5px;color:var(--text-light);">No additional matching transfer pairs found.</p>`
        : `<p style="font-size:13.5px;color:var(--text-light);">We think these ${candidates.length} pair(s) might be transfers between your own accounts — confirm or reject each one. Confirmed pairs are excluded from your business totals.</p>
           <div id="st-list">${candidates.map((c, i) => selfTransferRowHtml(c, i)).join("")}</div>`
      }
      <button class="btn" id="save-upload" style="margin-top:14px;">Save ${state.pendingUpload.filter(row => !row._possibleDuplicate || row._keepDuplicate).length} Transactions</button>
    </div>
  `;

  el.querySelectorAll("[data-keep-duplicate]").forEach(input => input.addEventListener("change", () => {
    const row = state.pendingUpload.find(item => item._importIndex === Number(input.dataset.keepDuplicate));
    if (row) row._keepDuplicate = input.checked;
  }));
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
        <strong>${escapeHtml(c.txn_a.account_source)} ↔ ${escapeHtml(c.txn_b.account_source)}</strong> · ₹${Math.abs(c.txn_a.amount).toLocaleString("en-IN")}
        <div class="meta">${escapeHtml(c.txn_a.date)} / ${escapeHtml(c.txn_b.date)} ${c.name_match ? "· account name matched in Details" : ""}</div>
      </div>
      <div class="actions">
        <button class="btn small ${decided === "confirm" ? "" : "secondary"}" data-confirm="${i}">${decided === "confirm" ? "✓ Confirmed" : "Confirm transfer"}</button>
        <button class="btn small ${decided === "reject" ? "danger" : "secondary"}" data-reject="${i}">${decided === "reject" ? "✓ Rejected" : "Not a transfer"}</button>
      </div>
    </div>`;
}

async function saveUploadedTransactions() {
  const confirmedIds = new Set();
  const confirmedPairs = [];
  state.selfTransferCandidates.forEach((candidate, pairIndex) => {
    if (candidate.decision !== "confirm") return;
    const pairId = `transfer_${Date.now()}_${pairIndex}`;
    [candidate.txn_a, candidate.txn_b].forEach(txn => {
      if (String(txn.id).startsWith("__new_")) confirmedIds.add(txn.id);
      else if (txn.id) confirmedPairs.push(updateRow("transactions", txn.id, { ...categoryFields("Internal Transfer", txn.amount), transfer_pair_id: pairId, transfer_confirmed: true, needs_review: false, possible_transfer: false, review_reason: null }));
    });
    candidate.pair_id = pairId;
  });
  await Promise.all(confirmedPairs);
  const rowsToSave = state.pendingUpload.filter(row => !row._possibleDuplicate || row._keepDuplicate);
  let saved = 0;
  for (const row of rowsToSave) {
    const isTransfer = row.category === "Internal Transfer" || row.remark_tag?.toLowerCase() === "self" || confirmedIds.has(`__new_${state.pendingUpload.indexOf(row)}`);
    const classified = isTransfer ? categoryFields("Internal Transfer", row.amount) : (CATEGORIES.includes(row.category) ? categoryFields(row.category, row.amount) : categorizeTransaction(row));
    const pair = state.selfTransferCandidates.find(candidate => candidate.decision === "confirm" && [candidate.txn_a.id, candidate.txn_b.id].includes(`__new_${state.pendingUpload.indexOf(row)}`));
    const { _importIndex, _possibleDuplicate, _keepDuplicate, ...cleanRow } = row;
    await addRow("transactions", { ...cleanRow, ...classified, needs_review: isTransfer ? false : Boolean(row.needs_review), possible_transfer: isTransfer ? false : Boolean(row.possible_transfer), ...(pair ? { transfer_pair_id: pair.pair_id, transfer_confirmed: true } : {}), imported_at: Date.now() });
    saved++;
  }
  document.getElementById("up-status").textContent = `✓ Saved ${saved} transaction(s). Skipped ${state.exactDuplicateCount || 0} exact duplicate(s) and ${state.pendingUpload.length - rowsToSave.length} unconfirmed possible duplicate(s).`;
  document.getElementById("upload-review").innerHTML = "";
  state.pendingUpload = [];
  state.selfTransferCandidates = [];
  state.exactDuplicateCount = 0;
}

// ================= BOUTIQUE / UNIFORM TABS =================
const LINE_CFG = {
  boutique: {
    name: "Boutique",
    sub: "Your margin includes your 50% share of rent, salaries and other shared costs, same as the Dashboard.",
    breakEvenNote: "Rough guide only: it treats all costs as fixed. Fabric rises with orders, so real break-even is somewhat higher."
  },
  uniform: {
    name: "Uniform Orders",
    target: true,
    sub: "Bulk orders for hotels and resorts. Margin includes your 50% share of rent, salaries and other shared costs, same as the Dashboard.",
    breakEvenNote: "Break-even is the bare minimum. For this line, aim for the healthy margin line above, not just zero."
  }
};
const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
const monthLabel = (m) => new Date(m + "-01").toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const marginText = (r) => (r.revenue > 0 ? r.marginPct.toFixed(1) + "%" : "No sales");

function boutiqueChart(rows) {
  const W = 560, H = 190, padX = 20, base = H - 24, top = 14;
  const max = Math.max(...rows.flatMap(r => [r.revenue, r.expense]), 1);
  const bw = (W - padX * 2) / rows.length;
  const h = (v) => (v / max) * (base - top);
  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Revenue and expenses by month">
    <line x1="${padX}" y1="${base}" x2="${W - padX}" y2="${base}" stroke="var(--border)"/>
    ${rows.map((r, i) => {
      const x = padX + i * bw;
      return `<rect x="${x + bw * 0.14}" y="${base - h(r.revenue)}" width="${bw * 0.34}" height="${h(r.revenue)}" fill="var(--leaf-green)" rx="2"/>
              <rect x="${x + bw * 0.52}" y="${base - h(r.expense)}" width="${bw * 0.34}" height="${h(r.expense)}" fill="var(--leaf-red)" rx="2"/>
              <text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${monthLabel(r.month)}</text>`;
    }).join("")}
  </svg>
  <div class="chart-key"><span><i style="background:var(--leaf-green)"></i>Revenue</span><span><i style="background:var(--leaf-red)"></i>Expenses</span></div>`;
}

// Same rules as computeHealthTree, applied to any month of a series so the tab never disagrees with the Dashboard.
function lineStatus(line, series, idx) {
  const T = WARNING_THRESHOLDS, m = series[idx];
  if (line === "uniform") return m.marginPct === null || m.marginPct < 0 ? "red" : m.marginPct >= T.uniformHealthyMarginPct ? "green" : "yellow";
  let run = 0;
  for (let i = idx; i >= 0 && series[i].marginPct < 0; i--) run++;
  return run >= T.boutiqueNegativeMonths ? "red" : m.marginPct < 10 ? "yellow" : "green";
}

function lineVerdict(line, status, series, idx) {
  const T = WARNING_THRESHOLDS, m = series[idx], pct = m.marginPct;
  const p = pct === null ? "n/a" : pct.toFixed(1) + "%";
  if (m.revenue === 0) return `No sales recorded this month, but ${inr(m.expense)} of costs. Check that this month's payments have been uploaded.`;
  if (line === "uniform") {
    if (status === "green") return `Margin is ${p}, above your ${T.uniformHealthyMarginPct}% healthy line.`;
    if (status === "yellow") return `Margin is ${p}, ${(T.uniformHealthyMarginPct - pct).toFixed(1)} points under your ${T.uniformHealthyMarginPct}% healthy line.`;
    return `You spent more than you earned this month (margin ${p}).`;
  }
  if (status === "green") return `Margin is ${p}. You are making money on this line.`;
  if (status === "red") { let run = 0; for (let i = idx; i >= 0 && series[i].marginPct < 0; i--) run++; return `Margin has been below 0% for ${run} months running (now ${p}).`; }
  return pct < 0 ? `You lost money this month (margin ${p}). It turns red if this repeats next month.` : `Margin is ${p}, under the 10% comfort level.`;
}

const delta = (cur, prev, upIsGood) => {
  if (prev === undefined) return "";
  const d = cur - prev;
  if (Math.round(d) === 0) return `<div class="delta flat">— same as last month</div>`;
  const good = (d > 0) === upIsGood;
  return `<div class="delta ${good ? "good" : "bad"}">${d > 0 ? "▲ up" : "▼ down"} ${inr(Math.abs(d))} vs last month</div>`;
};

function renderLinePage(main, line) {
  const cfg = LINE_CFG[line], name = cfg.name, T = WARNING_THRESHOLDS;
  const series = lineFinancialsByMonth(state.transactions, line).filter(m => m.revenue > 0 || m.expense > 0);
  // Records flagged needs_review are left out of every margin (same rule as the Dashboard).
  const review = state.transactions.filter(t => t.needs_review && !t.is_self_transfer);
  const reviewTotal = review.reduce((s, t) => s + Math.abs(t.amount), 0);
  const reviewBanner = review.length === 0 ? "" : `
    <div class="action-banner">
      <span class="ab-icon" aria-hidden="true">!</span>
      <div><strong>${review.length} transaction${review.length === 1 ? "" : "s"} (${inr(reviewTotal)}) ${review.length === 1 ? "needs" : "need"} a category</strong>
        <div>Until you set ${review.length === 1 ? "its" : "their"} category in the Ledger tab, ${review.length === 1 ? "it is" : "they are"} left out of every margin, so ${name} may look better or worse than it is.</div></div>
      <button class="btn small" id="go-ledger">Open Ledger</button>
    </div>`;
  const wireBanner = () => document.getElementById("go-ledger")?.addEventListener("click", () => { state.currentPage = "ledger"; render(); });

  if (series.length === 0) {
    main.innerHTML = `
      <h2 class="page-title">${name}</h2>
      <p class="page-sub">${cfg.sub}</p>
      ${reviewBanner}
      <div class="card"><div class="empty-state">No ${name} transactions yet.<br>Upload a statement or add a manual entry and this page fills itself in.</div></div>`;
    wireBanner();
    return;
  }

  const months = series.map(m => m.month);
  if (!months.includes(state.lineMonth[line])) state.lineMonth[line] = months[months.length - 1];
  const sel = state.lineMonth[line];
  const idx = months.indexOf(sel);
  const cur = series[idx], prev = series[idx - 1];
  const status = lineStatus(line, series, idx);

  // Where to act: the cost category that rose most vs last month
  const curBreak = lineExpenseBreakdown(state.transactions, sel, line);
  const prevBreak = prev ? lineExpenseBreakdown(state.transactions, prev.month, line) : [];
  const prevMap = new Map(prevBreak.map(r => [`${r.category}|${r.shared}`, r.amount]));
  const curTotal = curBreak.reduce((s, r) => s + r.amount, 0);
  const movers = prev ? curBreak.map(r => ({ ...r, d: r.amount - (prevMap.get(`${r.category}|${r.shared}`) || 0) })).filter(r => r.d > 0).sort((a, b) => b.d - a.d) : [];
  const topMover = movers[0];

  // Target meter (Uniform): margin against the healthy line
  let meter = "";
  if (cfg.target && cur.revenue > 0) {
    const t = T.uniformHealthyMarginPct, pct = cur.marginPct;
    const scaleMax = Math.max(t * 2, Math.ceil(pct / 5) * 5 + 5), fill = Math.max(0, Math.min(pct, scaleMax)) / scaleMax * 100, mark = t / scaleMax * 100;
    const need = t / 100 * cur.revenue - cur.profit;
    meter = `
    <div class="card">
      <h3>Margin vs your ${t}% healthy line</h3>
      <div class="meter" role="img" aria-label="Margin ${pct.toFixed(1)} percent, healthy line ${t} percent">
        <div class="meter-fill ${status}" style="width:${fill}%"></div>
        <div class="meter-mark" style="left:${mark}%"><span>${t}%</span></div>
      </div>
      <div class="meter-scale"><span>0%</span><span>${scaleMax}%</span></div>
      <p style="font-size:13.5px;margin:10px 0 0;">${need > 0
        ? `At this month's sales, costs need to drop by about <strong>${inr(need)}</strong> to reach ${t}%.`
        : `You are <strong>${inr(-need)}</strong> above the line. You could take on that much more cost and still be healthy.`}</p>
    </div>`;
  }

  // Break-even guide: average of up to 3 months ending at the selected month
  const win = series.slice(Math.max(0, idx - 2), idx + 1);
  const avgCost = win.reduce((s, m) => s + m.expense, 0) / win.length;
  const avgRev = win.reduce((s, m) => s + m.revenue, 0) / win.length;
  const gap = avgCost - avgRev;
  const growthNeeded = avgRev > 0 ? (gap / avgRev) * 100 : null;

  const ledgerRows = state.transactions
    .filter(t => t.business_line === line && !t.is_self_transfer && (t.date || "").slice(0, 7) === sel)
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  const marginDelta = prev && cur.revenue > 0 && prev.revenue > 0 ? cur.marginPct - prev.marginPct : null;

  main.innerHTML = `
    <div class="page-head">
      <div><h2 class="page-title">${name}</h2><p class="page-sub">${cfg.sub}</p></div>
      <select id="b-month" aria-label="Month">${months.map(m => `<option value="${m}" ${m === sel ? "selected" : ""}>${monthLabel(m)}${m === months[months.length - 1] ? " (latest)" : ""}</option>`).join("")}</select>
    </div>
    ${reviewBanner}

    <div class="verdict ${status}">
      <span class="v-glyph" aria-hidden="true">${STATUS_GLYPH[status]}</span>
      <div><div class="v-label">${STATUS_LABEL[status]} · ${monthLabel(sel)}</div><div class="v-text">${lineVerdict(line, status, series, idx)}</div></div>
    </div>

    <div class="stat-grid">
      <div class="stat"><div class="stat-label">Revenue</div><div class="stat-value">${inr(cur.revenue)}</div>${delta(cur.revenue, prev?.revenue, true)}</div>
      <div class="stat"><div class="stat-label">Expenses</div><div class="stat-value">${inr(cur.expense)}</div>${delta(cur.expense, prev?.expense, false)}</div>
      <div class="stat"><div class="stat-label">Profit</div><div class="stat-value ${cur.profit < 0 ? "neg" : ""}">${cur.profit < 0 ? "−" : ""}${inr(Math.abs(cur.profit))}</div>${delta(cur.profit, prev?.profit, true)}</div>
      <div class="stat"><div class="stat-label">Margin</div><div class="stat-value ${cur.revenue > 0 && cur.marginPct < 0 ? "neg" : ""}">${marginText(cur)}</div>
        ${marginDelta !== null ? `<div class="delta ${marginDelta >= 0 ? "good" : "bad"}">${marginDelta >= 0 ? "▲ up" : "▼ down"} ${Math.abs(marginDelta).toFixed(1)} pts vs last month</div>` : ""}</div>
    </div>

    ${prev ? `<div class="insight"><strong>Where to look:</strong> ${topMover
      ? `${escapeHtml(topMover.category)} rose most, up ${inr(topMover.d)} vs last month${topMover.shared ? " (your 50% share)" : ""}.`
      : "no cost category rose compared with last month."}</div>` : ""}

    ${meter}

    <div class="card">
      <h3>Revenue vs expenses · last ${Math.min(series.length, 6)} month${series.length === 1 ? "" : "s"}</h3>
      ${boutiqueChart(series.slice(-6))}
    </div>

    <details class="fold" open>
      <summary>Where the money goes · ${monthLabel(sel)} <span class="fold-hint">${inr(curTotal)} total</span></summary>
      ${curBreak.length === 0 ? `<div class="empty-state">No expenses this month.</div>` : `
      <table>
        <thead><tr><th>Category</th><th style="text-align:right;">This month</th><th style="text-align:right;">Last month</th><th style="text-align:right;">Change</th></tr></thead>
        <tbody>
          ${curBreak.map(r => {
            const p = prevMap.get(`${r.category}|${r.shared}`) || 0, d = r.amount - p;
            return `<tr>
              <td>${escapeHtml(r.category)} ${r.shared ? '<span class="pill shared">50% shared</span>' : ""}</td>
              <td style="text-align:right;">${inr(r.amount)}</td>
              <td style="text-align:right;">${prev ? inr(p) : "—"}</td>
              <td style="text-align:right;" class="${prev ? (d > 0 ? "amt-neg" : d < 0 ? "amt-pos" : "") : ""}">${prev ? (d >= 0 ? "▲ " : "▼ ") + inr(Math.abs(d)) : "—"}</td>
            </tr>`;
          }).join("")}
          <tr><td><strong>Total</strong></td><td style="text-align:right;"><strong>${inr(curTotal)}</strong></td><td></td><td></td></tr>
        </tbody>
      </table>`}
    </details>

    <details class="fold">
      <summary>How much do I need to sell to break even? <span class="fold-hint">${gap > 0 ? inr(avgCost) + "/month" : "covered"}</span></summary>
      <p style="font-size:13.5px;margin:0 0 6px;">Based on ${win.length === 1 ? monthLabel(sel) : `the average of the last ${win.length} months up to ${monthLabel(sel)}`}:
        costs <strong>${inr(avgCost)}</strong>/month, revenue <strong>${inr(avgRev)}</strong>/month.</p>
      <p style="font-size:13.5px;margin:0;">${gap > 0
        ? `You need about <strong>${inr(avgCost)}</strong> in monthly sales to break even, <strong>${inr(gap)}</strong> more than now${growthNeeded !== null ? ` (+${growthNeeded.toFixed(0)}%)` : ""}.`
        : `Sales cover costs with <strong>${inr(-gap)}</strong>/month to spare.`}</p>
      <p class="note">${cfg.breakEvenNote}</p>
    </details>

    <details class="fold">
      <summary>${name} transactions · ${monthLabel(sel)} <span class="fold-hint">${ledgerRows.length} record${ledgerRows.length === 1 ? "" : "s"}</span></summary>
      ${ledgerRows.length === 0 ? `<div class="empty-state">No direct ${name} transactions this month.</div>` : `
      <table>
        <thead><tr><th>Date</th><th>Account</th><th>Description</th><th>Remark</th><th>Category</th><th style="text-align:right;">Amount</th></tr></thead>
        <tbody>${ledgerRows.map(t => `<tr>
          <td>${escapeHtml(t.date)}</td><td>${escapeHtml(t.account_source)}</td><td>${escapeHtml(t.description) || "—"}</td>
          <td>${escapeHtml(t.remark_tag) || "—"}</td><td>${escapeHtml(t.category) || "—"}${t.needs_review ? ' <span class="pill unclassified">Review</span>' : ""}</td>
          <td style="text-align:right;" class="${t.amount >= 0 ? "amt-pos" : "amt-neg"}">${t.amount >= 0 ? "+" : "−"}${inr(Math.abs(t.amount))}</td>
        </tr>`).join("")}</tbody>
      </table>
      <p class="note">Shared costs (rent, salaries etc.) are not listed here. They're in the breakdown above at 50%, and in full on the Ledger tab.</p>`}
    </details>
  `;

  document.getElementById("b-month").addEventListener("change", (e) => { state.lineMonth[line] = e.target.value; render(); });
  wireBanner();
}
// ================= DASHBOARD / BUSINESS HEALTH TREE =================
const STATUS_LABEL = { green: "Healthy", yellow: "Watch", red: "Action needed", gray: "No data yet" };
const STATUS_GLYPH = { green: "✓", yellow: "!", red: "✕", gray: "…" };
const TAB_LABEL = { boutique: "Boutique", uniformline: "Uniform Orders", staff: "Staff & Tailors", pending: "Pending & Dues" };

function renderDashboardPage(main) {
  const health = computeHealthTree(state.transactions, state.cashOpeningBalance);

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
