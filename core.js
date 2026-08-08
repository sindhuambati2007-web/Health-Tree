// ============================================================
// CORE — the app's "business brain": database connection,
// statement parsing, and categorization rules. No UI code lives
// here — app.js is the only file that touches the screen.
// ============================================================

// ---------------- FIREBASE ----------------
// You asked for a NEW, separate Firebase project for this app
// (not reusing my-nexa-flow) — paste your new project's config
// below once you've created it.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, enableIndexedDbPersistence,
  collection, doc, addDoc, setDoc, updateDoc, deleteDoc, onSnapshot, query
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDGStA7mQn6OwrqB3D6Hx1zsiW1l3JjRhI",
  authDomain: "healthtree-d1ed9.firebaseapp.com",
  projectId: "healthtree-d1ed9",
  storageBucket: "healthtree-d1ed9.firebasestorage.app",
  messagingSenderId: "475208884893",
  appId: "1:475208884893:web:b781c52d2f6072bfdf6a74"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
enableIndexedDbPersistence(db).catch(() => {});

// Every collection gets a LIVE onSnapshot listener (not a one-time
// getDocs()), so changes on one device appear on every other open
// device within a second or two — no reload needed.
export function liveCollection(name, onChange) {
  const ref = collection(db, name);
  return onSnapshot(query(ref), (snap) => {
    const rows = [];
    snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
    onChange(rows);
  }, (err) => console.error(`Live sync failed for "${name}":`, err));
}

export async function addRow(collectionName, data) {
  return addDoc(collection(db, collectionName), { ...data, created_at: Date.now() });
}
export async function updateRow(collectionName, id, data) {
  return updateDoc(doc(db, collectionName, id), data);
}
export async function deleteRow(collectionName, id) {
  return deleteDoc(doc(db, collectionName, id));
}
export async function setRow(collectionName, id, data) {
  return setDoc(doc(db, collectionName, id), data, { merge: true });
}

// ============================================================
// CATEGORIZATION — pure rule-based, no AI/LLM anywhere.
// Seeded from the real Remarks tags in your sample statement,
// refined per your confirmed category definitions. Fully editable
// later from category_rules in Firestore, in-app — this only
// defines the defaults + the matching logic.
// ============================================================
export const DEFAULT_CATEGORY_RULES = [
  { match_type: "tag_equals", match_value: "self", category: "Self Transfer", business_line: "self_transfer" },
  { match_type: "tag_equals", match_value: "home", category: "House Expense", business_line: "household" },
  { match_type: "tag_equals", match_value: "boutique", category: "Boutique Sales", business_line: "boutique" },
  { match_type: "tag_equals", match_value: "uniform", category: "Uniform Orders", business_line: "uniform" },
  { match_type: "tag_equals", match_value: "rapido", category: "Rapido", business_line: "shared" },
  { match_type: "tag_equals", match_value: "courier", category: "Rapido", business_line: "shared" },
  // "Expenses" = Fixing, Electrician, Repair, Petrol, and shared overhead — all split 50/50
  { match_type: "tag_equals", match_value: "petrol", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "electrician", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "fixing", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "repair", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "rent", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "electricity", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "water", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "milk", category: "Expenses", business_line: "shared" },
  { match_type: "tag_equals", match_value: "maintenance", category: "Expenses", business_line: "shared" },
  { match_type: "description_contains", match_value: "salary", category: "Salaries", business_line: "shared" },
  // Named staff often get tagged with their own name + "salary" (e.g. "Mujahid salary")
  { match_type: "tag_contains", match_value: "salary", category: "Salaries", business_line: "shared" },
  // Fabric / Lining held back on purpose — a tag alone doesn't say which
  // business line the purchase belongs to; the Ledger prompts assignment.
  { match_type: "tag_equals", match_value: "fabric", category: "Fabric", business_line: "unclassified_fabric" },
  { match_type: "tag_equals", match_value: "lining", category: "Fabric/Linings", business_line: "unclassified_fabric" },
];

export const SHARED_BUSINESS_LINE = "shared";

export function findMatchingRule(transaction, rules) {
  const remark = (transaction.remark_tag || "").trim().toLowerCase();
  const details = (transaction.description || "").toLowerCase();

  for (const rule of rules) {
    if (rule.match_type === "tag_equals" && remark && remark === rule.match_value.toLowerCase()) return rule;
  }
  for (const rule of rules) {
    if (rule.match_type === "tag_contains" && remark && remark.includes(rule.match_value.toLowerCase())) return rule;
  }
  for (const rule of rules) {
    if (rule.match_type === "description_contains" && details.includes(rule.match_value.toLowerCase())) return rule;
  }
  return null;
}

export function categorizeTransaction(transaction, rules) {
  const rule = findMatchingRule(transaction, rules);
  if (!rule) return { category: "Uncategorized", business_line: "unclassified", is_self_transfer: false };
  if (rule.business_line === "self_transfer") {
    return { category: rule.category, business_line: "household_excluded_self", is_self_transfer: true };
  }
  return { category: rule.category, business_line: rule.business_line, is_self_transfer: false };
}

// Fallback self-transfer detection: same amount, ±2 days, opposite accounts,
// used only when the "Self" Remarks tag isn't present.
const DAY_MS = 24 * 60 * 60 * 1000;

export function detectSelfTransferCandidates(allTransactions, accountNames) {
  const candidates = [];
  const already = new Set();

  for (let i = 0; i < allTransactions.length; i++) {
    const a = allTransactions[i];
    if (a.remark_tag && a.remark_tag.toLowerCase() === "self") continue;
    if (already.has(a.id)) continue;

    for (let j = 0; j < allTransactions.length; j++) {
      if (i === j) continue;
      const b = allTransactions[j];
      if (already.has(b.id)) continue;
      if (a.account_source === b.account_source) continue;
      if (Math.sign(a.amount) === Math.sign(b.amount)) continue;

      const sameAmount = Math.abs(Math.abs(a.amount) - Math.abs(b.amount)) < 0.01;
      const withinTwoDays = Math.abs(new Date(a.date) - new Date(b.date)) <= 2 * DAY_MS;
      if (!sameAmount || !withinTwoDays) continue;

      const nameMatch = accountNames.some(name => {
        const n = name.toLowerCase();
        return (a.description || "").toLowerCase().includes(n) || (b.description || "").toLowerCase().includes(n);
      });

      candidates.push({ txn_a: a, txn_b: b, name_match: nameMatch });
      already.add(a.id); already.add(b.id);
      break;
    }
  }
  return candidates;
}

// ============================================================
// STATEMENT PARSING
// All 3 accounts (Sunitha, Ashok, Boutique) export the same
// column layout: Date | Details | Ref No | Debit | Remarks | Credit | Balance
// The header row is searched for rather than assumed at a fixed
// row, since your export has a couple of title rows above it.
// ============================================================
const HEADER_MATCH = ["date", "details"];

function excelSerialToDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === "number") {
    const utc_days = Math.floor(value - 25569);
    const utc_value = utc_days * 86400;
    return new Date(utc_value * 1000);
  }
  const parsed = new Date(value);
  return isNaN(parsed) ? null : parsed;
}

function findHeaderRowIndex(rows) {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const cells = (rows[i] || []).map(c => (c || "").toString().trim().toLowerCase());
    if (HEADER_MATCH.every(needle => cells.some(c => c.includes(needle)))) return i;
  }
  return -1;
}

function columnIndexOf(headerRow, needle) {
  return headerRow.findIndex(c => (c || "").toString().trim().toLowerCase().includes(needle));
}

export function extractTransactionsFromGrid(rows, accountSource) {
  const headerIdx = findHeaderRowIndex(rows);
  if (headerIdx === -1) {
    throw new Error("Couldn't find a header row containing 'Date' and 'Details'. Is this the expected statement format?");
  }
  const header = rows[headerIdx].map(c => (c || "").toString());
  const dateCol = columnIndexOf(header, "date");
  const detailsCol = columnIndexOf(header, "detail");
  const debitCol = columnIndexOf(header, "debit");
  const creditCol = columnIndexOf(header, "credit");
  const remarksCol = columnIndexOf(header, "remark");
  const balanceCol = columnIndexOf(header, "balance");

  const transactions = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every(c => c === null || c === undefined || c === "")) continue;

    const dateObj = excelSerialToDate(row[dateCol]);
    if (!dateObj) continue;

    const debit = parseFloat(row[debitCol]) || 0;
    const credit = parseFloat(row[creditCol]) || 0;
    if (debit === 0 && credit === 0) continue;

    transactions.push({
      date: dateObj.toISOString().slice(0, 10),
      description: (row[detailsCol] || "").toString().trim(),
      remark_tag: (row[remarksCol] || "").toString().trim(),
      amount: credit > 0 ? credit : -debit,
      balance_after: balanceCol !== -1 ? parseFloat(row[balanceCol]) || null : null,
      account_source: accountSource,
      source_type: "statement_upload",
    });
  }
  return transactions;
}

export function parseExcelFile(file, accountSource) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const wb = window.XLSX.read(e.target.result, { type: "array", cellDates: false });
        const grid = window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
        resolve(extractTransactionsFromGrid(grid, accountSource));
      } catch (err) { reject(err); }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

export function parseCsvFile(file, accountSource) {
  return new Promise((resolve, reject) => {
    window.Papa.parse(file, {
      complete: (results) => {
        try { resolve(extractTransactionsFromGrid(results.data, accountSource)); }
        catch (err) { reject(err); }
      },
      error: reject,
    });
  });
}

export function parseStatementFile(file, accountSource) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv")) return parseCsvFile(file, accountSource);
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) return parseExcelFile(file, accountSource);
  return Promise.reject(new Error("Unsupported file type — please upload a .csv, .xlsx, or .xls file."));
}

// ============================================================
// HEALTH METRICS — powers the Dashboard / Business Health Tree.
// Pure calculation, no UI. Red thresholds match the confirmed
// defaults in your spec doc exactly; yellow "watch" bands are an
// added middle state for usability — adjust WARNING_THRESHOLDS or
// the yellow logic below if you want it stricter/binary.
// ============================================================
export const WARNING_THRESHOLDS = {
  boutiqueNegativeMonths: 2,     // Boutique margin <0% for this many consecutive months → red
  uniformHealthyMarginPct: 15,   // Uniform margin at/above this → green
  staffingMoMIncreasePct: 15,    // Staffing cost MoM increase above this...
  revenueGrowthFloorPct: 5,      // ...combined with revenue growth below this → red
  cashReserveMultiple: 1.5,      // Cash reserves below this many months' avg expenses → red
};

function monthKey(dateStr) {
  return (dateStr || "").slice(0, 7); // "YYYY-MM"
}

// Revenue + cost for one business line, including its 50% share of
// Salaries/Rent/Utilities/Maintenance/Rapido logged under "shared".
// Household and self-transfers are always excluded from business math.
export function lineFinancials(transactions, line) {
  const usable = transactions.filter(t =>
    !t.is_self_transfer && t.business_line !== "household" && t.business_line !== "household_excluded_self");
  const direct = usable.filter(t => t.business_line === line);
  const shared = usable.filter(t => t.business_line === "shared");

  const revenue = direct.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  const directExpense = direct.filter(t => t.amount < 0).reduce((s, t) => s + Math.abs(t.amount), 0);
  const sharedExpense = shared.filter(t => t.amount < 0).reduce((s, t) => s + Math.abs(t.amount), 0) * 0.5;
  const expense = directExpense + sharedExpense;
  const profit = revenue - expense;
  const marginPct = revenue > 0 ? (profit / revenue) * 100 : (expense > 0 ? -100 : null);
  return { revenue, expense, profit, marginPct };
}

export function lineFinancialsByMonth(transactions, line) {
  const byMonth = {};
  transactions.forEach(t => {
    const mk = monthKey(t.date);
    if (!mk) return;
    (byMonth[mk] = byMonth[mk] || []).push(t);
  });
  return Object.keys(byMonth).sort().map(m => ({ month: m, ...lineFinancials(byMonth[m], line) }));
}

export function staffingSeries(transactions) {
  const byMonth = {};
  transactions.forEach(t => {
    const mk = monthKey(t.date);
    if (!mk) return;
    byMonth[mk] = byMonth[mk] || { staffing: 0, revenue: 0 };
    if (t.category === "Salaries" && t.amount < 0) byMonth[mk].staffing += Math.abs(t.amount);
    if ((t.business_line === "boutique" || t.business_line === "uniform") && t.amount > 0) byMonth[mk].revenue += t.amount;
  });
  return Object.keys(byMonth).sort().map(m => ({ month: m, ...byMonth[m] }));
}

// Latest known balance per bank account (from statement uploads) +
// Cash account's running total from manual entries (assumes Cash
// started at ₹0 — tell me the real float if it didn't).
export function estimateCashReserves(transactions) {
  const byAccount = {};
  transactions.filter(t => !t.is_self_transfer).forEach(t => {
    (byAccount[t.account_source] = byAccount[t.account_source] || []).push(t);
  });

  let total = 0;
  let hasData = false;
  Object.entries(byAccount).forEach(([account, rows]) => {
    const withBalance = rows
      .filter(r => r.balance_after !== null && r.balance_after !== undefined)
      .sort((a, b) => new Date(b.date) - new Date(a.date));
    if (withBalance.length > 0) {
      total += withBalance[0].balance_after;
      hasData = true;
    } else if (account === "Cash") {
      total += rows.reduce((s, r) => s + r.amount, 0);
      hasData = hasData || rows.length > 0;
    }
  });
  return { total, hasData };
}

// Real cash outflow across everything (including Household) — used to
// size the cash-reserve cushion, since liquidity isn't a P&L question.
export function monthlyExpenseTotal(transactions) {
  const byMonth = {};
  transactions.filter(t => !t.is_self_transfer && t.amount < 0).forEach(t => {
    const mk = monthKey(t.date);
    if (!mk) return;
    byMonth[mk] = (byMonth[mk] || 0) + Math.abs(t.amount);
  });
  return Object.keys(byMonth).sort().map(m => ({ month: m, expense: byMonth[m] }));
}

// Assembles the 4 branch health states shown on the Dashboard tree.
export function computeHealthTree(transactions) {
  const T = WARNING_THRESHOLDS;

  // ---- Boutique margin ----
  const boutiqueSeries = lineFinancialsByMonth(transactions, "boutique").filter(m => m.revenue > 0 || m.expense > 0);
  let boutique;
  if (boutiqueSeries.length === 0) {
    boutique = { status: "gray", value: "No data yet", detail: "Upload or add Boutique transactions to see this." };
  } else {
    const last = boutiqueSeries[boutiqueSeries.length - 1];
    let consecNeg = 0;
    for (let i = boutiqueSeries.length - 1; i >= 0; i--) {
      if (boutiqueSeries[i].marginPct < 0) consecNeg++; else break;
    }
    const status = consecNeg >= T.boutiqueNegativeMonths ? "red" : (last.marginPct < 10 ? "yellow" : "green");
    boutique = {
      status,
      value: `${last.marginPct.toFixed(1)}% margin`,
      detail: consecNeg >= T.boutiqueNegativeMonths
        ? `Below 0% margin for ${consecNeg} months running.`
        : `Latest month: ${last.marginPct.toFixed(1)}% margin.`,
    };
  }

  // ---- Uniform margin ----
  const uniformFin = lineFinancials(transactions, "uniform");
  let uniform;
  if (uniformFin.revenue === 0 && uniformFin.expense === 0) {
    uniform = { status: "gray", value: "No data yet", detail: "Upload or add Uniform transactions to see this." };
  } else {
    const m = uniformFin.marginPct;
    const status = m === null ? "red" : m >= T.uniformHealthyMarginPct ? "green" : m >= 0 ? "yellow" : "red";
    uniform = {
      status,
      value: m === null ? "No revenue yet" : `${m.toFixed(1)}% margin`,
      detail: `Healthy is ${T.uniformHealthyMarginPct}%+. ` + (m === null ? "No revenue recorded yet." : `Currently at ${m.toFixed(1)}%.`),
    };
  }

  // ---- Staffing cost ----
  const staffSeries = staffingSeries(transactions).filter(m => m.staffing > 0 || m.revenue > 0);
  let staffing;
  if (staffSeries.length < 2) {
    staffing = { status: "gray", value: "Not enough data", detail: "Needs at least 2 months of transactions to compare." };
  } else {
    const cur = staffSeries[staffSeries.length - 1];
    const prev = staffSeries[staffSeries.length - 2];
    const staffChange = prev.staffing > 0 ? ((cur.staffing - prev.staffing) / prev.staffing) * 100 : (cur.staffing > 0 ? 100 : 0);
    const revChange = prev.revenue > 0 ? ((cur.revenue - prev.revenue) / prev.revenue) * 100 : (cur.revenue > 0 ? 100 : 0);
    const status = staffChange > T.staffingMoMIncreasePct
      ? (revChange < T.revenueGrowthFloorPct ? "red" : "yellow")
      : "green";
    staffing = {
      status,
      value: `${staffChange >= 0 ? "+" : ""}${staffChange.toFixed(1)}% MoM`,
      detail: `Revenue grew ${revChange.toFixed(1)}% the same month. Flag is >${T.staffingMoMIncreasePct}% staffing rise with <${T.revenueGrowthFloorPct}% revenue growth.`,
    };
  }

  // ---- Cash reserves ----
  const reserves = estimateCashReserves(transactions);
  const expenseSeries = monthlyExpenseTotal(transactions);
  let cash;
  if (!reserves.hasData || expenseSeries.length === 0) {
    cash = { status: "gray", value: "No data yet", detail: "Needs at least one statement upload or cash entry, plus a bit of expense history." };
  } else {
    const last3 = expenseSeries.slice(-3);
    const avgExpense = last3.reduce((s, m) => s + m.expense, 0) / last3.length;
    const multiple = avgExpense > 0 ? reserves.total / avgExpense : null;
    const status = multiple === null ? "gray" : multiple < T.cashReserveMultiple ? "red" : multiple < T.cashReserveMultiple + 0.5 ? "yellow" : "green";
    cash = {
      status,
      value: `₹${Math.round(reserves.total).toLocaleString("en-IN")}`,
      detail: multiple === null ? "Not enough expense history yet." : `≈ ${multiple.toFixed(1)}x your trailing ${last3.length}-month avg expenses. Healthy is ${T.cashReserveMultiple}x+.`,
    };
  }

  return { boutique, uniform, staffing, cash };
}
