// Core services and business rules for Health Tree.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, enableIndexedDbPersistence, collection, doc, addDoc,
  updateDoc, deleteDoc, setDoc, onSnapshot, query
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

export function liveCollection(name, onChange) {
  return onSnapshot(query(collection(db, name)), snap => {
    onChange(snap.docs.map(item => ({ id: item.id, ...item.data() })));
  }, error => console.error(`Live sync failed for ${name}:`, error));
}

export const addRow = (name, data) => addDoc(collection(db, name), { ...data, created_at: Date.now() });
export const updateRow = (name, id, data) => updateDoc(doc(db, name, id), data);
export const deleteRow = (name, id) => deleteDoc(doc(db, name, id));
export const setRow = (name, id, data) => setDoc(doc(db, name, id), data, { merge: true });

export const CATEGORIES = [
  "Boutique Revenue", "Boutique Cost", "Uniform Revenue", "Uniform Cost",
  "Transport", "Staff", "Home", "Other", "Internal Transfer"
];

const CATEGORY_META = {
  "Boutique Revenue": { business_line: "boutique", type: "revenue" },
  "Boutique Cost": { business_line: "boutique", type: "cost" },
  "Uniform Revenue": { business_line: "uniform", type: "revenue" },
  "Uniform Cost": { business_line: "uniform", type: "cost" },
  Transport: { business_line: "shared", type: "shared" },
  Staff: { business_line: "shared", type: "shared" },
  Home: { business_line: "household", type: "excluded" },
  Other: { business_line: "shared", type: "shared" },
  "Internal Transfer": { business_line: "internal_transfer", type: "excluded" }
};

export function categoryFields(category, amount = 0) {
  let selected = CATEGORIES.includes(category) ? category : "Other";
  if (selected === "Boutique Revenue" && amount < 0) selected = "Boutique Cost";
  if (selected === "Boutique Cost" && amount > 0) selected = "Boutique Revenue";
  if (selected === "Uniform Revenue" && amount < 0) selected = "Uniform Cost";
  if (selected === "Uniform Cost" && amount > 0) selected = "Uniform Revenue";
  const meta = CATEGORY_META[selected];
  return {
    category: selected,
    business_line: meta.business_line,
    is_self_transfer: selected === "Internal Transfer",
    allocation: meta.type === "shared" ? 0.5 : (meta.type === "excluded" ? 0 : 1)
  };
}

const containsAny = (text, terms) => terms.some(term => text.includes(term));
export function categorizeTransaction(txn) {
  const remark = String(txn.remark_tag || txn.category || "").trim().toLowerCase();
  const description = String(txn.description || "").toLowerCase();
  const existing = String(txn.category || "").trim().toLowerCase();

  if (remark === "self" || containsAny(description, ["own account transfer", "self transfer"])) return categoryFields("Internal Transfer", txn.amount);
  if (remark === "home" || existing === "home" || existing === "house expense") return categoryFields("Home", txn.amount);
  if (remark === "boutique" || remark.includes("boutique")) return categoryFields(txn.amount > 0 ? "Boutique Revenue" : "Boutique Cost", txn.amount);
  if (remark === "uniform" || remark.includes("uniform")) return categoryFields(txn.amount > 0 ? "Uniform Revenue" : "Uniform Cost", txn.amount);
  if (containsAny(description, ["rapido", "petrol", "fuel", "courier", "transport", "diesel"]) || ["rapido", "courier", "petrol"].includes(remark)) return categoryFields("Transport", txn.amount);
  if (containsAny(description, ["salary", "wages", "staff payment"]) || remark.includes("salary") || ["staff", "salaries"].includes(existing)) return categoryFields("Staff", txn.amount);

  const line = String(txn.business_line || "").toLowerCase();
  if (line === "boutique" || existing.includes("boutique")) return categoryFields(txn.amount > 0 ? "Boutique Revenue" : "Boutique Cost", txn.amount);
  if (line === "uniform" || existing.includes("uniform")) return categoryFields(txn.amount > 0 ? "Uniform Revenue" : "Uniform Cost", txn.amount);
  if (existing === "boutique sales") return categoryFields("Boutique Revenue", txn.amount);
  if (existing === "uniform orders") return categoryFields(txn.amount > 0 ? "Uniform Revenue" : "Uniform Cost", txn.amount);
  return categoryFields("Other", txn.amount);
}

// Idempotent mapping for historical records. Unknowns deliberately remain Other.
export function migrateLegacyTransaction(txn) {
  if (CATEGORIES.includes(txn.category)) return null;
  const oldCategory = String(txn.category || "").toLowerCase();
  const oldLine = String(txn.business_line || "").toLowerCase();
  let category;
  if (txn.is_self_transfer || oldLine.includes("self") || oldCategory.includes("self transfer")) category = "Internal Transfer";
  else if (oldLine === "household" || oldCategory.includes("house") || oldCategory === "home") category = "Home";
  else if (oldCategory.includes("salary") || oldCategory.includes("salar") || oldCategory === "staff") category = "Staff";
  else if (oldCategory.includes("rapido") || oldCategory.includes("transport")) category = "Transport";
  else if (oldLine === "boutique" || oldCategory.includes("boutique")) category = Number(txn.amount) >= 0 ? "Boutique Revenue" : "Boutique Cost";
  else if (oldLine === "uniform" || oldCategory.includes("uniform")) category = Number(txn.amount) >= 0 ? "Uniform Revenue" : "Uniform Cost";
  else if (oldLine === "shared" || ["expenses", "fabric", "fabric/linings", "miscellaneous"].includes(oldCategory)) category = "Other";
  else category = "Other";
  const uncertain = oldCategory.includes("fabric") || oldCategory === "uncategorized" || oldLine === "unclassified_fabric" || oldLine === "unclassified" || (!oldCategory && !oldLine) || (!CATEGORIES.includes(txn.category) && !["expenses", "miscellaneous", "boutique sales", "uniform orders", "rapido", "salaries", "salary", "house expense", "self transfer"].includes(oldCategory) && !oldLine);
  return { ...categoryFields(category, txn.amount), category, ...(uncertain ? { needs_review: true, review_reason: "Historical category could not be confidently mapped." } : {}), migrated_at: Date.now() };
}

const DAY_MS = 86400000;
const KNOWN_ACCOUNT_NAMES = ["ashok ambati", "sunitha vengala"];
export function detectSelfTransferCandidates(rows, accountNames = KNOWN_ACCOUNT_NAMES) {
  const candidates = [];
  const used = new Set();
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (used.has(a.id) || a.transfer_confirmed) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (used.has(b.id) || b.transfer_confirmed || a.account_source === b.account_source) continue;
      if (Math.sign(Number(a.amount)) === Math.sign(Number(b.amount))) continue;
      if (Math.abs(Math.abs(Number(a.amount)) - Math.abs(Number(b.amount))) > 0.01) continue;
      if (Math.abs(new Date(a.date) - new Date(b.date)) > 3 * DAY_MS) continue;
      const text = `${a.description || ""} ${b.description || ""}`.toLowerCase();
      const nameMatch = accountNames.some(name => text.includes(String(name).toLowerCase()));
      candidates.push({ txn_a: a, txn_b: b, name_match: nameMatch });
      used.add(a.id); used.add(b.id);
      break;
    }
  }
  return candidates;
}

function parseMoney(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  return Number(String(value ?? "").replace(/[₹,\s]/g, "")) || 0;
}

function parseDate(value, yearFallback = new Date().getFullYear()) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === "number") return new Date(1899, 11, 30 + Math.floor(value));
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  match = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (match) return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  match = raw.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,})$/);
  if (match) {
    const month = new Date(`${match[2].slice(0, 3)} 1, ${yearFallback}`).getMonth();
    if (!Number.isNaN(month)) return new Date(yearFallback, month, Number(match[1]));
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
const isoDate = date => date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : "";
const norm = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function headerIndex(rows, required) {
  return rows.findIndex(row => {
    const cells = (row || []).map(v => String(v || "").trim().toLowerCase());
    return required.every(term => cells.some(cell => cell.includes(term)));
  });
}

// Supports standard bank exports and Axis-style Tran Date / Particulars files.
export function extractTransactionsFromGrid(rows, accountSource) {
  const idx = headerIndex(rows, ["date", "debit"]);
  if (idx < 0) throw new Error("Could not identify the bank statement header. Expected Date/Tran Date and Debit columns.");
  const header = rows[idx].map(v => String(v || "").trim().toLowerCase());
  const find = (...terms) => header.findIndex(cell => terms.some(term => cell.includes(term)));
  const dateCol = find("date");
  const descCol = find("details", "detail", "particulars", "description");
  const debitCol = find("debit", "withdrawal");
  const creditCol = find("credit", "deposit");
  const remarksCol = find("remark", "tag");
  const balanceCol = find("balance");
  const categoryCol = find("category");
  if (dateCol < 0 || descCol < 0) throw new Error("The bank statement needs a date and description/particulars column.");

  const result = [];
  for (const row of rows.slice(idx + 1)) {
    if (!row || row.every(value => value == null || value === "")) continue;
    const date = parseDate(row[dateCol]);
    if (!date) continue;
    const debit = parseMoney(row[debitCol]);
    const credit = parseMoney(row[creditCol]);
    if (!debit && !credit) continue;
    const amount = credit > 0 ? credit : -debit;
    const description = String(row[descCol] || "").replace(/\s+/g, " ").trim();
    const suppliedCategory = String(row[categoryCol] || "").trim();
    const txn = {
      date: isoDate(date), description,
      remark_tag: String(row[remarksCol] || "").trim(),
      amount,
      balance_after: balanceCol >= 0 && row[balanceCol] != null && row[balanceCol] !== "" ? parseMoney(row[balanceCol]) : null,
      account_source: accountSource,
      source_type: "statement_upload",
      source_label: `${accountSource} bank statement`
    };
    const classified = suppliedCategory ? classifyStatementCategory(suppliedCategory, amount, description) : categorizeTransaction(txn);
    result.push({ ...txn, ...classified, raw_category: suppliedCategory || null });
  }
  return result;
}

function classifyStatementCategory(value, amount, description = "") {
  const key = String(value).trim().toLowerCase();
  const desc = description.toLowerCase();
  if (key.includes("home")) return categoryFields("Home", amount);
  if (key.includes("internal") || key === "self") return categoryFields("Internal Transfer", amount);
  if (key.includes("staff") || key.includes("salary")) return categoryFields("Staff", amount);
  if (key.includes("transport") || key.includes("petrol") || key.includes("courier")) return categoryFields("Transport", amount);
  if (key.includes("boutique")) return categoryFields(amount > 0 ? "Boutique Revenue" : "Boutique Cost", amount);
  if (key.includes("uniform")) return categoryFields(amount > 0 ? "Uniform Revenue" : "Uniform Cost", amount);
  if (containsAny(desc, ["rapido", "petrol", "fuel", "courier"])) return categoryFields("Transport", amount);
  return categoryFields("Other", amount);
}

// Ashok's existing workbook: two side-by-side lists headed "Material purchase"
// and "To you and staff". These rows are source records, not a cash/bank account.
export function extractAshokRecordsFromGrid(rows, yearFallback = new Date().getFullYear()) {
  const header = rows.findIndex(row => (row || []).some(cell => /material\s*purchase/i.test(String(cell || ""))) && (row || []).some(cell => /to\s*you\s*and\s*staff/i.test(String(cell || ""))));
  if (header < 0) throw new Error('Could not find both "Material purchase" and "To you and staff" headings in the workbook.');
  const headingRow = rows[header];
  const groups = [];
  headingRow.forEach((cell, col) => {
    const label = String(cell || "").toLowerCase();
    if (label.includes("material") || label.includes("to you")) groups.push({ label, dateCol: Math.max(0, col - 1), descCol: col, amountCol: col + 1 });
  });
  const records = [];
  for (const group of groups) {
    for (const row of rows.slice(header + 1)) {
      const date = parseDate(row?.[group.dateCol], yearFallback);
      const description = String(row?.[group.descCol] || "").trim();
      const amount = parseMoney(row?.[group.amountCol]);
      if (!date || !description || !amount || /^(total|grand total)$/i.test(description)) continue;
      const lower = description.toLowerCase();
      let category = "Other";
      if (/^to\s+sunitha\b|^to\s+ashok\b|^to\s+sindhu\b|^to\s+you\b/.test(lower)) category = "Other";
      else if (/(salary|wages|staff)/.test(lower)) category = "Staff";
      else if (/(petrol|fuel|courier|transport|rapido)/.test(lower)) category = "Transport";
      else if (group.label.includes("material")) category = "Other"; // ask for Boutique vs Uniform when unclear
      records.push({
        date: isoDate(date), description, amount: -Math.abs(amount),
        account_source: "Ashok records", source_type: "ashok_spreadsheet",
        source_label: "Ashok's spreadsheet", source_section: group.label.includes("material") ? "Material purchase" : "To you and staff",
        remark_tag: "", balance_after: null, ...categoryFields(category, -Math.abs(amount)),
        needs_review: category === "Other", possible_transfer: /^to\s+(sunitha|ashok|sindhu|you)\b/.test(lower), review_reason: /^to\s+(sunitha|ashok|sindhu|you)\b/.test(lower) ? "Possible transfer to a known account holder; match against bank entries before confirming." : "Confirm the correct business category."
      });
    }
  }
  return records;
}

function readWorkbook(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = event => {
      try {
        const workbook = window.XLSX.read(event.target.result, { type: "array", cellDates: true });
        resolve(window.XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: true }));
      } catch (error) { reject(error); }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}
export async function parseExcelFile(file, accountSource) {
  return extractTransactionsFromGrid(await readWorkbook(file), accountSource);
}
export function parseCsvFile(file, accountSource) {
  return new Promise((resolve, reject) => window.Papa.parse(file, {
    complete: result => { try { resolve(extractTransactionsFromGrid(result.data, accountSource)); } catch (error) { reject(error); } },
    error: reject
  }));
}
export async function parseAshokFile(file, yearFallback) {
  if (!/\.xlsx?$/i.test(file.name)) throw new Error("Ashok's spreadsheet must be an Excel file (.xlsx or .xls).");
  return extractAshokRecordsFromGrid(await readWorkbook(file), yearFallback);
}
export function parseStatementFile(file, accountSource) {
  if (/\.csv$/i.test(file.name)) return parseCsvFile(file, accountSource);
  if (/\.xlsx?$/i.test(file.name)) return parseExcelFile(file, accountSource);
  return Promise.reject(new Error("Please upload a .csv, .xlsx or .xls file."));
}

export function duplicateCheck(incoming, existing) {
  const exact = [];
  const possible = [];
  const seen = [];
  const sameSourceGroup = (a, b) => {
    if (a.source_type === "ashok_spreadsheet" && b.source_type === "ashok_spreadsheet") return a.source_section === b.source_section;
    return a.source_type === "ashok_spreadsheet" || b.source_type === "ashok_spreadsheet" || a.account_source === b.account_source;
  };
  const exactMatch = (a, b) => sameSourceGroup(a, b) && a.date === b.date && Math.abs(Number(a.amount) - Number(b.amount)) < 0.01 && norm(a.description) === norm(b.description);
  for (let i = 0; i < incoming.length; i++) {
    const row = incoming[i];
    if (existing.some(old => exactMatch(row, old)) || seen.some(old => exactMatch(row, old))) { exact.push(i); continue; }
    seen.push(row);
    const match = existing.find(old => {
      const sameAmountAndSign = Math.abs(Number(old.amount) - Number(row.amount)) < 0.01 && Math.sign(Number(old.amount)) === Math.sign(Number(row.amount));
      const nearDate = Math.abs(new Date(old.date) - new Date(row.date)) <= DAY_MS;
      const similarDescription = norm(old.description).length > 4 && norm(row.description).length > 4 && (norm(old.description).includes(norm(row.description)) || norm(row.description).includes(norm(old.description)));
      const crossSource = old.source_type === "ashok_spreadsheet" || row.source_type === "ashok_spreadsheet";
      return sameSourceGroup(row, old) && sameAmountAndSign && nearDate && (similarDescription || crossSource);
    });
    if (match) possible.push({ index: i, match });
  }
  return { exact, possible };
}

// ---------------- HEALTH METRICS ----------------
export const WARNING_THRESHOLDS = {
  boutiqueNegativeMonths: 2, uniformHealthyMarginPct: 15,
  staffingMoMIncreasePct: 15, revenueGrowthFloorPct: 5, cashReserveMultiple: 1.5
};
const monthKey = date => String(date || "").slice(0, 7);
const isExcluded = txn => txn.is_self_transfer || txn.needs_review || txn.business_line === "household" || txn.business_line === "internal_transfer" || txn.category === "Home" || txn.category === "Internal Transfer";

export function lineFinancials(transactions, line) {
  const usable = transactions.filter(txn => !isExcluded(txn));
  const direct = usable.filter(txn => txn.business_line === line);
  const shared = usable.filter(txn => txn.business_line === "shared");
  const revenue = direct.filter(txn => txn.amount > 0).reduce((sum, txn) => sum + txn.amount, 0);
  const directExpense = direct.filter(txn => txn.amount < 0).reduce((sum, txn) => sum + Math.abs(txn.amount), 0);
  const sharedExpense = shared.filter(txn => txn.amount < 0).reduce((sum, txn) => sum + Math.abs(txn.amount), 0) * 0.5;
  const expense = directExpense + sharedExpense;
  const profit = revenue - expense;
  return { revenue, expense, profit, marginPct: revenue > 0 ? profit / revenue * 100 : (expense > 0 ? -100 : null) };
}

export function lineFinancialsByMonth(transactions, line) {
  const grouped = {};
  transactions.forEach(txn => { const key = monthKey(txn.date); if (key) (grouped[key] ||= []).push(txn); });
  return Object.keys(grouped).sort().map(month => ({ month, ...lineFinancials(grouped[month], line) }));
}

export function staffingSeries(transactions) {
  const grouped = {};
  transactions.forEach(txn => {
    const month = monthKey(txn.date); if (!month) return;
    const row = grouped[month] ||= { staffing: 0, revenue: 0 };
    if (txn.category === "Staff" && txn.amount < 0) row.staffing += Math.abs(txn.amount);
    if (["boutique", "uniform"].includes(txn.business_line) && txn.amount > 0) row.revenue += txn.amount;
  });
  return Object.keys(grouped).sort().map(month => ({ month, ...grouped[month] }));
}

export function estimateCashReserves(transactions, cashOpeningBalance = 0) {
  const accounts = {};
  transactions.filter(txn => !txn.is_self_transfer && txn.source_type !== "ashok_spreadsheet" && txn.account_source !== "Ashok records").forEach(txn => (accounts[txn.account_source] ||= []).push(txn));
  let total = 0, hasData = false;
  Object.entries(accounts).forEach(([account, rows]) => {
    const balances = rows.filter(row => row.balance_after != null).sort((a, b) => new Date(b.date) - new Date(a.date));
    if (balances.length) { total += Number(balances[0].balance_after); hasData = true; }
    else if (account === "Cash") { total += rows.reduce((sum, row) => sum + Number(row.amount), 0); hasData ||= rows.length > 0; }
  });
  total += Number(cashOpeningBalance) || 0;
  hasData ||= Number(cashOpeningBalance) !== 0;
  return { total, hasData };
}

export function monthlyExpenseTotal(transactions) {
  const grouped = {};
  transactions.filter(txn => !txn.is_self_transfer && !txn.needs_review && txn.business_line !== "internal_transfer" && txn.category !== "Internal Transfer" && txn.amount < 0).forEach(txn => {
    const month = monthKey(txn.date); if (month) grouped[month] = (grouped[month] || 0) + Math.abs(txn.amount);
  });
  return Object.keys(grouped).sort().map(month => ({ month, expense: grouped[month] }));
}

export function computeHealthTree(transactions, cashOpeningBalance = 0) {
  const T = WARNING_THRESHOLDS;
  const boutiqueSeries = lineFinancialsByMonth(transactions, "boutique").filter(row => row.revenue || row.expense);
  let boutique;
  if (!boutiqueSeries.length) boutique = { status: "gray", value: "No data yet", detail: "Upload or add Boutique transactions to see this." };
  else {
    const last = boutiqueSeries.at(-1);
    let consecutive = 0;
    for (let i = boutiqueSeries.length - 1; i >= 0 && boutiqueSeries[i].marginPct < 0; i--) consecutive++;
    boutique = { status: consecutive >= T.boutiqueNegativeMonths ? "red" : last.marginPct < 10 ? "yellow" : "green", value: `${last.marginPct.toFixed(1)}% margin`, detail: consecutive >= T.boutiqueNegativeMonths ? `Below 0% margin for ${consecutive} months running.` : `Latest month: ${last.marginPct.toFixed(1)}% margin.` };
  }
  const uniformSeries = lineFinancialsByMonth(transactions, "uniform").filter(row => row.revenue || row.expense);
  const uniformFin = uniformSeries.at(-1);
  const uniformMargin = uniformFin?.marginPct ?? null;
  const uniform = !uniformFin
    ? { status: "gray", value: "No data yet", detail: "Upload or add Uniform transactions to see this." }
    : { status: uniformMargin === null || uniformMargin < 0 ? "red" : uniformMargin >= T.uniformHealthyMarginPct ? "green" : "yellow", value: uniformMargin === null ? "No revenue yet" : `${uniformMargin.toFixed(1)}% margin`, detail: `Latest month. Healthy is ${T.uniformHealthyMarginPct}%+. ${uniformMargin === null ? "No revenue recorded yet." : `Currently at ${uniformMargin.toFixed(1)}%.`}` };

  const staffRows = staffingSeries(transactions).filter(row => row.staffing || row.revenue);
  let staffing;
  if (staffRows.length < 2) staffing = { status: "gray", value: "Not enough data", detail: "Needs at least 2 months of transactions to compare." };
  else {
    const current = staffRows.at(-1), previous = staffRows.at(-2);
    const staffChange = previous.staffing ? (current.staffing - previous.staffing) / previous.staffing * 100 : (current.staffing ? 100 : 0);
    const revenueChange = previous.revenue ? (current.revenue - previous.revenue) / previous.revenue * 100 : (current.revenue ? 100 : 0);
    staffing = { status: staffChange > T.staffingMoMIncreasePct ? (revenueChange < T.revenueGrowthFloorPct ? "red" : "yellow") : "green", value: `${staffChange >= 0 ? "+" : ""}${staffChange.toFixed(1)}% MoM`, detail: `Revenue grew ${revenueChange.toFixed(1)}% the same month.` };
  }

  const reserves = estimateCashReserves(transactions, cashOpeningBalance), expenses = monthlyExpenseTotal(transactions);
  let cash;
  if (!reserves.hasData || !expenses.length) cash = { status: "gray", value: "No data yet", detail: "Needs bank balances and expense history." };
  else {
    const recent = expenses.slice(-3), average = recent.reduce((sum, row) => sum + row.expense, 0) / recent.length;
    const multiple = average ? reserves.total / average : null;
    cash = { status: multiple === null ? "gray" : multiple < T.cashReserveMultiple ? "red" : multiple < T.cashReserveMultiple + 0.5 ? "yellow" : "green", value: `₹${Math.round(reserves.total).toLocaleString("en-IN")}`, detail: multiple === null ? "Not enough expense history yet." : `≈ ${multiple.toFixed(1)}x your trailing ${recent.length}-month average expenses.` };
  }
  return { boutique, uniform, staffing, cash };
}
// ============================================================
// BOUTIQUE / UNIFORM TABS — expense breakdown for one month ("YYYY-MM").
// Direct Boutique costs at 100%, shared costs at the same 50% used
// in lineFinancials, so the rows add up to the P&L expense figure.
// ============================================================
export function lineExpenseBreakdown(transactions, month, line = "boutique") {
  const rows = {};
  transactions
    .filter(t => !isExcluded(t) && t.amount < 0 && monthKey(t.date) === month)
    .forEach(t => {
      const shared = t.business_line === "shared";
      if (!shared && t.business_line !== line) return;
      const category = t.category || "Uncategorized";
      const key = `${category}|${shared ? "s" : "d"}`;
      rows[key] = rows[key] || { category, shared, amount: 0 };
      rows[key].amount += Math.abs(t.amount) * (shared ? 0.5 : 1);
    });
  return Object.values(rows).sort((a, b) => b.amount - a.amount);
}
export const boutiqueExpenseBreakdown = (transactions, month) => lineExpenseBreakdown(transactions, month, "boutique");
