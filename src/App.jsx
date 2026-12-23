import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { IMPORTED_DATA } from "./importedData.js";
import { loadRecords, upsertRecord, deleteRecord, loadSalesFlash, replaceSalesFlash, loadPurchaseFlash, replacePurchaseFlash, loadSalesWorking, upsertWorkingRow, upsertWorkingBatch, deleteWorkingRow, loadParties, addParty, deleteParty, loadBrokers, addBroker, deleteBroker, loadDeliveries, addDelivery, deleteDelivery, loadClaimRules, upsertClaimRule, deleteClaimRule, loadAppUsers, upsertAppUser, deleteAppUser, updateUserTheme, loadBankTransactions, upsertBankTransactions, updateBankTransaction, deleteBankTransaction, renamePurchaseParty, renamePurchaseDeliveryAt, renameSalesWorkingParty, renameClaimRuleParty, countPurchasesByParty, countPurchasesByDeliveryAt, countSalesWorkingByParty, countClaimRulesByParty, loadPmtLinkedSlots, upsertPmtLinkedSlot, deletePmtLinkedSlot, loadPartyPans, updatePartyPan, updatePartyPanVerified, updatePartyTdsExempt, loadFinancialYears, createFinancialYear, loadLoanParties, addLoanParty, deleteLoanParty, updateLoanPartyPan, updateLoanPartyPanVerified, loadLoanBrokers, addLoanBroker, deleteLoanBroker, updateLoanBrokerPan, updateLoanBrokerPanVerified, createLoan, addLoanInterestEvent, addLoanBrokerageAccrual, loadLoanInterestEvents, loadActiveFixedLoans, updateLoanDueDate, loadLoanBrokerageAccruals, loadLoanBrokeragePayments, addLoanBrokeragePayment, deleteLoanTerm, loadLoansWithTerms, settleNonFixedLoan, deleteNonFixedLoan, updateLoanRates , updateLoanPartyForm15h, loadBanks, addBank, deleteBank,  loadIgnoredSalesParties, addIgnoredSalesParty, deleteIgnoredSalesParty, deleteBankTransactionsByDate, countLinkedOnDate, exportFullBackup, importFullBackup,loadPartyDeductorMap,upsertPartyDeductorMap, loadITEntries, upsertITEntry, deleteITEntry, deleteITEntriesByDeductor, insertITEntriesBatch, } from "./dataService.js";
import { TableVirtuoso, Virtuoso } from "react-virtuoso";
import { supabase } from './supabaseClient.js';
import * as zip from "@zip.js/zip.js";


function TDSReconcileTab({ salesWorkingData, activeFY, showToast, claimRules = [] }) {
  const [itData, setItData] = useState([]);
  const [fileName, setFileName] = useState("");
  const [viewMode, setViewMode] = useState("summary");
  const [search, setSearch] = useState("");
  const [ssParty, setSsParty] = useState("");
  const [partyMap, setPartyMap] = useState({});
  const [syncProgress, setSyncProgress] = useState(null);

  // Load and normalize party map (keys must be lowercase)
  useEffect(() => {
    loadPartyDeductorMap().then(raw => {
      const normalized = {};
      Object.entries(raw || {}).forEach(([k, v]) => {
        normalized[k.trim().toLowerCase()] = v;
      });
      setPartyMap(normalized);
    });
  }, []);

  // Load persisted IT entries from Supabase on mount / FY change
  useEffect(() => {
    if (!activeFY) return;
    loadITEntries(activeFY).then(raw => {
      setItData(raw.map(r => ({
        id: r.id,
        deductorName: r.deductor_name,
        deductorPan: r.deductor_pan,
        sectionCode: r.section_code,
        dateRaw: r.date,
        grossAmount: r.gross_amount,
        tdsAmount: r.tds_amount,
        status: r.status,
        date: r.date,
        _sourcePath: r.source_path || `db-${r.id}`
      })));
    });
  }, [activeFY]);

  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%" };
  const lbl = { fontSize:11, fontWeight:600, color:"var(--ik-muted)", letterSpacing:"0.3px", display:"block", marginBottom:5 };
  const sec = { background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:14, padding:"20px 22px", marginBottom:20 };
  const stitle = { fontSize:11, fontWeight:700, letterSpacing:"1px", textTransform:"uppercase", color:"var(--ik-amber)", marginBottom:16 };

  // ─── Book TDS from sales working ───
  const bookTDS = useMemo(() => {
    return salesWorkingData
      .filter(r => parseFloat(r.tdsReceived) > 0)
      .map(r => {
        const calc = calculateSalesFields(r);
        const rule = claimRules.find(cr => cr.partyName === r.partyName);
        const tdsBase = rule?.tdsBase || "gross";

        const rw    = parseFloat(r.receivedWeight) || parseFloat(r.qty) || 0;
        const rate  = parseFloat(r.rate) || 0;
        const claim = parseFloat(r.claim) || 0;
        const cd    = parseFloat(r.cd) || calc.cd || 0;

        const grossAmt = tdsBase === "net"
          ? Math.max(0, Math.round(rw * rate - claim - cd))
          : Math.round(rw * rate);

        return {
          id: r.id,
          refNo: r.refNo,
          partyName: (r.partyName || "").trim(),
          date: r.date,
          grossAmt,
          netAmt: calc.netAmt,
          tds: parseFloat(r.tdsReceived) || 0,
          rate, qty: parseFloat(r.qty) || 0, receivedWeight: rw,
        };
      });
  }, [salesWorkingData, claimRules]);

  // ─── Robust date parser for comparison ───
  const parseDateForCompare = (d) => {
    if (!d) return null;
    const s = String(d).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s);
    const m = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}`);
    return new Date(s);
  };

  // ─── CSV Parser for Income Tax Portal exports ───
  const parseITCSV = (csvText, filePrefix) => {
    const results = [];

    const splitLine = (line) => {
      const result = [];
      let current = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        const nextChar = line[i + 1];
        if (char === '"') {
          if (inQuotes && nextChar === '"') { current += '"'; i++; }
          else { inQuotes = !inQuotes; }
        } else if (char === ',' && !inQuotes) {
          result.push(current.trim());
          current = '';
        } else {
          current += char;
        }
      }
      result.push(current.trim());
      return result;
    };

    const text = csvText.replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return results;

    let headerIdx = -1;
    for (let i = 0; i < Math.min(lines.length, 10); i++) {
      const low = lines[i].toLowerCase();
      if (low.includes('information category') || low.includes('s.no') ||
          low.includes('deductor') || low.includes('date of payment') ||
          low.includes('information source') || low.includes('tds deducted')) {
        headerIdx = i;
        break;
      }
    }
    if (headerIdx === -1) headerIdx = 0;

    const headers = splitLine(lines[headerIdx]).map(h =>
      h.toLowerCase().replace(/^"|"$/g, '').replace(/\./g, '').trim()
    );

    const findCol = (...names) => {
      for (const name of names) {
        const exact = headers.findIndex(h => h === name.toLowerCase());
        if (exact >= 0) return exact;
      }
      for (const name of names) {
        const partial = headers.findIndex(h => h.includes(name.toLowerCase()));
        if (partial >= 0) return partial;
      }
      return -1;
    };

    const cName    = findCol('information source', 'deductor', 'party', 'buyer', 'name');
    const cPan     = findCol('deductor pan', 'pan', 'deductor_pan');
    const cSection = findCol('information code', 'section', 'section code');
    const cDate    = findCol('date of payment', 'date of credit', 'date');
    const cGross   = findCol('amount paid/credited - reported', 'amount paid', 'gross', 'payment', 'amount paid/credited');
    const cTds     = findCol('tds deducted', 'tds deposited', 'tds');
    const cStatus  = findCol('status');

    if (cName < 0 || cTds < 0) {
      console.warn("TDS CSV: critical columns missing. Headers:", headers);
    }

    const unq = (s) => (s || "").replace(/^"|"$/g, '').trim();
    const num = (s) => parseFloat(unq(s).replace(/,/g, '')) || 0;

    for (let i = headerIdx + 1; i < lines.length; i++) {
      const cells = splitLine(lines[i]);
      if (cells.length < 3) continue;

      const firstCell = unq(cells[0]).toLowerCase();
      if (firstCell === 's.no' || firstCell.includes('information category') || firstCell.startsWith('note')) continue;

      let rawName = unq(cells[cName]);
      let pan = "";

      if (cPan >= 0) {
        pan = unq(cells[cPan]);
      }
      if (!pan) {
        const panMatch = rawName.match(/^(.*?)\s*\(([A-Z]{5}[0-9]{4}[A-Z])\)\s*$/);
        if (panMatch) {
          rawName = panMatch[1].trim();
          pan = panMatch[2];
        }
      }

      const entry = {
        lineNo: parseInt(unq(cells[0]), 10) || i,
        deductorName: rawName,
        deductorPan: pan,
        sectionCode: unq(cells[cSection]),
        dateRaw: unq(cells[cDate]),
        grossAmount: num(cells[cGross]),
        tdsAmount: num(cells[cTds]),
        status: unq(cells[cStatus]),
        date: normalizeITDate(unq(cells[cDate])),
        _sourcePath: `${filePrefix}[csv-${i}]`
      };

              const statusNorm = (entry.status || "").toLowerCase().trim();
      const isActive = statusNorm === "" || /^(active|booked)$/.test(statusNorm);

      if ((entry.deductorName || entry.deductorPan || entry.tdsAmount > 0) && isActive) {
        results.push(entry);
      }
    }
    return results;
  };

  const normalizeITDate = (raw) => {
    if (!raw) return "";
    const s = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m1 = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (m1) return `${m1[3]}-${m1[2].padStart(2,'0')}-${m1[1].padStart(2,'0')}`;
    const months = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
    const m2 = s.match(/^(\d{1,2})-([a-zA-Z]{3})-(\d{4})$/);
    if (m2) {
      const mm = months[m2[2].toLowerCase()];
      if (mm) return `${m2[3]}-${String(mm).padStart(2,'0')}-${m2[1].padStart(2,'0')}`;
    }
    return s;
  };

    const getFYFromDate = (dateStr) => {
    if (!dateStr) return activeFY;
    const [y, m] = dateStr.split('-').map(Number);
    if (!y || !m) return activeFY;
    const startYear = m >= 4 ? y : y - 1;
    return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
  };

const syncITEntries = async (parsedEntries, onProgress) => {
  const byFY = {};
  parsedEntries.forEach(e => {
    const fy = getFYFromDate(e.date);
    (byFY[fy] ||= []).push(e);
  });

  const summary = {};
  const total = parsedEntries.length;
  let done = 0;

  for (const [fy, rows] of Object.entries(byFY)) {
    const existing = await loadITEntries(fy);

    const byDeductor = {};
    rows.forEach(e => {
      const key = e.deductorName.trim().toLowerCase();
      (byDeductor[key] ||= []).push(e);
    });

    let added = 0, removed = 0;

    for (const newRows of Object.values(byDeductor)) {
      // ONE delete call per deductor instead of one per row
      const okDel = await deleteITEntriesByDeductor(fy, newRows[0].deductorName);
      if (okDel) removed += newRows.length; // approx; old count may differ

      // Insert in chunks of 25 — 25 rows per round-trip, safely parallel
      for (let i = 0; i < newRows.length; i += 25) {
        const chunk = newRows.slice(i, i + 25).map(r => ({ ...r, fy }));
        const ok = await insertITEntriesBatch(chunk, fy);
        if (ok) added += chunk.length;
        done += chunk.length;
        onProgress?.(done, total);          // ← drives the progress bar
        // Let the UI breathe between chunks
        await new Promise(r => setTimeout(r, 0));
      }
    }

    summary[fy] = { added, skipped: 0, removed };
  }

  return summary;
};

  // ─── File handler — CSV upload with auto-FY sync ───
  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    const csvFiles = files.filter(f => f.name.toLowerCase().endsWith('.csv'));
    if (csvFiles.length === 0) {
      showToast("Please select .csv files only", "error");
      return;
    }

    try {
      let allParsed = [];
      for (let idx = 0; idx < csvFiles.length; idx++) {
        const file = csvFiles[idx];
        const csvText = await file.text();
        const parsed = parseITCSV(csvText, file.name);
        allParsed.push(...parsed);
      }

      if (allParsed.length === 0) {
        showToast("No TDS entries found in file(s). Check format.", "error");
        return;
      }

   const summary = await syncITEntries(allParsed, (done, total) =>
  setSyncProgress({ done, total })
);
setSyncProgress(null);

// ✅ Reload EVERY FY that was in the uploaded files, not just activeFY
const mapRow = (r) => ({
  id: r.id,
  deductorName: r.deductor_name,
  deductorPan: r.deductor_pan,
  sectionCode: r.section_code,
  dateRaw: r.date,
  grossAmount: r.gross_amount,
  tdsAmount: r.tds_amount,
  status: r.status,
  date: r.date,
  _sourcePath: r.source_path || `db-${r.id}`
});

const syncedFYs = Object.keys(summary);
let merged = [];
for (const fy of syncedFYs) {
  merged = merged.concat(await loadITEntries(fy));
}
setItData(merged.map(mapRow));

// ✅ Warn (or auto-switch) when the import landed in a different FY than the view
if (!syncedFYs.includes(activeFY)) {
  showToast(
    `Imported FY ${syncedFYs.join(", ")} — you're viewing ${activeFY}. Switch the FY selector to reconcile it.`,
    "error"
  );
}

const parts = Object.entries(summary).map(
  ([fy, s]) => `${fy}: +${s.added}/~${s.skipped}/−${s.removed}`
);
setFileName(`${csvFiles.length} file(s) parsed`);
showToast(`Synced: ${parts.join(' | ')}`);
} catch (err) {
  showToast("Failed to sync: " + (err.message || "Unknown error"), "error");
  console.error(err);
}
e.target.value = "";
};

  // ─── Reconciliation logic ───
  const getItKey = (it) => it.id || it._sourcePath;

  const reconciliation = useMemo(() => {
    const itMap = new Map();
    itData.forEach(it => {
      const key = it.deductorName.toLowerCase();
      if (!itMap.has(key)) itMap.set(key, []);
      itMap.get(key).push(it);
    });

    const matched = [];
    const unmatchedBook = [];
    const unmatchedIT = [];
    const usedIT = new Set();

    bookTDS.forEach(book => {
      const mapped = partyMap[book.partyName.toLowerCase()];
      const key = mapped ? mapped.toLowerCase() : book.partyName.toLowerCase();
      const candidates = itMap.get(key) || [];
      let bestMatch = null;
      let bestScore = -1;

      candidates.forEach((it) => {
        if (usedIT.has(getItKey(it))) return;
        let score = 0;
        const tdsDiff = Math.abs(book.tds - it.tdsAmount);
        const amtDiff = Math.abs(book.grossAmt - it.grossAmount);

        if (tdsDiff < 1) score += 100;
        else if (tdsDiff < 10) score += 50;
        else score += Math.max(0, 30 - tdsDiff);

        if (amtDiff < 1) score += 50;
        else if (amtDiff < 100) score += 25;

        if (book.date && it.date) {
          const d1 = parseDateForCompare(book.date);
          const d2 = parseDateForCompare(it.date);
          if (d1 && d2 && !isNaN(d1) && !isNaN(d2)) {
            const dayDiff = Math.abs(d1 - d2) / (1000 * 60 * 60 * 24);
            if (dayDiff <= 1) score += 30;
            else if (dayDiff <= 7) score += 15;
            else if (dayDiff <= 30) score += 5;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          bestMatch = { it, score };
        }
      });

      if (bestMatch && bestMatch.score >= 80) {
        usedIT.add(getItKey(bestMatch.it));
        matched.push({
          type: "matched",
          book,
          it: bestMatch.it,
          score: bestMatch.score,
          tdsDiff: book.tds - bestMatch.it.tdsAmount,
          amtDiff: book.netAmt - bestMatch.it.grossAmount,
        });
      } else {
        unmatchedBook.push({ type: "unmatched-book", book });
      }
    });

    itData.forEach(it => {
      if (!usedIT.has(getItKey(it))) {
        unmatchedIT.push({ type: "unmatched-it", it });
      }
    });

    return { matched, unmatchedBook, unmatchedIT };
  }, [bookTDS, itData, partyMap]);

  const { matched, unmatchedBook, unmatchedIT } = reconciliation;

  const fmt = (n) => {
    const v = parseFloat(n) || 0;
    return v === 0 ? "0" : v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  };
  const fmtDate = (d) => {
    if (!d) return "";
    const p = String(d).split('-');
    if (p.length === 3 && p[0].length === 4) return `${p[2]}-${p[1]}-${p[0]}`;
    return d;
  };

  const totalBookTDS = bookTDS.reduce((s, b) => s + b.tds, 0);
  const totalITTDS = itData.reduce((s, it) => s + it.tdsAmount, 0);
  const totalMatchedBook = matched.reduce((s, m) => s + m.book.tds, 0);
  const totalMatchedIT = matched.reduce((s, m) => s + m.it.tdsAmount, 0);

  const filteredMatched = matched.filter(m =>
    !search ||
    m.book.partyName.toLowerCase().includes(search.toLowerCase()) ||
    m.book.refNo.toLowerCase().includes(search.toLowerCase())
  );
  const filteredUnmatchedBook = unmatchedBook.filter(u =>
    !search || u.book.partyName.toLowerCase().includes(search.toLowerCase())
  );
  const filteredUnmatchedIT = unmatchedIT.filter(u =>
    !search || u.it.deductorName.toLowerCase().includes(search.toLowerCase())
  );

const sideBySideRows = useMemo(() => {
  let rows;
  if (!ssParty) {
    rows = [];
    matched.forEach(m => rows.push({ it: m.it, book: m.book, tdsDiff: m.tdsDiff, amtDiff: m.amtDiff, type: 'matched' }));
    unmatchedBook.forEach(u => rows.push({ it: null, book: u.book, tdsDiff: null, amtDiff: null, type: 'unmatched-book' }));
    unmatchedIT.forEach(u => rows.push({ it: u.it, book: null, tdsDiff: null, amtDiff: null, type: 'unmatched-it' }));
  } else {
    const itKey = ssParty.toLowerCase();
    const m = matched.filter(x => x.it.deductorName.toLowerCase() === itKey);
    const ui = unmatchedIT.filter(x => x.it.deductorName.toLowerCase() === itKey);

    const mappedBookParties = new Set();
    Object.entries(partyMap).forEach(([bookParty, mappedIT]) => {
      if (mappedIT.toLowerCase() === itKey) mappedBookParties.add(bookParty);
    });
    mappedBookParties.add(itKey);

    const ub = unmatchedBook.filter(x => mappedBookParties.has(x.book.partyName.toLowerCase()));

    rows = [];
    m.forEach(x => rows.push({ it: x.it, book: x.book, tdsDiff: x.tdsDiff, amtDiff: x.amtDiff, type: 'matched' }));
    ub.forEach(x => rows.push({ it: null, book: x.book, tdsDiff: null, amtDiff: null, type: 'unmatched-book' }));
    ui.forEach(x => rows.push({ it: x.it, book: null, tdsDiff: null, amtDiff: null, type: 'unmatched-it' }));
  }

  // ─── NEW: chronological → then TDS ascending ───
  rows.sort((a, b) => {
    // 1) Date: prefer book date, fallback to IT date
    const d1 = parseDateForCompare(a.book?.date || a.it?.date);
    const d2 = parseDateForCompare(b.book?.date || b.it?.date);

    if (d1 && d2 && !isNaN(d1) && !isNaN(d2)) {
      if (d1.getTime() !== d2.getTime()) return d1 - d2;
    } else if (d1 && !d2) {
      return -1;        // a has date, b doesn't → a comes first
    } else if (!d1 && d2) {
      return 1;         // b has date, a doesn't → b comes first
    }

    // 2) TDS amount: prefer book tds, fallback to IT tdsAmount
    const tds1 = a.book?.tds ?? a.it?.tdsAmount ?? 0;
    const tds2 = b.book?.tds ?? b.it?.tdsAmount ?? 0;
    return tds1 - tds2;
  });

  return rows;
}, [matched, unmatchedBook, unmatchedIT, ssParty, partyMap]);

  const exportReconcileCSV = () => {
    const esc = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [];
    lines.push(["Type","Ref No","Party Name","Date","Net Amt","Book TDS","IT Party","IT Date","IT Gross","IT TDS","TDS Diff","Status"].map(esc).join(","));

    matched.forEach(m => {
      lines.push([
        "MATCHED", m.book.refNo, m.book.partyName, m.book.date, m.book.netAmt, m.book.tds,
        m.it.deductorName, m.it.date, m.it.grossAmount, m.it.tdsAmount, m.tdsDiff, "OK"
      ].map(esc).join(","));
    });
    unmatchedBook.forEach(u => {
      lines.push([
        "IN BOOK ONLY", u.book.refNo, u.book.partyName, u.book.date, u.book.netAmt, u.book.tds,
        "", "", "", "", "", "MISSING IN IT"
      ].map(esc).join(","));
    });
    unmatchedIT.forEach(u => {
      lines.push([
        "IN IT ONLY", "", "", "", "", "",
        u.it.deductorName, u.it.date, u.it.grossAmount, u.it.tdsAmount, "", "MISSING IN BOOK"
      ].map(esc).join(","));
    });

    const csv = "\uFEFF" + lines.join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `TDS_Reconcile_${activeFY}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const allBookParties = useMemo(() => [...new Set(bookTDS.map(b => b.partyName))].sort(), [bookTDS]);
  const allITDeductors = useMemo(() => [...new Set(itData.map(it => it.deductorName))].sort(), [itData]);

  return (
    <div>
      <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>
        🧾 TDS Reconcile (Book vs Income Tax)
      </h2>

      {/* UPLOAD SECTION */}
      <div style={sec}>
        <div style={stitle}>Upload Income Tax CSV</div>
        <div style={{ display:"grid", gridTemplateColumns:"1fr auto", gap:14, alignItems:"end", marginBottom:12 }}>
          <div>
            <label style={lbl}>File (.csv only)</label>
            <label style={{
              display:"inline-flex", alignItems:"center", justifyContent:"center", gap:8,
              background: "var(--ik-green)",
              border:"none", borderRadius:8,
              padding:"10px 20px", color:"#fff", fontWeight:700, fontSize:13,
              cursor:"pointer", width:"100%"
            }}>
              📁 Choose CSV File(s)
              <input
                type="file"
                accept=".csv,text/csv"
                multiple
                onChange={handleFileUpload}
                style={{ display:"none" }}
              />
            </label>
            <div style={{ fontSize:10, color:"var(--ik-muted)", marginTop:4 }}>
              Form 26AS / AIS files: .csv only. Multiple files supported. Already saved entries are skipped; missing ones are added; stale ones are removed per deductor.
            </div>
          </div>

          {itData.length > 0 && (
            <button onClick={exportReconcileCSV} style={{
              background:"var(--ik-blue)", border:"none", borderRadius:8,
              padding:"10px 18px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer",
              height:40
            }}>
              ⬇ Export CSV
            </button>
          )}
        </div>

        {fileName && (
          <div style={{ fontSize:13, color:"var(--ik-text2)" }}>
            Loaded: <strong style={{ color:"var(--ik-amber)" }}>{fileName}</strong> — {itData.length} entries in database
          </div>
        )}
      {syncProgress && (
  <div style={{ marginTop:12 }}>
    <div style={{ display:"flex", justifyContent:"space-between", fontSize:11, color:"var(--ik-muted)", marginBottom:4 }}>
      <span>Syncing {syncProgress.done} / {syncProgress.total} entries…</span>
      <span>{Math.round(syncProgress.done / syncProgress.total * 100)}%</span>
    </div>
    <div style={{ height:8, background:"var(--ik-bg)", borderRadius:4, border:"1px solid var(--ik-border)", overflow:"hidden" }}>
      <div style={{
        height:"100%", width:`${(syncProgress.done / syncProgress.total) * 100}%`,
        background:"linear-gradient(90deg,var(--ik-amber),var(--ik-red))",
        transition:"width .15s"
      }} />
    </div>
  </div>
)}
      </div>

      {/* MAPPING SECTION */}
      {itData.length > 0 && (
        <div style={sec}>
          <div style={stitle}>Map Book Parties → IT Deductors</div>
          {allBookParties.map(p => (
            <div key={p} style={{ display:"flex", gap:10, alignItems:"center", marginBottom:8 }}>
              <span style={{ width:240, fontSize:12, color:"var(--ik-text2)" }}>{p}</span>
              <select
                value={partyMap[p.trim().toLowerCase()] || ""}
                onChange={async (e) => {
                  const val = e.target.value;
                  if (!val) {
                    const ok = await upsertPartyDeductorMap(p, "");
                    if (!ok) { showToast("Failed to clear mapping", "error"); return; }
                    setPartyMap(prev => {
                      const next = { ...prev };
                      delete next[p.trim().toLowerCase()];
                      return next;
                    });
                    showToast(`Cleared mapping for "${p}"`);
                  } else {
                    const ok = await upsertPartyDeductorMap(p, val);
                    if (!ok) { showToast("Failed to save mapping", "error"); return; }
                    setPartyMap(prev => ({ ...prev, [p.trim().toLowerCase()]: val }));
                    showToast(`Mapped "${p}" → "${val}"`);
                  }
                }}
                style={{ ...inp, maxWidth:320 }}
              >
                <option value="">— not mapped —</option>
                {allITDeductors.map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          ))}
          <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:6 }}>
            Needed when one deductor covers multiple plants in sales working. Select "— not mapped —" to remove a mapping.
          </div>
        </div>
      )}

      {/* SUMMARY CARDS */}
      {itData.length > 0 && (
        <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(180px, 1fr))", gap:12, marginBottom:20 }}>
          <div style={{ background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)" }}>
            <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>BOOK TDS (Sales Working)</div>
            <div style={{ fontSize:22, fontWeight:800, color:"var(--ik-sky)" }}>₹{fmt(totalBookTDS)}</div>
            <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>{bookTDS.length} entries</div>
          </div>
          <div style={{ background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)" }}>
            <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>INCOME TAX TDS</div>
            <div style={{ fontSize:22, fontWeight:800, color:"var(--ik-amber)" }}>₹{fmt(totalITTDS)}</div>
            <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>{itData.length} entries</div>
          </div>
          <div style={{ background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)" }}>
            <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>MATCHED</div>
            <div style={{ fontSize:22, fontWeight:800, color:"var(--ik-green)" }}>{matched.length}</div>
            <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>
              Book: ₹{fmt(totalMatchedBook)} | IT: ₹{fmt(totalMatchedIT)}
            </div>
          </div>
          <div style={{ background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)" }}>
            <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>DIFFERENCE</div>
            <div style={{ fontSize:22, fontWeight:800, color: Math.abs(totalBookTDS - totalITTDS) < 1 ? "var(--ik-green)" : "var(--ik-red)" }}>
              ₹{fmt(Math.abs(totalBookTDS - totalITTDS))}
            </div>
            <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>
              {totalBookTDS > totalITTDS ? "Book higher" : totalBookTDS < totalITTDS ? "IT higher" : "Balanced"}
            </div>
          </div>
        </div>
      )}

      {/* VIEW TOGGLE + SEARCH */}
      {itData.length > 0 && (
        <div style={{ display:"flex", gap:12, marginBottom:16, flexWrap:"wrap", alignItems:"center" }}>
          {[
            { key:"summary", label:`Matched (${matched.length})` },
            { key:"unmatched", label:`In Book Only (${unmatchedBook.length})` },
            { key:"itonly", label:`In IT Only (${unmatchedIT.length})` },
            { key:"sidebyside", label:`Side by Side` },
          ].map(v => (
            <button key={v.key} onClick={() => setViewMode(v.key)}
              style={{
                padding:"8px 16px", borderRadius:8, border:"none",
                background: viewMode === v.key ? "var(--ik-amber)" : "var(--ik-border)",
                color: viewMode === v.key ? "var(--ik-bg)" : "var(--ik-text3)",
                fontWeight:700, fontSize:12, cursor:"pointer"
              }}>
              {v.label}
            </button>
          ))}
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search party or ref no..."
            style={{ ...inp, maxWidth:240, marginLeft:"auto" }}
          />
        </div>
      )}

      {/* MATCHED TABLE */}
      {itData.length > 0 && viewMode === "summary" && (
        <div style={{ border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
          <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0, fontSize:12 }}>
            <thead>
              <tr style={{ background:"var(--ik-panel)" }}>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Ref No</th>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Party</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Book TDS</th>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>IT Party</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>IT TDS</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Diff</th>
                <th style={{ padding:"10px 12px", textAlign:"center", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredMatched.map((m, i) => (
                <tr key={`m-${i}`} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)", fontWeight:600 }}>{m.book.refNo}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)" }}>{m.book.partyName}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-sky)", textAlign:"right", fontWeight:700 }}>₹{fmt(m.book.tds)}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-amber)" }}>{m.it.deductorName}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-amber)", textAlign:"right", fontWeight:700 }}>₹{fmt(m.it.tdsAmount)}</td>
                  <td style={{ padding:"10px 12px", textAlign:"right", color: Math.abs(m.tdsDiff) < 1 ? "var(--ik-green)" : "var(--ik-red)", fontWeight:700 }}>
                    {m.tdsDiff > 0 ? "+" : ""}{fmt(m.tdsDiff)}
                  </td>
                  <td style={{ padding:"10px 12px", textAlign:"center" }}>
                    <span style={{
                      background: Math.abs(m.tdsDiff) < 1 ? "#22c55e33" : Math.abs(m.tdsDiff) < 10 ? "#f59e0b33" : "#ef444433",
                      color: Math.abs(m.tdsDiff) < 1 ? "var(--ik-green)" : Math.abs(m.tdsDiff) < 10 ? "var(--ik-amber)" : "var(--ik-red)",
                      padding:"3px 10px", borderRadius:4, fontSize:11, fontWeight:700
                    }}>
                      {Math.abs(m.tdsDiff) < 1 ? "✓ MATCHED" : Math.abs(m.tdsDiff) < 10 ? "~ NEAR" : "MISMATCH"}
                    </span>
                  </td>
                </tr>
              ))}
              {filteredMatched.length === 0 && (
                <tr><td colSpan={7} style={{ padding:24, textAlign:"center", color:"var(--ik-muted)" }}>No matched entries found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* UNMATCHED BOOK TABLE */}
      {itData.length > 0 && viewMode === "unmatched" && (
        <div style={{ border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
          <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0, fontSize:12 }}>
            <thead>
              <tr style={{ background:"var(--ik-panel)" }}>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Ref No</th>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Party</th>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Date</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Net Amt</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>TDS</th>
                <th style={{ padding:"10px 12px", textAlign:"center", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Issue</th>
              </tr>
            </thead>
            <tbody>
              {filteredUnmatchedBook.map((u, i) => (
                <tr key={`ub-${i}`} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)", fontWeight:600 }}>{u.book.refNo}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)" }}>{u.book.partyName}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text3)" }}>{fmtDate(u.book.date)}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)", textAlign:"right" }}>₹{fmt(u.book.netAmt)}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-red)", textAlign:"right", fontWeight:700 }}>₹{fmt(u.book.tds)}</td>
                  <td style={{ padding:"10px 12px", textAlign:"center" }}>
                    <span style={{ background:"#ef444433", color:"var(--ik-red)", padding:"3px 10px", borderRadius:4, fontSize:11, fontWeight:700 }}>
                      NOT IN IT PORTAL
                    </span>
                  </td>
                </tr>
              ))}
              {filteredUnmatchedBook.length === 0 && (
                <tr><td colSpan={6} style={{ padding:24, textAlign:"center", color:"var(--ik-muted)" }}>All book entries are matched! ✓</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* UNMATCHED IT TABLE */}
      {itData.length > 0 && viewMode === "itonly" && (
        <div style={{ border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
          <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0, fontSize:12 }}>
            <thead>
              <tr style={{ background:"var(--ik-panel)" }}>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Deductor</th>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>PAN</th>
                <th style={{ padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Date</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Gross Amt</th>
                <th style={{ padding:"10px 12px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>TDS</th>
                <th style={{ padding:"10px 12px", textAlign:"center", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Section</th>
                <th style={{ padding:"10px 12px", textAlign:"center", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)" }}>Issue</th>
              </tr>
            </thead>
            <tbody>
              {filteredUnmatchedIT.map((u, i) => (
                <tr key={`ui-${i}`} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)", fontWeight:600 }}>{u.it.deductorName}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text3)", fontFamily:"monospace", fontSize:11 }}>{u.it.deductorPan}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text3)" }}>{fmtDate(u.it.date)}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-text2)", textAlign:"right" }}>₹{fmt(u.it.grossAmount)}</td>
                  <td style={{ padding:"10px 12px", color:"var(--ik-green)", textAlign:"right", fontWeight:700 }}>₹{fmt(u.it.tdsAmount)}</td>
                  <td style={{ padding:"10px 12px", textAlign:"center", color:"var(--ik-text2)" }}>{u.it.sectionCode}</td>
                  <td style={{ padding:"10px 12px", textAlign:"center" }}>
                    <span style={{ background:"#f59e0b33", color:"var(--ik-amber)", padding:"3px 10px", borderRadius:4, fontSize:11, fontWeight:700 }}>
                      NOT IN BOOK
                    </span>
                  </td>
                </tr>
              ))}
              {filteredUnmatchedIT.length === 0 && (
                <tr><td colSpan={7} style={{ padding:24, textAlign:"center", color:"var(--ik-muted)" }}>All IT entries are matched! ✓</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {itData.length === 0 && (
        <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-panel)", borderRadius:8, border:"1px solid var(--ik-border)" }}>
          <div style={{ fontSize:14, marginBottom:8 }}>No Income Tax data loaded yet.</div>
          <div style={{ fontSize:12 }}>Upload the CSV file from the Income Tax portal to begin reconciliation.</div>
        </div>
      )}

      {/* SIDE BY SIDE */}
      {itData.length > 0 && viewMode === "sidebyside" && (
        <div style={{ width:"100vw", marginLeft:"calc(50% - 50vw)", padding:"0 24px", boxSizing:"border-box" }}>
          <div style={{ marginBottom:12 }}>
            <label style={{ ...lbl, marginBottom:6 }}>Filter by IT Deductor</label>
            <select value={ssParty} onChange={e => setSsParty(e.target.value)}
              style={{ ...inp, maxWidth:280 }}>
              <option value="">All deductors</option>
              {allITDeductors.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>

          <div style={{ border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
            <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0, fontSize:12 }}>
              <thead>
                <tr style={{ background:"var(--ik-panel)" }}>
                  <th colSpan={5} style={{ padding:"8px 12px", textAlign:"center", color:"var(--ik-sky)", borderBottom:"1px solid var(--ik-border)", borderRight:"2px solid var(--ik-amber)" }}>← BOOK (SALES WORKING)</th>
                  <th colSpan={4} style={{ padding:"8px 12px", textAlign:"center", color:"var(--ik-amber)", borderBottom:"1px solid var(--ik-border)" }}>INCOME TAX PORTAL →</th>
                </tr>
                <tr style={{ background:"var(--ik-panel)" }}>
                  <th style={{ padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"12%" }}>Date</th>
                  <th style={{ padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"10%" }}>Ref No</th>
                  <th style={{ padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"18%" }}>Party</th>
                  <th style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"12%" }}>Gross (TDS Base)</th>
                  <th style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"2px solid var(--ik-amber)", width:"10%" }}>TDS</th>
                  <th style={{ padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"12%" }}>Date</th>
                  <th style={{ padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"16%" }}>Deductor</th>
                  <th style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", borderRight:"1px solid var(--ik-border)", width:"12%" }}>Gross Amt</th>
                  <th style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", width:"10%" }}>TDS</th>
                </tr>
              </thead>
              <tbody>
                {sideBySideRows.map((row, i) => (
                  <tr key={`ss-${i}-${row.type}`} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                    <td style={{ padding:"8px 10px", color:"var(--ik-sky)", borderRight:"1px solid var(--ik-border)" }}>{row.book ? fmtDate(row.book.date) : ""}</td>
                    <td style={{ padding:"8px 10px", color:"var(--ik-text2)", borderRight:"1px solid var(--ik-border)" }}>{row.book ? row.book.refNo : <span style={{ color:"var(--ik-muted)" }}>— no bill —</span>}</td>
                    <td style={{ padding:"8px 10px", color:"var(--ik-text2)", borderRight:"1px solid var(--ik-border)" }}>{row.book ? row.book.partyName : ""}</td>
                    <td style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-text2)", borderRight:"1px solid var(--ik-border)" }}>{row.book ? "₹" + fmt(row.book.grossAmt) : ""}</td>
                    <td style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-sky)", fontWeight:700, borderRight:"2px solid var(--ik-amber)" }}>{row.book ? "₹" + fmt(row.book.tds) : ""}</td>
                    <td style={{ padding:"8px 10px", color:"var(--ik-amber)", borderRight:"1px solid var(--ik-border)" }}>
                      {row.it ? (
                        <>
                          {fmtDate(row.it.date)}
                          {row.book && (() => {
                            const dBook = parseDateForCompare(row.book.date);
                            const dIt   = parseDateForCompare(row.it.date);
                            if (dBook && dIt && !isNaN(dBook) && !isNaN(dIt)) {
                              const diffDays = Math.round((dIt - dBook) / (1000 * 60 * 60 * 24));
                              const diffText = diffDays === 0 ? "same day" : diffDays > 0 ? `+${diffDays} days` : `${diffDays} days`;
                              const diffColor = diffDays === 0 ? "var(--ik-green)" : Math.abs(diffDays) <= 2 ? "var(--ik-amber)" : "var(--ik-red)";
                              return <div style={{fontSize:10, color: diffColor, marginTop:2, fontWeight:600}}>{diffText}</div>;
                            }
                            return null;
                          })()}
                        </>
                      ) : (
                        <span style={{ color:"var(--ik-muted)" }}>— no entry —</span>
                      )}
                    </td>
                    <td style={{ padding:"8px 10px", color:"var(--ik-text2)", borderRight:"1px solid var(--ik-border)" }}>{row.it ? row.it.deductorName : ""}</td>
                    <td style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-text2)", borderRight:"1px solid var(--ik-border)" }}>{row.it ? "₹" + fmt(row.it.grossAmount) : ""}</td>
                    <td style={{ padding:"8px 10px", textAlign:"right", color:"var(--ik-amber)", fontWeight:700,
                      background: row.tdsDiff === null ? "transparent" : Math.abs(row.tdsDiff) < 1 ? "#22c55e22" : Math.abs(row.tdsDiff) < 10 ? "#f59e0b22" : "#ef444422" }}>
                      {row.it ? "₹" + fmt(row.it.tdsAmount) : ""}
                      {row.tdsDiff !== null && Math.abs(row.tdsDiff) >= 1 && (
                        <div style={{ fontSize:10, color: Math.abs(row.tdsDiff) < 10 ? "var(--ik-amber)" : "var(--ik-red)" }}>
                          Δ {row.tdsDiff > 0 ? "+" : ""}{fmt(row.tdsDiff)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                <tr style={{ background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)" }}>
                  <td colSpan={4} style={{ padding:"10px", fontWeight:700, color:"var(--ik-sky)" }}>BOOK TOTAL</td>
                  <td style={{ padding:"10px", textAlign:"right", fontWeight:800, color:"var(--ik-sky)", borderRight:"2px solid var(--ik-amber)" }}>
                    ₹{fmt(sideBySideRows.reduce((s, r) => s + (r.book?.tds || 0), 0))}
                  </td>
                  <td colSpan={3} style={{ padding:"10px", fontWeight:700, color:"var(--ik-amber)" }}>IT TOTAL</td>
                  <td style={{ padding:"10px", textAlign:"right", fontWeight:800, color:"var(--ik-amber)" }}>
                    ₹{fmt(sideBySideRows.reduce((s, r) => s + (r.it?.tdsAmount || 0), 0))}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function ClaimManagementTab({ claimRules: externalRules, setClaimRules: setExternalRules, activeFY }) {
  const [claims, setClaims] = useState([]);
  const [newParty, setNewParty] = useState('');
  const [newClaimRule, setNewClaimRule] = useState('copy');
  const [newRecWeightSource, setNewRecWeightSource] = useState('data');
  const [newTdsRule, setNewTdsRule] = useState('manual');  
  const [newTdsBase, setNewTdsBase] = useState('gross');
  const [newCDRule, setNewCDRule] = useState("standard");
  const [salesParties, setSalesParties] = useState([]);
  const [saveStatus, setSaveStatus] = useState('idle'); // 'idle', 'saving', 'success', 'error'
  const [saveMessage, setSaveMessage] = useState('');

useEffect(() => {
  (async () => {
    try {
      const loaded = await loadClaimRules();
      setClaims(loaded);
      console.log('✅ Loaded claims from Supabase:', loaded);
    } catch (e) {
      console.error('❌ Error loading claim management:', e);
      setSaveStatus('error');
      setSaveMessage('Failed to load saved rules');
    }

    try {
      const salesRows = await loadSalesWorking(activeFY);
      const uniqueParties = [...new Set(salesRows.map(s => s.partyName).filter(Boolean))].sort();
      setSalesParties(uniqueParties);
    } catch (e) {
      console.error('❌ Error loading sales parties:', e);
    }
  })();
}, [activeFY]);
  


useEffect(() => {
  if (claims.length === 0) return;

  (async () => {
    try {
      setSaveStatus('saving');

      for (const claim of claims) {
        const ok = await upsertClaimRule(claim);
        if (!ok) throw new Error(`Failed to save ${claim.partyName}`);
      }

      console.log('✅ Saved claims to Supabase:', claims);
      setSaveStatus('success');
      setSaveMessage(`✓ Saved ${claims.length} rule(s)`);

      setTimeout(() => {
        setSaveStatus('idle');
        setSaveMessage('');
      }, 3000);
    } catch (e) {
      console.error('❌ Error saving claim management:', e);
      setSaveStatus('error');
      setSaveMessage(`❌ Failed to save: ${e.message}`);
    }
  })();
}, [claims]);
  
const addClaim = async () => {
  if (!newParty.trim()) {
    alert('Please select or enter a party name');
    return;
  }

  const exists = claims.some(c => c.partyName === newParty);
  if (exists) {
    alert('This party already has a rule defined');
    return;
  }

 const newEntry = {
  partyName: newParty,
  claimRule: newClaimRule,
  recWeightSource: newRecWeightSource,
  cdRule: newCDRule,
  tdsRule: newTdsRule,
   tdsBase: newTdsBase || "gross"
};

  const ok = await upsertClaimRule(newEntry);
  if (!ok) {
    setSaveStatus('error');
    setSaveMessage('❌ Failed to save — check connection');
    return;
  }

 const saved = await loadClaimRules();
setClaims(saved);
if (setExternalRules) setExternalRules(saved);

setNewParty('');
setNewClaimRule('copy');
setNewRecWeightSource('data');
setNewCDRule('standard');
setNewTdsRule('manual');
setNewTdsBase('gross');
};
 const deleteClaim = async (id) => {
  const claim = claims.find(c => c.id === id);
  if (!claim) return;

  const ok = await deleteClaimRule(claim.partyName);
  if (!ok) {
    setSaveStatus('error');
    setSaveMessage('❌ Failed to delete — check connection');
    return;
  }

  setClaims(prev => prev.filter(c => c.id !== id));
};

const updateClaim = async (id, field, value) => {
  const claim = claims.find(c => c.id === id);
  if (!claim) return;

  const updated = { ...claim, [field]: value };

  const ok = await upsertClaimRule(updated);
  if (!ok) {
    setSaveStatus('error');
    setSaveMessage('❌ Failed to save — check connection');
    return;
  }

  setClaims(prev => prev.map(c => c.id === id ? updated : c));
  if (setExternalRules) setExternalRules(prev => (prev || []).map(c => c.partyName === updated.partyName ? updated : c));
};

  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%", transition:"border-color .15s" };
  const lbl = { fontSize:11, fontWeight:600, color:"var(--ik-muted)", letterSpacing:"0.3px", display:"block", marginBottom:5 };
  const sec = { background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:14, padding:"20px 22px", marginBottom:20 };
  const stitle = { fontSize:11, fontWeight:700, letterSpacing:"1px", textTransform:"uppercase", color:"var(--ik-amber)", marginBottom:16 };

  return (
    <div style={{ padding:"0" }}>
      {/* SAVE STATUS INDICATOR */}
      {saveStatus !== 'idle' && (
        <div style={{ 
          marginBottom:20, 
          padding:"12px 16px", 
          background: saveStatus === 'saving' ? "#1a3a5a" : saveStatus === 'success' ? "#1a3a1a" : "#3a1a1a",
          border: `1px solid ${saveStatus === 'saving' ? "var(--ik-sky)" : saveStatus === 'success' ? "var(--ik-green)" : "var(--ik-red)"}`,
          borderRadius:8, 
          color: saveStatus === 'saving' ? "var(--ik-sky)" : saveStatus === 'success' ? "var(--ik-green)" : "var(--ik-red)",
          fontSize:12,
          fontWeight:600
        }}>
          {saveStatus === 'saving' && '⏳ Saving...'}
          {saveStatus === 'success' && saveMessage}
          {saveStatus === 'error' && saveMessage}
        </div>
      )}

      {/* Add New Party */}
      <div style={sec}>
        <div style={stitle}>Add Party Rule</div>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(220px, 1fr))", gap:14, marginBottom:20 }}>
          <div>
            <label style={lbl}>Party Name</label>
            <input
              type="text"
              list="partiesList"
              value={newParty}
              onChange={(e) => setNewParty(e.target.value)}
              placeholder="Select or type party"
              style={inp}
            />
            <datalist id="partiesList">
              {salesParties.map((party) => (
                <option key={party} value={party} />
              ))}
            </datalist>
          </div>

          <div>
            <label style={lbl}>Claim Rule</label>
            <select
              value={newClaimRule}
              onChange={(e) => setNewClaimRule(e.target.value)}
              style={inp}
            >
              <option value="nothing">Nothing (Skip)</option>
              <option value="copy">Copy as-is</option>
              <option value="ratio">Ratio</option>
            </select>
          </div>

          <div>
            <label style={lbl}>Rec Weight Source</label>
            <select
              value={newRecWeightSource}
              onChange={(e) => setNewRecWeightSource(e.target.value)}
              style={inp}
            >
              <option value="data">From Data</option>
              <option value="sales">From Sales Qty</option>
            </select>
          </div>
        </div>

       
<div>
  <label style={lbl}>CD Rule</label>
  <select value={newCDRule} onChange={e => setNewCDRule(e.target.value)} style={inp}>
    <option value="standard">Standard (Gross - Claim) × CD%</option>
    <option value="gross">Gross Only × CD%</option>
  </select>
</div>        <button
          onClick={addClaim}
          style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"12px 24px", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer" }}
        >
          + Add Rule
        </button>
      </div>

   {/* Party Rules List */}
<div style={{ background:"var(--ik-panel)", borderRadius:8, border:"1px solid var(--ik-border)", overflow:"hidden" }}>
 <div style={{ display:"grid", gridTemplateColumns:"1.4fr 1fr 1fr 1fr 1.2fr 1fr 1.6fr 110px", gap:4, padding:"16px", background:"var(--ik-bg)", fontWeight:600, fontSize:12, borderBottom:"1px solid var(--ik-border)" }}>
  <div>Party Name</div>
  <div>Claim Rule</div>
  <div>CD Rule</div>
  <div>TDS Rule</div>
  <div>TDS On</div>
  <div>Rec Weight Source</div>
  <div>Bank Charge Slabs</div>
  <div>Action</div>
</div>
        {claims.length === 0 ? (
          <div style={{ padding:"20px", textAlign:"center", color:"var(--ik-muted)" }}>No party rules defined yet</div>
        ) : (
claims.map((claim) => (
  <div key={claim.id} style={{ display:"grid", gridTemplateColumns:"1.4fr 1fr 1fr 1fr 1.2fr 1fr 1.6fr 110px", gap:4, padding:"12px 16px", borderBottom:"1px solid var(--ik-border)", alignItems:"center", background:"var(--ik-bg)" }}>
    {/* Party Name */}
    <div style={{ fontSize:12, color:"var(--ik-text2)" }}>{claim.partyName}</div>

    {/* Claim Rule */}
    <div>
      <select
        value={claim.claimRule}
        onChange={(e) => updateClaim(claim.id, 'claimRule', e.target.value)}
        style={{ ...inp, padding:"6px 8px", fontSize:11 }}
      >
        <option value="nothing">Nothing (Skip)</option>
        <option value="copy">Copy as-is</option>
        <option value="ratio">Ratio</option>
      </select>
    </div>

    {/* CD Rule */}
    <div>
      <select
        value={claim.cdRule || "standard"}
        onChange={e => updateClaim(claim.id, 'cdRule', e.target.value)}
        style={{ ...inp, padding:"6px 8px", fontSize:11 }}
      >
        <option value="standard">Standard</option>
        <option value="gross">Gross Only</option>
      </select>
    </div>

    {/* TDS Rule */}
<div>
  <select
    value={claim.tdsRule || "manual"}
    onChange={e => updateClaim(claim.id, 'tdsRule', e.target.value)}
    style={{ ...inp, padding:"6px 8px", fontSize:11 }}
  >
    <option value="manual">Manual</option>
    <option value="all-bills">All Bills</option>
    <option value="threshold">Threshold</option>
  </select>
</div>
    
    <div>
  <select
    value={claim.tdsBase || "gross"}
    onChange={(e) => updateClaim(claim.id, 'tdsBase', e.target.value)}
    style={inp}
  >
    <option value="gross">Gross Amt (Qty × Rate)</option>
    <option value="net">Net Amt (After CD & Claim)</option>
  </select>
</div>
    
    {/* Rec Weight Source */}
    <div>
      <select
        value={claim.recWeightSource}
        onChange={(e) => updateClaim(claim.id, 'recWeightSource', e.target.value)}
        style={{ ...inp, padding:"6px 8px", fontSize:11 }}
      >
        <option value="data">From Data</option>
        <option value="sales">From Sales Qty</option>
      </select>
    </div>

    {/* Bank Charge Slabs — e.g. 100000:5, 200000:14, 500000:24, above:47 */}
    <div>
      <input
        key={claim.id + "|" + formatBankChargeSlabs(claim.bankChargeSlabs)}
        defaultValue={formatBankChargeSlabs(claim.bankChargeSlabs)}
        placeholder="none"
        title="Net Amt up to : charge, comma separated. Example: 100000:5, 200000:14, 500000:24, above:47"
        onBlur={(e) => {
          const parsed = parseBankChargeSlabs(e.target.value);
          if (parsed === null) {
            e.target.style.borderColor = "var(--ik-red)";
            setSaveStatus('error');
            setSaveMessage('❌ Bank charge slabs not saved. Use: 100000:5, 200000:14, 500000:24, above:47');
            return;
          }
          e.target.style.borderColor = "";
          if (formatBankChargeSlabs(parsed) !== formatBankChargeSlabs(claim.bankChargeSlabs)) updateClaim(claim.id, 'bankChargeSlabs', parsed);
        }}
        style={{ ...inp, padding:"6px 8px", fontSize:11 }}
      />
    </div>

    {/* Action */}
    <div>
      <button
        onClick={() => deleteClaim(claim.id)}
        style={{ background:"var(--ik-red)", border:"none", borderRadius:6, padding:"6px 12px", color:"#fff", fontWeight:600, fontSize:11, cursor:"pointer", width:"100%" }}
      >
        Delete
      </button>
    </div>
  </div>
))
        )}
      </div>

      {/* Info */}
      <div style={{ marginTop:20, background:"var(--ik-panel)", padding:"16px", borderRadius:8, border:"1px solid var(--ik-border)", fontSize:12, color:"var(--ik-muted)" }}>
        <p style={{ marginBottom:8 }}><strong>Copy as-is:</strong> Sales Claim = Data Claim</p>
        <p style={{ marginBottom:8 }}><strong>Ratio:</strong> Sales Claim = Data Claim × (Sales Rate / Data Rate)</p>
        <p><strong>Total Rules:</strong> {claims.length} party rules saved</p>
      </div>
    </div>
  );
}
// Fixed terms use calendar months, with the fractional month converted on a 30-day basis.
function calculateFixedLoanDueDate(startDate, months) {
  const termMonths = parseFloat(months);
  if (!startDate || !Number.isFinite(termMonths) || termMonths <= 0) return null;

  const due = new Date(startDate);
  const wholeMonths = Math.floor(termMonths);
  const extraDays = Math.round(termMonths * 30) - wholeMonths * 30;
  due.setUTCMonth(due.getUTCMonth() + wholeMonths);
  due.setUTCDate(due.getUTCDate() + extraDays);
  return Number.isNaN(due.getTime()) ? null : due.toISOString().slice(0, 10);
}

// Loan interest + brokerage calculation. All money rounded to whole rupees.
function calcLoan({ principal, interestRate, brokerageRate, loanType, months, days, noTds }) {
  const P = parseFloat(principal) || 0;
  const iRate = parseFloat(interestRate) || 0;
  const bRate = parseFloat(brokerageRate) || 0;

  // time factor: fixed = months; non-fixed = days/30
  const timeFactor = loanType === "fixed"
    ? (parseFloat(months) || 0)
    : ((parseFloat(days) || 0) / 30);

  // Interest — 10% TDS, UNLESS party has 15G/15H on file (noTds) → zero TDS
  const interest = Math.round(P * (iRate / 100) * timeFactor);
  const interestTDS = noTds ? 0 : Math.round(interest * 10 / 100);
  const netParty = interest - interestTDS;

  // Brokerage accrual (no TDS at accrual — TDS is at payment time)
  const brokerage = Math.round(P * (bRate / 100) * timeFactor);

  return { interest, interestTDS, netParty, brokerage, timeFactor };
}

function getFYStart(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const fyStartYear = m < 4 ? y - 1 : y;
  return `${fyStartYear}-04-01`; // string, not Date
}

// ── THEME (dark / light) ─────────────────────────────────────────────
// Neutral colours + status colours are CSS variables; the ☀️/🌙 button in the top bar switches them.
// Choice is remembered per browser. Dark is the default.
const IK_THEME_CSS = `
:root{
  --ik-bg:#0f1117; --ik-bg2:#0f1420; --ik-panel:#151b2a; --ik-panel2:#1a2236; --ik-panel3:#1e293b;
  --ik-border:#1e2a3a; --ik-border2:#2a3a50; --ik-line:#334155;
  --ik-text0:#f1f5f9; --ik-text1:#e2e8f0; --ik-text2:#cbd5e1; --ik-text3:#94a3b8;
  --ik-green:#22c55e; --ik-red:#ef4444; --ik-amber:#f59e0b;
  --ik-muted:#64748b; --ik-sky:#38bdf8; --ik-blue:#3b82f6; --ik-blue2:#0284c7;
  color-scheme:dark;
}
:root[data-ik-theme="light"]{
  --ik-bg:#dde2e8; --ik-bg2:#d6dce3; --ik-panel:#eef1f4; --ik-panel2:#e6eaef; --ik-panel3:#dce1e8;
  --ik-border:#c8cfd9; --ik-border2:#b3bdca; --ik-line:#bcc5d1;
  --ik-text0:#0a0f1a; --ik-text1:#0f1623; --ik-text2:#18202d; --ik-text3:#2f3846;
  --ik-green:#2f6b4c; --ik-red:#a1352f; --ik-amber:#8f5b14;
  --ik-muted:#414b59; --ik-sky:#2b6a86; --ik-blue:#2c4a74; --ik-blue2:#2c4a74;
  --ik-primary:#24405f;
  color-scheme:light;
}
/* Light mode: crisper text — slightly heavier weight and sharper rendering */
:root[data-ik-theme="light"] body{ font-weight:500; -webkit-font-smoothing:antialiased; -moz-osx-font-smoothing:grayscale; text-rendering:optimizeLegibility; }
:root[data-ik-theme="light"] input, :root[data-ik-theme="light"] select, :root[data-ik-theme="light"] textarea{ font-weight:500; }
/* Light mode: calm, matte buttons — no gradients or glow */
:root[data-ik-theme="light"] button{ box-shadow:0 1px 2px rgba(15,23,42,.10) !important; text-shadow:none !important; }
:root[data-ik-theme="light"] button[style*="gradient"]{ background:var(--ik-primary) !important; color:#eef1f4 !important; border-color:var(--ik-primary) !important; }
:root[data-ik-theme="light"] button:not(:disabled):hover{ filter:brightness(0.94); }
body{ background:var(--ik-bg); }
.ik-phone-tables table{ display:block; max-width:100%; overflow-x:auto; -webkit-overflow-scrolling:touch; }
`;
function ikReadTheme() {
  try { return localStorage.getItem("ik-theme") === "light" ? "light" : "dark"; } catch { return "dark"; }
}
if (typeof document !== "undefined") {
  if (!document.getElementById("ik-theme-css")) {
    const el = document.createElement("style");
    el.id = "ik-theme-css";
    el.textContent = IK_THEME_CSS;
    document.head.appendChild(el);
  }
  document.documentElement.dataset.ikTheme = ikReadTheme();   // set before first paint → no flash
}

// Parties ticked "TDS Exempt" in Manage Parties. Kept in step with partyPans by App on every render.
let TDS_EXEMPT_PARTIES = new Set();

function calcTDS(form, allRecords) {
  const partyName = form.partyName?.trim();
  const billDate = form.billDate;
  const billNo = form.billNo?.trim();
  const editingRefNo = form.refNo?.trim();

  if (!partyName || !billDate) return 0;
  if (TDS_EXEMPT_PARTIES.has(partyName)) return 0;   // exempt party → no TDS

  const fyStart = getFYStart(billDate);
  const thisGross = Math.round((parseFloat(form.billQty) || 0) * (parseFloat(form.rate) || 0));

  const billAmounts = {}; // key: billNo, value: max gross

  // 1. Build map from historical records
  const sorted = [...allRecords]
    .filter(r => {
      if (!r.partyName || !r.billDate) return false;
      if (r.partyName.trim() !== partyName) return false;
      // FIX: removed the editingRefNo exclusion here — we slice by position instead
      return r.billDate >= fyStart && r.billDate <= billDate;
    })
    .sort((a, b) => {
      const da = new Date(a.billDate), db = new Date(b.billDate);
      if (da - db !== 0) return da - db;
      return (parseInt(a.billNo) || 0) - (parseInt(b.billNo) || 0);
    });

  // ─── FIX START ───
  // Only bills strictly BEFORE this one in (date, billNo) order count toward threshold.
  // Same-date bills with higher bill numbers must NOT be treated as historical.
  let historical;
  if (editingRefNo) {
    const ownIdx = sorted.findIndex(r => r.refNo?.trim() === editingRefNo);
    if (ownIdx >= 0) {
      historical = sorted.slice(0, ownIdx); // exclude self and everything after
    } else {
      // refNo not in array (new entry) — fall through to billNo filter
      const currentBillNum = parseInt(billNo) || 0;
      historical = sorted.filter(r => {
        if (r.billDate < billDate) return true;
        if (r.billDate > billDate) return false;
        return (parseInt(r.billNo) || 0) < currentBillNum;
      });
    }
  } else {
    // No refNo at all — safety fallback
    historical = sorted;
  }
  // ─── FIX END ───

  for (const r of historical) {   // ← changed from `sorted`
    const rGross = Math.round((parseFloat(r.billQty) || 0) * (parseFloat(r.rate) || 0));
    const key = r.billNo?.trim();
    if (!billAmounts[key] || rGross > billAmounts[key]) {
      billAmounts[key] = rGross;
    }
  }

  // 2. Calculate cumulative BEFORE current bill
  let oldCumulative = 0;
  for (const gross of Object.values(billAmounts)) {
    oldCumulative += gross;
  }

  // 3. Fold current bill into the SAME deduplication map
  const currentKey = billNo;
  if (!billAmounts[currentKey] || thisGross > billAmounts[currentKey]) {
    billAmounts[currentKey] = thisGross;
  }

  // 4. Calculate cumulative AFTER current bill
  let newCumulative = 0;
  for (const gross of Object.values(billAmounts)) {
    newCumulative += gross;
  }

  // 5. TDS logic on the TRUE aggregate
  const AR = newCumulative;
  const TDS_THRESHOLD = 5000000;
  const BE = AR - TDS_THRESHOLD;

  // Only the actual increase caused by this entry is taxable
  const AP = newCumulative - oldCumulative;

  let tdsBase = 0;
  if (BE <= 0) {
    tdsBase = 0;
  } else if (AP < BE) {
    tdsBase = AP;
  } else {
    tdsBase = BE;
  }

  return tdsBase <= 0 ? 0 : Math.round(tdsBase * 0.1 / 100);
}

// Shared CSV downloader. headers = array of strings; rows = array of arrays (cells).
// Numbers export plain (no ₹/commas) so Excel can sum them.

function downloadCSV(filename, headers, rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [];
  lines.push(headers.map(esc).join(","));
  rows.forEach(r => lines.push(r.map(esc).join(",")));
  const csv = lines.join("\r\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const fmtDisplayDate = (d) => {
  if (!d) return "";
  const p = String(d).split('-');
  if (p.length === 3 && p[0].length === 4) return `${p[2]}-${p[1]}-${p[0]}`;
  return d;
};

function calcAll(f, autoTDS = 0, cdRule = "standard") {
  const H = parseFloat(f.rate) || 0;
  const I = parseFloat(f.billQty) || 0;
  const J = parseFloat(f.receiveQty) || 0;
  const L = parseFloat(f.halfKgValue) || 0;
  const G = Math.round((parseFloat(f.gunnyWeight) || 0) * 1000) / 1000;   // ← 1000 for 3 decimals
  const P = parseFloat(f.cdPct) || 0;
  const R = parseFloat(f.qualityClaim) || 0;
  const S = parseFloat(f.hammali) || 0;
  const T = parseFloat(f.freight) || 0;
  const U = parseFloat(f.others) || 0;
  const MT = parseFloat(f.mandiTax) || 0;
  const DE = parseFloat(f.driverExpense) || 0;
  const W = parseFloat(f.brokerageRate) || 0;
  const Y = autoTDS;
  const AA = parseFloat(f.bankAmt1) || 0;
  const AD = parseFloat(f.bankAmt2) || 0;
  const AG = parseFloat(f.bankAmt3) || 0;

  // SPOT / ADAT bill: shortage and quality claim are NOT deducted (pay on Bill Qty; claim stays
  // saved for Sales auto-populate but isn't subtracted). Everything else unchanged.
  const spot = !!f.isSpot || !!f.isAdat;
  const K = Math.round((I - J) * 100) / 100;
  const M = Math.round((L * J / 100) * 100) / 100;
  const N = Math.round(((spot ? I : J) - M - G) * 100) / 100;
  const O = Math.round(N * H);
  const Q = cdRule === "gross"
    ? Math.round(P * J * H / 100)
    : Math.round(((J * H) - R) * P / 100);
  const V = Math.round(O - Q - (spot ? 0 : R) - S - T - MT - DE + U);
  const X = f.brokerageAmt ? (parseFloat(f.brokerageAmt) || 0) : Math.round(W * J);
  const Z = Math.round(V - X - Y);
  const AJ = Z - AA - AD - AG;
  const AK = Math.round(I * H);

 return { shortage: K, halfKgQty: M, gunnyDeduct: G, netQty: N, netAmt1: O, cdAmt: Q, netAmt: V, brokerageAmt: X, tds: Y, finalAmt: Z, balance: AJ, partyBillAmt: AK };
}

// Compute the surplus-distribution plan for a linked cluster.
// Pure — no writes. Returns { ok, error, source, entries, summary } where
// entries = [{ refNo, slot, amount, bankName, bankDate }] to be written.
function computeAdjustPlan(cluster, sourceRefNo) {
  const clean = (r) => ({
    ...r,
    _finalAmt: parseFloat(r._finalAmt) || 0,
    a1: parseFloat(r.bankAmt1) || 0, a2: parseFloat(r.bankAmt2) || 0, a3: parseFloat(r.bankAmt3) || 0,
  });

  const members = cluster.map(clean);
  const source = members.find(m => m.refNo === sourceRefNo);
  if (!source) return { ok: false, error: "Source ref not found in cluster" };

  // Source surplus = payments − owed (only positive means overpaid)
  const sourcePaid = source.a1 + source.a2 + source.a3;
  let surplus = sourcePaid - source._finalAmt;
  if (surplus <= 0) return { ok: false, error: "No surplus on this ref" };

  // First empty slot (1/2/3) on a member, or 0 if none
  const emptySlot = (m) => (m.a1 === 0 ? 1 : m.a2 === 0 ? 2 : m.a3 === 0 ? 3 : 0);

  // Original payment date = the source slot that holds the real (positive) payment.
  // Use the first positive slot's date.
  const srcDate = source.a1 > 0 ? source.bankDate1 : source.a2 > 0 ? source.bankDate2 : source.bankDate3;

  // Receivers = other members with pending > 0, in numeric refNo order
  const parseRef = (ref) => {
    const s = String(ref || "").trim();
    const m = s.match(/^(\d+)(.*)$/);
    return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
  };
  // Real payments only — ADJUST: entries are virtual, not actual money received
const realPaid = (m) => [1,2,3].reduce((s, i) =>
  s + ((m[`bankName${i}`] || "").startsWith("ADJUST:")
        ? 0
        : (parseFloat(m[`bankAmt${i}`]) || 0)), 0);
const receivers = members
  .filter(m => m.refNo !== sourceRefNo)
  .map(m => ({ m, pending: m._finalAmt - realPaid(m) }))
    .filter(x => x.pending > 0)
    .sort((a, b) => {
      const pa = parseRef(a.m.refNo), pb = parseRef(b.m.refNo);
      return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
    });

  if (receivers.length === 0) return { ok: false, error: "No linked refs with pending balance to receive the surplus" };

  const entries = [];
  let remaining = surplus;
  const totalToDistribute = receivers.reduce((s, x) => s + x.pending, 0);
  const distributable = Math.min(surplus, totalToDistribute);

  for (const { m, pending } of receivers) {
    if (remaining <= 0) break;
    const take = Math.min(pending, remaining);
    const slot = emptySlot(m);
    if (slot === 0) return { ok: false, error: `Ref ${m.refNo} has no empty slot — cannot distribute` };
    entries.push({ refNo: m.refNo, slot, amount: take, bankName: `ADJUST:${sourceRefNo}`, bankDate: srcDate });
    remaining -= take;
  }

  // Source out-entry: negative of what was actually distributed
  const outSlot = emptySlot(source);
  if (outSlot === 0) return { ok: false, error: `Source ref ${sourceRefNo} has no empty slot for the adjustment` };
  // bankName on source lists the first receiver (or a generic tag if multiple)
  const firstReceiver = entries[0]?.refNo || "";
  entries.push({ refNo: sourceRefNo, slot: outSlot, amount: -distributable, bankName: `ADJUST:${firstReceiver}`, bankDate: srcDate });

  const summary = {
    source: sourceRefNo,
    surplus,
    distributed: distributable,
    leftover: surplus - distributable, // surplus that couldn't be placed (receivers didn't need it all)
    lines: entries.map(e => `${e.refNo}: slot ${e.slot} = ${e.amount >= 0 ? "+" : ""}${e.amount}`)
  };

  return { ok: true, source: sourceRefNo, entries, summary };
}


// Recompute purchase TDS + calcAll (with correct cdRule) for every bill of the
// affected parties, against the full record set. Persists per `mode`:
//   "all"     → save every affected bill
//   "changed" → save only bills whose _tds changed (fast, no lag)
// Returns { ok, records } — the updated full array so state stays in sync.
async function recomputePartiesTDS(affectedParties, fullRecords, claimRules, mode = "changed", financialYear) {
  const partySet = new Set((affectedParties || []).map(p => (p || "").trim()).filter(Boolean));
  if (partySet.size === 0) return { ok: true, records: fullRecords };

  const updated = [...fullRecords];

  for (let i = 0; i < updated.length; i++) {
    const bill = updated[i];
    if (!partySet.has((bill.partyName || "").trim())) continue;

    const tds = bill.partyName ? calcTDS(bill, updated) : 0;
    const cdRule = claimRules.find(r => r.partyName === bill.deliveryAt)?.cdRule || "standard";
    const c = calcAll(bill, tds, cdRule);
    const rec = {
      ...bill,
      _tds: tds, _cdRule: cdRule, _shortage: c.shortage, _halfKgQty: c.halfKgQty,
      _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt,
      _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance
    };

    const tdsChanged = Math.round(parseFloat(bill._tds) || 0) !== Math.round(tds);

    // Always update in-memory so the returned array is correct
    updated[i] = rec;

    // Persist based on mode
    if (mode === "all" || tdsChanged) {
  const ok = await upsertRecord(rec, financialYear);
      if (!ok) return { ok: false, records: fullRecords };
    }
  }

  return { ok: true, records: updated };
}

function calculateSalesFields(record) {
  const parseDate = (dateStr) => {
    if (!dateStr) return null;
    if (dateStr.includes('-') && dateStr.split('-')[0].length === 4) {
      return new Date(dateStr);
    }
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const [day, month, year] = parts;
      const d = parseInt(day, 10);
      const m = parseInt(month, 10);
      const y = parseInt(year, 10);
      if (isNaN(d) || isNaN(m) || isNaN(y) || d < 1 || d > 31 || m < 1 || m > 12) {
        return null;
      }
      return new Date(y, m - 1, d);
    }
    return null;
  };

  const qty = parseFloat(record.qty) || 0;
  const rate = parseFloat(record.rate) || 0;
  const receivedWeight = parseFloat(record.receivedWeight) || 0;
  const claimPct = parseFloat(record.claimPct) || 0;
  const cdPct = parseFloat(record.cdPct) || 0;
  const tdsReceived = parseFloat(record.tdsReceived) || 0;
  const bankPmt1 = parseFloat(record.bankPmt1) || 0;
  const bankPmt2 = parseFloat(record.bankPmt2) || 0;
  const bankPmt3 = parseFloat(record.bankPmt3) || 0;

 const grossAmt = Math.round(qty * rate);
const shortage = qty - receivedWeight;
const shortageAmount = Math.round(shortage * rate);
const gunnyWeight = parseFloat(record.gunnyWeight) || 0;
const gunnyAmount = Math.round(gunnyWeight * rate);
const claim = parseFloat(record.claim) || 0;
  const cdRule = record.cdRule || "standard";
  const storedCd = parseFloat(record.cd);

  // Honour a manually-entered CD; otherwise derive it from CD%
  const cd = (!isNaN(storedCd) && storedCd !== 0)
    ? storedCd
    : (cdRule === "gross"
        ? Math.round((receivedWeight * rate) * cdPct / 100)
        : Math.round(((receivedWeight * rate) - claim) * cdPct / 100));

  const netAmt = grossAmt - shortageAmount - claim - cd - tdsReceived - gunnyAmount;
  const totalPaid = bankPmt1 + bankPmt2 + bankPmt3;
  const bankCharges = parseFloat(record.bankCharges) || 0;
  const pendingAmt = netAmt - totalPaid - bankCharges;

  let days = 0;
  const billDate = parseDate(record.date);
  if (!billDate) {
    console.warn("Invalid bill date:", record.date);
    days = 0;
  } else {
    billDate.setHours(0, 0, 0, 0);
    const date1 = record.bankDate1 ? parseDate(record.bankDate1) : null;
    const date2 = record.bankDate2 ? parseDate(record.bankDate2) : null;
    const date3 = record.bankDate3 ? parseDate(record.bankDate3) : null;
    if (date1) date1.setHours(0, 0, 0, 0);
    if (date2) date2.setHours(0, 0, 0, 0);
    if (date3) date3.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let totalDays = 0;
    let paymentsFound = false;
    if (date1 && bankPmt1 > 0) {
      paymentsFound = true;
      const diffMs = date1 - billDate;
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      totalDays += bankPmt1 * diffDays;
    }
    if (date2 && bankPmt2 > 0) {
      paymentsFound = true;
      const diffMs = date2 - billDate;
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      totalDays += bankPmt2 * diffDays;
    }
    if (date3 && bankPmt3 > 0) {
      paymentsFound = true;
      const diffMs = date3 - billDate;
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      totalDays += bankPmt3 * diffDays;
    }
    if (paymentsFound && totalPaid > 0) {
      days = Math.round(totalDays / totalPaid);
    } else {
      const diffMs = today - billDate;
      days = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    }
    if (isNaN(days)) {
      days = 0;
    }
  }

  return {
    ...record,
    shortage: Math.round(shortage * 100) / 100,
    shortageAmount: Math.round(shortageAmount),
      gunnyWeight: gunnyWeight,
     gunnyAmount: gunnyAmount,
    claim: claim,
    cd: cd,
   netAmt: netAmt,
    bankCharges: bankCharges,
pendingAmt: pendingAmt,
    days: days
  };
}

// ── Bank charges by slab (per party rule) ──────────────────────────────
// Slabs are stored like [{ upto: 100000, charge: 5 }, ..., { upto: null, charge: 47 }]
// "upto" is inclusive; upto: null means "above the last limit".
function parseBankChargeSlabs(text) {
  const t = String(text || "").trim();
  if (!t) return [];
  const slabs = [];
  for (const part of t.split(",")) {
    const m = part.trim().match(/^(above|\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/i);
    if (!m) return null;
    slabs.push({ upto: m[1].toLowerCase() === "above" ? null : parseFloat(m[1]), charge: parseFloat(m[2]) });
  }
  const limits = slabs.filter(x => x.upto !== null).map(x => x.upto);
  if (slabs.filter(x => x.upto === null).length > 1) return null;
  for (let i = 1; i < limits.length; i++) if (limits[i] <= limits[i - 1]) return null;
  if (slabs.findIndex(x => x.upto === null) !== -1 && slabs[slabs.length - 1].upto !== null) return null;
  return slabs;
}
function formatBankChargeSlabs(slabs) {
  return (slabs || []).map(x => `${x.upto === null ? "above" : x.upto}:${x.charge}`).join(", ");
}
function bankChargeFromSlabs(slabs, netAmt) {
  if (!slabs || !slabs.length || !(netAmt > 0)) return 0;
  for (const x of slabs) if (x.upto === null || netAmt <= x.upto) return x.charge;
  return 0;
}

const WORKING_COLS = [
  { label: "Ref No", w: 70, align: "left" },
  { label: "Date", w: 80, align: "left" },
  { label: "Party", w: 120, align: "left" },
  { label: "Broker", w: 100, align: "left" },
  { label: "Item", w: 100, align: "left" },
  { label: "Qty", w: 60, align: "right" },
  { label: "Rate", w: 60, align: "right" },
  { label: "Rec Weight", w: 80, align: "right" },
  { label: "Shortage", w: 70, align: "right" },
  { label: "Shortage Amt", w: 80, align: "right" },
  { label: "Gunny Wt", w: 70, align: "right" },
  { label: "Gunny Amt", w: 80, align: "right" },
  { label: "Claim %", w: 70, align: "right" },
  { label: "Claim", w: 70, align: "right" },
  { label: "CD %", w: 60, align: "right" },
  { label: "CD", w: 70, align: "right" },
  { label: "TDS", w: 80, align: "right" },
  { label: "Net Amt", w: 80, align: "right" },
  { label: "Bk Date 1", w: 80, align: "left" },
  { label: "Bk Pmt 1", w: 70, align: "right" },
  { label: "Bk Date 2", w: 80, align: "left" },
  { label: "Bk Pmt 2", w: 70, align: "right" },
  { label: "Bk Date 3", w: 80, align: "left" },
  { label: "Bk Pmt 3", w: 70, align: "right" },
  { label: "Bank Chg", w: 70, align: "right" },
  { label: "Pending", w: 80, align: "right" },
  { label: "Days", w: 60, align: "right" },
    { label: "Fix", align: "center" },
];
const WORKING_TABLE_WIDTH = WORKING_COLS.reduce((s, c) => s + c.w, 0);

const WORKING_TABLE_COMPONENTS = {
  Table: ({ children, style, ...rest }) => (
    <table {...rest} style={{ ...style, width: "100%", minWidth: WORKING_TABLE_WIDTH, fontSize: 10, borderCollapse: "separate", borderSpacing: 0, tableLayout: "fixed" }}>
      <colgroup>{WORKING_COLS.map((c, i) => <col key={i} style={{ width: c.w }} />)}</colgroup>
      {children}
    </table>
  ),
  TableRow: ({ style, ...props }) => {
    const i = props["data-index"];
    return <tr {...props} style={{ ...style, borderBottom: "1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
  },
};

  const calculateTdsFromRule = (rule, receivedWeight, rate, claim = 0, cd = 0, tdsBase = 'gross') => {
  if (rule === "manual") return 0;
  
  let baseAmt = receivedWeight * rate;  // gross
  if (tdsBase === "net") {
    baseAmt = Math.max(0, baseAmt - claim - cd);  // after deductions
  }
  
  if (rule === "all-bills") {
    return Math.round((baseAmt * 0.1) / 100);
  }
  return 0;
};
  

  const SalesWorkingCells = React.memo(function SalesWorkingCells({ rec, onUpdate, onSave, claimRules }) {
  const calculated = calculateSalesFields(rec);

  // Bank charges: if the party has slabs, keep the charge in step with Net Amt.
  // Empty or a slab value = automatic; any other typed value = manual and is left alone.
  const bankSlabs = claimRules?.find(r => r.partyName === rec.partyName)?.bankChargeSlabs || [];
  const slabCharges = new Set(bankSlabs.map(x => x.charge));
  const autoBankCharge = (record) => bankChargeFromSlabs(bankSlabs, calculateSalesFields({ ...record, bankCharges: 0 }).netAmt);
  const isBankChargeAuto = (v) => v === "" || v === null || v === undefined || slabCharges.has(Number(v));
  const save = (patch) => {
    if (bankSlabs.length && isBankChargeAuto(patch.bankCharges)) patch = { ...patch, bankCharges: autoBankCharge(patch) };
    onSave(patch);
  };
    
  const getAutoTds = (record) => {
    const matchedRule = claimRules?.find(r => r.partyName === record.partyName);
    const rule = matchedRule?.tdsRule || "manual";
    if (rule === "manual") return null;
    const tdsBase = matchedRule?.tdsBase || "gross";
    const claim = parseFloat(record.claim) || 0;
    const cd = parseFloat(record.cd) || 0;
    return calculateTdsFromRule(rule, record.receivedWeight, record.rate, claim, cd, tdsBase);
  };

  // true = user explicitly typed in the TDS field; false = auto-calc mode
  const tdsManualRef = useRef(false);

  
  
  const isTdsAuto = (record) => {
    if (record.tdsReceived === "" || record.tdsReceived === null || record.tdsReceived === undefined) return true;
    const auto = getAutoTds(record);
    if (auto === null) return false;
    return Math.abs(parseFloat(record.tdsReceived) - auto) < 0.01;
  };
  const editStyle = { width:"100%", padding:"2px 4px", background:"var(--ik-panel2)", border:"1px solid var(--ik-border)", borderRadius:3, color:"var(--ik-text2)", fontSize:10 };
  const tdEdit = { padding:"3px 3px", borderRight:"1px solid var(--ik-border)" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };

  return (
    <>
      <td style={tdL}>{rec.refNo}</td>
      <td style={tdL}>{fmtDisplayDate(rec.date)}</td>
      <td style={tdL}>{rec.partyName}</td>
      <td style={tdL}>{rec.broker}</td>
      <td style={tdL}>{rec.itemName}</td>
      <td style={tdEdit}>
  <input type="number" step="0.001" value={rec.qty}
    onChange={(e) => onUpdate({ ...rec, qty: parseFloat(e.target.value) || 0 })}
    onBlur={() => save({ ...rec, qty: rec.qty })}
    style={editStyle} />
</td>

<td style={tdEdit}>
  <input type="number" step="0.01" value={rec.rate}
    onChange={(e) => onUpdate({ ...rec, rate: parseFloat(e.target.value) || 0 })}
    onBlur={() => {
      const patch = { ...rec, rate: rec.rate };
      if (!tdsManualRef.current) {
        const autoTds = getAutoTds(rec);
        if (autoTds !== null) patch.tdsReceived = autoTds;
      }
      save(patch);
    }}
    style={editStyle} />
</td>

          <td style={tdEdit}>
        <input type="number" value={rec.receivedWeight}
          onChange={(e) => onUpdate({ ...rec, receivedWeight: parseFloat(e.target.value) || 0 })}
          onBlur={() => {
            const patch = { ...rec };
            if (!tdsManualRef.current) {
              const autoTds = getAutoTds(rec);
              if (autoTds !== null) patch.tdsReceived = autoTds;
            }
            save(patch);
          }}
          style={editStyle} />
      </td>

      <td style={tdR}>{calculated.shortage.toFixed(2)}</td>
      <td style={tdR}>₹{calculated.shortageAmount}</td>
    
    <td style={tdEdit}>
  <input type="number" step="0.001" value={rec.gunnyWeight || 0}
    onChange={(e) => onUpdate({ ...rec, gunnyWeight: parseFloat(e.target.value) || 0 })}
    onBlur={() => save({ ...rec, gunnyWeight: rec.gunnyWeight })}
    style={editStyle} />
</td>
<td style={tdR}>₹{calculated.gunnyAmount}</td>

 <td style={tdEdit}>
  <input type="number" step="0.01" value={rec.claimPct}
    onChange={(e) => {
      const claimPct = parseFloat(e.target.value) || 0;
      const claim = Math.round((rec.receivedWeight * rec.rate * claimPct) / 100);
      onUpdate({ ...rec, claimPct, claim });
    }}
    onBlur={() => {
      const patch = { ...rec, claimPct: rec.claimPct, claim: rec.claim };
      if (!tdsManualRef.current) {
        const autoTds = getAutoTds(rec);
        if (autoTds !== null) patch.tdsReceived = autoTds;
      }
      save(patch);
    }}
    style={editStyle} />
</td>

  <td style={tdEdit}>
  <input type="number" value={rec.claim}
    onChange={(e) => {
      const claim = parseFloat(e.target.value) || 0;
      const claimPct = rec.receivedWeight > 0 ? (claim * 100) / (rec.rate * rec.receivedWeight) : 0;
      onUpdate({ ...rec, claim, claimPct: parseFloat(claimPct.toFixed(2)) });
    }}
    onBlur={() => {
      const patch = { ...rec, claim: rec.claim, claimPct: rec.claimPct };
      if (!tdsManualRef.current) {
        const autoTds = getAutoTds(rec);
        if (autoTds !== null) patch.tdsReceived = autoTds;
      }
      save(patch);
    }}
    style={editStyle} />
</td>

    <td style={tdEdit}>
  <input type="number" step="0.01" value={rec.cdPct}
    onChange={(e) => {
      const cdPct = parseFloat(e.target.value) || 0;
      const cd = Math.round((rec.rate * rec.receivedWeight * cdPct) / 100);
      onUpdate({ ...rec, cdPct, cd });
    }}
    onBlur={() => {
      const patch = { ...rec, cdPct: rec.cdPct, cd: rec.cd };
      if (!tdsManualRef.current) {
        const autoTds = getAutoTds(rec);
        if (autoTds !== null) patch.tdsReceived = autoTds;
      }
      save(patch);
    }}
    style={editStyle} />
</td>
     
 <td style={tdEdit}>
  <input type="number" value={rec.cd}
    onChange={(e) => {
      const cd = parseFloat(e.target.value) || 0;
      const cdPct = rec.receivedWeight > 0 ? (cd * 100) / (rec.rate * rec.receivedWeight) : 0;
      onUpdate({ ...rec, cd, cdPct: parseFloat(cdPct.toFixed(2)) });
    }}
    onBlur={() => {
      const patch = { ...rec, cd: rec.cd, cdPct: rec.cdPct };
      if (!tdsManualRef.current) {
        const autoTds = getAutoTds(rec);
        if (autoTds !== null) patch.tdsReceived = autoTds;
      }
      save(patch);
    }}
    style={editStyle} />
</td>
      
<td style={tdEdit}>
  <input
    type="number"
    value={rec.tdsReceived}
    onChange={(e) => {
      const val = e.target.value;
      if (val !== "") tdsManualRef.current = true;   // user typed = manual mode
      onUpdate({ ...rec, tdsReceived: val === "" ? "" : parseFloat(val) || 0 });
    }}
    onBlur={() => {
      console.log('TDS BLUR - party:', rec.partyName, 'tdsReceived:', rec.tdsReceived);
      
      if (rec.tdsReceived === "" || rec.tdsReceived === null || rec.tdsReceived === undefined) {
        tdsManualRef.current = false;                  // cleared = back to auto
        const matchedRule = claimRules?.find(r => r.partyName === rec.partyName);
        const rule = matchedRule?.tdsRule || "manual";
        const tdsBase = matchedRule?.tdsBase || "gross";
        const claim = rec.claim || 0;
        const cd = rec.cd || 0;
        
        console.log('RULE:', rule, 'TDS BASE:', tdsBase, 'CLAIM:', claim, 'CD:', cd);
        
        const autoTds = calculateTdsFromRule(rule, rec.receivedWeight, rec.rate, claim, cd, tdsBase);
        console.log('CALCULATED TDS:', autoTds);
        
        save({ ...rec, tdsReceived: autoTds });
      } else {
        save({ ...rec, tdsReceived: parseFloat(rec.tdsReceived) || 0 });
      }
    }}
    style={editStyle}
  />
</td>

      <td style={tdR}>₹{calculated.netAmt}</td>
{/* 6. BANK DATE 1 */}
<td style={tdEdit}>
  <input type="date" value={rec.bankDate1}
    onChange={(e) => onUpdate({ ...rec, bankDate1: e.target.value })}
    onBlur={() => onSave({ ...rec, bankDate1: rec.bankDate1 })}
    style={editStyle} />
</td>

{/* 7. BANK PMT 1 */}
<td style={tdEdit}>
  <input type="number" value={rec.bankPmt1}
    onChange={(e) => onUpdate({ ...rec, bankPmt1: parseFloat(e.target.value) || 0 })}
    onBlur={() => onSave({ ...rec, bankPmt1: rec.bankPmt1 })}
    style={editStyle} />
</td>

{/* 8. BANK DATE 2 */}
<td style={tdEdit}>
  <input type="date" value={rec.bankDate2}
    onChange={(e) => onUpdate({ ...rec, bankDate2: e.target.value })}
    onBlur={() => onSave({ ...rec, bankDate2: rec.bankDate2 })}
    style={editStyle} />
</td>

{/* 9. BANK PMT 2 */}
<td style={tdEdit}>
  <input type="number" value={rec.bankPmt2}
    onChange={(e) => onUpdate({ ...rec, bankPmt2: parseFloat(e.target.value) || 0 })}
    onBlur={() => onSave({ ...rec, bankPmt2: rec.bankPmt2 })}
    style={editStyle} />
</td>

{/* 10. BANK DATE 3 */}
<td style={tdEdit}>
  <input type="date" value={rec.bankDate3}
    onChange={(e) => onUpdate({ ...rec, bankDate3: e.target.value })}
    onBlur={() => onSave({ ...rec, bankDate3: rec.bankDate3 })}
    style={editStyle} />
</td>

{/* 11. BANK PMT 3 */}
<td style={tdEdit}>
  <input type="number" value={rec.bankPmt3}
    onChange={(e) => onUpdate({ ...rec, bankPmt3: parseFloat(e.target.value) || 0 })}
    onBlur={() => onSave({ ...rec, bankPmt3: rec.bankPmt3 })}
    style={editStyle} />
</td>

{/* 12. BANK CHARGES */}
<td style={tdEdit}>
  <input type="number" step="0.01" value={rec.bankCharges ?? ""}
    placeholder={bankSlabs.length ? "auto" : ""}
    title={bankSlabs.length ? "Auto from party slab. Clear the cell to go back to auto." : ""}
    onChange={(e) => onUpdate({ ...rec, bankCharges: e.target.value === "" ? "" : (parseFloat(e.target.value) || 0) })}
    onBlur={() => {
      if (rec.bankCharges === "" || rec.bankCharges === null || rec.bankCharges === undefined) {
        onSave({ ...rec, bankCharges: bankSlabs.length ? autoBankCharge(rec) : "" });
      } else {
        onSave({ ...rec, bankCharges: parseFloat(rec.bankCharges) || 0 });
      }
    }}
    style={editStyle} />
</td>
      <td style={tdR}>₹{calculated.pendingAmt}</td>
      <td style={{ padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap" }}>{calculated.days}</td>
          
<td style={{ padding:"3px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
  {(() => {
    const pending = parseFloat(calculated.pendingAmt) || 0;
    
    // Guard: only show if at least one bank payment exists
    const hasAnyPayment = (parseFloat(rec.bankPmt1) || 0) > 0
                         || (parseFloat(rec.bankPmt2) || 0) > 0
                         || (parseFloat(rec.bankPmt3) || 0) > 0;

    if (Math.abs(pending) < 0.01 || !hasAnyPayment) return null;

    return (
      <button
    onClick={() => {
  // Iteratively absorb pending into claim until net is zero,
  // recalculating auto-TDS each time so it converges in one click.
  let workingRec = { ...rec };
  let workingCalc = calculated;

  for (let i = 0; i < 5; i++) {
    const pending = parseFloat(workingCalc.pendingAmt) || 0;
    if (Math.abs(pending) < 0.01) break;

    const adjustedClaim = (parseFloat(workingRec.claim) || 0) + pending;
    let patch = { ...workingRec, claim: parseFloat(adjustedClaim.toFixed(2)) };

    // Recalculate auto-TDS on the updated claim (unless user typed TDS manually)
    if (!tdsManualRef.current) {
      const autoTds = getAutoTds(patch);
      if (autoTds !== null) patch.tdsReceived = autoTds;
    }

    // Check if pending is now resolved
    const newCalc = calculateSalesFields(patch);
    if (Math.abs(newCalc.pendingAmt) < 0.01) {
      onSave(patch);
      return;
    }

    // Otherwise continue iterating with the new state
    workingRec = patch;
    workingCalc = newCalc;
  }

  // Save final converged state
  onSave(workingRec);
}}
        title={`Pending mismatch: ₹${pending.toFixed(2)}. Click to absorb into claim.`}
        style={{
          background: pending > 0 ? "var(--ik-amber)" : "#10b981",
          border: "none",
          borderRadius: 4,
          padding: "4px 8px",
          color: "#fff",
          fontSize: 11,
          fontWeight: 700,
          cursor: "pointer"
        }}
      >
        {pending > 0 ? `Adj +₹${pending.toFixed(2)}` : `Adj -₹${Math.abs(pending).toFixed(2)}`}
      </button>
    );
  })()}
</td>      
    </>
  );
});

const DataTableRow = React.memo(function DataTableRow({ rec, visibleKeys, fmt, fmtDate, getLinkedBankStatus, onToggleSpotAdat }) {
  return (
    <>
      {visibleKeys.map(k => (
        k === "_bankLinked" ? (
          <td key={k} style={{ padding:"6px 6px", fontWeight:700, color: getLinkedBankStatus(rec.refNo).includes("✓") ? "var(--ik-green)" : "var(--ik-red)", textAlign:"center", whiteSpace:"nowrap" }}>
            {getLinkedBankStatus(rec.refNo)}
          </td>
        ) : (
          <td key={k} style={{ padding:"6px 6px", color:"var(--ik-text2)", textAlign: k.includes("Qty") || k.includes("Rate") || k.includes("Amt") || k.includes("Balance") || k.includes("TDS") ? "right" : "left", whiteSpace:"nowrap" }}>
            {(() => {
              // SPOT bill: shortage and claim are not deducted → show them blank
              const noDeduct = rec.isSpot || rec.isAdat;
              if (noDeduct && (k === "_shortage" || k === "qualityClaim")) return "";
              if (noDeduct && k === "receiveQty") return rec.billQty || "";   // spot/adat: show Bill Qty as received
              const val = rec[k];
              // GUARD: Any object (including null) gets "✓" — prevents crash
              if (val !== null && typeof val === "object") return "✓";
              if (val === null) return "";
              if (k.includes("Amt") || k.includes("Balance") || k.includes("TDS")) {
                return (k === "_balance" 
                  ? (val !== undefined && val !== "" ? fmt(val) : "0") 
                  : (val !== undefined && val !== "" ? "₹" + fmt(val) : ""));
              }
              if (k.includes("Date")) {
                return fmtDate(val);
              }
              if (k === "refNo") {
                // Quick SPOT / ADAT ticks right on the Data row
                const tick = (key, label) => (
                  <label key={key} title={`Mark as ${label} (no shortage / claim deduction)`} onClick={e => e.stopPropagation()}
                    style={{ display:"inline-flex", alignItems:"center", gap:2, marginLeft:6, fontSize:9, fontWeight:800, cursor:"pointer",
                      color: rec[key] ? "var(--ik-amber)" : "var(--ik-muted)" }}>
                    <input type="checkbox" checked={!!rec[key]} onChange={() => onToggleSpotAdat && onToggleSpotAdat(rec, key)} style={{ width:12, height:12, margin:0, cursor:"pointer" }} />
                    {label}
                  </label>
                );
                return <>{val}{tick("isSpot", "SPOT")}{tick("isAdat", "ADAT")}</>;
              }
              return val || "";
            })()}
          </td>
        )
      ))}
    </>
  );
});


const PmtTableRow = React.memo(function PmtTableRow({ rec, visibleKeys, fmt, fmtDate }) {
  return (
    <>
      {visibleKeys.map(k => (
        <td key={k} style={{
          padding:"6px 6px",
          color:"var(--ik-text2)",
          textAlign: k.includes("Amt") || k.includes("Balance") ? "right" : "left",
          whiteSpace:"nowrap",
          borderRight:"1px solid var(--ik-border)"
        }}>
          {k.includes("Amt") || k.includes("Balance")
            ? "₹ " + (k === "_balance" ? "0" : fmt(rec[k]))
            : k.includes("Date")
            ? fmtDate(rec[k])
            : (rec[k] || "")}
        </td>
      ))}
    </>
  );
});

const FLASH_COLS = [
  { key:"refNo",      label:"Ref No",       align:"left",  w:70  },
  { key:"date",       label:"Date",         align:"left",  w:80  },
  { key:"partyName",  label:"Party Name",   align:"left",  w:120 },
  { key:"broker",     label:"Broker",       align:"left",  w:100 },
  { key:"itemName",   label:"Item Name",    align:"left",  w:100 },
  { key:"poNo",       label:"PO No",        align:"left",  w:80  },
  { key:"truckNo",    label:"Truck No",     align:"left",  w:80  },
  { key:"qty",        label:"Qty",          align:"right", w:60  },
  { key:"rate",       label:"Rate",         align:"right", w:60  },
  { key:"netBillAmt", label:"Net Bill Amt", align:"right", w:100 },
];
const FLASH_TABLE_WIDTH = FLASH_COLS.reduce((s, c) => s + c.w, 0);

const FLASH_TABLE_COMPONENTS = {
  Table: ({ children, style, ...rest }) => (
    <table {...rest} style={{ ...style, width:"100%", minWidth:FLASH_TABLE_WIDTH, fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
      <colgroup>{FLASH_COLS.map((c, i) => <col key={i} style={{ width:c.w }} />)}</colgroup>
      {children}
    </table>
  ),
  TableRow: ({ style, ...props }) => {
    const i = props["data-index"];
    return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
  },
};

const FlashTableRow = React.memo(function FlashTableRow({ rec }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  return (
    <>
      <td style={tdL}>{rec.refNo}</td>
      <td style={tdL}>{fmtDisplayDate(rec.date)}</td>
      <td style={tdL}>{rec.partyName}</td>
      <td style={tdL}>{rec.broker}</td>
      <td style={tdL}>{rec.itemName}</td>
      <td style={tdL}>{rec.poNo}</td>
      <td style={tdL}>{rec.truckNo}</td>
      <td style={tdR}>{rec.qty}</td>
      <td style={tdR}>₹{rec.rate}</td>
      <td style={{ ...tdR, borderRight:"none" }}>₹{rec.netBillAmt.toLocaleString()}</td>
    </>
  );
});

const ReconcileAddRow = React.memo(function ReconcileAddRow({ rec, onAdd }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  return (
    <>
      <td style={tdL}>{rec.refNo}</td>
      <td style={tdL}>{fmtDisplayDate(rec.date)}</td>
      <td style={tdL}>{rec.partyName}</td>
      <td style={tdR}>{rec.qty}</td>
      <td style={tdR}>₹{rec.rate}</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <button
          onClick={() => onAdd(rec)}
          style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}
        >
          ➕ Add
        </button>
      </td>
    </>
  );
});

const ReconcileRemoveRow = React.memo(function ReconcileRemoveRow({ rec, onRemove }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  return (
    <>
      <td style={tdL}>{rec.refNo}</td>
      <td style={tdL}>{fmtDisplayDate(rec.date)}</td>
      <td style={tdL}>{rec.partyName}</td>
      <td style={tdR}>{rec.qty}</td>
      <td style={tdR}>₹{rec.rate}</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <button
          onClick={() => onRemove(rec)}
          style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}
        >
          ❌ Remove
        </button>
      </td>
    </>
  );
});

const RECONCILE_SIMPLE_COLS = [
  { label:"Ref No", w:70,  align:"left"  },
  { label:"Date",   w:80,  align:"left"  },
  { label:"Party",  w:120, align:"left"  },
  { label:"Qty",    w:60,  align:"right" },
  { label:"Rate",   w:60,  align:"right" },
  { label:"Action", w:80,  align:"center"},
];
const RECONCILE_SIMPLE_WIDTH = RECONCILE_SIMPLE_COLS.reduce((s, c) => s + c.w, 0);

const RECONCILE_SIMPLE_COMPONENTS = {
  Table: ({ children, style, ...rest }) => (
    <table {...rest} style={{ ...style, width:"100%", minWidth:RECONCILE_SIMPLE_WIDTH, fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
      <colgroup>{RECONCILE_SIMPLE_COLS.map((c, i) => <col key={i} style={{ width:c.w }} />)}</colgroup>
      {children}
    </table>
  ),
  TableRow: ({ style, ...props }) => {
    const i = props["data-index"];
    return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
  },
};

const RECONCILE_SIMPLE_HEADER = (
  <tr style={{ background:"var(--ik-panel)" }}>
    {RECONCILE_SIMPLE_COLS.map((c, i) => (
      <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < RECONCILE_SIMPLE_COLS.length - 1 ? "1px solid var(--ik-border)" : "none" }}>
        {c.label}
      </th>
    ))}
  </tr>
);

const PS_EXACT_COLS = [
  { label:"Ref No",      w:70,  align:"left",  side:"purchase" },
  { label:"Delivery At", w:120, align:"left",  side:"purchase" },
  { label:"Rec Qty",     w:80,  align:"right", side:"purchase" },
  { label:"Rate",        w:70,  align:"right", side:"purchase" },
  { label:"Claim",       w:80,  align:"right", side:"purchase" },
  { label:"Ref No",      w:70,  align:"left",  side:"sales"    },
  { label:"Party",       w:120, align:"left",  side:"sales"    },
  { label:"Qty",         w:60,  align:"right", side:"sales"    },
  { label:"Rate",        w:70,  align:"right", side:"sales"    },
  { label:"Action",      w:100, align:"center",side:"sales"    },
];
const PS_EXACT_WIDTH = PS_EXACT_COLS.reduce((s, c) => s + c.w, 0);

const PS_ORPHAN_PURCHASE_COLS = [
  { label:"Ref No",      w:70,  align:"left"  },
  { label:"Delivery At", w:120, align:"left"  },
  { label:"Rec Qty",     w:80,  align:"right" },
  { label:"Claim",       w:80,  align:"right" },
];
const PS_ORPHAN_PURCHASE_WIDTH = PS_ORPHAN_PURCHASE_COLS.reduce((s, c) => s + c.w, 0);

const PS_ORPHAN_SALES_COLS = [
  { label:"Ref No",  w:70,  align:"left"  },
  { label:"Party",   w:120, align:"left"  },
  { label:"Qty",     w:60,  align:"right" },
  { label:"Net Amt", w:80,  align:"right" },
  { label:"Action",  w:100, align:"center"},
];
const PS_ORPHAN_SALES_WIDTH = PS_ORPHAN_SALES_COLS.reduce((s, c) => s + c.w, 0);

const PS_MISMATCH_COLS = [
  { label:"Ref No",      w:70,  align:"left"  },
  { label:"Data Party",  w:120, align:"left"  },
  { label:"Sales Party", w:120, align:"left"  },
  { label:"Claim",       w:80,  align:"right" },
  { label:"Action",      w:120, align:"center"},
];
const PS_MISMATCH_WIDTH = PS_MISMATCH_COLS.reduce((s, c) => s + c.w, 0);

function makeTableComponents(width) {
  return {
    Table: ({ children, style, ...rest }) => (
      <table {...rest} style={{ ...style, width:"100%", minWidth:width, fontSize:9, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
        {children}
      </table>
    ),
    TableRow: ({ style, ...props }) => {
      const i = props["data-index"];
      return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
    },
  };
}

const PsExactRow = React.memo(function PsExactRow({ item, onLink }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdG = { padding:"6px 6px", color:"var(--ik-green)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdGR = { padding:"6px 6px", color:"var(--ik-green)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  return (
    <>
      <td style={{ ...tdL, fontWeight:600 }}>{item.purchase.refNo}</td>
      <td style={tdL}>{item.purchase.deliveryAt}</td>
      <td style={tdR}>{item.purchase.receiveQty || "-"}</td>
      <td style={tdR}>₹{item.purchase.rate || "-"}</td>
      <td style={{ ...tdR, borderRight:"2px solid var(--ik-border)", fontWeight:600 }}>₹{item.purchase.qualityClaim || "-"}</td>
      <td style={{ ...tdG, fontWeight:600 }}>{item.sales.refNo}</td>
      <td style={tdG}>{item.sales.partyName}</td>
      <td style={tdGR}>{item.sales.qty || "-"}</td>
      <td style={tdGR}>₹{item.sales.rate || "-"}</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <button onClick={() => onLink(item.purchase.refNo)} style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>✓ Link</button>
      </td>
    </>
  );
});

const PsMismatchRow = React.memo(function PsMismatchRow({ item, onUpdate }) {
  const tdY = { padding:"6px 6px", color:"var(--ik-amber)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  return (
    <>
      <td style={{ ...tdY, fontWeight:600 }}>{item.purchase.refNo}</td>
      <td style={tdY}>{item.purchase.deliveryAt}</td>
      <td style={{ ...tdY, background:"#f5950b22" }}>{item.sales.partyName}</td>
      <td style={{ ...tdY, textAlign:"right", fontWeight:600 }}>₹{item.purchase.qualityClaim || "-"}</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <button onClick={() => onUpdate(item.purchase.refNo, item.sales.partyName)} style={{ background:"var(--ik-blue)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>🔄 Update</button>
      </td>
    </>
  );
});

const PsOrphanPurchaseRow = React.memo(function PsOrphanPurchaseRow({ rec }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  return (
    <>
      <td style={{ ...tdL, fontWeight:600 }}>{rec.refNo}</td>
      <td style={tdL}>{rec.deliveryAt}</td>
      <td style={tdR}>{rec.receiveQty || "-"}</td>
      <td style={{ ...tdR, fontWeight:600 }}>₹{rec.qualityClaim || "-"}</td>
    </>
  );
});

const PsOrphanSalesRow = React.memo(function PsOrphanSalesRow({ rec, onIgnore }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const netAmt = calculateSalesFields(rec).netAmt;
  return (
    <>
      <td style={{ ...tdL, fontWeight:600 }}>{rec.refNo}</td>
      <td style={tdL}>{rec.partyName}</td>
      <td style={tdR}>{rec.qty || "-"}</td>
      <td style={tdR}>₹{netAmt.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <button onClick={() => onIgnore(rec.partyName)} style={{ background:"var(--ik-muted)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>🙈 Ignore</button>
      </td>
    </>
  );
});

const PsIgnoredRow = React.memo(function PsIgnoredRow({ party, count, onRemove }) {
  const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", fontWeight:600 };
  const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  return (
    <>
      <td style={tdL}>{party}</td>
      <td style={tdR}>{count} entries</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <button onClick={() => onRemove(party)} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>Remove</button>
      </td>
    </>
  );
});

const BANK_TRANS_COLS_PMT = [
  { label:"Date",       w:80,  align:"left"  },
  { label:"Narration",  w:200, align:"left"  },
  { label:"Chq/Ref",   w:80,  align:"left"  },
  { label:"Withdrawal", w:100, align:"right" },
  { label:"Ref No",     w:80,  align:"left"  },
  { label:"Party",      w:120, align:"left"  },
];
const BANK_TRANS_COLS_SALES = [
  { label:"Date",      w:80,  align:"left"  },
  { label:"Narration", w:200, align:"left"  },
  { label:"Chq/Ref",  w:80,  align:"left"  },
  { label:"Deposit",   w:100, align:"right" },
  { label:"Ref No",    w:80,  align:"left"  },
  { label:"Party",     w:120, align:"left"  },
];
const BANK_TRANS_WIDTH = BANK_TRANS_COLS_PMT.reduce((s, c) => s + c.w, 0);

const BANK_MAIN_COLS = [
  { key:"date",        label:"Date",        w:80,  align:"left"   },
  { key:"narration",   label:"Narration",   w:200, align:"left"   }, // width overridden by narrationWidth
  { key:"chqRef",      label:"Chq./Ref",    w:100, align:"left"   },
  { key:"valueDt",     label:"Value Dt",    w:80,  align:"left"   }, // label swaps to "Mode" for VASB
  { key:"withdrawal",  label:"Withdrawal",  w:100, align:"right"  },
  { key:"deposit",     label:"Deposit",     w:100, align:"right"  },
  { key:"cbBank",      label:"CB (Bank)",   w:120, align:"right"  },
  { key:"cbCalc",      label:"CB (Calc)",   w:120, align:"right"  },
  { key:"status",      label:"Status",      w:80,  align:"center" },
  { key:"refNo",       label:"REF NO",      w:80,  align:"center" },
  { key:"party",       label:"PARTY",       w:100, align:"left"   },
  { key:"action",      label:"ACTION",      w:80,  align:"center" },
];

const PMT_RIGHT_COLS = [
  { label:"REF NO",    w:70,  align:"left"  },
  { label:"PARTY",     w:100, align:"left"  },
  { label:"BILL DATE", w:80,  align:"left"  },
  { label:"BILL NO",   w:70,  align:"left"  },
  { label:"FINAL AMT", w:80,  align:"right" },
  { label:"SLOT 1 AMT",w:80,  align:"right" },
  { label:"SLOT 1 DT", w:80,  align:"left"  },
  { label:"SLOT 1 BK", w:70,  align:"left"  },
  { label:"SLOT 2 AMT",w:80,  align:"right" },
  { label:"SLOT 2 DT", w:80,  align:"left"  },
  { label:"SLOT 2 BK", w:70,  align:"left"  },
  { label:"SLOT 3 AMT",w:80,  align:"right" },
  { label:"SLOT 3 DT", w:80,  align:"left"  },
  { label:"SLOT 3 BK", w:70,  align:"left"  },
  { label:"BALANCE",   w:80,  align:"right" },
  { label:"ACTION",    w:70,  align:"center"},
];
const PMT_RIGHT_WIDTH = PMT_RIGHT_COLS.reduce((s, c) => s + c.w, 0);

const SALES_RIGHT_COLS = [
  { label:"Ref No",    w:70,  align:"left"  },
  { label:"Date",      w:80,  align:"left"  },
  { label:"Party",     w:120, align:"left"  },
  { label:"Net Amt",   w:100, align:"right" },
  { label:"Bk Date 1", w:80,  align:"left",  field:"bankDate1" },
  { label:"Slot 1 Amt",w:100, align:"right", field:"bankPmt1"  },
  { label:"PMT ID 1",  w:80,  align:"left",  field:"pmtId1"    },
  { label:"Bk Date 2", w:80,  align:"left",  field:"bankDate2" },
  { label:"Slot 2 Amt",w:100, align:"right", field:"bankPmt2"  },
  { label:"PMT ID 2",  w:80,  align:"left",  field:"pmtId2"    },
  { label:"Bk Date 3", w:80,  align:"left",  field:"bankDate3" },
  { label:"Slot 3 Amt",w:100, align:"right", field:"bankPmt3"  },
  { label:"PMT ID 3",  w:80,  align:"left",  field:"pmtId3"    },
  { label:"Balance",   w:100, align:"right" },
  { label:"Days",      w:60,  align:"right" },
  { label:"Action",    w:70,  align:"center"},
];
const SALES_RIGHT_WIDTH = SALES_RIGHT_COLS.reduce((s, c) => s + c.w, 0);

// Hide slot columns that are empty for every row currently shown.
// Columns without a `field` (Ref No, Party, Net Amt, Balance...) always stay.
// Same visible set → same array object, so the memoized rows don't re-render.
const _salesColsCache = {};
function getVisibleSalesCols(rows) {
  const cols = SALES_RIGHT_COLS.filter(c => !c.field || rows.some(r => r[c.field]));
  const key = cols.map(c => c.label).join("|");
  if (!_salesColsCache[key]) _salesColsCache[key] = cols;
  return _salesColsCache[key];
}

const BankTransRow = React.memo(function BankTransRow({ trans, isSelected, reconcileMode, onSelect }) {
  const amount = reconcileMode === "pmt" ? trans.withdrawalAmt : trans.depositAmt;
 const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  return (
    <>
      <td style={tdL}>{trans.date}</td>
     <td style={{ ...tdL, overflow:"hidden", textOverflow:"ellipsis" }}>{trans.narration}</td>
      <td style={{ ...tdL, fontWeight:600 }}>{trans.chqRef}</td>
      <td style={tdR}>₹{amount ? amount.toLocaleString() : "-"}</td>
     <td style={{ ...tdL, color: trans.linkedRefNo ? "var(--ik-green)" : "var(--ik-red)", fontWeight:700 }}>
        {trans.linkedRefNo
          ? <>✓ {trans.linkedRefNo}{trans.linkedFy ? <span style={{ color:"var(--ik-muted)", fontWeight:600, fontSize:9, marginLeft:4 }}>({trans.linkedFy})</span> : ""}</>
          : "-"}
      </td>
      <td style={tdL}>{trans.partyName || "-"}</td>
    </>
  );
});

function makeBankMainComponents(narrationWidth, chqRefWidth, refNoWidth) {
  const cols = BANK_MAIN_COLS.map(c => 
    c.key === "narration" ? { ...c, w: narrationWidth } : 
    c.key === "chqRef" ? { ...c, w: chqRefWidth } : 
    c.key === "refNo" ? { ...c, w: refNoWidth } : c
  );
  const width = cols.reduce((s, c) => s + c.w, 0);
  return {
    Table: ({ children, style, ...rest }) => (
      <table {...rest} style={{ ...style, width:"100%", minWidth:width, fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
        <colgroup>{cols.map((c, i) => <col key={i} style={{ width:c.w }} />)}</colgroup>
        {children}
      </table>
    ),
    TableRow: ({ style, ...props }) => {
      const i = props["data-index"];
      return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
    },
  };
}
const BankMainRow = React.memo(function BankMainRow({ item, bankTab, narrationWidth, onLink, onUnlink, onFreightLink, onFreightUnlink }) {
  if (item.type === "separator") {
    return (
      <td colSpan={12} style={{ padding:"6px 10px", background:"var(--ik-panel2)", borderTop:"2px solid var(--ik-amber)", borderBottom:"2px solid var(--ik-amber)", color:"var(--ik-amber)", fontWeight:800, fontSize:11, letterSpacing:"1px", textAlign:"center" }}>
        ◄ FINANCIAL YEAR {item.fy} ►
      </td>
    );
  }

  const trans = item.trans;
  const { calculatedCB, isValid } = item;
  const tdBase = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };

  return (
    <>
      <td style={tdBase}>{trans.date}</td>
      <td style={{ ...tdBase, textAlign:"left" }}>{trans.narration}</td>
      <td style={tdBase}>{trans.chqRef}</td>
      <td style={tdBase}>{bankTab === "VASB" ? trans.mode : trans.valueDt}</td>
      <td style={{ ...tdBase, textAlign:"right" }}>₹{trans.withdrawalAmt ? trans.withdrawalAmt.toLocaleString() : "-"}</td>
      <td style={{ ...tdBase, textAlign:"right" }}>₹{trans.depositAmt ? trans.depositAmt.toLocaleString() : "-"}</td>
      <td style={{ ...tdBase, textAlign:"right" }}>₹{trans.closingBalance ? trans.closingBalance.toLocaleString() : "-"}</td>
<td style={{ ...tdBase, textAlign:"right", color: isValid ? "var(--ik-green)" : "var(--ik-red)", fontWeight:700 }}>₹{calculatedCB ? calculatedCB.toLocaleString() : "-"}</td>
      <td style={{ ...tdBase, textAlign:"center" }}>
        <span style={{ color: isValid ? "var(--ik-green)" : "var(--ik-red)", fontWeight:700 }}>{isValid ? "✓" : "✗"}</span>
      </td>
      <td style={{ ...tdBase, textAlign:"center", color: trans.linkedRefNo || trans.freightRefNo ? "var(--ik-green)" : "var(--ik-red)", fontWeight:700 }}>
        {trans.freightRefNo
          ? <span title="Freight linked to this bill">🚚 {trans.freightRefNo}{trans.freightFy ? <span style={{ color:"var(--ik-muted)", fontWeight:600, fontSize:9, marginLeft:4 }}>({trans.freightFy})</span> : ""}</span>
          : trans.linkedRefNo
          ? <>✓ {trans.linkedRefNo}{trans.linkedFy ? <span style={{ color:"var(--ik-muted)", fontWeight:600, fontSize:9, marginLeft:4 }}>({trans.linkedFy})</span> : ""}</>
          : "-"}
      </td>
      <td style={tdBase}>{trans.partyName || (trans.freightRefNo ? "Freight" : "-")}</td>
      <td style={{ ...tdBase, textAlign:"center" }}>
        {/* Freight debits (FR / ADV FR / FREIGHT in narration) get their own 🚚 Link */}
        {(trans.withdrawalAmt > 0 && !trans.linkedRefNo && (trans.freightRefNo || parseFreightNarration(trans.narration))) ? (
          trans.freightRefNo
            ? <button onClick={() => onFreightUnlink && onFreightUnlink(trans)} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>🚚 Unlink</button>
            : <button onClick={() => onFreightLink && onFreightLink(trans)} style={{ background:"var(--ik-amber)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>🚚 Link</button>
        ) : trans.linkedRefNo ? (
          <button onClick={() => onUnlink(trans)} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>Unlink</button>
        ) : (
          <button onClick={() => onLink(trans)} style={{ background:"var(--ik-sky)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>Link</button>
        )}
      </td>
    </>
  );
});

const PmtRightRow = React.memo(function PmtRightRow({ rec, linkedSlots, fmt, fmtDate, onLink, onUnlink }) {
  const sl = (n) => ({ padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", background: linkedSlots.includes(n) ? "#22c55e33" : "transparent" });
  const slR = (n) => ({ ...sl(n), textAlign:"right" });
 const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  return (
    <>
      <td style={tdL}>{rec.refNo}</td>
      <td style={tdL}>{rec.partyName}</td>
      <td style={tdL}>{rec.billDate ? fmtDate(rec.billDate) : ""}</td>
      <td style={tdL}>{rec.billNo || ""}</td>
      <td style={tdR}>₹ {fmt(rec._finalAmt)}</td>
      <td style={slR(1)}>₹ {fmt(rec.bankAmt1)}</td>
      <td style={sl(1)}>{rec.bankDate1 ? fmtDate(rec.bankDate1) : ""}</td>
      <td style={sl(1)}>{rec.bankName1 || ""}</td>
      <td style={slR(2)}>₹ {fmt(rec.bankAmt2)}</td>
      <td style={sl(2)}>{rec.bankDate2 ? fmtDate(rec.bankDate2) : ""}</td>
      <td style={sl(2)}>{rec.bankName2 || ""}</td>
      <td style={slR(3)}>₹ {fmt(rec.bankAmt3)}</td>
      <td style={sl(3)}>{rec.bankDate3 ? fmtDate(rec.bankDate3) : ""}</td>
      <td style={sl(3)}>{rec.bankName3 || ""}</td>
      <td style={tdR}>₹ {fmt(rec._balance)}</td>
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <div style={{ display:"flex", gap:4, justifyContent:"center" }}>
          <button onClick={() => onLink(rec)} style={{ background:"var(--ik-sky)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>Link</button>
          {((parseFloat(rec.bankAmt1) || 0) > 0 || (parseFloat(rec.bankAmt2) || 0) > 0 || (parseFloat(rec.bankAmt3) || 0) > 0) && (
            <button onClick={() => onUnlink(rec)} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 8px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>Unlink</button>
          )}
        </div>
      </td>
    </>
  );
});

const SalesRightRow = React.memo(function SalesRightRow({ rec, cols = SALES_RIGHT_COLS, onLink, onUnlink }) {
const tdL = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
const tdR = { padding:"6px 6px", color:"var(--ik-text2)", textAlign:"right", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  const fmtD = (d) => { if (!d) return "-"; const p = d.split('-'); return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : d; };
  const calculated = calculateSalesFields(rec);
  const balance = calculated.netAmt - (rec.bankPmt1 + rec.bankPmt2 + rec.bankPmt3) - calculated.bankCharges;
  const pmtCell = (id) => <td style={{ ...tdL, color: id ? "var(--ik-green)" : "var(--ik-red)", fontWeight:600 }}>{id || "-"}</td>;
  // one cell per column label — only the visible ones are rendered
  const cells = {
    "Ref No":     <td style={tdL}>{rec.refNo}</td>,
    "Date":       <td style={tdL}>{fmtDisplayDate(rec.date)}</td>,
    "Party":      <td style={tdL}>{rec.partyName}</td>,
    "Net Amt":    <td style={tdR}>₹{calculated.netAmt.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>,
    "Bk Date 1":  <td style={tdL}>{fmtD(rec.bankDate1)}</td>,
    "Slot 1 Amt": <td style={tdR}>₹{(rec.bankPmt1 || 0).toLocaleString()}</td>,
    "PMT ID 1":   pmtCell(rec.pmtId1),
    "Bk Date 2":  <td style={tdL}>{fmtD(rec.bankDate2)}</td>,
    "Slot 2 Amt": <td style={tdR}>₹{(rec.bankPmt2 || 0).toLocaleString()}</td>,
    "PMT ID 2":   pmtCell(rec.pmtId2),
    "Bk Date 3":  <td style={tdL}>{fmtD(rec.bankDate3)}</td>,
    "Slot 3 Amt": <td style={tdR}>₹{(rec.bankPmt3 || 0).toLocaleString()}</td>,
    "PMT ID 3":   pmtCell(rec.pmtId3),
    "Balance":    <td style={tdR}>₹{balance.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>,
    "Days":       <td style={tdR}>{calculated.days}</td>,
  };
  return (
    <>
      {cols.filter(c => c.label !== "Action").map(c => <React.Fragment key={c.label}>{cells[c.label]}</React.Fragment>)}
      <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
        <div style={{ display:"flex", gap:4, justifyContent:"center" }}>
          <button onClick={() => onLink(rec)} style={{ background:"var(--ik-sky)", border:"none", borderRadius:4, padding:"4px 6px", color:"#fff", fontWeight:700, fontSize:9, cursor:"pointer" }}>Link</button>
          {(rec.pmtId1 || rec.pmtId2 || rec.pmtId3) && (
            <button onClick={() => onUnlink(rec)} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 6px", color:"#fff", fontWeight:700, fontSize:9, cursor:"pointer" }}>Unlink</button>
          )}
        </div>
      </td>
    </>
  );
});

const SALES_SUMMARY_COLS = [
  { key:"refNo",          label:"Ref No",       align:"left",  type:"text"  },
  { key:"date",           label:"Date",         align:"left",  type:"date"  },
  { key:"partyName",      label:"Party",        align:"left",  type:"text"  },
  { key:"broker",         label:"Broker",       align:"left",  type:"text"  },
  { key:"qty",            label:"Qty",          align:"right", type:"num"   },
  { key:"rate",           label:"Rate",         align:"right", type:"money" },
  { key:"shortage",       label:"Shortage",     align:"right", type:"num",   calc:true },
  { key:"shortageAmount", label:"Shortage Amt", align:"right", type:"money", calc:true },
  { key:"gunnyWeight",    label:"Gunny Wt",     align:"right", type:"num"   },
  { key:"gunnyAmount",    label:"Gunny Amt",    align:"right", type:"money", calc:true },
  { key:"claim",          label:"Claim",        align:"right", type:"money" },
  { key:"cd",             label:"CD",           align:"right", type:"money" },
  { key:"tdsReceived",    label:"TDS",          align:"right", type:"money" },
  { key:"netAmt",         label:"Net Amt",      align:"right", type:"money", calc:true },
  { key:"bankDate1",      label:"Bk Date 1",    align:"left",  type:"date"  },
  { key:"bankPmt1",       label:"Bk Pmt 1",     align:"right", type:"money" },
  { key:"bankDate2",      label:"Bk Date 2",    align:"left",  type:"date"  },
  { key:"bankPmt2",       label:"Bk Pmt 2",     align:"right", type:"money" },
  { key:"bankDate3",      label:"Bk Date 3",    align:"left",  type:"date"  },
  { key:"bankPmt3",       label:"Bk Pmt 3",     align:"right", type:"money" },
  { key:"bankCharges",    label:"Bank Chg",     align:"right", type:"money", calc:true },
  { key:"pendingAmt",     label:"Pending",      align:"right", type:"money", calc:true },
  { key:"days",           label:"Days",         align:"right", type:"num",   calc:true },
];
const SALES_SUMMARY_TOTAL_KEYS = new Set(["tdsReceived","netAmt","bankPmt1","bankPmt2","bankPmt3","bankCharges","pendingAmt"]);

const salesColValue = (col, rec, calc) => col.calc ? calc[col.key] : rec[col.key];

const SalesSummaryRow = React.memo(function SalesSummaryRow({ rec, cols }) {
  const calc = calculateSalesFields(rec);
  const money = (v) => (v === 0 || v === "" || v == null) ? "" : "₹" + Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const fmtIso = (d) => { if (!d) return ""; const p = String(d).split('-'); return (p.length === 3 && p[0].length === 4) ? `${p[2]}-${p[1]}-${p[0]}` : d; };
  const base = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", overflow:"hidden", textOverflow:"ellipsis" };
  return (
    <>
      {cols.map(col => {
        const v = salesColValue(col, rec, calc);
        let content;
        if (col.type === "money") content = money(v);
        else if (col.type === "num") content = (v === 0 || v === "" || v == null) ? "" : v;
        else if (col.type === "date") content = fmtIso(v);
        else content = v || "";
        return <td key={col.key} style={{ ...base, textAlign: col.align }}>{content}</td>;
      })}
    </>
  );
});

const EMPTY = {
  refNo:"", deliveryAt:"", truckNo:"", partyName:"", brokerName:"",
  billDate:"", billNo:"", rate:"", billQty:"", receiveQty:"",
  halfKgValue:"", gunnyWeight:"", cdPct:"", qualityClaim:"", claimCalc:null, isSpot:false, isAdat:false,
  hammali:"", freight:"", others:"", mandiTax:"", driverExpense:"",
  brokerageRate:"", brokerageAmt:"", tcs:"", note:"",
  bankAmt1:"", bankDate1:"", bankName1:"",
  bankAmt2:"", bankDate2:"", bankName2:"",
  bankAmt3:"", bankDate3:"", bankName3:"",
  refA:"", refB:""
};

function AutoComplete({ name, value, onChange, options, placeholder, style }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState(value || "");
  const ref = useRef();

  // Keep the displayed text in sync with the committed value (e.g. on edit-load / clear)
  useEffect(() => { setQ(value || ""); }, [value]);

  // Alphabetical (case-insensitive), capped at 50 with a hint if truncated
  const sortedOptions = useMemo(
    () => [...options].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    [options]
  );

  const filtered = useMemo(() => {
    if (!q) return { list: sortedOptions.slice(0, 50), hidden: Math.max(0, sortedOptions.length - 50) };
    const matches = sortedOptions.filter(o => o.toLowerCase().includes(q.toLowerCase()));
    return { list: matches.slice(0, 50), hidden: Math.max(0, matches.length - 50) };
  }, [q, sortedOptions]);

  // Commit the typed text only if it exactly matches a list option (case-insensitive);
  // empty commits as "" (valid for optional fields); otherwise revert to last committed value.
  const commitOrRevert = () => {
    const typed = q.trim();
    if (typed === "") {
      if (value !== "") onChange({ target: { name, value: "" } });
      setQ("");
      return;
    }
    const match = options.find(o => o.toLowerCase() === typed.toLowerCase());
    if (match) {
      if (match !== value) onChange({ target: { name, value: match } });
      setQ(match); // snap to canonical spelling
    } else {
      setQ(value || ""); // revert — typed text was not a valid pick
    }
  };

  // Pick an option from the dropdown = commit
  const pick = (o) => {
    setQ(o);
    onChange({ target: { name, value: o } });
    setOpen(false);
  };

  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) {
        setOpen(false);
        commitOrRevert();
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  });

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <input
        value={q}
        onChange={e => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={commitOrRevert}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); commitOrRevert(); setOpen(false); }
          if (e.key === "Escape") { setQ(value || ""); setOpen(false); }
        }}
        placeholder={placeholder}
        style={style}
        autoComplete="off"
      />
      {open && filtered.list.length > 0 && (
        <div style={{ position:"absolute", top:"100%", left:0, right:0, background:"var(--ik-panel2)", border:"1px solid var(--ik-border2)", borderRadius:8, zIndex:1000, maxHeight:200, overflowY:"auto", boxShadow:"0 8px 24px rgba(0,0,0,.5)" }}>
          {filtered.list.map(o => (
            <div key={o} onMouseDown={() => pick(o)}
              style={{ padding:"9px 14px", cursor:"pointer", fontSize:13, color:"var(--ik-text2)", borderBottom:"1px solid var(--ik-bg)" }}
              onMouseEnter={e => e.target.style.background="var(--ik-border2)"}
              onMouseLeave={e => e.target.style.background="transparent"}>
              {o}
            </div>
          ))}
          {filtered.hidden > 0 && (
            <div style={{ padding:"8px 14px", fontSize:11, color:"var(--ik-muted)", textAlign:"center", background:"var(--ik-panel)" }}>
              +{filtered.hidden} more — keep typing to narrow down
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function HisabReceipt({ rec }) {
  const c = {
    partyBillAmt: Math.round((parseFloat(rec.billQty) || 0) * (parseFloat(rec.rate) || 0)),
    shortage: parseFloat(rec._shortage) || 0,
    halfKgQty: parseFloat(rec._halfKgQty) || 0,
    gunnyDeduct: Math.round((parseFloat(rec.gunnyWeight) || 0) * 1000) / 1000,
    netQty: parseFloat(rec._netQty) || 0,
    netAmt1: parseFloat(rec._netAmt1) || 0,
    cdAmt: parseFloat(rec._cdAmt) || 0,
    brokerageAmt: parseFloat(rec._brokerageAmt) || 0,
    finalAmt: parseFloat(rec._finalAmt) || 0,
    balance: parseFloat(rec._balance) || 0,
  };
  const h = (n) => n !== undefined && n !== null && !isNaN(n) ? Math.round(Number(n)).toString() : "0";
  const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";
  const rh = (pt) => ({ height: Math.round(pt * 0.74) + "px" });
  const fs = (pt) => Math.round(pt * 0.72) + "px";
  const thin = "1px solid #000";
  const hair = "1px solid #aaa";
  
  const slotLabel = (amt, bankName) => {
    const a = parseFloat(amt) || 0;
    if (a === 0) return "";
    if ((bankName || "").startsWith("ADJUST:")) {
      const otherRef = bankName.split(":")[1] || "";
      return a < 0 ? `ADJ TO ${otherRef}` : `ADJ FROM ${otherRef}`;
    }
    return "PAID FROM  " + (bankName || "");
  };
  const slotHasValue = (amt) => (parseFloat(amt) || 0) !== 0;

  // Adjustment line: show when non-zero, with the correct sign.
  // deductSign = the stored sign that means "deduction" for this field.
  const adjAmt = (val, deductSign) => {
    const v = parseFloat(val) || 0;
    if (v === 0) return "";
    const isDeduct = Math.sign(v) === deductSign;
    return (isDeduct ? "-" : "+") + h(Math.abs(v));
  };
  const adjShow = (val) => (parseFloat(val) || 0) !== 0;

  return (
    <div className="hisab-page" style={{ background:"#fff", color:"#000", width:496, margin:"0 auto", fontFamily:"Arial,sans-serif" }}>
      <table style={{ width:"100%", borderCollapse:"collapse", tableLayout:"fixed" }}>
        <colgroup>
          <col style={{ width:"12.8%" }} />
          <col style={{ width:"15.7%" }} />
          <col style={{ width:"13.5%" }} />
          <col style={{ width:"18.1%" }} />
          <col style={{ width:"23.4%" }} />
          <col style={{ width:"16.5%" }} />
        </colgroup>
        <tbody>

          <tr style={rh(33.6)}>
            <td colSpan={6} style={{ fontSize:fs(18), fontWeight:"bold", textAlign:"center", verticalAlign:"middle", padding:"2px 4px", borderTop:thin, borderLeft:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden", color:"#003d76" }}>I K ENTERPRISES</td>
          </tr>
          <tr style={rh(22.2)}>
            <td colSpan={6} style={{ fontSize:fs(10), fontWeight:"bold", textAlign:"center", verticalAlign:"middle", padding:"1px", letterSpacing:"1px", borderLeft:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden", color:"#003d76" }}>GENRAL MERCHANT AND COMMISION AGENT</td>
          </tr>
          <tr style={rh(21.6)}>
            <td colSpan={6} style={{ fontSize:fs(11), fontWeight:"bold", textAlign:"center", verticalAlign:"middle", padding:"1px 0 3px", borderLeft:thin, borderRight:thin, borderBottom:thin , whiteSpace:"nowrap", overflow:"hidden", color:"#003d76" }}>18, NEW ANAJ MANDI,SANYOGITAGANJ, INDORE, 452001</td>
          </tr>
          <tr style={rh(43.2)}>
            <td colSpan={6} style={{ fontSize:fs(19), fontWeight:"bold", fontStyle:"italic", textAlign:"center", verticalAlign:"middle", padding:"4px", borderTop:thin, borderBottom:thin, borderLeft:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{rec.partyName || "—"}</td>
          </tr>
          <tr style={rh(36)}>
            <td colSpan={2} style={{ fontSize:fs(16), fontWeight:"bold", fontStyle:"italic", textAlign:"center", verticalAlign:"middle", padding:"3px 6px", borderTop:thin, borderBottom:thin, borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}>DELIVERY AT-</td>
            <td colSpan={4} style={{ fontSize:fs(18), fontWeight:"bold", fontStyle:"italic", textAlign:"center", verticalAlign:"middle", padding:"3px 6px", borderTop:thin, borderBottom:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{rec.deliveryAt || "—"}</td>
          </tr>
          <tr style={rh(60)}>
           <td style={{ fontSize:fs(16), fontWeight:"bold", textAlign:"left", verticalAlign:"bottom", padding:"3px 6px", borderTop:thin, borderBottom:thin, borderLeft:thin, borderRight:thin , whiteSpace:"normal", overflow:"hidden" }}>REF NO-{rec.refNo}</td>
            <td style={{ fontSize:fs(16), textAlign:"right", verticalAlign:"bottom", padding:"3px 4px", borderTop:thin, borderBottom:thin, borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}>BROKER-</td>
            <td colSpan={2} style={{ fontSize:fs(16), fontWeight:"bold", fontStyle:"italic", textAlign:"center", verticalAlign:"bottom", padding:"3px 4px", borderTop:thin, borderBottom:thin , whiteSpace:"normal", overflow:"hidden" }}>{rec.brokerName || "—"}</td>
            <td style={{ fontSize:fs(15), fontWeight:"bold",textAlign:"right", verticalAlign:"bottom", padding:"3px 4px", borderTop:thin, borderBottom:thin , whiteSpace:"nowrap", overflow:"hidden" }}>TRUCK NO.</td>
            <td style={{ fontSize:fs(14), fontWeight:"bold", textAlign:"left", verticalAlign:"bottom", padding:"3px 6px", borderTop:thin, borderBottom:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{rec.truckNo || "—"}</td>
          </tr>
          <tr style={rh(24.6)}>
            <td style={{ fontSize:fs(15), fontWeight:"bold", textAlign:"left", padding:"2px 6px", borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}>BILL NO.</td>
            <td style={{ fontSize:fs(15),fontWeight:"bold", textAlign:"left", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>BILL DATE</td>
            <td colSpan={2} style={{ fontSize:fs(15),fontWeight:"bold", textAlign:"left", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>QTY<em style={{ fontWeight:"bold" }}>(in Qts.)</em></td>
            <td style={{ fontSize:fs(15),fontWeight:"bold", textAlign:"left", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>RATE <em style={{ fontWeight:"bold" }}>(per Qt)</em></td>
            <td style={{ fontSize:fs(15),fontWeight:"bold", textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>AMT</td>
          </tr>
          <tr style={rh(8)}>
            <td style={{ borderTop:thin, borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>

          <tr style={rh(16)}>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"0px 6px", borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{rec.billNo || "—"}</td>
            <td style={{ fontSize:fs(18), textAlign:"left", padding:"0px 4px", whiteSpace:"nowrap" }}>{fmtDate(rec.billDate)}</td>
           <td style={{ fontSize:fs(20), textAlign:"right", padding:"0px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{rec.billQty ? parseFloat(rec.billQty).toFixed(2) : "—"}</td>
            <td colSpan={2} style={{ fontSize:fs(14), fontStyle:"italic", textAlign:"right", padding:"0px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>PARTY BILL AMT.</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"0px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{h(c.partyBillAmt)}</td>
          </tr>
         <tr style={rh(16)}>
            <td colSpan={2} style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ fontSize:fs(20), textAlign:"right", verticalAlign:"top", padding:"0px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{c.shortage !== 0 && !(rec.isSpot || rec.isAdat) ? (-c.shortage).toFixed(2) : ""}</td>
            <td style={{ fontSize:fs(16), textAlign:"left", padding:"0px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{c.shortage !== 0 && !(rec.isSpot || rec.isAdat) ? (c.shortage > 0 ? "SHTG" : "EXCESS") : ""}</td>
            <td colSpan={2} style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
           </tr>
          <tr style={rh(16)}>
            <td colSpan={2} style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ fontSize:fs(20), textAlign:"right", padding:"0px 4px", whiteSpace:"nowrap", overflow:"hidden" }}>{c.halfKgQty > 0 ? (-c.halfKgQty).toFixed(2) : ""}</td>
            <td style={{ fontSize:fs(16), textAlign:"left", padding:"0px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{c.halfKgQty > 0 ? "("+parseFloat(rec.halfKgValue||0)+" KG)" : ""}</td>
            <td colSpan={2} style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>
         <tr style={rh(16)}>
            <td colSpan={2} style={{ borderLeft:thin, whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ fontSize:fs(20), textAlign:"right", padding:"0px 4px", whiteSpace:"nowrap", overflow:"hidden" }}>{c.gunnyDeduct > 0 ? (-c.gunnyDeduct).toFixed(3) : ""}</td>
            <td style={{ fontSize:fs(16), textAlign:"left", padding:"0px 4px", whiteSpace:"nowrap", overflow:"hidden" }}>{c.gunnyDeduct > 0 ? "GUNNY" : ""}</td>
            <td colSpan={2} style={{ borderRight:thin, whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>
          <tr style={rh(16)}>
            <td colSpan={2} style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ fontSize:fs(20), textAlign:"right", padding:"0px 4px", borderTop:hair , whiteSpace:"nowrap", overflow:"hidden" }}>{c.netQty.toFixed(2)}</td>
            <td style={{ borderTop:hair , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"0px 4px", borderTop:hair , whiteSpace:"nowrap", overflow:"hidden" }}>{rec.rate ? Math.round(parseFloat(rec.rate)) : "—"}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"0px 6px", borderTop:hair, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{h(c.netAmt1)}</td>
          </tr>

          <tr style={rh(38.4)}>
            <td style={{ borderTop:hair, borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:hair , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderTop:hair , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px", borderTop:hair , whiteSpace:"nowrap", overflow:"hidden" }}>{c.cdAmt > 0 ? "CD   "+rec.cdPct+"%" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderTop:hair, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{c.cdAmt > 0 ? "-"+h(c.cdAmt) : ""}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td colSpan={3} style={{ borderLeft:thin, padding:"2px 6px" , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{parseFloat(rec.qualityClaim) > 0 && !(rec.isSpot || rec.isAdat) ? "QUALITY CLAIM" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{parseFloat(rec.qualityClaim) > 0 && !(rec.isSpot || rec.isAdat) ? "-"+h(parseFloat(rec.qualityClaim)) : ""}</td>
          </tr>
          <tr style={rh(25.95)}>
            <td rowSpan={7} colSpan={3} style={{ borderLeft:thin, verticalAlign:"top", padding:"4px 6px", fontSize:fs(12), fontStyle:"italic", color:"#000", whiteSpace:"normal", overflow:"hidden" }}>{rec.note ? `Note: ${rec.note}` : ""}</td>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{adjShow(rec.freight) ? "FREIGHT" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{adjAmt(rec.freight, 1)}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{adjShow(rec.hammali) ? "HAMMALI" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{adjAmt(rec.hammali, 1)}</td>
          </tr>
          <tr style={rh(25.8)}>
           <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{adjShow(rec.mandiTax) ? "MANDI EXP" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{adjAmt(rec.mandiTax, 1)}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{adjShow(rec.driverExpense) ? "DRIVER EXP" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{adjAmt(rec.driverExpense, 1)}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"right", padding:"2px 4px" , whiteSpace:"nowrap", overflow:"hidden" }}>{adjShow(rec.others) ? "OTHERS" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{adjAmt(rec.others, -1)}</td>
          </tr>
          <tr style={rh(25.8)}><td colSpan={3} style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td></tr>
          <tr style={rh(27.6)}>
            <td colSpan={3} style={{ fontSize:fs(15), fontWeight:"bold", textAlign:"center", padding:"2px 4px", color:"#555", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>
              {(c.brokerageAmt > 0 || (rec._tds||0) > 0) ? "BROKERAGE & TDS DETAILS" : ""}
            </td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td><td></td><td></td>
            <td style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"left", padding:"2px 4px", fontWeight:"normal" , whiteSpace:"nowrap", overflow:"hidden" }}>{c.brokerageAmt > 0 ? "BROKERAGE" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", fontWeight:"normal", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{c.brokerageAmt > 0 ? "-"+h(c.brokerageAmt) : ""}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td colSpan={2} style={{ fontSize:fs(20), textAlign:"left", padding:"2px 4px", fontWeight:"normal" , whiteSpace:"nowrap", overflow:"hidden" }}>{(rec._tds||0) > 0 ? "TDS" : ""}</td>
            <td style={{ fontSize:fs(20), textAlign:"left", padding:"2px 6px", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{(rec._tds||0) > 0 ? "-"+h(rec._tds||0) : ""}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td><td></td><td></td>
            <td style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td colSpan={2} style={{ fontSize:fs(20), fontWeight:"bold", textAlign:"left", padding:"4px 4px", borderTop:thin, borderBottom:thin , whiteSpace:"nowrap", overflow:"hidden" }}>NET AMT</td>
            <td style={{ fontSize:fs(20), fontWeight:"bold", textAlign:"left", padding:"4px 6px", borderTop:thin, borderBottom:thin, borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{h(c.finalAmt)}</td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td><td></td><td></td>
            <td style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>
          <tr style={rh(25.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td colSpan={2} style={{ fontSize:fs(16), textAlign:"center", padding:"2px 6px", color:"#555" , whiteSpace:"nowrap", overflow:"hidden" }}>PMT DETAILS</td>
            <td style={{ borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
          </tr>
          <tr style={rh(28.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td style={{ fontSize:fs(18), textAlign:"left", padding:"2px 4px", color:"red" , whiteSpace:"nowrap", overflow:"hidden" }}>{fmtDate(rec.bankDate1)}</td>
            <td style={{ fontSize:fs(18), textAlign:"left", padding:"2px 4px", color:"red" , whiteSpace:"nowrap", overflow:"hidden" }}>{slotLabel(rec.bankAmt1, rec.bankName1)}</td>
            <td style={{ fontSize:fs(22), textAlign:"left", padding:"2px 6px", color:"red", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{slotHasValue(rec.bankAmt1) ? h(parseFloat(rec.bankAmt1)) : ""}</td>
          </tr>
          <tr style={rh(28.8)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td style={{ fontSize:fs(18), textAlign:"left", padding:"2px 4px", color:"red" , whiteSpace:"nowrap", overflow:"hidden" }}>{fmtDate(rec.bankDate2)}</td>
           <td style={{ fontSize:fs(18), textAlign:"left", padding:"2px 4px", color:"red" , whiteSpace:"nowrap", overflow:"hidden" }}>{slotLabel(rec.bankAmt2, rec.bankName2)}</td>
            <td style={{ fontSize:fs(22), textAlign:"left", padding:"2px 6px", color:"red", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{slotHasValue(rec.bankAmt2) ? h(parseFloat(rec.bankAmt2)) : ""}</td>
          </tr>
          <tr style={rh(28.95)}>
            <td style={{ borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td><td></td><td></td>
            <td style={{ fontSize:fs(18), textAlign:"left", padding:"2px 4px", color:"red" , whiteSpace:"nowrap", overflow:"hidden" }}>{fmtDate(rec.bankDate3)}</td>
         <td style={{ fontSize:fs(18), textAlign:"left", padding:"2px 4px", color:"red" , whiteSpace:"nowrap", overflow:"hidden" }}>{slotLabel(rec.bankAmt3, rec.bankName3)}</td>
            <td style={{ fontSize:fs(22), textAlign:"left", padding:"2px 6px", color:"red", borderRight:thin , whiteSpace:"nowrap", overflow:"hidden" }}>{slotHasValue(rec.bankAmt3) ? h(parseFloat(rec.bankAmt3)) : ""}</td>
          </tr>
          <tr style={rh(28.95)}>
            <td style={{ borderBottom:thin, borderLeft:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderBottom:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td style={{ borderBottom:thin , whiteSpace:"nowrap", overflow:"hidden" }}></td>
            <td colSpan={2} style={{ fontSize:fs(20), fontWeight:"bold", textAlign:"left", padding:"4px 4px", borderTop:thin, borderBottom:thin , whiteSpace:"nowrap", overflow:"hidden" }}>BAL</td>
            <td style={{ fontSize:fs(20), fontWeight:"bold", textAlign:"left", padding:"4px 6px", borderTop:thin, borderBottom:thin, borderRight:thin, color: c.balance === 0 ? "#067647" : c.balance > 0 ? "#a90000" : "#067647" , whiteSpace:"nowrap", overflow:"hidden" }}>{h(c.balance)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════
// 🚚 FREIGHT ANALYSIS — link bank freight payments to SPOT purchase bills
// ═══════════════════════════════════════════════════════════════════════
// Freight debit = bank withdrawal whose narration has FR / FRT / FREIGHT / B N / BHADA (as a word),
// followed by the truck no (full "MP09CZ7898" or last 4 digits "7898"). "ADV FR" = advance.
// A link is stored on the bank row (freight_ref_no + freight_fy), separate from supplier links.
const FR_RE = /(?:^|[^A-Z0-9])(ADV\s*[-.]?\s*)?(?:FREIGHT|FRT|FR|BHADA|B\s*\.?\s*N\.?)(?![A-Z])[\s.:#\-]*([A-Z]{2}\s*-?\s*\d{1,2}\s*-?\s*[A-Z]{0,3}\s*-?\s*\d{4}|\d{4})(?!\d)/;

function parseFreightNarration(narration) {
  const n = String(narration || "").toUpperCase();
  const m = FR_RE.exec(n);
  if (!m) return null;
  const truckRaw = m[2].replace(/[\s-]/g, "");
  const last4 = truckRaw.replace(/\D/g, "").slice(-4);
  const fullTruck = /^[A-Z]{2}/.test(truckRaw) ? truckRaw : "";
  // Transporter name: IMPS/NEFT → 3rd part; TPT transfers → last part
  const parts = n.split("-").map(p => p.trim()).filter(Boolean);
  let transporter = "";
  if (/^(IMPS|NEFT|RTGS)/.test(parts[0] || "")) transporter = parts[2] || "";
  else if (n.includes("-TPT-")) transporter = parts[parts.length - 1] || "";
  if (FR_RE.test(transporter) || /^\d+$/.test(transporter)) transporter = "";
  return { last4, fullTruck, isAdvance: !!m[1], transporter: transporter.replace(/\s+/g, " ") };
}

const frDateIso = (d) => {                      // bank "dd-mm-yyyy" → "yyyy-mm-dd"
  const p = String(d || "").split("-");
  if (p.length !== 3) return "";
  let [dd, mm, yy] = p;
  if (yy.length === 2) yy = "20" + yy;
  return `${yy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
};
const frDays = (fromIso, toIso) => Math.round((new Date(toIso) - new Date(fromIso)) / 86400000);
const frTruckKey = (t) => String(t || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const frLast4 = (t) => String(t || "").replace(/\D/g, "").slice(-4);
const frMoney = (v) => (v === 0 || v === "" || v == null) ? "—" : "₹" + Math.round(Number(v)).toLocaleString("en-IN");
const frShowDate = (iso) => iso ? iso.split("-").reverse().join("-") : "";

function FreightTab({ records, bankingData, setBankingData, activeFY, showToast, isPhone }) {
  const [sub, setSub] = useState("link");          // link | bills | linked | totals
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState({});       // bank txn id → chosen Ref No (overrides suggestion)
  const [onlyNoFreight, setOnlyNoFreight] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);

  // FY window: payments from FY start to 60 days after FY end (late balance payments)
  const fyStart = `${activeFY.split("-")[0]}-04-01`;
  const fyEndPlus = (() => { const d = new Date(`${parseInt(activeFY.split("-")[0], 10) + 1}-03-31`); d.setDate(d.getDate() + 60); return d.toISOString().slice(0, 10); })();

  // SPOT and ADAT bills of this FY (freight paid by us)
  const spotBills = useMemo(() => records
    .filter(r => (r.isSpot || r.isAdat) && r.billDate)
    .map(r => ({ ...r, _truckKey: frTruckKey(r.truckNo), _last4: frLast4(r.truckNo) }))
    .sort((a, b) => a.billDate.localeCompare(b.billDate)), [records]);
  const billByRef = useMemo(() => new Map(spotBills.map(b => [String(b.refNo).trim().toUpperCase(), b])), [spotBills]);

  // All freight debits across banks
  const freightTxns = useMemo(() => {
    const out = [];
    Object.entries(bankingData || {}).forEach(([bank, list]) => {
      (list || []).forEach(t => {
        if (!((parseFloat(t.withdrawalAmt) || 0) > 0)) return;
        const info = parseFreightNarration(t.narration);
        if (!info) return;
        const iso = frDateIso(t.date);
        if (!iso || iso < fyStart || iso > fyEndPlus) return;
        out.push({ t, bank, iso, amt: parseFloat(t.withdrawalAmt) || 0, ...info });
      });
    });
    return out.sort((a, b) => a.iso.localeCompare(b.iso));
  }, [bankingData, fyStart, fyEndPlus]);

  // Bills of the same truck (full no, or last 4 digits) dated on/before the payment
  const truckBills = (p) => spotBills.filter(b =>
    b.billDate <= p.iso &&
    (p.fullTruck ? b._truckKey === p.fullTruck : (b._last4 && b._last4 === p.last4)));
  // Advance payments get the latest trip on/before the payment date
  const suggestBasic = (p) => {
    const all = truckBills(p).sort((a, b) => b.billDate.localeCompare(a.billDate));
    const inWindow = all.filter(b => frDays(b.billDate, p.iso) <= 45);
    return { all, inWindow, bill: (inWindow[0] || all[0] || null) };
  };
  // Suggest a bill for one payment.
  // A BALANCE payment usually follows an ADVANCE for the same trip, so it goes to the bill its
  // advance went to (even if the truck has made a newer trip since). Never auto-picked when
  // more than one trip of the truck fits — those are 🟡 for you to choose.
  const suggest = (p) => {
    const { all, inWindow, bill: basic } = suggestBasic(p);
    if (!all.length) return { level: "red", bill: null, options: [] };
    let bill = basic;
    if (!p.isAdvance) {
      const adv = freightTxns
        .filter(q => q.isAdvance && q.t.id !== p.t.id && q.iso <= p.iso && frDays(q.iso, p.iso) <= 30 &&
          (p.fullTruck ? q.fullTruck === p.fullTruck || q.last4 === p.last4 : q.last4 === p.last4))
        .sort((a, b) => b.iso.localeCompare(a.iso))[0];
      if (adv) {
        const advRef = adv.t.freightRefNo || suggestBasic(adv).bill?.refNo;
        const advBill = advRef && billByRef.get(String(advRef).trim().toUpperCase());
        if (advBill) bill = advBill;
      }
    }
    const options = [...new Map([bill, ...inWindow].filter(Boolean).map(b => [b.refNo, b])).values()];
    const days = frDays(bill.billDate, p.iso);
    let level = days <= 15 ? "green" : days <= 45 ? "yellow" : "red";
    if (inWindow.length > 1 && level === "green") level = "yellow";   // several trips could fit → you choose
    return { level, bill, days, options };
  };

  const pending = freightTxns.filter(p => !p.t.freightRefNo && !p.t.freightSkip);
  const skipped = freightTxns.filter(p => !p.t.freightRefNo && p.t.freightSkip);
  const linked = freightTxns.filter(p => p.t.freightRefNo);
  const pendingWithSuggest = pending.map(p => ({ p, s: suggest(p) }));
  const greens = pendingWithSuggest.filter(x => x.s.level === "green" && !x.p.t.linkedRefNo);
  // Unlinked payments grouped by the bill they're suggested for (shown in "By bill")
  const suggestedByBill = useMemo(() => {
    const m = new Map();
    pendingWithSuggest.forEach(x => {
      if (!x.s.bill) return;
      const k = String(x.s.bill.refNo).trim().toUpperCase();
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    });
    return m;
  }, [pendingWithSuggest]);

  // ── save helpers ──
  const saveTxn = async (bank, updated) => {
    const ok = await updateBankTransaction(updated);
    if (ok) setBankingData(prev => ({ ...prev, [bank]: (prev[bank] || []).map(x => x.id === updated.id ? updated : x) }));
    return ok;
  };
  const linkOne = async (p, refNo) => {
    const bill = billByRef.get(String(refNo || "").trim().toUpperCase());
    if (!bill) { showToast(`Ref No ${refNo} is not a SPOT/ADAT bill in ${activeFY}`, "error"); return false; }
    if (p.t.linkedRefNo) {
      if (!window.confirm(`This payment is already linked as a SUPPLIER payment to Ref No ${p.t.linkedRefNo}.\n\nLink it as freight to Ref No ${bill.refNo} anyway?`)) return false;
    }
    return saveTxn(p.bank, { ...p.t, freightRefNo: bill.refNo, freightFy: activeFY, freightSkip: false });
  };
  const acceptGreens = async () => {
    if (!greens.length) return;
    if (!window.confirm(`Link ${greens.length} 🟢 sure match(es) to their suggested bills?`)) return;
    setBusy(true);
    let ok = 0;
    for (const { p, s } of greens) { if (await linkOne(p, s.bill.refNo)) ok++; }
    setBusy(false);
    showToast(`Linked ${ok} of ${greens.length} freight payment(s)`, ok === greens.length ? undefined : "error");
  };

  // ── per-bill aggregation ──
  const byBill = useMemo(() => {
    const m = new Map();
    linked.forEach(p => {
      if (p.t.freightFy && p.t.freightFy !== activeFY) return;
      const k = String(p.t.freightRefNo).trim().toUpperCase();
      if (!m.has(k)) m.set(k, { adv: 0, bal: 0, count: 0, transporters: new Set(), payments: [] });
      const g = m.get(k);
      if (p.isAdvance) g.adv += p.amt; else g.bal += p.amt;
      g.count++; g.payments.push(p);
      if (p.transporter) g.transporters.add(p.transporter);
    });
    return m;
  }, [linked, activeFY]);

  const billRows = spotBills.map(b => {
    const g = byBill.get(String(b.refNo).trim().toUpperCase());
    const total = g ? g.adv + g.bal : 0;
    const qty = parseFloat(b.billQty) || 0;
    return { b, g, total, perQt: qty ? total / qty : 0, qty };
  }).sort((x, y) => y.b.billDate.localeCompare(x.b.billDate));

  // ── styles ──
  const th = { padding:"9px 10px", textAlign:"left", fontSize:11, fontWeight:700, color:"var(--ik-muted)", borderBottom:"1px solid var(--ik-border)", whiteSpace:"nowrap", background:"var(--ik-bg)", position:"sticky", top:0 };
  const thR = { ...th, textAlign:"right" };
  const td = { padding:"8px 10px", fontSize:12, color:"var(--ik-text1)", borderBottom:"1px solid var(--ik-border)", whiteSpace:"nowrap" };
  const tdR = { ...td, textAlign:"right", fontVariantNumeric:"tabular-nums" };
  const box = { background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, overflow:"hidden" };
  const btn = (bg, fg = "#fff") => ({ background:bg, color:fg, border:"none", borderRadius:6, padding:"6px 12px", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" });
  const badge = (level) => {
    const map = { green:["🟢 Sure","var(--ik-green)"], yellow:["🟡 Check","var(--ik-amber)"], red:["🔴 No match","var(--ik-red)"] };
    const [label, c] = map[level];
    return <span style={{ fontSize:11, fontWeight:800, color:c, whiteSpace:"nowrap" }}>{label}</span>;
  };
  const narr = (s) => <span title={s} style={{ display:"inline-block", maxWidth: isPhone ? 160 : 300, overflow:"hidden", textOverflow:"ellipsis", verticalAlign:"bottom" }}>{s}</span>;

  const subTabs = [
    { id:"link", label:`To link (${pending.length})` },
    { id:"bills", label:"By bill" },
    { id:"linked", label:`Linked payments (${linked.length})` },
    { id:"totals", label:"Totals" },
  ];
  // Group payments by vehicle (full truck no if given, else last 4 digits), oldest first inside a group
  const truckOf = (p) => p.fullTruck || p.last4;
  const groupByTruck = (items, getP) => {
    const m = new Map();
    items.forEach(x => { const k = truckOf(getP(x)); if (!m.has(k)) m.set(k, []); m.get(k).push(x); });
    return [...m.entries()]
      .map(([truck, list]) => ({ truck, list: list.sort((a, b) => getP(a).iso.localeCompare(getP(b).iso)) }))
      .sort((a, b) => getP(b.list[b.list.length - 1]).iso.localeCompare(getP(a.list[a.list.length - 1]).iso));   // latest activity first
  };
  const groupHead = (truck, list, getP, cols) => {
    const total = list.reduce((t, x) => t + getP(x).amt, 0);
    return (
      <tr key={"g-" + truck}>
        <td colSpan={cols} style={{ padding:"8px 10px", background:"var(--ik-panel3)", borderBottom:"1px solid var(--ik-border)", fontSize:12, color:"var(--ik-text2)" }}>
          <b style={{ color:"var(--ik-amber)", fontSize:13 }}>🚚 {truck}</b>
          <span style={{ marginLeft:12 }}>{list.length} payment{list.length === 1 ? "" : "s"}</span>
          <span style={{ marginLeft:12 }}>Total <b>{frMoney(total)}</b></span>
        </td>
      </tr>
    );
  };

  const spotOptions = spotBills.map(b => ({ v: b.refNo, l: `${b.refNo} · ${frShowDate(b.billDate)} · ${b.partyName} · ${b.truckNo || "no truck"}` }));

  return (
    <div className={isPhone ? "ik-phone-tables" : undefined} style={{ padding: isPhone ? "12px 10px" : 0 }}>
      <h2 style={{ fontSize: isPhone ? 18 : 20, fontWeight:800, color:"var(--ik-text0)", marginBottom:6 }}>🚚 FREIGHT</h2>
      <div style={{ fontSize:12, color:"var(--ik-muted)", marginBottom:16 }}>
        Freight paid from the bank on SPOT / ADAT bills · {activeFY} · {spotBills.length} bill{spotBills.length === 1 ? "" : "s"} · {freightTxns.length} freight payment{freightTxns.length === 1 ? "" : "s"} found
      </div>

      <div style={{ display:"flex", gap:8, marginBottom:16, flexWrap:"wrap" }}>
        {subTabs.map(st => (
          <button key={st.id} type="button" onClick={() => setSub(st.id)} aria-pressed={sub === st.id}
            style={{ padding:"9px 16px", borderRadius:8, border:"none", fontWeight:700, fontSize:13, cursor:"pointer",
              background: sub === st.id ? "var(--ik-amber)" : "var(--ik-panel)", color: sub === st.id ? "var(--ik-bg)" : "var(--ik-text3)" }}>
            {st.label}
          </button>
        ))}
      </div>

      {/* ── TO LINK ── */}
      {sub === "link" && (
        <div>
          <div style={{ display:"flex", gap:10, alignItems:"center", flexWrap:"wrap", marginBottom:12 }}>
            <button type="button" disabled={busy || !greens.length} onClick={acceptGreens}
              style={{ ...btn(greens.length && !busy ? "var(--ik-green)" : "var(--ik-line)"), padding:"9px 16px", fontSize:13, cursor: greens.length && !busy ? "pointer" : "not-allowed" }}>
              {busy ? "Linking…" : `✔ Accept all 🟢 (${greens.length})`}
            </button>
            <span style={{ fontSize:12, color:"var(--ik-muted)" }}>🟢 only one trip fits, paid within 15 days · 🟡 16–45 days, or more than one trip/truck fits · 🔴 no SPOT/ADAT bill fits</span>
            {skipped.length > 0 && (
              <label style={{ marginLeft:"auto", fontSize:12, color:"var(--ik-text3)", display:"flex", alignItems:"center", gap:6, cursor:"pointer" }}>
                <input type="checkbox" checked={showSkipped} onChange={e => setShowSkipped(e.target.checked)} /> Show skipped ({skipped.length})
              </label>
            )}
          </div>
          {pending.length === 0 && !showSkipped ? (
            <div style={{ ...box, padding:30, textAlign:"center", color:"var(--ik-muted)" }}>Nothing to link — every freight payment found is linked or skipped.</div>
          ) : (
            <div style={box}><div style={{ overflowX:"auto" }}>
              <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                <thead><tr>
                  <th style={th}>Date</th><th style={th}>Bank</th><th style={thR}>Amount</th><th style={th}>Narration</th><th style={th}>Truck</th>
                  <th style={th}>Match</th><th style={th}>Bill (Ref · date · party · truck)</th><th style={thR}>Days</th><th style={th}></th>
                </tr></thead>
                <tbody>
                  {groupByTruck([...pendingWithSuggest, ...(showSkipped ? skipped.map(p => ({ p, s: suggest(p), skipped: true })) : [])], x => x.p).flatMap(({ truck, list }) => [groupHead(truck, list, x => x.p, 9), ...list.map(({ p, s, skipped: isSkipped }) => {
                    const chosen = choice[p.t.id] ?? (s.bill ? s.bill.refNo : "");
                    const chosenBill = billByRef.get(String(chosen).trim().toUpperCase());
                    const days = chosenBill ? frDays(chosenBill.billDate, p.iso) : null;
                    return (
                      <tr key={p.t.id} style={{ opacity: isSkipped ? 0.55 : 1 }}>
                        <td style={td}>{p.t.date}</td>
                        <td style={td}>{p.bank}</td>
                        <td style={tdR}>{frMoney(p.amt)}</td>
                        <td style={td}>{narr(p.t.narration)}</td>
                        <td style={{ ...td, fontWeight:700 }}>{p.fullTruck || p.last4}{p.isAdvance && <span style={{ marginLeft:6, fontSize:10, color:"var(--ik-sky)", fontWeight:800 }}>ADV</span>}</td>
                        <td style={td}>{isSkipped ? <span style={{ fontSize:11, color:"var(--ik-muted)" }}>Skipped</span> : badge(s.level)}{p.t.linkedRefNo && <div style={{ fontSize:10, color:"var(--ik-red)" }}>⚠ supplier link {p.t.linkedRefNo}</div>}</td>
                        <td style={td}>
                          <input list={`fr-bills-${p.t.id}`} value={chosen} onChange={e => setChoice(c => ({ ...c, [p.t.id]: e.target.value }))}
                            placeholder="Ref No" style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:6, padding:"5px 8px", color:"var(--ik-text1)", fontSize: isPhone ? 16 : 12, width:90 }} />
                          <datalist id={`fr-bills-${p.t.id}`}>
                            {(s.options.length ? s.options.map(b => ({ v: b.refNo, l: `${frShowDate(b.billDate)} · ${b.partyName} · ${b.truckNo}` })) : spotOptions).map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
                          </datalist>
                          {chosenBill
                            ? <span style={{ marginLeft:8, fontSize:11, color:"var(--ik-text3)" }}>{frShowDate(chosenBill.billDate)} · {chosenBill.partyName} · {chosenBill.truckNo}</span>
                            : chosen ? <span style={{ marginLeft:8, fontSize:11, color:"var(--ik-red)" }}>not a SPOT/ADAT bill</span> : null}
                        </td>
                        <td style={{ ...tdR, color: days != null && days > 15 ? "var(--ik-amber)" : "var(--ik-text1)" }}>{days != null ? days : ""}</td>
                        <td style={td}>
                          <div style={{ display:"flex", gap:6 }}>
                            <button type="button" disabled={!chosenBill} onClick={async () => { if (await linkOne(p, chosen)) showToast(`Linked to Ref No ${chosenBill.refNo}`); }}
                              style={{ ...btn(chosenBill ? "var(--ik-blue)" : "var(--ik-line)"), cursor: chosenBill ? "pointer" : "not-allowed" }}>Link</button>
                            {isSkipped
                              ? <button type="button" onClick={() => saveTxn(p.bank, { ...p.t, freightSkip: false })} style={btn("var(--ik-panel3)", "var(--ik-text2)")}>Unskip</button>
                              : <button type="button" title="Not freight for a SPOT/ADAT bill — hide it" onClick={() => saveTxn(p.bank, { ...p.t, freightSkip: true })} style={btn("var(--ik-panel3)", "var(--ik-text2)")}>Skip</button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })])}
                </tbody>
              </table>
            </div></div>
          )}
        </div>
      )}

      {/* ── BY BILL ── */}
      {sub === "bills" && (() => {
        const rows = onlyNoFreight ? billRows.filter(r => !r.g) : billRows;
        const T = rows.reduce((t, r) => ({ qty: t.qty + r.qty, adv: t.adv + (r.g?.adv || 0), bal: t.bal + (r.g?.bal || 0), total: t.total + r.total }), { qty:0, adv:0, bal:0, total:0 });
        const noFreight = billRows.filter(r => !r.g).length;
        return (
          <div>
            <label style={{ display:"flex", alignItems:"center", gap:6, fontSize:12, color:"var(--ik-text3)", marginBottom:12, cursor:"pointer" }}>
              <input type="checkbox" checked={onlyNoFreight} onChange={e => setOnlyNoFreight(e.target.checked)} />
              Only SPOT/ADAT bills with no freight linked ({noFreight})
            </label>
            {suggestedByBill.size > 0 && (
              <div style={{ fontSize:12, color:"var(--ik-muted)", marginTop:-6, marginBottom:12 }}>
                "Suggested to link" shows unlinked freight payments that match each bill's truck — click Link to confirm.
              </div>
            )}
            <div style={box}><div style={{ overflowX:"auto" }}>
              <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                <thead><tr>
                  <th style={th}>Ref No</th><th style={th}>Bill Date</th><th style={th}>Party</th><th style={th}>Truck</th><th style={thR}>Qty (Qt)</th>
                  <th style={thR}>Advance</th><th style={thR}>Balance</th><th style={thR}>Total Freight</th><th style={thR}>Per Qt</th><th style={th}>Transporter</th>
                  <th style={th}>Suggested to link</th>
                </tr></thead>
                <tbody>
                  {rows.map(({ b, g, total, perQt, qty }) => (
                    <tr key={b.refNo}>
                      <td style={{ ...td, fontWeight:700 }}>{b.refNo}<span style={{ marginLeft:6, fontSize:9, fontWeight:800, color:"var(--ik-amber)" }}>{b.isAdat ? "ADAT" : "SPOT"}</span></td>
                      <td style={td}>{frShowDate(b.billDate)}</td>
                      <td style={td}>{b.partyName}</td>
                      <td style={td}>{b.truckNo}</td>
                      <td style={tdR}>{qty ? qty.toFixed(2) : ""}</td>
                      <td style={tdR}>{g ? frMoney(g.adv) : ""}</td>
                      <td style={tdR}>{g ? frMoney(g.bal) : ""}</td>
                      <td style={{ ...tdR, fontWeight:800, color: g ? "var(--ik-text0)" : "var(--ik-red)" }}>{g ? frMoney(total) : "No freight"}</td>
                      <td style={tdR}>{g && perQt ? "₹" + perQt.toFixed(2) : ""}</td>
                      <td style={td}>{g ? [...g.transporters].join(", ") : ""}</td>
                      <td style={td}>
                        <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
                          {(suggestedByBill.get(String(b.refNo).trim().toUpperCase()) || []).map(({ p, s: sg }) => (
                            <span key={p.t.id} title={p.t.narration} style={{ display:"inline-flex", alignItems:"center", gap:6, padding:"3px 4px 3px 8px", border:"1px solid var(--ik-border2)", borderRadius:6, background:"var(--ik-bg)", fontSize:11 }}>
                              {sg.level === "green" ? "🟢" : sg.level === "yellow" ? "🟡" : "🔴"}
                              <b>{frMoney(p.amt)}</b>
                              <span style={{ color:"var(--ik-muted)" }}>{p.t.date}{p.isAdvance ? " · ADV" : ""}</span>
                              <button type="button" disabled={busy} onClick={async () => { if (await linkOne(p, b.refNo)) showToast(`Linked ${frMoney(p.amt)} to Ref No ${b.refNo}`); }}
                                style={{ ...btn("var(--ik-blue)"), padding:"3px 8px", fontSize:11 }}>Link</button>
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                  <tr>
                    <td style={{ ...td, fontWeight:800, color:"var(--ik-amber)", borderTop:"2px solid var(--ik-amber)" }} colSpan={4}>TOTAL ({rows.length} bills)</td>
                    <td style={{ ...tdR, fontWeight:800, borderTop:"2px solid var(--ik-amber)" }}>{T.qty.toFixed(2)}</td>
                    <td style={{ ...tdR, fontWeight:800, borderTop:"2px solid var(--ik-amber)" }}>{frMoney(T.adv)}</td>
                    <td style={{ ...tdR, fontWeight:800, borderTop:"2px solid var(--ik-amber)" }}>{frMoney(T.bal)}</td>
                    <td style={{ ...tdR, fontWeight:800, borderTop:"2px solid var(--ik-amber)" }}>{frMoney(T.total)}</td>
                    <td style={{ ...tdR, fontWeight:800, borderTop:"2px solid var(--ik-amber)" }}>{T.qty && T.total ? "₹" + (T.total / T.qty).toFixed(2) : ""}</td>
                    <td style={{ ...td, borderTop:"2px solid var(--ik-amber)" }}></td>
                    <td style={{ ...td, borderTop:"2px solid var(--ik-amber)" }}></td>
                  </tr>
                </tbody>
              </table>
            </div></div>
          </div>
        );
      })()}

      {/* ── LINKED PAYMENTS ── */}
      {sub === "linked" && (
        <div style={box}><div style={{ overflowX:"auto" }}>
          <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
            <thead><tr>
              <th style={th}>Date</th><th style={th}>Bank</th><th style={thR}>Amount</th><th style={th}>Type</th><th style={th}>Narration</th><th style={th}>Linked to</th><th style={th}></th>
            </tr></thead>
            <tbody>
              {linked.length === 0 && <tr><td style={{ ...td, textAlign:"center", color:"var(--ik-muted)" }} colSpan={7}>No freight payments linked yet.</td></tr>}
              {groupByTruck([...linked], p => p).flatMap(({ truck, list }) => [groupHead(truck, list, p => p, 7), ...list.map(p => {
                const b = billByRef.get(String(p.t.freightRefNo).trim().toUpperCase());
                return (
                  <tr key={p.t.id}>
                    <td style={td}>{p.t.date}</td>
                    <td style={td}>{p.bank}</td>
                    <td style={tdR}>{frMoney(p.amt)}</td>
                    <td style={td}>{p.isAdvance ? "Advance" : "Balance"}</td>
                    <td style={td}>{narr(p.t.narration)}</td>
                    <td style={td}><b>{p.t.freightRefNo}</b>{p.t.freightFy && p.t.freightFy !== activeFY ? ` (FY ${p.t.freightFy})` : b ? ` · ${b.partyName} · ${b.truckNo}` : ""}</td>
                    <td style={td}>
                      <button type="button" onClick={async () => {
                        if (!window.confirm(`Unlink this ${frMoney(p.amt)} freight payment from Ref No ${p.t.freightRefNo}?`)) return;
                        if (await saveTxn(p.bank, { ...p.t, freightRefNo: "", freightFy: "" })) showToast("Freight payment unlinked");
                      }} style={btn("var(--ik-red)")}>Unlink</button>
                    </td>
                  </tr>
                );
              })])}
            </tbody>
          </table>
        </div></div>
      )}

      {/* ── TOTALS ── */}
      {sub === "totals" && (() => {
        const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
        const byMonth = new Map();
        billRows.forEach(r => {
          const k = r.b.billDate.slice(0, 7);
          if (!byMonth.has(k)) byMonth.set(k, { k, label: `${MON[parseInt(k.slice(5), 10) - 1]} ${k.slice(0, 4)}`, bills:0, withFr:0, qty:0, total:0 });
          const g = byMonth.get(k);
          g.bills++; g.qty += r.qty; g.total += r.total; if (r.g) g.withFr++;
        });
        const months = [...byMonth.values()].sort((a, b) => a.k.localeCompare(b.k));
        const byTr = new Map();
        linked.forEach(p => { if (p.t.freightFy && p.t.freightFy !== activeFY) return; const k = p.transporter || "(name not in narration)"; const g = byTr.get(k) || { k, count:0, total:0 }; g.count++; g.total += p.amt; byTr.set(k, g); });
        const trs = [...byTr.values()].sort((a, b) => b.total - a.total);
        const tableWrap = (title, head, body) => (
          <div style={{ ...box, marginBottom:20 }}>
            <div style={{ padding:"10px 14px", fontWeight:800, color:"var(--ik-amber)", fontSize:13, borderBottom:"1px solid var(--ik-border)" }}>{title}</div>
            <div style={{ overflowX:"auto" }}><table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}><thead>{head}</thead><tbody>{body}</tbody></table></div>
          </div>
        );
        const mT = months.reduce((t, m) => ({ bills:t.bills + m.bills, withFr:t.withFr + m.withFr, qty:t.qty + m.qty, total:t.total + m.total }), { bills:0, withFr:0, qty:0, total:0 });
        return (
          <div>
            {tableWrap("By month (bill date)",
              <tr><th style={th}>Month</th><th style={thR}>Bills</th><th style={thR}>With freight</th><th style={thR}>Qty (Qt)</th><th style={thR}>Freight</th><th style={thR}>Per Qt</th></tr>,
              <>
                {months.map(m => (
                  <tr key={m.k}><td style={{ ...td, fontWeight:700 }}>{m.label}</td><td style={tdR}>{m.bills}</td><td style={tdR}>{m.withFr}</td><td style={tdR}>{m.qty.toFixed(2)}</td><td style={tdR}>{frMoney(m.total)}</td><td style={tdR}>{m.qty && m.total ? "₹" + (m.total / m.qty).toFixed(2) : ""}</td></tr>
                ))}
                <tr><td style={{ ...td, fontWeight:800, color:"var(--ik-amber)" }}>TOTAL</td><td style={{ ...tdR, fontWeight:800 }}>{mT.bills}</td><td style={{ ...tdR, fontWeight:800 }}>{mT.withFr}</td><td style={{ ...tdR, fontWeight:800 }}>{mT.qty.toFixed(2)}</td><td style={{ ...tdR, fontWeight:800 }}>{frMoney(mT.total)}</td><td style={{ ...tdR, fontWeight:800 }}>{mT.qty && mT.total ? "₹" + (mT.total / mT.qty).toFixed(2) : ""}</td></tr>
              </>)}
            {tableWrap("By transporter (linked payments)",
              <tr><th style={th}>Transporter</th><th style={thR}>Payments</th><th style={thR}>Total paid</th></tr>,
              <>
                {trs.length === 0 && <tr><td style={{ ...td, color:"var(--ik-muted)" }} colSpan={3}>No linked freight payments yet.</td></tr>}
                {trs.map(g => <tr key={g.k}><td style={td}>{g.k}</td><td style={tdR}>{g.count}</td><td style={tdR}>{frMoney(g.total)}</td></tr>)}
              </>)}
          </div>
        );
      })()}
    </div>
  );
}

function HisabPana({ records, calcAll, fmt }) {
  const [hisabRef, setHisabRef] = useState("");
  const [hisabRec, setHisabRec] = useState(null);
  const [hisabErr, setHisabErr] = useState("");
  const [filterParty, setFilterParty] = useState("");
  const [filterBroker, setFilterBroker] = useState("");

  const allSortedRecords = useMemo(() => {
    const parseRef = (ref) => {
      const s = (ref || "").trim();
      const m = s.match(/^(\d+)(.*)$/);
      if (m) return { num: parseInt(m[1], 10), suffix: m[2].toUpperCase() };
      return { num: Infinity, suffix: s.toUpperCase() }; // non-numeric refs sort to the end
    };
    return [...records].sort((a, b) => {
      const pa = parseRef(a.refNo), pb = parseRef(b.refNo);
      if (pa.num !== pb.num) return pa.num - pb.num;
      return pa.suffix.localeCompare(pb.suffix);
    });
  }, [records]);

  // Party / Broker filters: ◀ ▶ and the counter move only through matching bills
  const norm = (v) => (v || "").trim();
  const sortedRecords = useMemo(() => allSortedRecords.filter(r =>
    (!filterParty || norm(r.partyName) === filterParty) &&
    (!filterBroker || norm(r.brokerName) === filterBroker)
  ), [allSortedRecords, filterParty, filterBroker]);
  // Each list only offers names that exist with the other filter applied
  const partyOptions = useMemo(() => [...new Set(records
    .filter(r => !filterBroker || norm(r.brokerName) === filterBroker)
    .map(r => norm(r.partyName)).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [records, filterBroker]);
  const brokerOptions = useMemo(() => [...new Set(records
    .filter(r => !filterParty || norm(r.partyName) === filterParty)
    .map(r => norm(r.brokerName)).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [records, filterParty]);

  // When a filter changes: keep the current bill if it still matches, else open the first match
  useEffect(() => {
    if (!filterParty && !filterBroker) return;
    if (hisabRec && sortedRecords.some(r => r.refNo === hisabRec.refNo)) return;
    if (sortedRecords.length) {
      const first = sortedRecords[0];
      setHisabRec(first); setHisabRef(first.refNo); setHisabErr("");
    } else {
      setHisabRec(null); setHisabErr("No bills for this filter");
    }
  }, [filterParty, filterBroker]);   // eslint-disable-line react-hooks/exhaustive-deps

// Resolve the full linked cluster (transitive over refA/refB) for a given record,
  // returned in numeric refNo order. Same-FY only (records is already FY-scoped).
  const linkedCluster = useMemo(() => {
    if (!hisabRec) return [];
    const byRef = new Map(records.map(r => [r.refNo.trim().toUpperCase(), r]));
    const seen = new Set();
    const queue = [hisabRec.refNo.trim().toUpperCase()];
    while (queue.length) {
      const key = queue.shift();
      if (seen.has(key)) continue;
      seen.add(key);
      const rec = byRef.get(key);
      if (!rec) continue;
      [rec.refA, rec.refB].forEach(lr => {
        const lk = (lr || "").trim().toUpperCase();
        if (lk && !seen.has(lk)) queue.push(lk);
      });
    }
    const parseRef = (ref) => {
      const s = String(ref || "").trim();
      const m = s.match(/^(\d+)(.*)$/);
      return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
    };
    return [...seen]
      .map(k => byRef.get(k))
      .filter(Boolean)
      .sort((a, b) => {
        const pa = parseRef(a.refNo), pb = parseRef(b.refNo);
        return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
      });
  }, [hisabRec, records]);

  const loadAtIndex = (idx) => {
    if (idx < 0 || idx >= sortedRecords.length) return;
    const rec = sortedRecords[idx];
    setHisabRec(rec);
    setHisabRef(rec.refNo);
    setHisabErr("");
  };

  const loadHisab = () => {
    const ref = hisabRef.trim();
    if (!ref) { setHisabErr("Please enter a Ref No"); return; }
    const idx = sortedRecords.findIndex(r => r.refNo.trim().toUpperCase() === ref.toUpperCase());
    if (idx !== -1) { loadAtIndex(idx); return; }
    // Not in the filtered list: if the Ref No exists at all, clear the filters and open it
    const rec = allSortedRecords.find(r => r.refNo.trim().toUpperCase() === ref.toUpperCase());
    if (!rec) { setHisabErr("Ref No not found!"); setHisabRec(null); return; }
    setFilterParty(""); setFilterBroker("");
    setHisabRec(rec); setHisabRef(rec.refNo); setHisabErr("");
  };

  const currentIndex = hisabRec ? sortedRecords.findIndex(r => r.refNo === hisabRec.refNo) : -1;



  const h = (n) => n !== undefined && n !== null && !isNaN(n) ? Math.round(Number(n)).toString() : "0";
 const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";
  const NUMERIC_TOTAL_KEYS = new Set(["_tds","_brokerageAmt","_finalAmt","_balance"]);
  const sumCol = (rows, k) => rows.reduce((s, r) => s + (parseFloat(r[k]) || 0), 0);
  const PMT_TOTAL_KEYS = new Set(["_finalAmt","bankAmt1","bankAmt2","bankAmt3","_balance"]);
 
  const rh = (pt) => ({ height: Math.round(pt * 0.74)+"px" });
  const fs = (pt) => Math.round(pt * 0.72)+"px";

  const thin = "1px solid #000";
  const hair = "1px solid #aaa";
  // ── Mobile: narrow screens get wrapped controls and a receipt scaled to fit the width ──
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const on = () => setNarrow(mq.matches);
    mq.addEventListener ? mq.addEventListener("change", on) : mq.addListener(on);
    return () => { mq.removeEventListener ? mq.removeEventListener("change", on) : mq.removeListener(on); };
  }, []);
  const receiptBoxRef = useRef(null);
  const [receiptZoom, setReceiptZoom] = useState(1);
  const receiptPad = narrow ? 8 : 30;
  useEffect(() => {
    const el = receiptBoxRef.current;
    if (!el) return;
    const fit = () => setReceiptZoom(Math.min(1, Math.max(0.4, (el.clientWidth - receiptPad * 2) / 496)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hisabRec, receiptPad]);

  // Print / Save PDF: print ONLY the receipts, from a separate hidden frame.
  // (Printing the whole app page made the receipt run off the page on phones.)
  const printHisab = (fileName) => {
    const src = document.querySelector(".hisab-print-cluster");
    if (!src) return;
    const esc = (v) => String(v || "").replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(frame);
    const d = frame.contentDocument;
    d.open();
    d.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(fileName)}</title><style>
      @page { size: A5; margin: 3mm; }
      html, body { margin: 0; padding: 0; background: #fff; }
      .hisab-page { zoom: 0.91; margin: 0 auto !important; background: #fff; page-break-after: always; break-after: page; }
      .hisab-page:last-child { page-break-after: auto; break-after: auto; }
    </style></head><body>${src.innerHTML}</body></html>`);
    d.close();
    const prevTitle = document.title;
    if (fileName) document.title = fileName;          // some browsers name the PDF from the main page
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return; cleaned = true;
      document.title = prevTitle;
      if (frame.parentNode) frame.parentNode.removeChild(frame);
    };
    frame.contentWindow.addEventListener("afterprint", () => setTimeout(cleanup, 500));
    setTimeout(() => {
      frame.contentWindow.focus();
      frame.contentWindow.print();
      setTimeout(cleanup, 120000);                    // safety net (phones return from print() at once)
    }, 300);
  };

  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding: narrow ? "12px 12px" : "9px 12px", color:"var(--ik-text1)", fontSize: narrow ? 16 : 13, outline:"none", width: narrow ? "100%" : 200, flex: narrow ? "1 1 100%" : "0 0 auto", boxSizing:"border-box" };

  return (
    <div>
      <div className="hisab-controls" style={{ display:"flex", flexWrap:"wrap", gap: narrow ? 8 : 12, marginBottom: narrow ? 16 : 28, alignItems:"center" }}>
        <input value={hisabRef} onChange={e => setHisabRef(e.target.value)} onKeyDown={e => e.key==="Enter" && loadHisab()}
          placeholder="Enter Ref No..." style={inp} />
        <button onClick={loadHisab} style={{ background:"linear-gradient(135deg,var(--ik-amber),var(--ik-red))", border:"none", borderRadius:8, padding:"10px 24px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}>Load</button>
        <button onClick={() => loadAtIndex(currentIndex - 1)} disabled={currentIndex <= 0}
          style={{ background: currentIndex <= 0 ? "var(--ik-border)" : "var(--ik-line)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"10px 16px", color:"var(--ik-text0)", fontWeight:700, fontSize:14, cursor: currentIndex <= 0 ? "not-allowed" : "pointer" }}>◀</button>
        <button onClick={() => loadAtIndex(currentIndex + 1)} disabled={currentIndex === -1 || currentIndex >= sortedRecords.length - 1}
          style={{ background: (currentIndex === -1 || currentIndex >= sortedRecords.length - 1) ? "var(--ik-border)" : "var(--ik-line)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"10px 16px", color:"var(--ik-text0)", fontWeight:700, fontSize:14, cursor: (currentIndex === -1 || currentIndex >= sortedRecords.length - 1) ? "not-allowed" : "pointer" }}>▶</button>
       {hisabRec && <button onClick={() => printHisab(document.title)} style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"10px 24px", color:"var(--ik-sky)", fontWeight:700, fontSize:14, cursor:"pointer" }}>🖨 Print</button>}
        {hisabRec && <button onClick={() => {
          const clean = (s) => String(s || "").trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ");
          const parts = [hisabRec.refNo, hisabRec.billNo, hisabRec.partyName, hisabRec.brokerName]
            .map(clean).filter(Boolean);
          const fileName = parts.join(" - ") || "hisab";
          printHisab(fileName);
        }} style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"10px 24px", color:"var(--ik-green)", fontWeight:700, fontSize:14, cursor:"pointer" }}>📄 Save PDF</button>}
        {hisabErr && <span style={{ color:"var(--ik-red)", fontWeight:600 }}>{hisabErr}</span>}
        {hisabRec && <span style={{ color:"var(--ik-muted)", fontSize:12 }}>{currentIndex + 1} / {sortedRecords.length}{(filterParty || filterBroker) ? " (filtered)" : ""}</span>}
      </div>

      {/* Party / Broker filters */}
      <div className="hisab-controls" style={{ display:"flex", flexWrap:"wrap", gap: narrow ? 8 : 12, marginTop: narrow ? -8 : -16, marginBottom: narrow ? 16 : 24, alignItems:"center" }}>
        <select value={filterParty} onChange={e => setFilterParty(e.target.value)} aria-label="Filter by party"
          style={{ ...inp, width: narrow ? "100%" : 280, flex: narrow ? "1 1 100%" : "0 0 auto", color: filterParty ? "var(--ik-amber)" : "var(--ik-text1)", fontWeight: filterParty ? 700 : 400, cursor:"pointer" }}>
          <option value="">All parties ({partyOptions.length})</option>
          {partyOptions.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        <select value={filterBroker} onChange={e => setFilterBroker(e.target.value)} aria-label="Filter by broker"
          style={{ ...inp, width: narrow ? "100%" : 220, flex: narrow ? "1 1 100%" : "0 0 auto", color: filterBroker ? "var(--ik-amber)" : "var(--ik-text1)", fontWeight: filterBroker ? 700 : 400, cursor:"pointer" }}>
          <option value="">All brokers ({brokerOptions.length})</option>
          {brokerOptions.map(b => <option key={b} value={b}>{b}</option>)}
        </select>
        {(filterParty || filterBroker) && (
          <button onClick={() => { setFilterParty(""); setFilterBroker(""); setHisabErr(""); }}
            style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"10px 16px", color:"var(--ik-text2)", fontWeight:700, fontSize:13, cursor:"pointer" }}>
            ✕ Clear filters
          </button>
        )}
      </div>

      {hisabRec && (
        <div>
          {/* Linked refs banner — clickable to jump to each */}
          {linkedCluster.length > 1 && (
            <div style={{ marginBottom:16, padding:"10px 14px", background:"var(--ik-panel)", border:"1px solid var(--ik-amber)", borderRadius:8, display:"flex", alignItems:"center", gap:10, flexWrap:"wrap" }}>
              <span style={{ fontSize:12, color:"var(--ik-amber)", fontWeight:700 }}>🔗 Linked bills:</span>
              {linkedCluster.map(r => (
                <button
                  key={r.refNo}
                  onClick={() => { setHisabRec(r); setHisabRef(r.refNo); setHisabErr(""); }}
                  style={{
                    padding:"5px 12px", borderRadius:6, border:"none", fontSize:12, fontWeight:700, cursor:"pointer",
                    background: r.refNo === hisabRec.refNo ? "var(--ik-amber)" : "var(--ik-border)",
                    color: r.refNo === hisabRec.refNo ? "var(--ik-bg)" : "var(--ik-text3)"
                  }}
                >
                  {r.refNo}
                </button>
              ))}
              <span style={{ fontSize:11, color:"var(--ik-muted)", marginLeft:4 }}>(all print together)</span>
            </div>
          )}

          {/* On-screen: the loaded receipt */}
          <div ref={receiptBoxRef} style={{ background:"#e0e0e0", padding: receiptPad, borderRadius:8, overflow:"hidden" }}>
            <div style={{ zoom: receiptZoom }}>
              <HisabReceipt rec={hisabRec} />
            </div>
          </div>

          {/* Print-only: every cluster member, each its own page */}
          <div className="hisab-print-cluster" style={{ display:"none" }}>
            {linkedCluster.map(r => (
              <HisabReceipt key={r.refNo} rec={r} calcAll={calcAll} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PurchaseTDSTab({ records, fmt, partyPans, activeFY }) {
const fyStartYear = parseInt((activeFY || "2026-27").split("-")[0], 10); // e.g. 2026 from "2026-27"
  const FY_MONTHS = [
    { label: "April",     y: fyStartYear,     m: 4  },
    { label: "May",       y: fyStartYear,     m: 5  },
    { label: "June",      y: fyStartYear,     m: 6  },
    { label: "July",      y: fyStartYear,     m: 7  },
    { label: "August",    y: fyStartYear,     m: 8  },
    { label: "September", y: fyStartYear,     m: 9  },
    { label: "October",   y: fyStartYear,     m: 10 },
    { label: "November",  y: fyStartYear,     m: 11 },
    { label: "December",  y: fyStartYear,     m: 12 },
    { label: "January",   y: fyStartYear + 1, m: 1  },
    { label: "February",  y: fyStartYear + 1, m: 2  },
    { label: "March",     y: fyStartYear + 1, m: 3  },
  ];

  const [selectedMonth, setSelectedMonth] = useState("");
  const [summaryView, setSummaryView] = useState(false);

 const panInfoFor = (party) => (partyPans && partyPans[(party || "").trim()]) || { pan: "", verified: false };

  const parseBillNo = (bn) => {
    const s = String(bn || "").trim();
    const mm = s.match(/^(\d+)(.*)$/);
    return mm ? { num: parseInt(mm[1], 10), suf: mm[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
  };

   const monthBills = useMemo(() => {
    if (!selectedMonth) return [];
    const [y, m] = selectedMonth.split("-").map(Number);
    return records
      .filter(r => {
        const tds = parseFloat(r._tds) || 0;
        if (tds <= 0 || !r.billDate) return false;
        const [by, bm] = r.billDate.split('-').map(Number);
        return by === y && bm === m;
      })
      .sort((a, b) => {
        const pa = (a.partyName || "").trim().toLowerCase();
        const pb = (b.partyName || "").trim().toLowerCase();
        if (pa !== pb) return pa.localeCompare(pb);
        if (a.billDate !== b.billDate) return a.billDate.localeCompare(b.billDate);
        const ba = parseBillNo(a.billNo), bb = parseBillNo(b.billNo);
        return ba.num !== bb.num ? ba.num - bb.num : ba.suf.localeCompare(bb.suf);
      });
  }, [records, selectedMonth]);

  const detailedRows = useMemo(() => {
    const rows = [];
    let curParty = null, subtotal = 0;
    const closeParty = () => { if (curParty !== null) rows.push({ type: "subtotal", partyName: curParty, tds: subtotal }); };
    monthBills.forEach(r => {
      const party = (r.partyName || "").trim();
      if (party !== curParty) { closeParty(); curParty = party; subtotal = 0; }
      const tds = parseFloat(r._tds) || 0;
      subtotal += tds;
      rows.push({ type: "bill", r, tds });
    });
    closeParty();
    return rows;
  }, [monthBills]);

  const summaryRows = useMemo(() => {
    const map = new Map();
    monthBills.forEach(r => {
      const party = (r.partyName || "").trim();
      map.set(party, (map.get(party) || 0) + (parseFloat(r._tds) || 0));
    });
    return [...map.entries()].map(([partyName, tds]) => ({ partyName, tds }));
  }, [monthBills]);

  const grandTotalTDS = monthBills.reduce((s, r) => s + (parseFloat(r._tds) || 0), 0);
  const monthLabel = FY_MONTHS.find(fm => `${fm.y}-${fm.m}` === selectedMonth)?.label || "";

  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", maxWidth:220 };
  const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";
  const th = { padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const thR = { ...th, textAlign:"right" };
  const td = { padding:"8px 12px", color:"var(--ik-text2)", fontSize:12, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { ...td, textAlign:"right" };

  const printTable = () => {
    if (monthBills.length === 0) return;
    const w = window.open('', '', 'height=700,width=900');
    let html = `<style>
      @page { size: A4; margin: 10mm; }
      body { font-family: Arial, sans-serif; }
      h2 { font-size: 15px; margin: 0 0 10px; }
      table { width:100%; border-collapse: collapse; font-size: 11px; }
      th, td { border: 1px solid #000; padding: 4px 8px; white-space: nowrap; }
      th { background: #eee; text-align: left; }
      .r { text-align: right; }
      .sub { font-weight: bold; background: #f5f5f5; }
      .grand { font-weight: bold; background: #ddd; }
      .miss { color: #b00; font-weight: bold; }
    </style>`;
    html += `<h2>PURCHASE TDS ${summaryView ? "SUMMARY" : "DETAIL"} — ${monthLabel}</h2>`;
    const panCell = (party) => {
      const { pan, verified } = panInfoFor(party);
      if (!pan) return `<span class="miss">PAN MISSING</span>`;
      return `${pan}${verified ? ' ✓ Verified' : ' (unverified)'}`;
    };
    if (summaryView) {
      html += `<table><thead><tr><th>Party Name</th><th>PAN</th><th class="r">TDS</th></tr></thead><tbody>`;
      summaryRows.forEach(row => {
        html += `<tr><td>${row.partyName}</td><td>${panCell(row.partyName)}</td><td class="r">₹${Math.round(row.tds).toLocaleString("en-IN")}</td></tr>`;
      });
      html += `<tr class="grand"><td colspan="2">GRAND TOTAL</td><td class="r">₹${Math.round(grandTotalTDS).toLocaleString("en-IN")}</td></tr></tbody></table>`;
    } else {
   html += `<table><thead><tr><th>Ref No</th><th>Bill No</th><th>Date</th><th>Party Name</th><th>PAN</th><th class="r">TDS</th></tr></thead><tbody>`;
      detailedRows.forEach(row => {
        if (row.type === "bill") {
          html += `<tr><td>${row.r.refNo || ""}</td><td>${row.r.billNo || ""}</td><td>${fmtDate(row.r.billDate)}</td><td>${row.r.partyName || ""}</td><td>${panCell(row.r.partyName)}</td><td class="r">₹${Math.round(row.tds).toLocaleString("en-IN")}</td></tr>`;
        } else {
          html += `<tr class="sub"><td colspan="5">SUBTOTAL — ${row.partyName}</td><td class="r">₹${Math.round(row.tds).toLocaleString("en-IN")}</td></tr>`;
        }
      });
      html += `<tr class="grand"><td colspan="5">GRAND TOTAL</td><td class="r">₹${Math.round(grandTotalTDS).toLocaleString("en-IN")}</td></tr></tbody></table>`;
    }
    w.document.write(html); w.document.close(); w.print();
  };



  const exportSummaryCSV = () => {
    if (summaryRows.length === 0) return;

    const esc = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = [];
    lines.push(["Party Name", "PAN", "TDS"].map(esc).join(","));

    summaryRows.forEach(row => {
      const pan = panInfoFor(row.partyName).pan || "PAN MISSING";
      lines.push([row.partyName, pan, Math.round(row.tds)].map(esc).join(","));
    });

    lines.push(["GRAND TOTAL", "", Math.round(grandTotalTDS)].map(esc).join(","));

    const csv = lines.join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Purchase_TDS_Summary_${monthLabel || "month"}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };
  
  const PanText = ({ party }) => {
    const { pan, verified } = panInfoFor(party);
    if (!pan) return <span style={{ color:"var(--ik-red)", fontWeight:700 }}>⚠ PAN MISSING</span>;
    return (
      <span>
        {pan}{" "}
        {verified
          ? <span style={{ color:"var(--ik-green)", fontWeight:700 }}>✓ Verified</span>
          : <span style={{ color:"var(--ik-amber)", fontWeight:600 }}>(unverified)</span>}
      </span>
    );
  };

  return (
    <div>
      <div style={{ display:"flex", gap:16, marginBottom:20, alignItems:"center", flexWrap:"wrap" }}>
        <select style={inp} value={selectedMonth} onChange={e => setSelectedMonth(e.target.value)}>
          <option value="">— Select Month —</option>
          {FY_MONTHS.map(fm => <option key={`${fm.y}-${fm.m}`} value={`${fm.y}-${fm.m}`}>{fm.label}</option>)}
        </select>

        <label style={{ display:"flex", alignItems:"center", gap:6, cursor:"pointer", fontSize:12, color:"var(--ik-text2)", background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"8px 12px" }}>
          <input type="checkbox" checked={summaryView} onChange={e => setSummaryView(e.target.checked)} style={{ cursor:"pointer", width:15, height:15 }} />
          Summary view
        </label>

    {selectedMonth && monthBills.length > 0 && (
          <>
            <button onClick={printTable} style={{ background:"var(--ik-blue)", border:"none", borderRadius:8, padding:"9px 16px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}>
              🖨️ Print
            </button>
            {summaryView && (
              <button onClick={exportSummaryCSV} style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"9px 16px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}>
                ⬇️ Export CSV
              </button>
            )}
          </>
        )}
      </div>

      {!selectedMonth ? (
        <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>Select a month to view its TDS entries.</div>
      ) : monthBills.length === 0 ? (
        <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>No TDS entries for {monthLabel}.</div>
      ) : (
        <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflow:"hidden" }}>
          <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
            {summaryView ? (
              <>
                <thead>
                  <tr style={{ background:"var(--ik-panel)" }}>
                    <th style={th}>Party Name</th>
                    <th style={th}>PAN</th>
                    <th style={{ ...thR, borderRight:"none" }}>TDS</th>
                  </tr>
                </thead>
                <tbody>
                  {summaryRows.map((row, i) => (
                    <tr key={row.partyName} style={{ borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }}>
                      <td style={td}>{row.partyName}</td>
                      <td style={td}><PanText party={row.partyName} /></td>
                      <td style={{ ...tdR, borderRight:"none", color:"var(--ik-amber)", fontWeight:700 }}>₹{fmt(Math.round(row.tds))}</td>
                    </tr>
                  ))}
                  <tr style={{ background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)" }}>
                    <td colSpan={2} style={{ ...td, fontWeight:700, color:"var(--ik-amber)" }}>GRAND TOTAL</td>
                    <td style={{ ...tdR, borderRight:"none", fontWeight:800, color:"var(--ik-amber)" }}>₹{fmt(Math.round(grandTotalTDS))}</td>
                  </tr>
                </tbody>
              </>
            ) : (
              <>
          <thead>
                  <tr style={{ background:"var(--ik-panel)" }}>
                    <th style={th}>Ref No</th>
                    <th style={th}>Bill No</th>
                    <th style={th}>Date</th>
                    <th style={th}>Party Name</th>
                    <th style={th}>PAN</th>
                    <th style={{ ...thR, borderRight:"none" }}>TDS</th>
                  </tr>
                </thead>
                <tbody>
                  {detailedRows.map((row) => (
                    row.type === "bill" ? (
                    <tr key={`bill-${row.r.refNo}`} style={{ borderBottom:"1px solid var(--ik-border)", background:"var(--ik-bg)" }}>
                        <td style={td}>{row.r.refNo}</td>
                        <td style={td}>{row.r.billNo}</td>
                        <td style={td}>{fmtDate(row.r.billDate)}</td>
                        <td style={td}>{row.r.partyName}</td>
                        <td style={td}><PanText party={row.r.partyName} /></td>
                        <td style={{ ...tdR, borderRight:"none" }}>₹{fmt(Math.round(row.tds))}</td>
                      </tr>
                    ) : (
                      <tr key={`sub-${row.partyName}`} style={{ background:"var(--ik-panel2)", borderBottom:"2px solid var(--ik-border)" }}>
                        <td colSpan={5} style={{ ...td, fontWeight:700, color:"var(--ik-text3)" }}>SUBTOTAL — {row.partyName}</td>
                        <td style={{ ...tdR, borderRight:"none", fontWeight:700, color:"var(--ik-green)" }}>₹{fmt(Math.round(row.tds))}</td>
                      </tr>
                    )
                  ))}
                  <tr style={{ background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)" }}>
                    <td colSpan={5} style={{ ...td, fontWeight:700, color:"var(--ik-amber)" }}>GRAND TOTAL</td>
                    <td style={{ ...tdR, borderRight:"none", fontWeight:800, color:"var(--ik-amber)" }}>₹{fmt(Math.round(grandTotalTDS))}</td>
                  </tr>
                </tbody>
              </>
            )}
          </table>
        </div>
      )}
    </div>
  );
}

function RenamePartyTab({ records, setRecords, salesWorkingData, setSalesWorkingData, parties, setParties, calcTDS, calcAll, showToast, claimRules, activeFY, purchaseFlashData = [] }) {
  const [mode, setMode] = useState("purchase"); // "purchase" or "sales"
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);

  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%" };
  const lbl = { fontSize:11, fontWeight:600, color:"var(--ik-muted)", letterSpacing:"0.3px", display:"block", marginBottom:5 };

  // Source options depend on mode
 // Source list = every name in Manage Parties + every name used on this FY's bills
 // (before: only names with bills in the current FY, so many parties were missing)
 const sourceOptions = useMemo(() => {
    const fromParties = (parties || []);
    const fromBills = mode === "purchase"
      ? records.map(r => r.partyName)
      : [...records.map(r => r.deliveryAt), ...salesWorkingData.map(s => s.partyName)];
    return [...new Set([...fromParties, ...fromBills].map(x => (x || "").trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b));
  }, [mode, records, salesWorkingData, parties]);

  // Target dropdown: existing names + Flash names (purchase). Flash names are labelled "As per Flash".
  const flashNames = useMemo(() => new Set(purchaseFlashData.map(f => (f.partyName || "").trim()).filter(Boolean)), [purchaseFlashData]);
  const targetOptions = useMemo(() => {
    const pool = mode === "purchase"
      ? [...(parties || []), ...flashNames, ...sourceOptions]
      : [...sourceOptions, ...(parties || [])];
    return [...new Set(pool.map(x => (x || "").trim()).filter(Boolean))]
      .filter(x => x !== source.trim())
      .sort((a, b) => {
        if (mode === "purchase") {
          const fa = flashNames.has(a), fb = flashNames.has(b);
          if (fa !== fb) return fa ? -1 : 1;   // Flash names first
        }
        return a.localeCompare(b);
      });
  }, [mode, parties, flashNames, sourceOptions, source]);

  // Impact counts (computed from in-memory data — fast, no DB round-trip for preview)
const impact = useMemo(() => {
    if (!source) return null;
    if (mode === "purchase") {
      const purchaseCount = records.filter(r => r.partyName === source).length;
      const targetExists = !!target && records.some(r => r.partyName === target);
      return { purchaseCount, targetExists };
    } else {
      const purchaseCount = records.filter(r => r.deliveryAt === source).length;
      const workingCount = salesWorkingData.filter(s => s.partyName === source).length;
      const targetExists = !!target && (records.some(r => r.deliveryAt === target) || salesWorkingData.some(s => s.partyName === target));
      return { purchaseCount, workingCount, targetExists };
    }
  }, [mode, source, target, records, salesWorkingData]);

  const handleRename = async () => {
    const src = source.trim();
    const tgt = target.trim();
    if (!src) { showToast("Select a source party", "error"); return; }
    if (!tgt) { showToast("Enter a target name", "error"); return; }
    if (src === tgt) { showToast("Source and target are the same", "error"); return; }

    if (mode === "purchase") {
      const merging = records.some(r => r.partyName === tgt);
      const msg = merging
        ? `MERGE: "${src}" into existing party "${tgt}".\n\nAll purchase bills of "${src}" will move to "${tgt}", and TDS for "${tgt}" will be recomputed across the combined bills.\n\nProceed?`
        : `RENAME purchase party "${src}" → "${tgt}".\n\nAll its purchase bills move to the new name and TDS is recomputed.\n\nProceed?`;
      if (!confirm(msg)) return;

      setBusy(true);
      // 1. Bulk rename in Supabase
      const ok = await renamePurchaseParty(src, tgt);
      if (!ok) { setBusy(false); showToast("Failed to rename — check connection", "error"); return; }

      // 2. Update Manage parties list: remove old; add new if not present
      if (parties.includes(src)) await deleteParty(src);
      if (!parties.includes(tgt)) await addParty(tgt);

      // 3. Reload records fresh from DB so state matches
      const fresh = await loadRecords(activeFY);

      // 4. Recompute TDS for the target party's bills against the unified set
      const targetBills = fresh.filter(r => r.partyName === tgt);
      for (const bill of targetBills) {
        const tds = bill.partyName ? calcTDS(bill, fresh) : 0;
        const cdRule = claimRules.find(r => r.partyName === bill.deliveryAt)?.cdRule || "standard";
        const c = calcAll(bill, tds, cdRule);
        const rec = { ...bill, _tds: tds, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt, _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance };
        const ok = await upsertRecord(rec, activeFY);
        const idx = fresh.findIndex(r => r.refNo === rec.refNo);
        if (idx >= 0) fresh[idx] = rec;
      }

      // 5. Sync state
      setRecords(fresh);
      setParties(prev => {
        const without = prev.filter(p => p !== src);
        return without.includes(tgt) ? without : [...without, tgt].sort();
      });

      setBusy(false);
      setSource(""); setTarget("");
      showToast(`Purchase party renamed → "${tgt}" (${targetBills.length} bills, TDS recomputed)`);
    } else {
      // SALES mode — rename deliveryAt + sales_working partyName + claim_rules party
      const targetExists = records.some(r => r.deliveryAt === tgt);
      if (targetExists) {
        if (!confirm(`WARNING: "${tgt}" already exists as a sales party. This will MERGE them. Are you sure?`)) return;
      } else {
        if (!confirm(`RENAME sales party "${src}" → "${tgt}" across purchases, sales working, and claim rules.\n\nProceed?`)) return;
      }

      setBusy(true);
      const ok1 = await renamePurchaseDeliveryAt(src, tgt);
      const ok2 = await renameSalesWorkingParty(src, tgt);
      const ok3 = await renameClaimRuleParty(src, tgt);
      if (!ok1 || !ok2 || !ok3) { setBusy(false); showToast("Partial failure — check connection and console", "error"); return; }

      // Reload affected data to sync state
      const freshRecords = await loadRecords(activeFY);
      const freshWorking = await loadSalesWorking(activeFY);
      setRecords(freshRecords);
      setSalesWorkingData(freshWorking);

      setBusy(false);
      setSource(""); setTarget("");
      showToast(`Sales party renamed "${src}" → "${tgt}"`);
    }
  };

  return (
    <div>
      {/* Mode toggle */}
      <div style={{ display:"flex", gap:8, marginBottom:20 }}>
        {["purchase", "sales"].map(m => (
          <button key={m} onClick={() => { setMode(m); setSource(""); setTarget(""); }}
            style={{ padding:"8px 18px", borderRadius:8, border:"none",
              background: mode === m ? "var(--ik-blue)" : "var(--ik-border)",
              color: mode === m ? "#fff" : "var(--ik-text3)", fontWeight:700, cursor:"pointer", fontSize:13 }}>
            {m === "purchase" ? "Purchase Party (TDS)" : "Sales Party (Delivery At)"}
          </button>
        ))}
      </div>

      <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"20px 22px", maxWidth:640 }}>
        <div style={{ fontSize:13, color:"var(--ik-muted)", marginBottom:16 }}>
          {mode === "purchase"
            ? "Rename or merge a PURCHASE party. Updates all purchase records and recomputes TDS for the target party."
            : "Rename a SALES party (Delivery At). Updates purchases, sales working, and claim rules."}
        </div>

        <div style={{ marginBottom:14 }}>
          <label style={lbl}>Source party (current name)</label>
          <input list="renameSourceList" value={source} onChange={e => setSource(e.target.value)} placeholder="Select existing party..." style={inp} />
          <datalist id="renameSourceList">
            {sourceOptions.map(o => <option key={o} value={o} />)}
          </datalist>
        </div>

        <div style={{ marginBottom:16 }}>
          <label style={lbl}>Target name (corrected name)</label>
          <input list="renameTargetList" value={target} onChange={e => setTarget(e.target.value)} placeholder="Select or type the correct name..." style={inp} />
          <datalist id="renameTargetList">
            {targetOptions.map(o => (
              <option key={o} value={o}>{mode === "purchase" && flashNames.has(o) ? "As per Flash" : ""}</option>
            ))}
          </datalist>
          {mode === "purchase" && target.trim() && (
            flashNames.has(target.trim())
              ? <div style={{ marginTop:6, fontSize:11, color:"var(--ik-green)", fontWeight:700 }}>✓ As per Flash</div>
              : <div style={{ marginTop:6, fontSize:11, color:"var(--ik-amber)", fontWeight:600 }}>Not in current Purchase Flash</div>
          )}
        </div>

        {impact && (
          <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"12px 14px", marginBottom:16, fontSize:12, color:"var(--ik-text2)" }}>
            <div><strong>{impact.purchaseCount}</strong> purchase record(s) use "{source}".</div>
            {mode === "purchase" && impact.targetExists && (
              <div style={{ color:"var(--ik-amber)", marginTop:6, fontWeight:600 }}>⚠️ "{target}" already exists — this will MERGE the two parties and recompute their combined TDS.</div>
            )}
            {mode === "sales" && impact.targetExists && (
              <div style={{ color:"var(--ik-red)", marginTop:6, fontWeight:600 }}>⚠️ "{target}" already exists as a sales party — proceeding will merge them.</div>
            )}
          </div>
        )}

        <button onClick={handleRename} disabled={busy}
          style={{ background: busy ? "var(--ik-muted)" : "var(--ik-green)", border:"none", borderRadius:8, padding:"12px 24px", color:"#fff", fontWeight:700, fontSize:14, cursor: busy ? "not-allowed" : "pointer" }}>
          {busy ? "Working..." : (mode === "purchase" ? "Rename / Merge Purchase Party" : "Rename Sales Party")}
        </button>
      </div>
    </div>
  );
}

function getFinancialYear(dateStr) {
  if (!dateStr) return null;
  const [y, m] = dateStr.split("-").map(Number);
  if (!y || !m) return null;
  const startYear = m >= 4 ? y : y - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function detectFYMismatch(records, activeFY) {
  const sample = records.slice(0, 20);
  const detected = new Set();

  for (const r of sample) {
    // purchase flash uses billDate; sales flash uses date
    const fy = getFinancialYear(r.date || r.billDate);
    if (fy) detected.add(fy);
  }

  if (detected.size === 0) {
    return { ok: false, reason: "Could not detect financial year from pasted dates." };
  }

  const allWrong = [...detected].every(fy => fy !== activeFY);
  if (allWrong) {
    return {
      ok: false,
      reason: `Pasted data appears to be FY ${[...detected].join(', ')}, but the app is set to ${activeFY}. Switch to the correct FY before importing.`
    };
  }

  return { ok: true };
}

function ExternalSourcePurchaseTab({ records, setRecords, calcTDS, calcAll, purchaseFlashData, setPurchaseFlashData, showToast, parties, setParties, brokers, setBrokers, addBroker, salesWorkingData, setSalesWorkingData, claimRules, activeFY }) {
  const [subTab, setSubTab] = useState("flash");
  const [status, setStatus] = useState("");
  const [renameMode, setRenameMode] = useState("purchase");
  const [renameSource, setRenameSource] = useState("");
  const [renameTarget, setRenameTarget] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  // Party update review: { title, rows: [{ refNo, billDate, from, to, flashParty, checked }] }
  const [partyReview, setPartyReview] = useState(null);
  const [partyReviewBusy, setPartyReviewBusy] = useState(false);

  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%" };

  // ── FY GUARD ──
  const handleFlashImport = async () => {
    const pasted = prompt("Paste Flash purchase data (with header row):");
    if (!pasted) return;

    const parsed = parseFlashPurchase(pasted);
    if (parsed.length === 0) {
      setStatus("❌ Invalid format — check column order / tabs.");
      return;
    }

    const check = detectFYMismatch(parsed, activeFY);
    if (!check.ok) {
      setStatus(check.reason);
      showToast(check.reason, "error");
      return;
    }

    setStatus(`⏳ Importing ${parsed.length} Flash rows...`);
    
    const res = await replacePurchaseFlash(parsed, activeFY);
    if (!res || !res.ok) {
      const msg = `❌ ${res?.error || "Failed to save Flash data."}`;
      setStatus(msg);
      showToast(msg, "error");
      return;
    }

    setPurchaseFlashData(parsed);

    const flashParties = [...new Set(parsed.map(r => r.partyName).filter(Boolean))];
    const newParties = flashParties.filter(p => !parties.includes(p));
    for (const p of newParties) await addParty(p);
    if (newParties.length > 0) setParties(prev => [...new Set([...prev, ...newParties])].sort());

    const flashBrokers = [...new Set(parsed.map(r => r.brokerName).filter(Boolean))];
    const newBrokers = flashBrokers.filter(b => !brokers.includes(b));
    for (const b of newBrokers) await addBroker(b);
    if (newBrokers.length > 0) setBrokers(prev => [...new Set([...prev, ...newBrokers])].sort());

    setStatus(`✅ Flash imported: ${parsed.length} rows. ${newParties.length} new parties, ${newBrokers.length} new brokers added to Manage.`);
  };

  const parsePurchaseData = (pastedText) => {
    const lines = pastedText.trim().split('\n');
    const out = [];

const num = (s) => {
    const t = (s || "").trim().replace(/,/g, '');   // ← add .replace(/,/g,'')
    if (t === "" || t === "0") return "";
    return t;
};
    const text0 = (s) => {
      const t = (s || "").trim();
      return t === "0" ? "" : t;
    };
    const date = (s) => {
      const t = (s || "").trim();
      if (t === "" || t === "0") return "";
      if (/^0?0-0?1-1900$/.test(t)) return "";
      const parts = t.split('-');
      if (parts.length === 3 && parts[2].length === 4) {
        const [dd, mm, yyyy] = parts;
        return `${yyyy}-${mm.padStart(2,'0')}-${dd.padStart(2,'0')}`;
      }
      return t;
    };

    lines.forEach((line, idx) => {
      if (idx === 0 && line.toUpperCase().includes('REF NO')) return;
      const c = line.split('\t');
      if (c.length < 27) return;

      out.push({
        refNo: (c[0] || "").trim(),
        deliveryAt: (c[1] || "").trim(),
        truckNo: (c[2] || "").trim(),
        partyName: text0(c[3]),
        brokerName: text0(c[4]),
        billDate: date(c[5]),
        billNo: (c[6] || "").trim(),
        rate: num(c[7]),
        billQty: num(c[8]),
        receiveQty: num(c[9]),
        halfKgValue: num(c[10]),
        cdPct: num(c[11]),
        qualityClaim: num(c[12]),
        hammali: num(c[13]),
        freight: num(c[14]),
        others: num(c[15]),
        brokerageAmt: num(c[16]),
        bankAmt1: num(c[17]), bankDate1: date(c[18]), bankName1: text0(c[19]),
        bankAmt2: num(c[20]), bankDate2: date(c[21]), bankName2: text0(c[22]),
        bankAmt3: num(c[23]), bankDate3: date(c[24]), bankName3: text0(c[25]),
        note: text0(c[26]),
        brokerageRate: "", tcs: "", refA: "", refB: ""
      });
    });

    return out;
  };

    const handleImport = async () => {
    const pasted = prompt("Paste Excel purchase data (with header row):");
    if (!pasted) return;

    const parsed = parsePurchaseData(pasted);
    if (parsed.length === 0) {
      setStatus("❌ Invalid format — check column order / tabs.");
      return;
    }

    // Reject import if any bill date falls outside the active FY
    const fyStartYear = parseInt(activeFY.split("-")[0], 10);
    const fyMin = `${fyStartYear}-04-01`;
    const fyMax = `${fyStartYear + 1}-03-31`;
    const outOfRange = parsed.filter(r => r.billDate && (r.billDate < fyMin || r.billDate > fyMax));
    if (outOfRange.length > 0) {
      const sample = outOfRange.slice(0, 3).map(r => `${r.refNo || "?"} (${r.billDate})`).join(", ");
      setStatus(`❌ Import cancelled: ${outOfRange.length} row(s) have dates outside FY ${activeFY}. e.g. ${sample}`);
      return;
    }

    setStatus(`⏳ Importing ${parsed.length} rows...`);

    // Sort so earlier bills establish the threshold first (ties broken by refNo)
    const sortedParsed = [...parsed].sort((a, b) => {
      if (a.billDate !== b.billDate) return a.billDate.localeCompare(b.billDate);
      const pa = String(a.refNo || "").match(/^(\d+)/);
      const pb = String(b.refNo || "").match(/^(\d+)/);
      return (parseInt(pa?.[1]) || 0) - (parseInt(pb?.[1]) || 0);
    });

    // Start with existing DB records only.
    // Each parsed row is calculated against previously-processed rows,
    // so duplicate billNos within the same import batch do NOT see each other.
    const merged = [...records];
    const finalRecords = [...records];
    let saved = 0;

    for (const p of sortedParsed) {
      // Calculate TDS BEFORE this row enters the dataset
      const tds = p.partyName ? calcTDS(p, merged) : 0;
      const cdRule = claimRules.find(r => r.partyName === p.deliveryAt)?.cdRule || "standard";
      const c = calcAll(p, tds, cdRule);
      const record = {
        ...p,
        _tds: tds, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty,
        _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt,
        _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance
      };

      const ok = await upsertRecord(record, activeFY);
      if (ok) saved++;

      // Now add the computed record so subsequent rows see it
      const mIdx = merged.findIndex(r => r.refNo.trim().toUpperCase() === record.refNo.trim().toUpperCase());
      if (mIdx >= 0) merged[mIdx] = record; else merged.push(record);

      const fIdx = finalRecords.findIndex(r => r.refNo.trim().toUpperCase() === record.refNo.trim().toUpperCase());
      if (fIdx >= 0) finalRecords[fIdx] = record; else finalRecords.push(record);
    }

    // Recompute all bills of every party touched by this import (back-dated safety)
    const affected = [...new Set(parsed.map(p => p.partyName).filter(Boolean))];
    const { ok: recOk, records: recomputed } = await recomputePartiesTDS(affected, finalRecords, claimRules, "all", activeFY);
    setRecords(recomputed);
    setStatus(recOk
      ? `✅ Imported ${saved} of ${parsed.length} rows. TDS recomputed for ${affected.length} party(ies).`
      : `⚠️ Imported ${saved}, but TDS recompute failed — check connection.`);
  };

 const parseFlashPurchase = (pastedText) => {
    const lines = pastedText.trim().split('\n');
    const out = [];

   const num = (s) => {
    const t = (s || "").trim().replace(/,/g, '');   // ← add .replace(/,/g,'')
    if (t === "" || t === "0") return "";
    return t;
};
    const text0 = (s) => {
      const t = (s || "").trim();
      return t === "0" ? "" : t;
    };
    const date = (s) => {
      const t = (s || "").trim();
      if (t === "" || t === "0") return "";
      if (/^0?0-0?1-1900$/.test(t)) return "";
      const parts = t.split('-');
      if (parts.length === 3 && parts[2].length === 4) {
        const [dd, mm, yyyy] = parts;
        return `${yyyy}-${mm.padStart(2,'0')}-${dd.padStart(2,'0')}`;
      }
      return t;
    };

    lines.forEach((line, idx) => {
      if (idx === 0 && line.toUpperCase().includes('REF NO')) return;
      const c = line.split('\t');
      if (c.length < 9) return;

      out.push({
        refNo: (c[0] || "").trim(),
        deliveryAt: (c[1] || "").trim(),
        truckNo: (c[2] || "").trim(),
        partyName: text0(c[3]),
        brokerName: text0(c[4]),
        billDate: date(c[5]),
        billNo: (c[6] || "").trim(),
        rate: num(c[7]),
        billQty: num(c[8])
      });
    });

    return out;
  };





  return (
    <div>
      <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>📥 EXTERNAL SOURCE PURCHASE</h2>

     <div style={{ display:"flex", gap:8, marginBottom:20 }}>
        {["excel", "flash", "rename"].map(t => (
          <button key={t} onClick={() => setSubTab(t)}
            style={{ padding:"10px 20px", borderRadius:8, border:"none",
              background: subTab === t ? "var(--ik-amber)" : "var(--ik-border)",
              color: subTab === t ? "var(--ik-bg)" : "var(--ik-text3)", fontWeight:700, cursor:"pointer" }}>
            {t === "excel" ? "📊 Excel" : t === "flash" ? "⚡ Flash" : "✏️ Rename Party"}
          </button>
        ))}
      </div>

      {subTab === "excel" && (
        <div>
          <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center" }}>
            <button onClick={handleImport}
              style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}>
              📋 Paste Excel Data
            </button>
            {status && <span style={{ fontSize:13, color:"var(--ik-text2)", fontWeight:600 }}>{status}</span>}
          </div>
          <div style={{ background:"var(--ik-panel)", padding:"16px", borderRadius:8, border:"1px solid var(--ik-border)", fontSize:12, color:"var(--ik-muted)", lineHeight:1.6 }}>
            <p style={{ marginBottom:8 }}><strong>Expected columns (in order):</strong></p>
            <p>Ref No, Delivery At, Truck No, Party Name, Broker Name, Bill Date, Bill No, Rate, Bill Qty, Receive Qty, 0.5KG Value, CD%, Quality Claim, Hammali, Freight, Others, Brokerage Amount, Bank 1 Amount/Date/Name, Bank 2 Amount/Date/Name, Bank 3 Amount/Date/Name, Note</p>
            <p style={{ marginTop:8 }}>Final Amount and Balance are calculated automatically — do not include them. Dates DD-MM-YYYY. Zeros and 00-01-1900 dates import as blank.</p>
          </div>
        </div>
      )}

     {subTab === "flash" && (
        <div>
          <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center" }}>
            <button onClick={handleFlashImport}
              style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}>
              📋 Paste Flash Data
            </button>
            <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600 }}>
              Flash rows: <span style={{ color:"var(--ik-amber)" }}>{purchaseFlashData.length}</span>
            </div>
            {status && <span style={{ fontSize:13, color:"var(--ik-text2)", fontWeight:600 }}>{status}</span>}
          </div>
            {(() => {
            // Data is unique on refNo (your discipline) — build a Map for O(1) lookup
            const dataByRef = new Map(records.map(r => [r.refNo.trim().toUpperCase(), r]));
            const flashRefSet = new Set(purchaseFlashData.map(f => f.refNo.trim().toUpperCase()));

            const presentBoth = [];
            const partyMismatch = [];
            const inFlashNotData = [];
            purchaseFlashData.forEach(f => {
              const key = f.refNo.trim().toUpperCase();
              const d = dataByRef.get(key);
              if (!d) { inFlashNotData.push(f); return; }
              if ((d.partyName || "").trim() === (f.partyName || "").trim()) presentBoth.push({ flash: f, data: d });
              else partyMismatch.push({ flash: f, data: d });
            });
            const inDataNotFlash = records.filter(r => !flashRefSet.has(r.refNo.trim().toUpperCase()));

            const th = { padding:"8px 6px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", fontSize:10 };
            const td = { padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)", fontSize:10 };
            const secBox = { marginBottom:30 };
            const secHead = { fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:12 };

            // ---- ACTION: Update Data from Flash (pull 9 fields, keep worked values, recompute) ----
            // ── PARTY UPDATE (with review) ──────────────────────────────────────
            // Every change goes through a review box: ticked Ref Nos are updated, unticked are left alone.
            const flashPartyOf = new Map(purchaseFlashData.map(f => [f.refNo.trim().toUpperCase(), (f.partyName || "").trim()]));

            // Row button: all bills of the old party → the new party (old "update all" behaviour).
            // Bills that Flash still shows under the old party start UNticked.
            const openRowReview = (flash, data) => {
              const from = (data.partyName || "").trim();
              const to = (flash.partyName || "").trim();
              const rows = records
                .filter(r => (r.partyName || "").trim() === from)
                .map(r => {
                  const fp = flashPartyOf.get((r.refNo || "").trim().toUpperCase());
                  return { refNo: r.refNo, billDate: r.billDate, from, to, flashParty: fp ?? null, checked: fp !== from };
                })
                .sort((x, y) => String(x.refNo).localeCompare(String(y.refNo), undefined, { numeric: true }));
              setPartyReview({ title: `"${from}" → "${to}"`, rows });
            };

            // Header button: every mismatch row → the party its own Flash row shows.
            const openAllReview = () => {
              const rows = partyMismatch.map(({ flash, data }) => ({
                refNo: data.refNo, billDate: data.billDate, from: (data.partyName || "").trim(),
                to: (flash.partyName || "").trim(), flashParty: (flash.partyName || "").trim(), checked: true
              }));
              setPartyReview({ title: "All party mismatches → party as per Flash", rows });
            };

            const applyPartyReview = async () => {
              const list = (partyReview?.rows || []).filter(r => r.checked && r.to && r.to !== r.from);
              if (list.length === 0) { showToast("Nothing ticked", "error"); return; }

              const fyStartYear = parseInt(activeFY.split("-")[0], 10);
              const fyMin = `${fyStartYear}-04-01`;
              const fyMax = `${fyStartYear + 1}-03-31`;
              const outside = list.filter(r => r.billDate && (r.billDate < fyMin || r.billDate > fyMax));
              if (outside.length) {
                showToast(`Nothing changed: bill date outside FY ${activeFY} for Ref No ${outside.map(x => x.refNo).join(", ")}`, "error");
                return;
              }

              setPartyReviewBusy(true);
              const newParty = new Map(list.map(r => [String(r.refNo).trim().toUpperCase(), r.to]));
              const merged = records.map(r => {
                const np = newParty.get((r.refNo || "").trim().toUpperCase());
                return np ? { ...r, partyName: np } : r;
              });

              let done = 0;
              for (const r of merged) {
                if (!newParty.has((r.refNo || "").trim().toUpperCase())) continue;
                const tds = r.partyName ? calcTDS(r, merged) : 0;
                const cdRule = claimRules.find(cr => cr.partyName === r.deliveryAt)?.cdRule || "standard";
                const c = calcAll(r, tds, cdRule);
                const finalRecord = { ...r, _tds: tds, _cdRule: cdRule, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt, _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance };
                const ok = await upsertRecord(finalRecord, activeFY);
                if (!ok) {
                  setPartyReviewBusy(false);
                  showToast(`Failed at Ref No ${r.refNo} after ${done} updated — check connection, then refresh`, "error");
                  return;
                }
                done++;
              }

              // TDS depends on each party's running total → recompute BOTH old and new parties
              const affected = [...new Set(list.flatMap(r => [r.from, r.to]))];
              const { ok: recOk, records: newRecs } = await recomputePartiesTDS(affected, merged, claimRules, "changed", activeFY);
              if (!recOk) showToast("Party updated, but TDS refresh failed — check connection", "error");
              setRecords(newRecs);
              setPartyReviewBusy(false);
              setPartyReview(null);
              const skipped = partyReview.rows.length - list.length;
              showToast(`Updated party on ${done} bill${done === 1 ? "" : "s"}${skipped ? ` · ${skipped} left unchanged` : ""}`);
            };

            // ---- ACTION: Add Flash row into Data ----
            const handleAdd = async (flash) => {
              if (!confirm(`Add Ref No ${flash.refNo} to Data?`)) return;
              const base = {
                refNo: flash.refNo, deliveryAt: flash.deliveryAt, truckNo: flash.truckNo,
                partyName: flash.partyName, brokerName: flash.brokerName,
                billDate: flash.billDate, billNo: flash.billNo,
                rate: flash.rate, billQty: flash.billQty,
                receiveQty:"", halfKgValue:"", cdPct:"", qualityClaim:"", hammali:"", freight:"", others:"",
                brokerageRate:"", brokerageAmt:"", tcs:"", note:"",
                bankAmt1:"", bankDate1:"", bankName1:"", bankAmt2:"", bankDate2:"", bankName2:"", bankAmt3:"", bankDate3:"", bankName3:"",
                refA:"", refB:""
              };
              const tds = base.partyName ? calcTDS(base, records) : 0;
              const cdRule = claimRules.find(r => r.partyName === base.deliveryAt)?.cdRule || "standard";
               const c = calcAll(base, tds, cdRule);
              const record = { ...base, _tds: tds, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt, _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance };
              const fyStartYear = parseInt(activeFY.split("-")[0], 10);
              const fyMin = `${fyStartYear}-04-01`;
              const fyMax = `${fyStartYear + 1}-03-31`;
              if (record.billDate && (record.billDate < fyMin || record.billDate > fyMax)) {
                showToast(`Cannot add: bill date ${record.billDate} is outside FY ${activeFY}`, "error");
                return;
              }
              const ok = await upsertRecord(record, activeFY);
              if (!ok) { showToast("Failed to add — check connection", "error"); return; }
              const mergedAdd = [...records, record];
              const { ok: recOk, records: newRecs } = await recomputePartiesTDS([record.partyName], mergedAdd, claimRules, "changed", activeFY);
              if (!recOk) showToast("Added, but TDS refresh failed — check connection", "error");
              setRecords(newRecs);
              showToast(`Ref No ${flash.refNo} added to Data`);
            };

            // ---- ACTION: Remove Data row ----
            const handleRemove = async (data) => {
              if (!confirm(`Remove Ref No ${data.refNo} from Data? (Not in Flash)`)) return;
              const ok = await deleteRecord(data.refNo, activeFY);
              if (!ok) { showToast("Failed to remove — check connection", "error"); return; }
              setRecords(prev => prev.filter(r => r.refNo !== data.refNo));
              showToast(`Ref No ${data.refNo} removed from Data`);
            };

            const printList = (title, rows, cols) => {
              const w = window.open('', '', 'height=600,width=900');
              let html = `<h2>${title}</h2><table border="1" cellpadding="8" cellspacing="0" style="width:100%;border-collapse:collapse"><thead><tr style="background:#f0f0f0">`;
              cols.forEach(c => html += `<th>${c.label}</th>`);
              html += `<th>Notes</th></tr></thead><tbody>`;
              rows.forEach(r => {
                html += '<tr>';
                cols.forEach(c => html += `<td>${r[c.key] ?? ""}</td>`);
                html += '<td style="height:40px"></td></tr>';
              });
              html += `</tbody></table><p>Total: ${rows.length}</p>`;
              w.document.write(html); w.document.close(); w.print();
            };

            return (
              <div>
                {/* SUMMARY */}
                <div style={{ display:"flex", gap:16, marginBottom:24, flexWrap:"wrap" }}>
                  {[
                    { label:"Flash rows", val:purchaseFlashData.length, color:"var(--ik-amber)" },
                    { label:"Present in both", val:presentBoth.length, color:"var(--ik-green)" },
                    { label:"Party mismatch", val:partyMismatch.length, color:"var(--ik-amber)" },
                    { label:"In Flash, not Data", val:inFlashNotData.length, color:"var(--ik-sky)" },
                    { label:"In Data, not Flash", val:inDataNotFlash.length, color:"var(--ik-red)" },
                  ].map(s => (
                    <div key={s.label} style={{ flex:1, minWidth:140, background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)" }}>
                      <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>{s.label}</div>
                      <div style={{ fontSize:24, fontWeight:800, color:s.color }}>{s.val}</div>
                    </div>
                  ))}
                </div>

                {/* SECTION 1: PRESENT IN BOTH */}
                <div style={secBox}>
                  <div style={secHead}>✅ Present in Both (refNo & party match)</div>
                  {presentBoth.length === 0 ? (
                    <div style={{ padding:16, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>None</div>
                  ) : (
                    <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto", maxHeight:400, overflowY:"auto" }}>
                      <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                        <thead><tr style={{ background:"var(--ik-panel)", position:"sticky", top:0 }}>
                          <th style={th}>Ref No</th><th style={th}>Party</th>
                          <th style={th}>Flash Rate</th><th style={th}>Data Rate</th>
                          <th style={th}>Flash Qty</th><th style={th}>Data Qty</th>
                          <th style={th}>Flash Bill No</th><th style={th}>Data Bill No</th>
                          <th style={{ ...th, textAlign:"center" }}>Action</th>
                        </tr></thead>
                        <tbody>
                          {presentBoth.map(({ flash, data }) => (
                            <tr key={`pb-${data.refNo}`} style={{ borderBottom:"1px solid var(--ik-border)" }}>
                              <td style={{ ...td, fontWeight:600 }}>{flash.refNo}</td>
                              <td style={td}>{flash.partyName}</td>
                              <td style={td}>₹{flash.rate}</td><td style={td}>₹{data.rate}</td>
                              <td style={td}>{flash.billQty}</td><td style={td}>{data.billQty}</td>
                              <td style={td}>{flash.billNo}</td><td style={td}>{data.billNo}</td>
                              <td style={{ ...td, textAlign:"center" }}>
                               <span style={{ color:"var(--ik-green)", fontSize:12, fontWeight:600 }}>✓</span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* SECTION 2: PARTY MISMATCH */}
                <div style={secBox}>
                  <div style={{ ...secHead, display:"flex", alignItems:"center", gap:12, flexWrap:"wrap" }}>
                    ⚠️ Party Mismatch (refNo matches, party differs)
                    {partyMismatch.length > 1 && (
                      <button onClick={openAllReview} style={{ background:"var(--ik-blue)", border:"none", borderRadius:6, padding:"6px 12px", color:"#fff", fontWeight:700, fontSize:11, cursor:"pointer" }}>
                        🔄 Update All ({partyMismatch.length})
                      </button>
                    )}
                  </div>
                  {partyReview && (() => {
                    const rows = partyReview.rows;
                    const nTick = rows.filter(r => r.checked).length;
                    const setRow = (i, v) => setPartyReview(prev => ({ ...prev, rows: prev.rows.map((r, j) => j === i ? { ...r, checked: v } : r) }));
                    const setAll = (v) => setPartyReview(prev => ({ ...prev, rows: prev.rows.map(r => ({ ...r, checked: v })) }));
                    return (
                      <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999, padding:16 }}>
                        <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:20, width:"100%", maxWidth:720, maxHeight:"85vh", display:"flex", flexDirection:"column" }}>
                          <div style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:4 }}>Review party update</div>
                          <div style={{ fontSize:12, color:"var(--ik-amber)", fontWeight:700, marginBottom:4 }}>{partyReview.title}</div>
                          <div style={{ fontSize:11, color:"var(--ik-muted)", marginBottom:12 }}>
                            Untick any Ref No you don't want changed. Rows where Flash still shows the old party start unticked.
                          </div>
                          <div style={{ display:"flex", gap:8, marginBottom:10 }}>
                            <button type="button" onClick={() => setAll(true)} style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:6, padding:"5px 10px", color:"var(--ik-text2)", fontSize:11, cursor:"pointer" }}>Tick all</button>
                            <button type="button" onClick={() => setAll(false)} style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:6, padding:"5px 10px", color:"var(--ik-text2)", fontSize:11, cursor:"pointer" }}>Untick all</button>
                            <span style={{ marginLeft:"auto", fontSize:12, color:"var(--ik-text2)", alignSelf:"center" }}>{nTick} of {rows.length} ticked</span>
                          </div>
                          <div style={{ overflowY:"auto", border:"1px solid var(--ik-border)", borderRadius:8 }}>
                            <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                              <thead><tr style={{ background:"var(--ik-bg)", position:"sticky", top:0 }}>
                                <th style={{ ...th, width:36 }}></th>
                                <th style={th}>Ref No</th><th style={th}>Bill Date</th>
                                <th style={th}>Current party</th><th style={th}>Will become</th><th style={th}>Flash shows</th>
                              </tr></thead>
                              <tbody>
                                {rows.map((r, i) => (
                                  <tr key={r.refNo} onClick={() => setRow(i, !r.checked)} style={{ cursor:"pointer", opacity: r.checked ? 1 : 0.45, borderBottom:"1px solid var(--ik-border)" }}>
                                    <td style={{ ...td, textAlign:"center" }}>
                                      <input type="checkbox" checked={r.checked} onChange={e => setRow(i, e.target.checked)} onClick={e => e.stopPropagation()} />
                                    </td>
                                    <td style={{ ...td, fontWeight:600 }}>{r.refNo}</td>
                                    <td style={td}>{r.billDate ? r.billDate.split("-").reverse().join("-") : ""}</td>
                                    <td style={{ ...td, color:"var(--ik-amber)" }}>{r.from}</td>
                                    <td style={{ ...td, color:"var(--ik-green)" }}>{r.to}</td>
                                    <td style={{ ...td, color: r.flashParty === null ? "var(--ik-muted)" : r.flashParty === r.to ? "var(--ik-green)" : "var(--ik-red)" }}>
                                      {r.flashParty === null ? "not in Flash" : r.flashParty}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <div style={{ display:"flex", gap:12, marginTop:16 }}>
                            <button type="button" disabled={partyReviewBusy || nTick === 0} onClick={applyPartyReview}
                              style={{ flex:1, background: nTick && !partyReviewBusy ? "var(--ik-blue)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:12, color:"#fff", fontWeight:700, fontSize:14, cursor: nTick && !partyReviewBusy ? "pointer" : "not-allowed" }}>
                              {partyReviewBusy ? "Updating…" : `UPDATE ${nTick} BILL${nTick === 1 ? "" : "S"}`}
                            </button>
                            <button type="button" disabled={partyReviewBusy} onClick={() => setPartyReview(null)}
                              style={{ flex:1, background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:12, color:"var(--ik-text3)", fontWeight:700, fontSize:14, cursor:"pointer" }}>
                              CANCEL
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  {partyMismatch.length === 0 ? (
                    <div style={{ padding:16, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>None</div>
                  ) : (
                    <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto", maxHeight:400, overflowY:"auto" }}>
                      <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                        <thead><tr style={{ background:"var(--ik-panel)", position:"sticky", top:0 }}>
                          <th style={th}>Ref No</th><th style={th}>Data Party (current)</th><th style={th}>Flash Party (new)</th>
                          <th style={{ ...th, textAlign:"center" }}>Action</th>
                        </tr></thead>
                        <tbody>
                          {partyMismatch.map(({ flash, data }) => (
                            <tr key={`pm-${data.refNo}`} style={{ borderBottom:"1px solid var(--ik-border)" }}>
                              <td style={{ ...td, fontWeight:600 }}>{flash.refNo}</td>
                              <td style={{ ...td, background:"#f5950b22", color:"var(--ik-amber)", fontWeight:600 }}>{data.partyName}</td>
                              <td style={{ ...td, color:"var(--ik-green)" }}>{flash.partyName}</td>
                              <td style={{ ...td, textAlign:"center" }}>
                                <button onClick={() => openRowReview(flash, data)} style={{ background:"var(--ik-blue)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>🔄 Update Party</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* SECTION 3: IN FLASH, NOT IN DATA */}
                <div style={secBox}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
                    <div style={secHead}>➕ In Flash, not in Data (Add these)</div>
                    {inFlashNotData.length > 0 && (
                      <button onClick={() => printList("IN FLASH, NOT IN DATA", inFlashNotData, [
                        { key:"refNo", label:"Ref No" }, { key:"partyName", label:"Party" }, { key:"deliveryAt", label:"Delivery At" },
                        { key:"billDate", label:"Bill Date" }, { key:"billNo", label:"Bill No" }, { key:"rate", label:"Rate" }, { key:"billQty", label:"Qty" }
                      ])} style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"8px 16px", color:"#fff", fontWeight:600, fontSize:12, cursor:"pointer" }}>🖨️ Print</button>
                    )}
                  </div>
                  {inFlashNotData.length === 0 ? (
                    <div style={{ padding:16, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>None</div>
                  ) : (
                    <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto", maxHeight:400, overflowY:"auto" }}>
                      <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                        <thead><tr style={{ background:"var(--ik-panel)", position:"sticky", top:0 }}>
                          <th style={th}>Ref No</th><th style={th}>Party</th><th style={th}>Delivery At</th>
                          <th style={th}>Bill Date</th><th style={th}>Bill No</th><th style={th}>Rate</th><th style={th}>Qty</th>
                          <th style={{ ...th, textAlign:"center" }}>Action</th>
                        </tr></thead>
                        <tbody>
                          {inFlashNotData.map((f, i) => (
                            <tr key={`fnd-${f.refNo}-${i}`} style={{ borderBottom:"1px solid var(--ik-border)" }}>
                              <td style={{ ...td, fontWeight:600 }}>{f.refNo}</td>
                              <td style={{ ...td, color: f.partyName ? "var(--ik-text2)" : "var(--ik-red)" }}>{f.partyName || "(blank)"}</td>
                              <td style={td}>{f.deliveryAt}</td><td style={td}>{f.billDate}</td>
                              <td style={td}>{f.billNo}</td><td style={td}>₹{f.rate}</td><td style={td}>{f.billQty}</td>
                              <td style={{ ...td, textAlign:"center" }}>
                                <button onClick={() => handleAdd(f)} style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>➕ Add</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* SECTION 4: IN DATA, NOT IN FLASH */}
                <div style={secBox}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
                    <div style={secHead}>❌ In Data, not in Flash (Remove these)</div>
                    {inDataNotFlash.length > 0 && (
                      <button onClick={() => printList("IN DATA, NOT IN FLASH", inDataNotFlash, [
                        { key:"refNo", label:"Ref No" }, { key:"partyName", label:"Party" }, { key:"deliveryAt", label:"Delivery At" },
                        { key:"billNo", label:"Bill No" }, { key:"rate", label:"Rate" }
                      ])} style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"8px 16px", color:"#fff", fontWeight:600, fontSize:12, cursor:"pointer" }}>🖨️ Print</button>
                    )}
                  </div>
                  {inDataNotFlash.length === 0 ? (
                    <div style={{ padding:16, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>None</div>
                  ) : (
                    <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto", maxHeight:400, overflowY:"auto" }}>
                      <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                        <thead><tr style={{ background:"var(--ik-panel)", position:"sticky", top:0 }}>
                          <th style={th}>Ref No</th><th style={th}>Party</th><th style={th}>Delivery At</th>
                          <th style={th}>Bill No</th><th style={th}>Rate</th>
                          <th style={{ ...th, textAlign:"center" }}>Action</th>
                        </tr></thead>
                        <tbody>
                          {inDataNotFlash.map(d => (
                            <tr key={`dnf-${d.refNo}`} style={{ borderBottom:"1px solid var(--ik-border)" }}>
                              <td style={{ ...td, fontWeight:600 }}>{d.refNo}</td>
                              <td style={td}>{d.partyName}</td><td style={td}>{d.deliveryAt}</td>
                              <td style={td}>{d.billNo}</td><td style={td}>₹{d.rate}</td>
                              <td style={{ ...td, textAlign:"center" }}>
                                <button onClick={() => handleRemove(d)} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:9, cursor:"pointer" }}>❌ Remove</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      )}
{subTab === "rename" && (
<RenamePartyTab
  purchaseFlashData={purchaseFlashData}
  records={records}
  setRecords={setRecords}
  salesWorkingData={salesWorkingData}
  setSalesWorkingData={setSalesWorkingData}
  parties={parties}
  setParties={setParties}
  calcTDS={calcTDS}
  calcAll={calcAll}
  showToast={showToast}
  claimRules={claimRules}
  activeFY={activeFY}
/>
      )}
    
    </div>
  );
}


function MultiSelectDropdown({ options, selected, onChange, placeholder = "Select..." }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();

  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const toggle = (val) => {
    onChange(
      selected.includes(val)
        ? selected.filter((v) => v !== val)
        : [...selected, val]
    );
  };

  const allSelected = selected.length === options.length && options.length > 0;
  const label =
    selected.length === 0
      ? placeholder
      : selected.length === 1
      ? selected[0]
      : `${selected.length} parties selected`;

  return (
    <div ref={ref} style={{ position: "relative", minWidth: 220 }}>
      <button
        onClick={() => setOpen((p) => !p)}
        style={{
          width: "100%",
          background: "var(--ik-bg)",
          border: "1px solid var(--ik-border)",
          borderRadius: 8,
          padding: "9px 12px",
          color: selected.length ? "var(--ik-text1)" : "var(--ik-muted)",
          fontSize: 13,
          fontWeight: 600,
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          textAlign: "left"
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {label}
        </span>
        <span style={{ marginLeft: 8, fontSize: 10 }}>{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            background: "var(--ik-panel)",
            border: "1px solid var(--ik-border)",
            borderRadius: 8,
            zIndex: 1000,
            maxHeight: 320,
            overflowY: "auto",
            boxShadow: "0 8px 24px rgba(0,0,0,.5)"
          }}
        >
          {/* Actions */}
          <div
            style={{
              display: "flex",
              gap: 8,
              padding: "8px 12px",
              borderBottom: "1px solid var(--ik-border)",
              position: "sticky",
              top: 0,
              background: "var(--ik-panel)",
              zIndex: 1
            }}
          >
            <button
              onClick={() => onChange([...options])}
              style={{
                flex: 1,
                background: allSelected ? "var(--ik-green)" : "var(--ik-border)",
                border: "none",
                borderRadius: 6,
                padding: "5px 10px",
                color: "#fff",
                fontWeight: 700,
                fontSize: 11,
                cursor: "pointer"
              }}
            >
              Select All
            </button>
            <button
              onClick={() => onChange([])}
              style={{
                flex: 1,
                background: selected.length ? "var(--ik-red)" : "var(--ik-border)",
                border: "none",
                borderRadius: 6,
                padding: "5px 10px",
                color: "#fff",
                fontWeight: 700,
                fontSize: 11,
                cursor: "pointer"
              }}
            >
              Clear
            </button>
          </div>

          {/* Options */}
          {options.map((opt) => {
            const isChecked = selected.includes(opt);
            return (
              <div
                key={opt}
                onClick={() => toggle(opt)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "9px 14px",
                  cursor: "pointer",
                  fontSize: 12,
                  color: "var(--ik-text2)",
                  borderBottom: "1px solid var(--ik-bg)",
                  background: isChecked ? "#22c55e11" : "transparent"
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "var(--ik-border)")}
                onMouseLeave={(e) =>
                  (e.currentTarget.style.background = isChecked ? "#22c55e11" : "transparent")
                }
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  readOnly
                  style={{ width: 14, height: 14, cursor: "pointer", accentColor: "var(--ik-green)" }}
                />
                <span style={{ fontWeight: isChecked ? 600 : 400 }}>{opt}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function App() {
 
  // USER MANAGEMENT STATES
const [currentUser, setCurrentUser] = useState(null);
const [activeFY, setActiveFY] = useState("2026-27");
const [financialYears, setFinancialYears] = useState([]);  
const [newFYStart, setNewFYStart] = useState("");
const [navScrollWidth, setNavScrollWidth] = useState(0);
const [recalcTdsFY, setRecalcTdsFY] = useState("2025-26");  
const [users, setUsers] = useState([]);
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newUserRole, setNewUserRole] = useState("Restricted");
  const [selectedTabs, setSelectedTabs] = useState(["entry", "data"]);
  const [editingUserId, setEditingUserId] = useState(null);
  const [selectedFYs, setSelectedFYs] = useState([]);
  const [editFYs, setEditFYs] = useState([]);
  const [editTabs, setEditTabs] = useState([]);
  const [editUsername, setEditUsername] = useState("");
const [editRole, setEditRole] = useState("Restricted");

const allTabs = ["entry", "data", "externalSourcePurchase", "pmt", "hisab", "manage", "banking", "reconcile", "sales", "purchaseSalesReconcile", "tds", "claimManagement", "loan", "freight" ,"users","tdsReconcile"];
const tabLabels = {
  entry: "+ New Entry",
  data: "☰ Data",
  externalSourcePurchase: "📥 External Source Purchase",
  pmt: "💳 Payment",
  hisab: "📋 Hisab",
  manage: "⚙ Manage",
  banking: "🏦 Banking",
  reconcile: "🔗 Reconcile",
  sales: "💰 Sales",
  purchaseSalesReconcile: "🔗 Purchase-Sales Reconcile",
  claimManagement: "📋 Claim Mgmt",
  tds: "🧾 TDS",
  users: "👥 Users",
  loan: "💰 Loan",
  freight: "🚚 Freight",
  tdsReconcile: "🧾 TDS Reconcile",
};
  useEffect(() => {
  (async () => {
    const loaded = await loadAppUsers();
    if (loaded.length > 0) setUsers(loaded);
  })();
}, []);

// Restore Supabase Auth session on load — keeps you logged in across refreshes.
// Waits for app_users to load so access is never granted before the profile is known.
useEffect(() => {
  if (users.length === 0) return;   // profiles not loaded yet — don't decide access
  (async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user) {
      const email = session.user.email || "";
      const profile = users.find(u => u.username.toLowerCase() === email.toLowerCase());
      if (profile) {
        setCurrentUser(profile);
      } else {
        await supabase.auth.signOut();
        setCurrentUser(null);
      }
    }
  })();
}, [users]);

const handleLogin = async () => {
    const email = loginUsername.trim();      // now an email
    const password = loginPassword.trim();

    if (!email || !password) {
      showToast("ENTER EMAIL & PASSWORD", "error");
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      showToast(error.message || "LOGIN FAILED", "error");
      return;
    }

   const profile = users.find(u => u.username.toLowerCase() === email.toLowerCase());

    if (!profile) {
      await supabase.auth.signOut();
      showToast("No profile found for this account — contact admin", "error");
      return;
    }
    setCurrentUser(profile);

    setLoginUsername("");
    setLoginPassword("");
    showToast("WELCOME!");
  };

 const handleLogout = async () => {
  await supabase.auth.signOut();
  setCurrentUser(null);
  setView("entry");
  showToast("LOGGED OUT!");
};

// Auto-logout after inactivity
useEffect(() => {
  if (!currentUser) return;
  const TIMEOUT = 30 * 60 * 1000; // 30 minutes
  let timer;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { handleLogout(); }, TIMEOUT);
  };
  const events = ["mousemove", "keydown", "click", "scroll", "touchstart"];
  events.forEach(e => window.addEventListener(e, reset));
  reset();
  return () => {
    clearTimeout(timer);
    events.forEach(e => window.removeEventListener(e, reset));
  };
}, [currentUser]);  

// Prevent mouse-wheel from changing focused number inputs (accidental edits)
useEffect(() => {
  const stopWheel = (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === "number" && document.activeElement === e.target) {
      e.target.blur();
    }
  };
  document.addEventListener("wheel", stopWheel, { passive: true });
  return () => document.removeEventListener("wheel", stopWheel);
}, []);

// ---- Loan Party handlers ----
const addLoanPartyHandler = async () => {
  const name = newLoanParty.trim();
  if (!name) { showToast("Enter party name", "error"); return; }
  if (loanParties.some(p => p.partyName.toLowerCase() === name.toLowerCase())) {
    showToast("Party already exists", "error"); return;
  }
  const ok = await addLoanParty(name);
  if (!ok) { showToast("Failed to save — check connection", "error"); return; }
  setLoanParties(await loadLoanParties());
  setNewLoanParty("");
  showToast("Loan party added");
};

const addLoanBrokerHandler = async () => {
  const name = newLoanBroker.trim();
  if (!name) { showToast("Enter broker name", "error"); return; }
  if (loanBrokers.some(b => b.brokerName.toLowerCase() === name.toLowerCase())) {
    showToast("Broker already exists", "error"); return;
  }
  const ok = await addLoanBroker(name);
  if (!ok) { showToast("Failed to save — check connection", "error"); return; }
  setLoanBrokers(await loadLoanBrokers());
  setNewLoanBroker("");
  showToast("Loan broker added");
};
  
// FY string (e.g. "2026-27") from a YYYY-MM-DD date
const fyFromDate = (dateStr) => {
  if (!dateStr) return activeFY;
  const [y, m] = dateStr.split("-").map(Number);
  const startY = m < 4 ? y - 1 : y; // Jan-Mar belong to previous FY
  return `${startY}-${String((startY + 1) % 100).padStart(2, "0")}`;
};

const is15h = (partyName) => !!loanParties.find(p => p.partyName === partyName)?.form15h;

const handleSaveLoan = async () => {
  const f = loanForm;

  if (!f.partyName) { showToast("Select a loan party", "error"); return; }
  if (!f.brokerName) { showToast("Select a broker", "error"); return; }
  if (!(parseFloat(f.principal) > 0)) { showToast("Enter principal", "error"); return; }
  if (!(parseFloat(f.interestRate) >= 0)) { showToast("Enter interest rate", "error"); return; }
  if (!(parseFloat(f.brokerageRate) >= 0)) { showToast("Enter brokerage rate", "error"); return; }
  if (!f.startDate) { showToast("Enter start date", "error"); return; }
  if (f.loanType === "fixed" && !(parseFloat(f.months) > 0)) { showToast("Enter term months", "error"); return; }

const calc = calcLoan({
    principal: f.principal, interestRate: f.interestRate, brokerageRate: f.brokerageRate,
    loanType: f.loanType, months: f.months, days: f.days, noTds: is15h(f.partyName)
  });
  // Term 1 window (fixed only)
  const dueDate = f.loanType === "fixed" ? calculateFixedLoanDueDate(f.startDate, f.months) : null;
  if (f.loanType === "fixed" && !dueDate) {
    showToast("Enter a valid start date and term", "error");
    return;
  }

  // 1. Create the loan (identity + unchanging fields). due_date kept for legacy but no longer authoritative.
  const loanId = await createLoan({
    partyName: f.partyName, brokerName: f.brokerName,
    principal: parseFloat(f.principal),
    interestRate: parseFloat(f.interestRate),
    brokerageRate: parseFloat(f.brokerageRate),
    loanType: f.loanType, startDate: f.startDate, dueDate
  });
  if (!loanId) { showToast("Failed to save loan — check connection", "error"); return; }

  // 2. Fixed loans: Term 1 = interest event + brokerage accrual, both stamped term_number 1
  if (f.loanType === "fixed") {
    const paymentDate = f.startDate; // interest paid upfront on start
    const fy = fyFromDate(paymentDate);

  const evOk = await addLoanInterestEvent({
      loanId, termNumber: 1, startDate: f.startDate, dueDate,
      termMonths: parseFloat(f.months), termDays: null,
      interestAmt: calc.interest, interestTds: calc.interestTDS, netParty: calc.netParty,
      interestRate: parseFloat(f.interestRate), brokerageRate: parseFloat(f.brokerageRate),
      form15h: is15h(f.partyName),
      paymentDate, financialYear: fy
    });
    if (!evOk) { showToast("Loan saved, but interest event failed — check connection", "error"); return; }

    const acOk = await addLoanBrokerageAccrual({
      loanId, termNumber: 1, brokerName: f.brokerName, amount: calc.brokerage, accrualDate: f.startDate
    });
    if (!acOk) { showToast("Interest saved, but brokerage accrual failed — check connection", "error"); return; }
  }

  // Reload loan data
  setLoanInterestEvents(await loadLoanInterestEvents());
  setActiveFixedLoans(await loadActiveFixedLoans());
  setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());
  setLoansWithTerms(await loadLoansWithTerms());

  showToast("Loan saved!");
  setLoanForm({ partyName:"", brokerName:"", principal:"", interestRate:"", brokerageRate:"", loanType:"fixed", startDate:"", months:"", days:"" });
};
  
const handleRenewLoan = async () => {
  const loan = activeFixedLoans.find(l => l.id === renewLoanId);
  if (!loan) { showToast("Select a loan to renew", "error"); return; }
  if (!(parseFloat(renewMonths) > 0)) { showToast("Enter renewal term (months)", "error"); return; }
  if (!(parseFloat(renewInterestRate) >= 0)) { showToast("Enter renewal interest rate", "error"); return; }
  if (!(parseFloat(renewBrokerageRate) >= 0)) { showToast("Enter renewal brokerage rate", "error"); return; }
  const months = parseFloat(renewMonths);
  const iRate = parseFloat(renewInterestRate);
  const bRate = parseFloat(renewBrokerageRate);

  // New term inherits its start from the latest term's due date
  const termStart = loan.dueDate;                 // derived latest due date from loadActiveFixedLoans
  const nextTerm = (loan.latestTerm || 0) + 1;

  // Use the NEW rates entered for this renewal
 const calc = calcLoan({
    principal: loan.principal, interestRate: iRate, brokerageRate: bRate,
    loanType: "fixed", months, days: null, noTds: is15h(loan.partyName)
  });
  // New term's due date = its start + renewal months
  const newDueDate = calculateFixedLoanDueDate(termStart, months);
  if (!newDueDate) { showToast("Enter a valid renewal term and check the current due date", "error"); return; }

  const paymentDate = termStart;                  // interest paid on the term's start (old due date)
  const fy = fyFromDate(paymentDate);

  // 1. New interest event for this term
const evOk = await addLoanInterestEvent({
    loanId: loan.id, termNumber: nextTerm, startDate: termStart, dueDate: newDueDate,
    termMonths: months, termDays: null,
    interestAmt: calc.interest, interestTds: calc.interestTDS, netParty: calc.netParty,
    interestRate: iRate, brokerageRate: bRate,
    form15h: is15h(loan.partyName),
    paymentDate, financialYear: fy
  });
  if (!evOk) { showToast("Renew failed at interest event — check connection", "error"); return; }

  // Keep the loan's stored rate in sync with the latest renewal
  await updateLoanRates(loan.id, iRate, bRate);

  // 2. New brokerage accrual for this term
  const acOk = await addLoanBrokerageAccrual({
    loanId: loan.id, termNumber: nextTerm, brokerName: loan.brokerName,
    amount: calc.brokerage, accrualDate: termStart
  });
  if (!acOk) { showToast("Interest saved, brokerage accrual failed — check connection", "error"); return; }

  // Reload — due date recomputes from the new latest term
  setLoanInterestEvents(await loadLoanInterestEvents());
  setActiveFixedLoans(await loadActiveFixedLoans());
  setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());
  setLoansWithTerms(await loadLoansWithTerms());

  showToast(`Renewed — Term ${nextTerm}, new due date ${newDueDate.split("-").reverse().join("-")}`);
setRenewLoanId("");
  setRenewMonths("");
  setRenewInterestRate("");
  setRenewBrokerageRate("");
};
  
    const handleAddUser = async () => {
    const username = newUsername.trim();
    
    if (!username) {
      showToast("ENTER USERNAME & PASSWORD", "error");
      return;
    }
    
    if (selectedTabs.length === 0) {
      showToast("SELECT AT LEAST ONE TAB", "error");
      return;
    }
    
    if (users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      showToast("USERNAME ALREADY EXISTS!", "error");
      return;
    }
    
const newUser = {
  username,
  role: newUserRole,
  tabs: selectedTabs,
  allowedFys: selectedFYs   // ✅ add this
};

const ok = await upsertAppUser(newUser);
if (!ok) { showToast("FAILED TO SAVE — CHECK CONNECTION", "error"); return; }

const loaded = await loadAppUsers();
setUsers(loaded);
setNewUsername("");
setNewUserRole("Restricted");
setSelectedTabs(["entry", "data"]);
showToast("USER ADDED!");
  };

 const handleDeleteUser = async (id) => {
  if (id === currentUser?.id) {
    showToast("CANNOT DELETE CURRENT USER!", "error");
    return;
  }
  const user = users.find(u => u.id === id);
  if (!user) return;

  const ok = await deleteAppUser(user.username);
  if (!ok) { showToast("FAILED TO DELETE — CHECK CONNECTION", "error"); return; }

  const loaded = await loadAppUsers();
  setUsers(loaded);
  showToast("USER DELETED!");
};

  const handleToggleTab = (tab) => {
    setSelectedTabs(prev => 
      prev.includes(tab) 
        ? prev.filter(t => t !== tab)
        : [...prev, tab]
    );
  };

  const handleStartEdit = (user) => {
  setEditingUserId(user.id);
  setEditUsername(user.username);
  setEditRole(user.role);
  setEditTabs([...user.tabs]);
  setEditFYs([...(user.allowedFys || [])]);
};

const handleToggleFY = (fy) => {
  setSelectedFYs(prev => prev.includes(fy) ? prev.filter(f => f !== fy) : [...prev, fy]);
};
const handleEditToggleFY = (fy) => {
  setEditFYs(prev => prev.includes(fy) ? prev.filter(f => f !== fy) : [...prev, fy]);
};

const handleSaveEdit = async () => {
  if (!editUsername.trim()) {
    showToast("ENTER USERNAME", "error");
    return;
  }

  if (editTabs.length === 0) {
    showToast("SELECT AT LEAST ONE TAB", "error");
    return;
  }

const updatedUser = {
  ...users.find(u => u.id === editingUserId),
  username: editUsername.trim(),
  role: editRole,
  tabs: editTabs,
  allowedFys: editFYs
};

const ok = await upsertAppUser(updatedUser);
if (!ok) { showToast("FAILED TO SAVE — CHECK CONNECTION", "error"); return; }

const loaded = await loadAppUsers();
setUsers(loaded);

if (currentUser.id === editingUserId) {
  setCurrentUser(updatedUser);
}

showToast("USER UPDATED!");
setEditingUserId(null);
setEditUsername("");
setEditRole("Restricted");
setEditTabs([]);
setEditFYs([]);
};

const handleCancelEdit = () => {
  setEditingUserId(null);
  setEditUsername("");
  setEditRole("Restricted");
  setEditTabs([]);
  setEditFYs([]);
};

const handleEditToggleTab = (tab) => {
  setEditTabs(prev => 
    prev.includes(tab) 
      ? prev.filter(t => t !== tab)
      : [...prev, tab]
  );
};

const handleBulkRecalcTDS = async (targetFY) => {
  if (!targetFY) return;
  if (
    !confirm(
      `Recalculate TDS for ALL parties in FY ${targetFY}?\n\nThis will recompute every bill's TDS against the full record set for that year. It may take a moment.`
    )
  )
    return;

  showToast(`Loading FY ${targetFY} records…`);
  const fyRecords = await loadRecords(targetFY);
  if (fyRecords.length === 0) {
    showToast(`No records found for FY ${targetFY}`, "error");
    return;
  }

  const allParties = [
    ...new Set(
      fyRecords.map((r) => (r.partyName || "").trim()).filter(Boolean)
    ),
  ];

  showToast(
    `Recomputing TDS for ${allParties.length} parties, ${fyRecords.length} bills…`
  );

  const { ok, records: updated } = await recomputePartiesTDS(
    allParties,
    fyRecords,
    claimRules,
    "all",
    targetFY
  );

  if (!ok) {
    showToast("TDS recalculation failed — check connection", "error");
    return;
  }

  // Only overwrite current view if we are on the same FY
  if (activeFY === targetFY) {
    setRecords(updated);
  }

  showToast(
    `✓ Recalculated TDS for ${fyRecords.length} bills in FY ${targetFY}`
  );
};


// BANKING STATES
const [bankingData, setBankingData] = useState({ HDFC: [], SBI: [], VASB: [] });
const bankingDataRef = useRef(bankingData);
bankingDataRef.current = bankingData;

const [narrationWidth, setNarrationWidth] = useState(200);
const [chqRefWidth, setChqRefWidth] = useState(100);
const [refNoWidth, setRefNoWidth] = useState(80);
const [selectedBankTab, setSelectedBankTab] = useState("HDFC");
const [partyFilterBank, setPartyFilterBank] = useState("");
const [linkedTransactions, setLinkedTransactions] = useState({});
const [reconcileSearch, setReconcileSearch] = useState("");
const [reconcileSearchSales, setReconcileSearchSales] = useState("");
const [reconcileSalesParty, setReconcileSalesParty] = useState("");
const [reconcileSalesBroker, setReconcileSalesBroker] = useState("");
const [selectedBankTransId, setSelectedBankTransId] = useState(null);
const [selectedReconcileBank, setSelectedReconcileBank] = useState("HDFC");
const [linkingModal, setLinkingModal] = useState(null);
const [reconcileMode, setReconcileMode] = useState("pmt"); // "pmt" or "sales"
const [reconcileSplit, setReconcileSplit] = useState(1); 
const [reconcileNarrationWidth, setReconcileNarrationWidth] = useState(200);
const [reconcileFromDate, setReconcileFromDate] = useState("");
const [selectedSalesBills, setSelectedSalesBills] = useState([]); // For multi-select in modal
const [salesLinkingModal, setSalesLinkingModal] = useState(null);
const [unlinkSlotModal, setUnlinkSlotModal] = useState(null);
const [allFYSalesWorking, setAllFYSalesWorking] = useState([]);
const calcCache = useMemo(() => {
  const cache = {};
  allFYSalesWorking.forEach(bill => {
    const key = `${bill._fy || activeFY}-${bill.id}`;
    cache[key] = calculateSalesFields(bill);
  });
  return cache;
}, [allFYSalesWorking, activeFY]);

const [pmtUnlinkModal, setPmtUnlinkModal] = useState(null);
const [pmtLinkedSlots, setPmtLinkedSlots] = useState({});

// ===== NEW: MULTI-STEP MODAL HANDLERS =====
const handleModeSelect = (mode) => {
  setSalesLinkingModal(prev => ({
    ...prev,
    mode,
    selectedBills: [],
    allocations: {}
  }));
};

const handleModeNext = () => {
  setSalesLinkingModal(prev => ({
    ...prev,
    step: 2
  }));
};

const handleBillToggle = (billId) => {
  setSalesLinkingModal(prev => {
    const newBills = prev.selectedBills.includes(billId)
      ? prev.selectedBills.filter(id => id !== billId)
      : [...prev.selectedBills, billId];
    return { ...prev, selectedBills: newBills };
  });
};

const handleBillNext = () => {
  if (salesLinkingModal.selectedBills.length === 0) {
    showToast("Select at least one bill", "error");
    return;
  }

  const totalPending = salesLinkingModal.selectedBills.reduce((sum, bId) => {
    const bill = salesWorkingData.find(b => b.id === bId);
    const c = calculateSalesFields(bill);
    return sum + (c.pendingAmt || 0);
  }, 0);

  if (totalPending > salesLinkingModal.depositAmt) {
    showToast(
      `Total ₹${totalPending.toLocaleString()} exceeds deposit ₹${salesLinkingModal.depositAmt.toLocaleString()} — deselect some bills`,
      "error"
    );
    return;
  }

  const newAllocations = {};
  salesLinkingModal.selectedBills.forEach(billId => {
    const bill = salesWorkingData.find(b => b.id === billId);
    const c = calculateSalesFields(bill);
    newAllocations[billId] = { slot: 1, amount: c.pendingAmt || 0 };
  });

  setSalesLinkingModal(prev => ({
    ...prev,
    step: 3,
    allocations: newAllocations
  }));
};

const handleAllocationChange = (billId, field, value) => {
  setSalesLinkingModal(prev => ({
    ...prev,
    allocations: {
      ...prev.allocations,
      [billId]: {
        ...prev.allocations[billId],
        [field]: field === "amount" ? parseFloat(value) || 0 : value
      }
    }
  }));
};

const handleSaveAllocation = async () => {
  const { bankTransId, selectedBills, allocations, chqRef, depositDate, bankName } = salesLinkingModal;
  const bankTrans = bankingData[selectedReconcileBank].find(t => t.id === bankTransId);
  
  if (!bankTrans) return;

  const updatedRecords = [];

  selectedBills.forEach(billId => {
    const bill = allFYSalesWorking.find(b => b.id === billId) || salesWorkingData.find(b => b.id === billId);
    if (!bill) return;

    const alloc = allocations[billId];
    if (!alloc) return;
    const slot = parseInt(alloc.slot);

    const updated = {
      ...bill,
      [`bankPmt${slot}`]: alloc.amount,
      [`bankDate${slot}`]: depositDate,
      [`pmtId${slot}`]: chqRef
    };

    updatedRecords.push(updated);
  });

  // Save each FY group separately
  const byFY = {};
  updatedRecords.forEach(r => {
    const fy = r._fy || activeFY;
    if (!byFY[fy]) byFY[fy] = [];
    byFY[fy].push(r);
  });
  for (const [fy, rows] of Object.entries(byFY)) {
    await upsertWorkingBatch(rows, fy);
  }

  // Update state
  setSalesWorkingData(prev => prev.map(b => {
    const updated = updatedRecords.find(u => u.id === b.id);
    return updated ? updated : b;
  }));

  setAllFYSalesWorking(prev => prev.map(b => {
    const updated = updatedRecords.find(u => u.id === b.id);
    return updated ? updated : b;
  }));

  // Update bank transaction
  const linkedBillNos = updatedRecords.map(r => r.refNo).filter(Boolean).join(", ");
  const linkedParties = updatedRecords.map(r => r.partyName).filter(Boolean).join(", ");

  const updatedBank = {
    ...bankTrans,
    linkedRefNo: linkedBillNos,
    partyName: linkedParties
  };

  await updateBankTransaction(updatedBank);

  setBankingData(prev => ({
    ...prev,
    [selectedReconcileBank]: prev[selectedReconcileBank].map(t =>
      t.id === bankTransId ? updatedBank : t
    )
  }));

  const totalAllocated = updatedRecords.reduce((s, r) => {
    const alloc = allocations[r.id];
    return s + (alloc?.amount || 0);
  }, 0);

  setSalesLinkingModal(null);
  setSelectedBankTransId(null);
  showToast(`✓ Allocated ₹${totalAllocated.toLocaleString()} to ${updatedRecords.length} bill(s)`);
};


// ===== END NEW HANDLERS =====
const [salesFlashData, setSalesFlashData] = useState([]);
const [purchaseFlashData, setPurchaseFlashData] = useState([]);
const [salesWorkingData, setSalesWorkingData] = useState([]);
const [claimRules, setClaimRules] = useState([]);
const [selectedSalesTab, setSelectedSalesTab] = useState("flash");
const [groupByPmtSelectedParties, setGroupByPmtSelectedParties] = useState([]);
const [salesSearch, setSalesSearch] = useState("");
const [salesFilterParty, setSalesFilterParty] = useState("");
const [salesFilterBroker, setSalesFilterBroker] = useState("");
const [salesPending, setSalesPending] = useState({ neg: true, zero: true, pos: true });
const [salesHidePmt, setSalesHidePmt] = useState(false);

// ADD THIS HERE
useEffect(() => {
  const scrollbar = document.getElementById("pmtScrollbar");
  const container = document.getElementById("pmtTableContainer");
  
 
  if (container && scrollbar) {
    container.addEventListener("scroll", () => {
      scrollbar.scrollLeft = container.scrollLeft;
    });
  }
}, []);
useEffect(() => {
  const scrollbar = document.getElementById("bankScrollbar");
  const container = document.getElementById("bankTableContainer");
  
  if (container && scrollbar) {
    const handleContainerScroll = () => {
      scrollbar.scrollLeft = container.scrollLeft;
    };
    
    const handleScrollbarScroll = () => {
      container.scrollLeft = scrollbar.scrollLeft;
    };
    
    container.addEventListener("scroll", handleContainerScroll);
    scrollbar.addEventListener("scroll", handleScrollbarScroll);
    
    return () => {
      container.removeEventListener("scroll", handleContainerScroll);
      scrollbar.removeEventListener("scroll", handleScrollbarScroll);
    };
  }
}, []);

useEffect(() => {
  const navContainer = document.getElementById("navContainer");
  const navScrollbar = document.getElementById("navScrollbar");
  
  if (!navContainer || !navScrollbar) return;
  
  const updateScrollWidth = () => {
    setNavScrollWidth(navContainer.scrollWidth);
  };
  
  updateScrollWidth();
  
  let rafId;
  
  const handleContainerScroll = () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      navScrollbar.scrollLeft = navContainer.scrollLeft;
    });
  };
  
  const handleScrollbarScroll = () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      navContainer.scrollLeft = navScrollbar.scrollLeft;
    });
  };
  
  navContainer.addEventListener("scroll", handleContainerScroll);
  navScrollbar.addEventListener("scroll", handleScrollbarScroll);
  window.addEventListener("resize", updateScrollWidth);
  
  return () => {
    navContainer.removeEventListener("scroll", handleContainerScroll);
    navScrollbar.removeEventListener("scroll", handleScrollbarScroll);
    window.removeEventListener("resize", updateScrollWidth);
    cancelAnimationFrame(rafId);
  };
}, [allTabs, currentUser]);

// Parse FLASH sales data from pasted text
const parseFlashData = (pastedText) => {
  const lines = pastedText.trim().split('\n');
  const parsed = [];
  
  lines.forEach((line, idx) => {
    if (idx === 0) return; // Skip header
    
    const cols = line.split('\t');
    if (cols.length < 10) return;
    
    parsed.push({
      id: Math.random().toString(36).substr(2, 9),
   refNo: (cols[0] || "").trim(),
      date: (() => {
  const t = (cols[1] || "").trim();
  if (!t || t === "0") return "";
  // Excel serial number?
  const serial = Number(t);
  if (!isNaN(serial) && serial > 30000 && serial < 100000) {
    const excelEpoch = new Date(1899, 11, 30);
    const d = new Date(excelEpoch.getTime() + serial * 86400000);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  const parts = t.split(/[-/]/);
  if (parts.length === 3 && parts[2].length === 4) {
    const [dd, mm, yyyy] = parts;
    return `${yyyy}-${mm.padStart(2,'0')}-${dd.padStart(2,'0')}`;
  }
  return t;
})(),
      partyName: cols[2],
      broker: cols[3],
      itemName: cols[4],
      poNo: cols[5],
      truckNo: cols[6],
      qty: parseFloat(cols[7]) || 0,
      rate: parseFloat(cols[8]) || 0,
      netBillAmt: parseFloat(cols[9]) || 0,
      receivedWeight: 0,
      shortage: 0,
      shortageAmount: 0,
      gunnyWeight: 0,
      claimPct: 0,
      claim: 0,
      cdPct: 0,
      cd: 0,
      tdsReceived: 0,
      netAmt: 0,
      bankDate1: "",
      bankPmt1: 0,
      bankDate2: "",
      bankPmt2: 0,
      bankDate3: "",
      bankPmt3: 0,
      pendingAmt: 0,
      days: 0,
      pmtId1: "",      
      pmtId2: "",      
      pmtId3: ""       
     });
  });
  
  return parsed;
};

const saveWorkingRow = useCallback(async (row) => {
    if (!row) return;
    // Update local state immediately (keep _fy for UI)
    setSalesWorkingData(prev => prev.map(r => r.id === row.id ? row : r));
    // Strip internal _fy tag before DB write
    const { _fy, ...cleanRow } = row;
    const ok = await upsertWorkingRow(cleanRow, activeFY);
    if (!ok) showToast("Failed to save row — check connection", "error");
  }, [activeFY]);

const replaceWorkingRow = useCallback((updated) => {
    setSalesWorkingData(prev => prev.map(r => r.id === updated.id ? updated : r));
  }, []);


const normalizeDate = (dateStr) => {
  const monthMap = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    january: '01', february: '02', march: '03', april: '04', 
    june: '06', july: '07', august: '08', 
    september: '09', october: '10', november: '11', december: '12'
  };

  if (!dateStr) return "";
  
  // Excel serial number (e.g., 45892)
  const serial = Number(dateStr);
  if (!isNaN(serial) && serial > 30000 && serial < 100000) {
    const excelEpoch = new Date(1899, 11, 30);
    const d = new Date(excelEpoch.getTime() + serial * 86400000);
    return `${String(d.getDate()).padStart(2,'0')}-${String(d.getMonth()+1).padStart(2,'0')}-${d.getFullYear()}`;
  }

  // Strip time portion if present
  let raw = String(dateStr).trim().split(' ')[0];

  // Normalize separators: replace / and . with -
  raw = raw.replace(/[\/\.]/g, '-');
  
  const parts = raw.split('-');
  if (parts.length !== 3) return raw;

  let [p1, p2, p3] = parts.map(s => s.trim());

  // YYYY-MM-DD
  if (p1.length === 4 && !isNaN(p1)) {
    return `${p3.padStart(2,'0')}-${p2.padStart(2,'0')}-${p1}`;
  }

      // MM-DD-YYYY (US format — only if p2 > 12, which proves it can't be a month)
    if (!isNaN(p1) && !isNaN(p2) && p3.length === 4 && 
        parseInt(p1) <= 12 && parseInt(p2) > 12) {
      return `${p2.padStart(2,'0')}-${p1.padStart(2,'0')}-${p3}`;
    }

  // DD-MMM-YY/YYYY or DD-MMMM-YY/YYYY
  if (isNaN(p2)) {
    const m = monthMap[p2.toLowerCase()] || p2.padStart(2,'0');
    const y = p3.length === 2 ? "20" + p3 : p3;
    return `${p1.padStart(2,'0')}-${m}-${y}`;
  }

  // DD-MM-YY or DD-MM-YYYY
  const y = p3.length === 2 ? "20" + p3 : p3;
  return `${p1.padStart(2,'0')}-${p2.padStart(2,'0')}-${y}`;
};

const toComparable = (dateStr) => {
  const parts = String(dateStr || "").split('-');
  if (parts.length !== 3) return "00000000";
  const [d, m, y] = parts;
  return y + m + d;
};

const parseHDFCData = (pastedText) => {
  const lines = pastedText.trim().split('\n');
  const parsed = [];
  lines.forEach((line, idx) => {
    if (idx === 0 && line.toLowerCase().includes('date')) return;
    const cols = line.split('\t');
    if (cols.length < 7) return;
    parsed.push({
      id: Math.random().toString(36).substr(2, 9),
      date: normalizeDate(cols[0]),
      narration: cols[1],
      chqRef: cols[2],
      valueDt: normalizeDate(cols[3]),
      withdrawalAmt: parseFloat(cols[4]) || 0,
      depositAmt: parseFloat(cols[5]) || 0,
      closingBalance: parseFloat(cols[6]) || 0,
      linkedRefNo: "",
      partyName: ""
    });
  });
  return parsed;
};

const parseSBIData = (pastedText) => {
  const lines = pastedText.trim().split('\n');
  const parsed = [];
  const money = (s) => parseFloat((s || "").replace(/,/g, '').trim()) || 0;
  lines.forEach((line, idx) => {
    if (idx === 0 && line.toLowerCase().includes('txn date')) return;
    const cols = line.split('\t');
    if (cols.length < 8) return;
    parsed.push({
      id: Math.random().toString(36).substr(2, 9),
      date: normalizeDate(cols[0]),
      valueDt: normalizeDate(cols[1]),
      narration: cols[2].trim(),
      chqRef: cols[3].trim(),
      branchCode: cols[4].trim(),
      mode: "",
      withdrawalAmt: money(cols[5]),
      depositAmt: money(cols[6]),
      closingBalance: money(cols[7]),
      linkedRefNo: "",
      partyName: ""
    });
  });
  return parsed;
};

const parseVASBData = (pastedText) => {
  const lines = pastedText.trim().split('\n');
  const parsed = [];
  lines.forEach((line, idx) => {
    if (idx === 0 && line.toLowerCase().includes('date')) return;
    const cols = line.split('\t');
    if (cols.length < 7) return;
    const drcr = (cols[7] || "").trim().toUpperCase();
    let closing = parseFloat((cols[6] || "").replace(/,/g, '')) || 0;
    if (drcr === "DR" || drcr === "D") closing = -Math.abs(closing);
    else closing = Math.abs(closing);
    parsed.push({
      id: Math.random().toString(36).substr(2, 9),
      date: normalizeDate(cols[0]),
      narration: cols[1].trim(),
      chqRef: cols[3].trim(),
      valueDt: "",
      branchCode: "",
      mode: cols[2].trim(),
      withdrawalAmt: parseFloat((cols[4] || "").replace(/,/g, '')) || 0,
      depositAmt: parseFloat((cols[5] || "").replace(/,/g, '')) || 0,
      closingBalance: closing,
      linkedRefNo: "",
      partyName: ""
    });
  });
  return parsed;
};

// Banks re-order same-day sweep rows between downloads, so paste order is not
// reliable. The balance chain is. Returns rows in true chronological order,
// or reports which rows could not be placed.
function chainOrder(rows, startBalance, useAbs) {
  const pool = [...rows];
  const out = [];
  let bal = startBalance;
  while (pool.length) {
    const i = pool.findIndex(r => {
      const exp = bal + (parseFloat(r.depositAmt) || 0) - (parseFloat(r.withdrawalAmt) || 0);
      const got = parseFloat(r.closingBalance) || 0;
      return useAbs
        ? Math.abs(Math.abs(got) - Math.abs(exp)) < 0.01
        : Math.abs(got - exp) < 0.01;
    });
    if (i === -1) return { ok: false, stuckAt: bal, leftover: pool };
    const [row] = pool.splice(i, 1);
    out.push(row);
    bal = parseFloat(row.closingBalance) || 0;
  }
  return { ok: true, out, endBalance: bal };
}


const handlePasteBankData = async (bank) => {
  const pastedData = prompt(`Paste your ${bank} bank data here:\n(Copy from Excel and paste)`);
  if (!pastedData) return;

  let parsed = [];
  if (bank === 'HDFC') parsed = parseHDFCData(pastedData);
  else if (bank === 'SBI') parsed = parseSBIData(pastedData);
  else if (bank === 'VASB') parsed = parseVASBData(pastedData);

  if (parsed.length === 0) {
    showToast("Invalid format! Check column order.", "error");
    return;
  }

  const money = (n) => "₹" + Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 });

  const existing = bankingData[bank] || [];
  const pasteDates = parsed.map(t => toComparable(t.date)).filter(d => d !== "00000000");
  if (pasteDates.length === 0) { showToast("Could not read dates from paste", "error"); return; }
  const pasteMin = pasteDates.reduce((a, b) => a < b ? a : b);

  let boundaryDate = null;

  if (existing.length > 0) {
    const storedDates = existing.map(t => toComparable(t.date)).filter(d => d !== "00000000");
    const storedMax = storedDates.reduce((a, b) => a > b ? a : b);

    if (pasteMin < storedMax) {
      showToast("Paste overlaps existing data. Start the paste on your last stored day.", "error");
      return;
    }

    if (pasteMin === storedMax) {
      boundaryDate = parsed.find(t => toComparable(t.date) === pasteMin)?.date;
    }

    const sortedExisting = [...existing].sort((a, b) => {
      const da = toComparable(a.date), db = toComparable(b.date);
      if (da !== db) return da.localeCompare(db);
      return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    });

    const anchorPool = boundaryDate
      ? sortedExisting.filter(t => toComparable(t.date) !== pasteMin)
      : sortedExisting;

       if (anchorPool.length > 0) {
      const anchor = anchorPool[anchorPool.length - 1];
      const days = [...new Set(parsed.map(t => toComparable(t.date)))]
        .filter(d => d !== "00000000")
        .sort();

      const rebuilt = [];
      let bal = parseFloat(anchor.closingBalance) || 0;

      for (const d of days) {
        const dayRows = parsed.filter(t => toComparable(t.date) === d);
        const res = chainOrder(dayRows, bal, bank === "VASB");
        if (!res.ok) {
          const r = res.leftover[0];
          showToast(
            `Chain break on ${r.date}: "${(r.narration || "").slice(0, 40)}" ` +
            `(closing ${money(r.closingBalance)}) doesn't fit running balance ${money(res.stuckAt)}. ` +
            `${res.leftover.length} row(s) unplaced — missing transactions? Import cancelled.`,
            "error"
          );
          return;
        }
        rebuilt.push(...res.out);
        bal = res.endBalance;
      }
      parsed = rebuilt;
    }

    /* ═══════════════════════════════════════════════════════════════
       BOUNDARY DATE: SMART MERGE
       ═══════════════════════════════════════════════════════════════ */
    if (boundaryDate) {
      const dayRows = existing.filter(t => toComparable(t.date) === pasteMin).length;
      const linkedCount = await countLinkedOnDate(bank, boundaryDate);

      const fp = (t) => {
        const w = parseFloat(t.withdrawalAmt) || 0;
        const d = parseFloat(t.depositAmt) || 0;
        const chq = String(t.chqRef || "").trim();
        const nar = String(t.narration || "").trim().slice(0, 30);
        return `${chq}::${w}::${d}::${nar}`;
      };

      const existingBoundary = existing.filter(t => toComparable(t.date) === pasteMin);

      // Index LINKED existing rows by fingerprint
      const linkedByFP = new Map();
      existingBoundary.forEach(t => {
        if (t.linkedRefNo || t.partyName || t.freightRefNo || t.freightSkip) {
          const key = fp(t);
          const arr = linkedByFP.get(key) || [];
          arr.push(t);
          linkedByFP.set(key, arr);
        }
      });

      const parsedBoundary = parsed.filter(t => toComparable(t.date) === pasteMin);
      const parsedNonBoundary = parsed.filter(t => toComparable(t.date) !== pasteMin);

      const mergedBoundary = [];
      const consumedLinkedIds = new Set();

      // Walk pasted statement order
      parsedBoundary.forEach((t, idx) => {
        const key = fp(t);
        const candidates = linkedByFP.get(key) || [];
        const match = candidates.find(c => !consumedLinkedIds.has(c.id));

        if (match) {
          mergedBoundary.push(match);
          consumedLinkedIds.add(match.id);
        } else {
          mergedBoundary.push({
            ...t,
            bank,
            createdAt: new Date(Date.now() + idx).toISOString()
          });
        }
      });

      // Safety net: append linked rows NOT found in the paste
      existingBoundary.forEach(t => {
        if ((t.linkedRefNo || t.partyName || t.freightRefNo || t.freightSkip) && !consumedLinkedIds.has(t.id)) {
          mergedBoundary.push(t);
        }
      });

      /* ═══════ FIX: re-stamp createdAt so sort preserves statement order ═══════ */
      mergedBoundary.forEach((t, idx) => {
        t.createdAt = new Date(Date.now() + idx).toISOString();
      });

      const msg = linkedCount > 0
        ? `Re-importing ${boundaryDate}: ${dayRows} row(s), ${linkedCount} linked.\n\nLinked rows will be preserved; new rows will be added.\n\nContinue?`
        : `Re-importing ${boundaryDate} will replace its ${dayRows} stored row(s).\n\nContinue?`;

      if (!confirm(msg)) return;

      const okDel = await deleteBankTransactionsByDate(bank, boundaryDate);
      if (!okDel) { showToast("Failed to clear boundary day — check connection", "error"); return; }

      const nonBoundary = parsedNonBoundary.map((t, i) => ({
        ...t,
        bank,
        createdAt: new Date(Date.now() + i + mergedBoundary.length).toISOString()
      }));

      const allToSave = [...mergedBoundary, ...nonBoundary];
      const ok = await upsertBankTransactions(allToSave);
      if (!ok) { showToast("Failed to save — check connection", "error"); return; }

      setBankingData(prev => {
        const kept = (prev[bank] || []).filter(t => toComparable(t.date) !== pasteMin);
        const combined = [...kept, ...allToSave].sort((a, b) => {
          const da = toComparable(a.date), db = toComparable(b.date);
          if (da !== db) return da.localeCompare(db);
          return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
        });
        return { ...prev, [bank]: combined };
      });

      showToast(
        `${allToSave.length} transactions imported (${boundaryDate} merged, ${linkedCount} link(s) preserved)`
      );
      return;
    }
  }

  /* ═══════════════════════════════════════════════════════════════
     NORMAL IMPORT (no boundary overlap)
     ═══════════════════════════════════════════════════════════════ */
  const base = Date.now();
  const withBank = parsed.map((t, i) => ({ ...t, bank, createdAt: new Date(base + i).toISOString() }));

  const ok = await upsertBankTransactions(withBank);
  if (!ok) { showToast("Failed to save — check connection", "error"); return; }

  setBankingData(prev => {
    const combined = [...(prev[bank] || []), ...withBank].sort((a, b) => {
      const da = toComparable(a.date), db = toComparable(b.date);
      if (da !== db) return da.localeCompare(db);
      return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    });
    return { ...prev, [bank]: combined };
  });

  showToast(`${withBank.length} transactions imported`);
};

// Delete bank transaction
const handleDeleteBankTransaction = async (bankTransId) => {
  const ok = await deleteBankTransaction(bankTransId);
  if (!ok) { showToast("Failed to delete — check connection", "error"); return; }

  setBankingData(prev => ({
    ...prev,
    [selectedBankTab]: prev[selectedBankTab].filter(t => t.id !== bankTransId)
  }));
  showToast("Transaction deleted");
};

// Get linked bank info for a Ref No
// Banking tab: link a freight debit to a SPOT bill (same link the Freight tab makes)
const [freightLinkModal, setFreightLinkModal] = useState(null);   // { trans, bank, ref }
const openFreightLink = useCallback((trans) => {
  const bank = Object.keys(bankingDataRef.current || {}).find(b => (bankingDataRef.current[b] || []).some(t => t.id === trans.id)) || "";
  setFreightLinkModal({ trans, bank, ref: "" });
}, []);
const freightUnlinkRow = useCallback(async (trans) => {
  if (!window.confirm(`Unlink this freight payment from Ref No ${trans.freightRefNo}?`)) return;
  const bank = Object.keys(bankingDataRef.current || {}).find(b => (bankingDataRef.current[b] || []).some(t => t.id === trans.id));
  if (!bank) return;
  const updated = { ...trans, freightRefNo: "", freightFy: "" };
  if (!(await updateBankTransaction(updated))) { showToast("Failed — check connection", "error"); return; }
  setBankingData(prev => ({ ...prev, [bank]: (prev[bank] || []).map(t => t.id === updated.id ? updated : t) }));
  showToast("Freight payment unlinked");
}, []);   // eslint-disable-line react-hooks/exhaustive-deps

// Data tab: tick SPOT / ADAT on a bill → recalculate and save (only one of the two at a time)
const toggleSpotAdat = useCallback(async (rec, key) => {
  const on = !rec[key];
  const updated = { ...rec, isSpot: key === "isSpot" ? on : (on ? false : !!rec.isSpot), isAdat: key === "isAdat" ? on : (on ? false : !!rec.isAdat) };
  const tds = parseFloat(rec._tds) || 0;   // TDS is on Bill Qty × Rate — unchanged by SPOT/ADAT
  const cdRule = claimRules.find(cr => cr.partyName === updated.deliveryAt)?.cdRule || "standard";
  const c = calcAll(updated, tds, cdRule);
  const finalRecord = { ...updated, _tds: tds, _cdRule: cdRule, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt, _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance };
  const ok = await upsertRecord(finalRecord, activeFY);
  if (!ok) { showToast(`Failed to save Ref No ${rec.refNo} — check connection`, "error"); return; }
  setRecords(prev => prev.map(r => r.refNo === rec.refNo ? finalRecord : r));
  const label = key === "isSpot" ? "SPOT" : "ADAT";
  showToast(`Ref No ${rec.refNo}: ${on ? label + " ticked" : label + " removed"}`);
}, [claimRules, activeFY]);   // eslint-disable-line react-hooks/exhaustive-deps

const getLinkedBankStatus = (refNo) => {
  for (const bank of ["HDFC", "SBI", "VASB"]) {
    const hit = bankingData[bank]?.find(t => t.linkedRefNo === refNo);
    if (hit) return `✓ Linked to ${bank}`;
  }
  return "✗ Not Linked";
};

 const [records, setRecords] = useState([]);
  const [parties, setParties] = useState([]);
  const [partyPans, setPartyPans] = useState({});
  TDS_EXEMPT_PARTIES = new Set(Object.keys(partyPans).filter(k => partyPans[k]?.tdsExempt).map(k => k.trim()));
  const [brokers, setBrokers] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
const [banks, setBanks] = useState([]);

// Loan module state

const [loanParties, setLoanParties] = useState([]);
const [loanBrokers, setLoanBrokers] = useState([]);
const [loanSubTab, setLoanSubTab] = useState("manage");
const [loanMonthWise, setLoanMonthWise] = useState(false);
const [loanMonthPick, setLoanMonthPick] = useState(null); // null = current month, "all" = every month, else "YYYY-MM"
const [loanMonthSimple, setLoanMonthSimple] = useState(true); // month-wise: simple list (due, party, broker, principal) by default
const [loanTypeTab, setLoanTypeTab] = useState("fixed");
const [openLoanStatus, setOpenLoanStatus] = useState("all");
const [openLoanSimple, setOpenLoanSimple] = useState(true); // Open loans: one-line-per-loan list by default // Open loans filter: "all" | "unsettled" | "settled"
const [newLoanParty, setNewLoanParty] = useState("");
const [newLoanBroker, setNewLoanBroker] = useState("");
const [loanInterestEvents, setLoanInterestEvents] = useState([]);
const [activeFixedLoans, setActiveFixedLoans] = useState([]);
const [renewLoanId, setRenewLoanId] = useState("");
const [renewMonths, setRenewMonths] = useState("");
const [renewInterestRate, setRenewInterestRate] = useState("");
const [renewBrokerageRate, setRenewBrokerageRate] = useState("");
const [loanBrokerageAccruals, setLoanBrokerageAccruals] = useState([]);   
const [loanBrokeragePayments, setLoanBrokeragePayments] = useState([]);   
const [brokeragePmtModal, setBrokeragePmtModal] = useState(null); 
const [loanTdsSection, setLoanTdsSection] = useState("194a");
const [loanTdsMonth, setLoanTdsMonth] = useState("");
const [loansWithTerms, setLoansWithTerms] = useState([]);
const [nonFixedPayModal, setNonFixedPayModal] = useState(null);
const [loanForm, setLoanForm] = useState({
  partyName: "", brokerName: "", principal: "",
  interestRate: "", brokerageRate: "",
  loanType: "fixed", startDate: "", months: "", days: ""
});
 
// Load data from Supabase on mount + whenever active FY changes

useEffect(() => {
  if (!currentUser) return; // wait until authenticated — RLS returns nothing pre-login
  (async () => {
    setRecords(await loadRecords(activeFY));
    setPartyPans(await loadPartyPans());
    setSalesFlashData(await loadSalesFlash(activeFY));
    setClaimRules(await loadClaimRules());
    setPurchaseFlashData(await loadPurchaseFlash(activeFY));
    setSalesWorkingData(await loadSalesWorking(activeFY));
    setParties(await loadParties());
    setBrokers(await loadBrokers());
    setBanks(await loadBanks());
    setIgnoredSalesParties(await loadIgnoredSalesParties());
    setLoanParties(await loadLoanParties());
    setLoanBrokers(await loadLoanBrokers());
    setLoanInterestEvents(await loadLoanInterestEvents());
    setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());        
    setLoanBrokeragePayments(await loadLoanBrokeragePayments(activeFY));
    setActiveFixedLoans(await loadActiveFixedLoans());
    setLoansWithTerms(await loadLoansWithTerms());
    setDeliveries(await loadDeliveries());
    setFinancialYears(await loadFinancialYears());   
   
    // Load banking data (shared / continuous — not year-filtered)
    
    const [hdfc, sbi, vasb] = await Promise.all([
      loadBankTransactions('HDFC'),
      loadBankTransactions('SBI'),
      loadBankTransactions('VASB')
    ]);
   
        // Supabase sometimes returns ISO dates for 26-27; normalize to DD-MM-YYYY
    // so the entire app sees one consistent format (same as 25-26).
    const fixBankDate = (d) => {
      if (!d) return "";
      const p = String(d).split('-');
      if (p.length === 3 && p[0].length === 4) {
        return `${p[2].padStart(2,'0')}-${p[1].padStart(2,'0')}-${p[0]}`;
      }
      return d;
    };

    setBankingData({
      HDFC: hdfc.map(t => ({ ...t, date: fixBankDate(t.date), valueDt: fixBankDate(t.valueDt) })),
      SBI: sbi.map(t => ({ ...t, date: fixBankDate(t.date), valueDt: fixBankDate(t.valueDt) })),
      VASB: vasb.map(t => ({ ...t, date: fixBankDate(t.date) }))
    });

   // Load pmt linked slots (year-filtered)
    const slots = await loadPmtLinkedSlots(activeFY);
    if (slots) setPmtLinkedSlots(slots);
  })();
}, [activeFY, currentUser]);
  
useEffect(() => {
  const startYear = parseInt(activeFY.split("-")[0], 10);
  if (!isNaN(startYear)) setReconcileFromDate(`${startYear}-04-01`);
}, [activeFY]);

useEffect(() => {
  if (!activeFY) return;
  const startYear = parseInt(activeFY.split("-")[0], 10);
  if (!isNaN(startYear)) setBankFromDate(`${startYear}-04-01`);
}, [activeFY]);

  const [view, setView] = useState("entry");
  const [theme, setTheme] = useState(ikReadTheme);
  useEffect(() => {
    document.documentElement.dataset.ikTheme = theme;
    try { localStorage.setItem("ik-theme", theme); } catch {}
  }, [theme]);
  // True when the page is laid out at phone width (only Login and Hisab Pana do that on phones)
  const [isPhone, setIsPhone] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 640px)");
    const on = () => setIsPhone(mq.matches);
    on();
    mq.addEventListener ? mq.addEventListener("change", on) : mq.addListener(on);
    return () => { mq.removeEventListener ? mq.removeEventListener("change", on) : mq.removeListener(on); };
  }, []);
  // Phones: Login, Hisab Pana, New Entry and Loan use the real phone width (mobile layout);
  // every other tab keeps the zoomed-out desktop view they have today.
  useEffect(() => {
    let meta = document.querySelector('meta[name="viewport"]');
    if (!meta) { meta = document.createElement("meta"); meta.name = "viewport"; document.head.appendChild(meta); }
    const phoneWidth = !currentUser || view === "hisab" || view === "entry" || view === "loan";
    meta.setAttribute("content", phoneWidth ? "width=device-width, initial-scale=1" : "width=980");
  }, [view, currentUser]);
  // On login: use the theme saved on this user's account (follows them to any device)
  useEffect(() => {
    const t = currentUser?.theme;
    if (t === "light" || t === "dark") setTheme(t);
  }, [currentUser?.username]);   // eslint-disable-line react-hooks/exhaustive-deps
  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    if (currentUser?.username) {
      updateUserTheme(currentUser.username, next);   // remember on the account
      setUsers(prev => prev.map(u => u.username === currentUser.username ? { ...u, theme: next } : u));
    }
  };

  const [form, setForm] = useState({ ...EMPTY });
  const [editMode, setEditMode] = useState(false);
  const [editingRef, setEditingRef] = useState("");
  const [claimCalcOpen, setClaimCalcOpen] = useState(false);
  const [ccRecWt, setCcRecWt] = useState("");
  const [ccRate, setCcRate] = useState("");
  const [ccRateSource, setCcRateSource] = useState("");
  const [ccStarchBase, setCcStarchBase] = useState("60");
  const [ccFungus, setCcFungus] = useState("");
  const [ccAflatoxin, setCcAflatoxin] = useState("");
  const [ccMoisture, setCcMoisture] = useState("");
  const [ccSpoiled, setCcSpoiled] = useState("");
  const [ccDust, setCcDust] = useState("");
  const [ccStarch, setCcStarch] = useState("");
  const [ccWeightDeduct, setCcWeightDeduct] = useState("");
  const [search, setSearch] = useState("");
  const [adjHead, setAdjHead] = useState("hammali");
  const [adjAmount, setAdjAmount] = useState("");
  const [adjDirection, setAdjDirection] = useState("deduct");
  const [bankFromDate, setBankFromDate] = useState("");
  const [filterParty, setFilterParty] = useState("");
  const [filterBroker, setFilterBroker] = useState("");
  const [toast, setToast] = useState(null);
  const [newParty, setNewParty] = useState("");
  const [newBroker, setNewBroker] = useState("");
  const [newDelivery, setNewDelivery] = useState("");
  const [newBank, setNewBank] = useState("");
  const [summaryType, setSummaryType] = useState("none");
  const [purchaseSalesSearch, setPurchaseSalesSearch] = useState("");
  const [ignoredSalesParties, setIgnoredSalesParties] = useState([]);
  
  const autoTDS = useMemo(() => calcTDS(form, records), [form, records]);

const autoCDRule = useMemo(() => {
  if (!form.deliveryAt) return "standard";
  const rule = claimRules.find(r => r.partyName === form.deliveryAt);
  return rule?.cdRule || "standard";
}, [form.deliveryAt, claimRules]); 

const calc = useMemo(() => calcAll(form, autoTDS, autoCDRule), [form, autoTDS, autoCDRule]);

  const filteredParties = useMemo(() => {
    if (filterBroker) {
      return parties.filter(p => records.some(r => r.brokerName === filterBroker && r.partyName === p));
    }
    return parties;
  }, [parties, records, filterBroker]);

  const filteredBrokers = useMemo(() => {
    if (filterParty) {
      return brokers.filter(b => records.some(r => r.partyName === filterParty && r.brokerName === b));
    }
    return brokers;
  }, [brokers, records, filterParty]);

const hasBlankBroker = useMemo(() => {
    const pool = filterParty ? records.filter(r => r.partyName === filterParty) : records;
    return pool.some(r => !(r.brokerName || "").trim());
  }, [records, filterParty]);
  
  const hasBlankParty = useMemo(() => {
    const pool = filterBroker ? records.filter(r => r.brokerName === filterBroker) : records;
    return pool.some(r => !(r.partyName || "").trim());
  }, [records, filterBroker]);
  
  // Cache calculateSalesFields for every bill in salesWorkingData
const salesCalcCache = useMemo(() => {
  const cache = {};
  salesWorkingData.forEach(bill => {
    cache[bill.id] = calculateSalesFields(bill);
  });
  return cache;
}, [salesWorkingData]);

// Pre-build the Group By PMT data so it doesn't recompute on every render
const groupByPmtList = useMemo(() => {
  const parseBankDate = (d) => {
    if (!d) return null;
    const p = String(d).split('-');
    if (p.length !== 3) return null;
    let [dd, mm, yy] = p;
    if (yy.length === 2) yy = "20" + yy;
    return new Date(parseInt(yy), parseInt(mm) - 1, parseInt(dd));
  };

  const parseRefNo = (ref) => {
    const s = String(ref || "").trim();
    const m = s.match(/^(\d+)(.*)$/);
    return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
  };

  const allBank = [...(bankingData.HDFC || []), ...(bankingData.SBI || []), ...(bankingData.VASB || [])];
  const bankByChq = new Map();
  allBank.forEach(t => { if (t.chqRef) bankByChq.set(String(t.chqRef).trim(), t); });

  const groups = {};
  salesWorkingData.forEach(bill => {
    [1, 2, 3].forEach(slot => {
      const pid = String(bill[`pmtId${slot}`] || "").trim();
      const amt = parseFloat(bill[`bankPmt${slot}`]) || 0;
      if (!pid) return;
      if (!groups[pid]) groups[pid] = [];
      groups[pid].push({ bill, slot, allocated: amt });
    });
  });

  const rawGroupList = Object.entries(groups).map(([pid, rows]) => {
    const bankTrans = bankByChq.get(pid);
    const bankAmt = bankTrans ? (parseFloat(bankTrans.depositAmt) || 0) : 0;
    const bankDate = bankTrans ? bankTrans.date : "";
    const sortedRows = [...rows].sort((a, b) => {
      const pa = parseRefNo(a.bill.refNo), pb = parseRefNo(b.bill.refNo);
      return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
    });
    return { pid, rows: sortedRows, bankAmt, bankDate };
  });

  // Apply party filter
  const filtered = rawGroupList.map(g => {
    const filteredRows = g.rows.filter(r =>
      groupByPmtSelectedParties.length === 0 ||
      groupByPmtSelectedParties.includes(r.bill.partyName)
    );
    const billsTotal = filteredRows.reduce((s, r) => s + r.allocated, 0);
    return { ...g, rows: filteredRows, billsTotal, diff: billsTotal - g.bankAmt };
  }).filter(g => g.rows.length > 0);

  filtered.sort((a, b) => {
    const da = parseBankDate(a.bankDate), db = parseBankDate(b.bankDate);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return da - db;
  });

  return filtered;
}, [salesWorkingData, bankingData, groupByPmtSelectedParties]);
  
  
  const handleBrokerChange = (e) => {
    setFilterBroker(e.target.value);
    // Only clear the dependent party in normal mode; in summary modes the primary must stay
    if (!e.target.value && summaryType === "none") setFilterParty("");
  };

  const handlePartyChange = (e) => {
    setFilterParty(e.target.value);
    if (!e.target.value && summaryType === "none") setFilterBroker("");
  };
  const showToast = (msg, type="success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

 // Auto-select the sole related secondary option in summary modes
  useEffect(() => {
    if (summaryType === "party" && filterParty) {
      const relatedBrokers = [...new Set(records.filter(r => r.partyName === filterParty).map(r => r.brokerName || ""))];
      if (relatedBrokers.length === 1 && relatedBrokers[0] && filterBroker !== relatedBrokers[0]) {
        setFilterBroker(relatedBrokers[0]);
      }
    }
    if (summaryType === "broker" && filterBroker) {
      const relatedParties = [...new Set(records.filter(r => r.brokerName === filterBroker).map(r => r.partyName || ""))];
      if (relatedParties.length === 1 && relatedParties[0] && filterParty !== relatedParties[0]) {
        setFilterParty(relatedParties[0]);
      }
    }
  }, [summaryType, filterParty, filterBroker, records]);
  
  const handleChange = (e) => setForm(p => ({ ...p, [e.target.name]: e.target.value }));

  const handleSubmit = async () => {
    const refNo = form.refNo.trim();
    if (!refNo) { showToast("PLEASE ENTER REF NO", "error"); return; }

    const exists = records.find(r => r.refNo.trim().toUpperCase() === refNo.toUpperCase());

    if (!editMode && exists) {
      showToast("REF NO ALREADY EXISTS!", "error"); return;
    }

  // In edit mode, the ref must already exist — changing it to a new ref would
    // wrongly clone the record. To create a related ref, use Link Ref A/B.
   
    if (editMode) {
      if (refNo.toUpperCase() !== editingRef.trim().toUpperCase()) {
        showToast(`You're editing ref ${editingRef} — the Ref No can't be changed. Use Link Ref A/B to create related refs.`, "error");
        return;
      }
    }
    
    // Hard guard: bill date must be within the active financial year
    if (form.billDate) {
      const fyStartYear = parseInt(activeFY.split("-")[0], 10);
      const fyMin = `${fyStartYear}-04-01`;
      const fyMax = `${fyStartYear + 1}-03-31`;
      if (form.billDate < fyMin || form.billDate > fyMax) {
        showToast(`Bill date must be within FY ${activeFY} (01-04-${fyStartYear} to 31-03-${fyStartYear + 1})`, "error");
        return;
      }
    }

    // Guard: party required + must exist; broker/delivery optional but must exist if filled
    const inList = (val, list) => list.some(x => x.toLowerCase() === (val || "").trim().toLowerCase());
    if (!form.partyName.trim()) {
      showToast("Party Name is required", "error");
      return;
    }
    if (!inList(form.partyName, parties)) {
      showToast(`Party "${form.partyName.trim()}" is not in the list. Add it in Manage first.`, "error");
      return;
    }
    if (form.brokerName.trim() && !inList(form.brokerName, brokers)) {
      showToast(`Broker "${form.brokerName.trim()}" is not in the list. Add it in Manage first.`, "error");
      return;
    }
    if (form.deliveryAt.trim() && !inList(form.deliveryAt, deliveries)) {
      showToast(`Delivery "${form.deliveryAt.trim()}" is not in the list. Add it in Manage first.`, "error");
      return;
    }

    const tds = calcTDS(form, records);
   const cdRule = claimRules.find(r => r.partyName === form.deliveryAt)?.cdRule || "standard";
   const c = calcAll(form, tds, cdRule);
   const record = { ...form, refNo: editMode ? editingRef : refNo, _tds: tds, _cdRule: cdRule, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt, _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance };

    const ok = await upsertRecord(record, activeFY);
    if (!ok) { showToast("FAILED TO SAVE — CHECK CONNECTION", "error"); return; }

    // Build the merged set with this record in place
    let merged = [...records];
    if (editMode) {
      merged = merged.map(r => r.refNo.trim().toUpperCase() === refNo.toUpperCase() ? record : r);
    } else {
      merged.push(record);
    }

   // Recompute the party's other bills (only shifted ones get written — no lag)
    let { ok: recOk, records: newRecords } = await recomputePartiesTDS([record.partyName], merged, claimRules, "changed", activeFY);
    if (!recOk) { showToast("SAVED, BUT TDS REFRESH FAILED — CHECK CONNECTION", "error"); }

// Auto-create skeleton entries for linked refs (multi-location) — never overwrite existing refs
    {
      const linkedRefs = [form.refA, form.refB].map(r => (r || "").trim()).filter(Boolean);
      const createdSkeletons = [];
      const rejectedExisting = [];
      for (const linkRef of linkedRefs) {
        if (linkRef.toUpperCase() === refNo.toUpperCase()) continue; // don't link a ref to itself
        if (newRecords.some(r => r.refNo.trim().toUpperCase() === linkRef.toUpperCase())) {
          rejectedExisting.push(linkRef); // ref already exists — cannot be used as a link
          continue;
        }

        const skeleton = {
          ...EMPTY,
          refNo: linkRef,
          truckNo: form.truckNo,
          partyName: form.partyName,
          brokerName: form.brokerName,
          billDate: form.billDate,
          billNo: form.billNo,
          refA: refNo // point back to the parent
        };
        const skTds = calcTDS(skeleton, newRecords);
        const skCdRule = claimRules.find(r => r.partyName === skeleton.deliveryAt)?.cdRule || "standard";
        const skC = calcAll(skeleton, skTds, skCdRule);
        const skRecord = { ...skeleton, _tds: skTds, _cdRule: skCdRule, _shortage: skC.shortage, _halfKgQty: skC.halfKgQty, _netQty: skC.netQty, _netAmt1: skC.netAmt1, _cdAmt: skC.cdAmt, _netAmt: skC.netAmt, _brokerageAmt: skC.brokerageAmt, _finalAmt: skC.finalAmt, _balance: skC.balance };

        const okSk = await upsertRecord(skRecord, activeFY);
        if (okSk) {
          createdSkeletons.push(skRecord);
          newRecords = [...newRecords, skRecord];
        }
      }
      const baseMsg = editMode ? "RECORD UPDATED!" : "FORM SUBMITTED!";
      const parts = [];
      if (createdSkeletons.length > 0) parts.push(`Created ${createdSkeletons.map(s => s.refNo).join(", ")}`);
      // On new entries, warn about existing refs; on edits, existing refs are normal (prior skeletons) — stay quiet
      if (!editMode && rejectedExisting.length > 0) parts.push(`⚠ Ref already exists, cannot link: ${rejectedExisting.join(", ")}`);
      if (parts.length > 0) {
        showToast(`${baseMsg} ${parts.join(" | ")}`, (!editMode && rejectedExisting.length > 0) ? "error" : "success");
      } else {
        showToast(baseMsg);
      }
    }

setRecords(newRecords);

    // Surplus distribution across linked refs (post-save)
    {
      // Resolve cluster transitively from the just-saved ref, over newRecords
      const byRef = new Map(newRecords.map(r => [r.refNo.trim().toUpperCase(), r]));
      const seen = new Set();
      const queue = [refNo.toUpperCase()];
      while (queue.length) {
        const key = queue.shift();
        if (seen.has(key)) continue;
        seen.add(key);
        const r = byRef.get(key);
        if (!r) continue;
        [r.refA, r.refB].forEach(lr => {
          const lk = (lr || "").trim().toUpperCase();
          if (lk && !seen.has(lk)) queue.push(lk);
        });
      }
      const cluster = [...seen].map(k => byRef.get(k)).filter(Boolean);

      if (cluster.length > 1) {
        // Find an overpaid member (payments exceed finalAmt), ignoring existing ADJUST entries
        const paidReal = (r) => [1,2,3].reduce((s,i) => {
          const nm = (r[`bankName${i}`] || "");
          const amt = parseFloat(r[`bankAmt${i}`]) || 0;
          return s + (nm.startsWith("ADJUST:") ? 0 : amt);  // count only real payments
        }, 0);
        const overpaid = cluster.find(r => paidReal(r) - (parseFloat(r._finalAmt) || 0) > 0
          && ![1,2,3].some(i => (r[`bankName${i}`] || "").startsWith("ADJUST:"))); // not already distributed

        if (overpaid) {
          const plan = computeAdjustPlan(cluster, overpaid.refNo);
          if (plan.ok) {
            const msg = `Ref ${overpaid.refNo} overpaid by ₹${plan.summary.surplus.toLocaleString("en-IN")}.\n\nDistribute:\n` +
              plan.entries.filter(e => e.amount > 0).map(e => `  ${e.refNo}: +₹${e.amount.toLocaleString("en-IN")}`).join("\n") +
              `\n  ${overpaid.refNo}: −₹${plan.summary.distributed.toLocaleString("en-IN")} (adjust out)` +
              (plan.summary.leftover > 0 ? `\n\n⚠ ₹${plan.summary.leftover.toLocaleString("en-IN")} surplus remains (receivers fully covered).` : "") +
              `\n\nProceed?`;
            if (confirm(msg)) {
             const done = await applyAdjustPlan(plan, newRecords);
if (done.ok) {
  newRecords = done.records;
  showToast(`Distributed ₹${plan.summary.distributed.toLocaleString("en-IN")} across linked refs`);
}
            }
          }
        }
      }
    }

  setForm({ ...EMPTY });
    setEditMode(false);
    setEditingRef("");
  };
 
// Apply an adjust-plan: write the transfer entries into bank slots across the cluster,
// recompute each affected record's balance, persist, and update state.
// baseRecords = the FRESH record set (with the just-saved payment), never stale state.
const applyAdjustPlan = async (plan, baseRecords) => {
  if (!plan.ok) { showToast(plan.error, "error"); return { ok: false, records: baseRecords }; }

  const byRef = {};
  plan.entries.forEach(e => { (byRef[e.refNo] ||= []).push(e); });

  const updatedRecs = [];
  for (const refNo of Object.keys(byRef)) {
    const rec = baseRecords.find(r => r.refNo === refNo);   // ← fresh set, not stale state
    if (!rec) { showToast(`Record ${refNo} not found — aborted`, "error"); return { ok: false, records: baseRecords }; }

    let updated = { ...rec };
    for (const e of byRef[refNo]) {
      updated[`bankAmt${e.slot}`] = e.amount;
      updated[`bankDate${e.slot}`] = e.bankDate || "";
      updated[`bankName${e.slot}`] = e.bankName;
    }

    const cdRule = claimRules.find(r => r.partyName === updated.deliveryAt)?.cdRule || "standard";
    const c = calcAll(updated, updated._tds || 0, cdRule);
    updated = { ...updated, _cdRule: cdRule, _shortage: c.shortage, _halfKgQty: c.halfKgQty, _netQty: c.netQty, _netAmt1: c.netAmt1, _cdAmt: c.cdAmt, _netAmt: c.netAmt, _brokerageAmt: c.brokerageAmt, _finalAmt: c.finalAmt, _balance: c.balance };

    updatedRecs.push(updated);
  }

  for (const rec of updatedRecs) {
    const ok = await upsertRecord(rec, activeFY);
    if (!ok) { showToast(`Failed to save ${rec.refNo} — check connection`, "error"); return { ok: false, records: baseRecords }; }
  }

  const newSet = baseRecords.map(r => updatedRecs.find(u => u.refNo === r.refNo) || r);
  setRecords(newSet);
  return { ok: true, records: newSet };
};

const handleEditByRef = () => {
    const refNo = form.refNo.trim();
    if (!refNo) { showToast("ENTER REF NO FIRST", "error"); return; }
    const found = records.find(r => r.refNo.trim().toUpperCase() === refNo.toUpperCase());
    if (!found) { showToast("REF NO NOT FOUND!", "error"); return; }
    setForm({ ...EMPTY, ...found });
    setEditMode(true);
    setEditingRef(found.refNo);          
    showToast("DATA LOADED FOR EDITING");
  };

const handleDeleteEntry = async () => {
    const refNo = form.refNo.trim();
    if (!refNo || !editMode) { showToast("LOAD A RECORD FIRST (use Edit)", "error"); return; }
    if (!confirm(`Delete Ref No ${refNo}?\n\nParty: ${form.partyName || "(none)"}\nThis permanently removes the purchase record.`)) return;

    const ok = await deleteRecord(refNo, activeFY);
    if (!ok) { showToast("FAILED TO DELETE — CHECK CONNECTION", "error"); return; }

    // Clear any link references pointing to the deleted ref (prevents accidental re-creation on later edits)
    const upper = refNo.toUpperCase();
    let remaining = records.filter(r => r.refNo.trim().toUpperCase() !== upper);
    const referrers = remaining.filter(r =>
      (r.refA || "").trim().toUpperCase() === upper || (r.refB || "").trim().toUpperCase() === upper
    );
    let clearedCount = 0;
    for (const ref of referrers) {
      const cleaned = {
        ...ref,
        refA: (ref.refA || "").trim().toUpperCase() === upper ? "" : ref.refA,
        refB: (ref.refB || "").trim().toUpperCase() === upper ? "" : ref.refB
      };
      const okClear = await upsertRecord(cleaned, activeFY);
      if (okClear) {
        clearedCount++;
        remaining = remaining.map(r => r.refNo === cleaned.refNo ? cleaned : r);
      }
    }

    setRecords(remaining);
    setForm({ ...EMPTY });
    setEditMode(false);
    setEditingRef("");
    showToast(clearedCount > 0
      ? `RECORD DELETED! Cleared link on ${clearedCount} record(s).`
      : "RECORD DELETED!");
  };
  
  const handleNew = () => {
  // Only confirm if the form has meaningful data to lose
  const hasData = editMode || Object.entries(form).some(([k, v]) =>
    k !== "billDate" && String(v ?? "").trim() !== "" && String(v ?? "").trim() !== (EMPTY[k] ?? "")
  );
  if (hasData && !confirm("Clear the form? Any unsaved changes will be lost.")) return;
  setForm({ ...EMPTY });
  setEditMode(false);
  setEditingRef("");
};

const filtered = useMemo(() => {
    const parseRef = (ref) => {
      const s = String(ref || "").trim();
      const m = s.match(/^(\d+)(.*)$/);
      return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
    };
    return records
    .filter(r => {
        const norm = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
        // Expand a value into search targets. For ISO dates (YYYY-MM-DD),
        // also emit a DDMMYYYY form so "24-6-2026" / "24062026" matches.
        const targets = (v) => {
          const raw = String(v ?? "");
          const out = [norm(raw)];
          const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (m) out.push(`${m[3]}${m[2]}${m[1]}`); // DDMMYYYY
          return out;
        };
        // Normalize the query, and zero-pad a bare DMY like "24-6-2026" → "24062026"
        let s = norm(search);
        const dmy = search.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
        if (dmy) s = `${dmy[1].padStart(2,"0")}${dmy[2].padStart(2,"0")}${dmy[3]}`;
        const matchSearch = !s || Object.values(r).some(v => targets(v).some(t => t.includes(s)));
        const matchParty = !filterParty || (filterParty === "__BLANK__" ? !(r.partyName || "").trim() : r.partyName === filterParty);
        const matchBroker = !filterBroker || (filterBroker === "__BLANK__" ? !(r.brokerName || "").trim() : r.brokerName === filterBroker);
        return matchSearch && matchParty && matchBroker;
      })
      .sort((a, b) => {
        const pa = parseRef(a.refNo), pb = parseRef(b.refNo);
        return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
      });
  }, [records, search, filterParty, filterBroker]);
  
  const fmt = (n) => n !== undefined && n !== null && !isNaN(n) ? Number(n).toLocaleString("en-IN") : "—";
  const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";
   const NUMERIC_TOTAL_KEYS = new Set(["_tds","_brokerageAmt","_finalAmt","_balance"]);
  const sumCol = (rows, k) => rows.reduce((s, r) => s + (parseFloat(r[k]) || 0), 0); 
  const PMT_TOTAL_KEYS = new Set(["_finalAmt","bankAmt1","bankAmt2","bankAmt3","_balance"]);
 
  const printTable = (rows, title) => {
    if (rows.length === 0) { showToast("Nothing to print", "error"); return; }

    const columnOrder = ["_bankLinked","refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","rate","billQty","receiveQty","_shortage","halfKgValue","gunnyWeight","_halfKgQty","_netQty","_netAmt1","cdPct","_cdAmt","qualityClaim","hammali","freight","others","_netAmt","brokerageRate","_brokerageAmt","_tds","_finalAmt","bankAmt1","bankDate1","bankName1","bankAmt2","bankDate2","bankName2","bankAmt3","bankDate3","bankName3","_balance","note"];
    const partyBaseColumns = ["refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","rate","billQty","_shortage","_halfKgQty","gunnyWeight","_netQty","_netAmt1","_cdAmt","qualityClaim","hammali","freight","others","_netAmt","_tds","_brokerageAmt","_finalAmt"];
const brokerBaseColumns = ["refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","rate","billQty","_shortage","_halfKgQty","gunnyWeight","_netQty","_netAmt1","_cdAmt","qualityClaim","hammali","freight","others","_netAmt","_tds","_brokerageAmt","_finalAmt"];
let cols;
    if (summaryType === "party") {
      cols = partyBaseColumns.filter(k => rows.some(r => r[k] && String(r[k]).trim() && String(r[k]).trim() !== "0"))
        .filter(k => {
          if (k === "partyName") return false;
          if (k === "brokerName" && filterBroker) return false;
          return true;
        });
    } else if (summaryType === "broker") {
      cols = brokerBaseColumns.filter(k => rows.some(r => r[k] && String(r[k]).trim() && String(r[k]).trim() !== "0"))
        .filter(k => {
          if (k === "brokerName") return false;
          if (k === "partyName" && filterParty) return false;
          return true;
        });
    } else {
      const allKeys = [...new Set(rows.flatMap(r => Object.keys(r)))];
      const visible = allKeys.filter(k => k !== "brokerageAmt" && rows.some(r => r[k] !== undefined && r[k] !== null && String(r[k]).trim() !== ""));
      cols = [...visible].sort((a,b) => {
        const ai = columnOrder.indexOf(a), bi = columnOrder.indexOf(b);
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      });
    }

    const label = (k) => k.replace(/_/g," ").replace(/([A-Z])/g," $1").trim().toUpperCase();
    const cell = (r,k) => {
      const v = r[k];
      if (v === undefined || v === null || v === "") return "";
      if (k.includes("Date")) return fmtDate(v);
      if (k.includes("Amt") || k.includes("Balance") || k.includes("TDS") || k === "_balance") return "₹" + fmt(v);
      return String(v);
    };

    const w = window.open('', '', 'height=700,width=1100');
    let html = `<style>
      @page { size: A4 landscape; margin: 8mm; }
      body { font-family: Arial, sans-serif; }
      h2 { font-size: 16px; margin: 0 0 8px; }
      table { width:100%; border-collapse: collapse; font-size: 11px; table-layout: auto; }
      th, td { border: 1px solid #000; padding: 4px 6px; }
      th { background: #eee; text-align: left; }
      td { word-break: break-word; }
    </style>`;
    
    let subHead = "";
    if (summaryType === "party" && filterParty) {
      subHead += `<div style="font-size:13px;font-weight:bold;margin:0 0 2px">PARTY: ${filterParty}</div>`;
      if (filterBroker) subHead += `<div style="font-size:11px;margin:0 0 8px">BROKER: ${filterBroker}</div>`;
    } else if (summaryType === "broker" && filterBroker) {
      subHead += `<div style="font-size:13px;font-weight:bold;margin:0 0 2px">BROKER: ${filterBroker}</div>`;
      if (filterParty) subHead += `<div style="font-size:11px;margin:0 0 8px">PARTY: ${filterParty}</div>`;
    }
    const fyShort = String(activeFY || "").replace(/^20/, "");
html += `<h1 style="font-size:20px;text-align:center;margin:0 0 2px">I K ENTERPRISES ${fyShort}</h1><h2>${title} — ${rows.length} records</h2>${subHead}<table>...`;
  
    cols.forEach(k => html += `<th>${label(k)}</th>`);
    html += `</tr></thead><tbody>`;
  rows.forEach(r => {
      html += '<tr>';
      cols.forEach(k => html += `<td>${cell(r,k)}</td>`);
      html += '</tr>';
    });
    if (summaryType !== "none") {
      html += '<tr style="font-weight:bold;background:#eee">';
      cols.forEach((k, i) => {
        if (NUMERIC_TOTAL_KEYS.has(k)) {
          html += `<td>₹${fmt(Math.round(sumCol(rows, k)))}</td>`;
        } else {
          html += `<td>${i === 0 ? "TOTAL" : ""}</td>`;
        }
      });
      html += '</tr>';
    }
    html += `</tbody></table>`;
    w.document.write(html); w.document.close(); w.print();
  };
  
  const exportSalesWorkingCSV = () => {
    const parseRef = (ref) => {
      const s = String(ref || "").trim();
      const m = s.match(/^(\d+)(.*)$/);
      return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
    };
    const rowsData = salesWorkingData
      .filter(r => !salesSearch ||
        r.refNo.toString().includes(salesSearch) ||
        r.partyName.toLowerCase().includes(salesSearch.toLowerCase()))
      .sort((a, b) => {
        const pa = parseRef(a.refNo), pb = parseRef(b.refNo);
        return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
      });

    if (rowsData.length === 0) { showToast("Nothing to export", "error"); return; }

  const headers = ["Ref No","Date","Party","Broker","Item","Qty","Rate","Rec Weight","Shortage","Shortage Amt","Gunny Wt","Gunny Amt","Claim %","Claim","CD %","CD","TDS","Net Amt","Bk Date 1","Bk Pmt 1","Bk Date 2","Bk Pmt 2","Bk Date 3","Bk Pmt 3","Bank Chg","Pending","Days"];

    const rows = rowsData.map(r => {
      const c = calculateSalesFields(r);
      return [
        r.refNo, r.date, r.partyName, r.broker, r.itemName,
        r.qty, r.rate, r.receivedWeight,
        c.shortage, Math.round(c.shortageAmount),
        c.gunnyWeight, Math.round(c.gunnyAmount),
        r.claimPct, Math.round(parseFloat(r.claim) || 0),
        r.cdPct, Math.round(c.cd),
        Math.round(parseFloat(r.tdsReceived) || 0),
        Math.round(c.netAmt),
        r.bankDate1, Math.round(parseFloat(r.bankPmt1) || 0),
        r.bankDate2, Math.round(parseFloat(r.bankPmt2) || 0),
        r.bankDate3, Math.round(parseFloat(r.bankPmt3) || 0),
        c.bankCharges, Math.round(c.pendingAmt), c.days
      ];
    });

    downloadCSV("Sales_Working.csv", headers, rows);
  };
  
  const exportDataCSV = () => {
    if (filtered.length === 0) { showToast("Nothing to export", "error"); return; }

   const columnOrder = ["_bankLinked","refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","rate","billQty","receiveQty","_shortage","halfKgValue","gunnyWeight","_halfKgQty","_netQty","_netAmt1","cdPct","_cdAmt","qualityClaim","hammali","freight","others","_netAmt","brokerageRate","_brokerageAmt","_tds","_finalAmt","bankAmt1","bankDate1","bankName1","bankAmt2","bankDate2","bankName2","bankAmt3","bankDate3","bankName3","_balance","note"];
    const partyBaseColumns = ["refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","rate","billQty","_shortage","_halfKgQty","_netQty","_netAmt1","_cdAmt","qualityClaim","hammali","freight","others","_netAmt","_tds","_brokerageAmt","_finalAmt"];
    const brokerBaseColumns = partyBaseColumns;

    let cols;
    if (summaryType === "party") {
      cols = partyBaseColumns.filter(k => filtered.some(r => r[k] && String(r[k]).trim() && String(r[k]).trim() !== "0"))
        .filter(k => !(k === "partyName") && !(k === "brokerName" && filterBroker));
    } else if (summaryType === "broker") {
      cols = brokerBaseColumns.filter(k => filtered.some(r => r[k] && String(r[k]).trim() && String(r[k]).trim() !== "0"))
        .filter(k => !(k === "brokerName") && !(k === "partyName" && filterParty));
    } else {
      const allKeys = [...new Set(filtered.flatMap(r => Object.keys(r)))];
      const visible = allKeys.filter(k => k !== "brokerageAmt" && (filtered.some(r => r[k] !== undefined && r[k] !== null && String(r[k]).trim() !== "") || k === "_balance"));
      cols = [...visible].sort((a,b) => {
        const ai = columnOrder.indexOf(a), bi = columnOrder.indexOf(b);
        return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      });
    }

    const label = (k) => k.replace(/_/g," ").replace(/([A-Z])/g," $1").trim().toUpperCase();
    const cell = (r,k) => {
      const v = r[k];
      if (v === undefined || v === null || v === "") return "";
      if (k.includes("Date")) return fmtDate(v);
      if (k.includes("Amt") || k.includes("Balance") || k.includes("TDS") || k === "_balance") return Math.round(parseFloat(v) || 0);
      return String(v);
    };

    const headers = cols.map(label);
    const rows = filtered.map(r => cols.map(k => cell(r, k)));

    if (summaryType !== "none") {
      const totalRow = cols.map((k, i) => {
        if (NUMERIC_TOTAL_KEYS.has(k)) return Math.round(sumCol(filtered, k));
        return i === 0 ? "TOTAL" : "";
      });
      rows.push(totalRow);
    }

    const name = summaryType === "party" ? `Data_${filterParty || "party"}` : summaryType === "broker" ? `Data_${filterBroker || "broker"}` : "Data_Register";
    downloadCSV(`${name}.csv`, headers, rows);
  };
  
  const printPmtTable = (rows, title) => {
    if (rows.length === 0) { showToast("Nothing to print", "error"); return; }

    const pmtColumns = ["refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","_finalAmt","bankAmt1","bankDate1","bankName1","bankAmt2","bankDate2","bankName2","bankAmt3","bankDate3","bankName3","_balance"];
    const partyBasePmt = ["refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","_finalAmt","bankAmt1","bankDate1","bankName1","bankAmt2","bankDate2","bankName2","bankAmt3","bankDate3","bankName3","_balance"];
    const brokerBasePmt = ["refNo","deliveryAt","truckNo","partyName","brokerName","billDate","billNo","_finalAmt","bankAmt1","bankDate1","bankName1","bankAmt2","bankDate2","bankName2","bankAmt3","bankDate3","bankName3","_balance"];

    let cols;
    if (summaryType === "party") {
      cols = partyBasePmt.filter(k => rows.some(r => r[k] && String(r[k]).trim() && String(r[k]).trim() !== "0") || k === "_finalAmt" || k === "_balance")
        .filter(k => {
          if (k === "partyName") return false;
          if (k === "brokerName" && filterBroker) return false;
          return true;
        });
    } else if (summaryType === "broker") {
      cols = brokerBasePmt.filter(k => rows.some(r => r[k] && String(r[k]).trim() && String(r[k]).trim() !== "0") || k === "_finalAmt" || k === "_balance")
        .filter(k => {
          if (k === "brokerName") return false;
          if (k === "partyName" && filterParty) return false;
          return true;
        });
    } else {
      cols = pmtColumns.filter(k => rows.some(r => r[k] && String(r[k]).trim()) || k === "_finalAmt" || k === "_balance");
    }

    const label = (k) => k.replace(/_/g," ").replace(/([A-Z])/g," $1").trim().toUpperCase();
    const cell = (r,k) => {
      const v = r[k];
      if (v === undefined || v === null || v === "") return (k === "_finalAmt" || k === "_balance") ? "₹0" : "";
      if (k.includes("Date")) return fmtDate(v);
      if (k.includes("Amt") || k.includes("Balance") || k === "_balance" || k === "_finalAmt") return "₹" + fmt(v);
      return String(v);
    };

    let subHead = "";
    if (summaryType === "party" && filterParty) {
      subHead += `<div style="font-size:13px;font-weight:bold;margin:0 0 2px">PARTY: ${filterParty}</div>`;
      if (filterBroker) subHead += `<div style="font-size:11px;margin:0 0 8px">BROKER: ${filterBroker}</div>`;
    } else if (summaryType === "broker" && filterBroker) {
      subHead += `<div style="font-size:13px;font-weight:bold;margin:0 0 2px">BROKER: ${filterBroker}</div>`;
      if (filterParty) subHead += `<div style="font-size:11px;margin:0 0 8px">PARTY: ${filterParty}</div>`;
    }

    const w = window.open('', '', 'height=700,width=1100');
    let html = `<style>
      @page { size: A4 landscape; margin: 8mm; }
      body { font-family: Arial, sans-serif; }
      h2 { font-size: 16px; margin: 0 0 8px; }
      table { width:100%; border-collapse: collapse; font-size: 11px; table-layout: auto; }
      th, td { border: 1px solid #000; padding: 4px 6px; }
      th { background: #eee; text-align: left; }
      td { word-break: break-word; }
    </style>`;
    const fyShort = String(activeFY || "").replace(/^20/, "");
html += `<h1 style="font-size:20px;text-align:center;margin:0 0 2px">I K ENTERPRISES ${fyShort}</h1><h2>${title} — ${rows.length} records</h2>${subHead}<table>...`;
    cols.forEach(k => html += `<th>${label(k)}</th>`);
    html += `</tr></thead><tbody>`;
rows.forEach(r => {
      html += '<tr>';
      cols.forEach(k => html += `<td>${cell(r,k)}</td>`);
      html += '</tr>';
    });
    if (summaryType !== "none") {
      html += '<tr style="font-weight:bold;background:#eee">';
      cols.forEach((k, i) => {
        if (PMT_TOTAL_KEYS.has(k)) {
          html += `<td>₹${fmt(Math.round(sumCol(rows, k)))}</td>`;
        } else {
          html += `<td>${i === 0 ? "TOTAL" : ""}</td>`;
        }
      });
      html += '</tr>';
    }
    html += `</tbody></table>`;
    w.document.write(html); w.document.close(); w.print();
  };

  const printSalesSummary = (rows, visibleCols, mode, primaryName, secondaryName) => {
    if (rows.length === 0) { showToast("Nothing to print", "error"); return; }

const money = (v) => (v === 0 || v === "" || v == null) ? "" : "₹" + Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
    const fmtIso = (d) => { if (!d) return ""; const p = String(d).split('-'); return (p.length === 3 && p[0].length === 4) ? `${p[2]}-${p[1]}-${p[0]}` : d; };

    const cellVal = (col, rec, calc) => {
      const v = col.calc ? calc[col.key] : rec[col.key];
      if (col.type === "money") return money(v);
      if (col.type === "num") return (v === 0 || v === "" || v == null) ? "" : String(v);
      if (col.type === "date") return fmtIso(v);
      return v || "";
    };

    const CALC_KEYS = new Set(["netAmt", "bankCharges", "pendingAmt", "shortageAmount", "gunnyAmount"]);
    const totalFor = (key) => rows.reduce((s, { r, c }) =>
      s + (CALC_KEYS.has(key) ? (parseFloat(c[key]) || 0) : (parseFloat(r[key]) || 0)), 0);

    let subHead = "";
    if (mode === "party") {
      subHead += `<div style="font-size:13px;font-weight:bold;margin:0 0 2px">PARTY: ${primaryName}</div>`;
      if (secondaryName) subHead += `<div style="font-size:11px;margin:0 0 8px">BROKER: ${secondaryName}</div>`;
    } else {
      subHead += `<div style="font-size:13px;font-weight:bold;margin:0 0 2px">BROKER: ${primaryName}</div>`;
      if (secondaryName) subHead += `<div style="font-size:11px;margin:0 0 8px">PARTY: ${secondaryName}</div>`;
    }

    const w = window.open('', '', 'height=700,width=1100');
  let html = `<style>
      @page { size: A4 landscape; margin: 8mm; }
      body { font-family: Arial, sans-serif; }
      h2 { font-size: 16px; margin: 0 0 8px; }
      table { width:100%; border-collapse: collapse; font-size: 11px; table-layout: auto; }
      th, td { border: 1px solid #000; padding: 4px 6px; }
      th { background: #eee; text-align: left; }
      td { word-break: break-word; }
    </style>`;
    const fyShort = String(activeFY || "").replace(/^20/, "");  // "2026-27" → "26-27"

html += `
  <h1 style="font-size:20px;text-align:center;margin:0 0 2px">I K ENTERPRISES ${fyShort}</h1>
  <h2 style="font-size:14px;margin:0 0 8px;text-align:center">${mode === "party" ? "PARTYWISE" : "BROKERWISE"} SUMMARY — ${rows.length} records</h2>
  ${subHead}<table><thead><tr>`;
    visibleCols.forEach(col => html += `<th>${col.label.toUpperCase()}</th>`);
    html += `</tr></thead><tbody>`;
    rows.forEach(({ r, c }) => {
      html += '<tr>';
      visibleCols.forEach(col => html += `<td>${cellVal(col, r, c)}</td>`);
      html += '</tr>';
    });
    html += '<tr style="font-weight:bold;background:#eee">';
    visibleCols.forEach((col, i) => {
      if (SALES_SUMMARY_TOTAL_KEYS.has(col.key)) {
   html += `<td>₹${Number(totalFor(col.key)).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>`;
      } else {
        html += `<td>${i === 0 ? "TOTAL" : ""}</td>`;
      }
    });
    html += '</tr></tbody></table>';
    w.document.write(html); w.document.close(); w.print();
  };
  
  const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding: isPhone ? "11px 12px" : "9px 12px", color:"var(--ik-text1)", fontSize: isPhone ? 16 : 13, outline:"none", width:"100%", transition:"border-color .15s" };
  const lbl = { fontSize:11, fontWeight:600, color:"var(--ik-muted)", letterSpacing:"0.3px", display:"block", marginBottom:5 };
  const sec = { background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:14, padding: isPhone ? "14px 12px" : "20px 22px", marginBottom: isPhone ? 14 : 20 };
  const stitle = { fontSize:11, fontWeight:700, letterSpacing:"1px", textTransform:"uppercase", color:"var(--ik-amber)", marginBottom:16 };
  const grid = { display:"grid", gridTemplateColumns: isPhone ? "repeat(2,minmax(0,1fr))" : "repeat(auto-fill,minmax(220px,1fr))", gap: isPhone ? 10 : 14 };

  // LOGIN SCREEN
  if (!currentUser) {
    return (
      <div style={{ fontFamily:"'DM Sans','Segoe UI',sans-serif", background:"var(--ik-bg)", minHeight:"100vh", color:"var(--ik-text1)", display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&display=swap');
          *{box-sizing:border-box;margin:0;padding:0}
          input:focus{border-color:var(--ik-amber)!important}
          input::placeholder{color:var(--ik-line)}
        `}</style>
        <div style={{ width:"100%", maxWidth:450, padding:"clamp(24px, 7vw, 40px)", background:"var(--ik-panel)", borderRadius:14, border:"1px solid var(--ik-border)", textAlign:"center" }}>
        <div style={{ fontSize:"clamp(22px, 7vw, 28px)", fontWeight:800, color:"var(--ik-text0)", marginBottom:"clamp(22px, 6vw, 32px)", letterSpacing:"-0.5px" }}>I K ENTERPRISES</div>
        <div style={{ marginBottom:14 }}>
            <label style={{ fontSize:11, fontWeight:600, color:"var(--ik-muted)", letterSpacing:"0.3px", display:"block", marginBottom:8 }}>EMAIL</label>
            <input
              value={loginUsername}
              onChange={e => setLoginUsername(e.target.value)}
              placeholder="Enter email..."
              type="email" inputMode="email" autoComplete="username" autoCapitalize="none" autoCorrect="off"
              style={{ ...inp, marginBottom:0, fontSize:16, padding:"12px 14px", width:"100%" }}
            />
          </div>
          
          <div style={{ marginBottom:20 }}>
            <label style={{ fontSize:11, fontWeight:600, color:"var(--ik-muted)", letterSpacing:"0.3px", display:"block", marginBottom:8 }}>PASSWORD</label>
            <input
              type="password"
              value={loginPassword}
              onChange={e => setLoginPassword(e.target.value)}
              onKeyDown={e => e.key === "Enter" && handleLogin()}
              placeholder="Enter password..."
              autoComplete="current-password"
              style={{ ...inp, marginBottom:0, fontSize:16, padding:"12px 14px", width:"100%" }}
            />
          </div>
          
          <button
            onClick={handleLogin}
            style={{ background:"linear-gradient(135deg,var(--ik-amber),var(--ik-red))", border:"none", borderRadius:8, padding:"14px 24px", color:"#fff", fontWeight:700, fontSize:15, cursor:"pointer", width:"100%", marginBottom:4 }}
          >
            LOGIN
          </button>
          
    
        </div>
        
        {toast && (
          <div style={{ position:"fixed", bottom:20, left:16, right:16, marginLeft:"auto", maxWidth:420, background:toast.type==="error"?"var(--ik-red)":"var(--ik-green)", color:"#fff", padding:"12px 18px", borderRadius:10, fontWeight:600, fontSize:13, zIndex:9999 }}>
            {toast.msg}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ fontFamily:"'DM Sans','Segoe UI',sans-serif", background:"var(--ik-bg)", minHeight:"100vh", color:"var(--ik-text1)" }}>
     
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&display=swap');
        *{box-sizing:border-box;margin:0;padding:0}
       input:focus,select:focus{border-color:var(--ik-amber)!important}
        input::placeholder{color:var(--ik-line)}
        input[type=number]::-webkit-inner-spin-button,
        input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
        input[type=number]{-moz-appearance:textfield}
        ::-webkit-scrollbar{width:6px;height:6px}
        ::-webkit-scrollbar-track{background:var(--ik-bg)}
        ::-webkit-scrollbar-thumb{background:var(--ik-border);border-radius:4px}

    @media print {
          body * { visibility: hidden !important; }
          .hisab-controls { display: none !important; }

          /* Reveal the print cluster (all linked receipts) and its pages */
          .hisab-print-cluster { display: block !important; }
          .hisab-print-cluster, .hisab-print-cluster * { visibility: visible !important; }

          .hisab-print-cluster {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 100% !important;
          }

          /* Each receipt = its own A5 page */
          .hisab-page {
            zoom: 0.91 !important;
            margin: 0 auto !important;
            background: #fff !important;
            box-shadow: none !important;
            page-break-after: always !important;
            break-after: page !important;
          }
          .hisab-page:last-child {
            page-break-after: auto !important;
            break-after: auto !important;
          }

          html, body { background: #fff !important; }
          @page { size: A5; margin: 3mm; }
        }
      `}</style>

<header style={{ background:"linear-gradient(135deg,var(--ik-panel2) 0%,var(--ik-bg) 100%)", borderBottom:"1px solid var(--ik-border)", padding: isPhone ? "8px 12px" : "0 24px" }}>
  <div style={{ maxWidth:1500, margin:"0 auto", display:"flex", alignItems:"center", justifyContent:"space-between", height: isPhone ? "auto" : 64 }}>
    <div style={{ display:"flex", alignItems:"center", gap:12 }}>
      <div style={{ width:40, height:40, background:"linear-gradient(135deg,var(--ik-amber),var(--ik-red))", borderRadius:10, display:"flex", alignItems:"center", justifyContent:"center", fontWeight:800, fontSize:16, color:"#fff" }}>IK</div>
    </div>
    
 <div style={{ display:"flex", alignItems:"center", gap: isPhone ? 8 : 16, flex:1, marginLeft: isPhone ? 12 : 40, minWidth:0, flexWrap: isPhone ? "wrap" : "nowrap", justifyContent: isPhone ? "flex-end" : "flex-start" }}>
  
  {/* NAV CONTAINER WITH SCROLLBAR — on phones it gets its own full-width row below */}
  <div style={{ flex: isPhone ? "1 1 100%" : 1, order: isPhone ? 3 : 0, display:"flex", flexDirection:"column", minWidth:0 }}>
        {/* NAV TABS */}
        <nav 
          id="navContainer"
          style={{ 
            display:"flex", 
            gap:4, 
            overflowX:"auto", 
            overflowY:"hidden",
            scrollBehavior:"smooth",
            paddingBottom:"8px",
            marginBottom:"-8px",
            minWidth:0
          }}
        >
          {allTabs.map(tab => {
            const showTab = tab === "users" ? currentUser?.role === "Admin"
              : (tab === "freight" && currentUser?.role === "Admin") || currentUser?.tabs?.includes(tab);
            return showTab ? (
              <button key={tab} onClick={() => { setView(tab); if(tab==="entry") handleNew(); }}
                style={{ 
                  padding:"8px 18px", 
                  borderRadius:8, 
                  border:"none", 
                  cursor:"pointer", 
                  fontSize:13, 
                  fontWeight:600, 
                  background: view===tab ? "var(--ik-amber)" : "transparent", 
                  color: view===tab ? "var(--ik-bg)" : "var(--ik-text3)", 
                  transition:"all .15s",
                  whiteSpace:"nowrap",
                  flexShrink:0
                }}>
                {tabLabels[tab]}
              </button>
            ) : null;
          })}
        </nav>
        
        {/* HORIZONTAL SCROLLBAR */}
        <div 
          id="navScrollbar" 
          style={{ 
            height:"6px", 
            background:"var(--ik-bg)", 
            borderTop:"1px solid var(--ik-border)",
            overflowX:"auto", 
            overflowY:"hidden",
            borderRadius:"0 0 4px 4px"
          }}
        >
          <div 
            style={{ 
              height:"4px", 
              background:"var(--ik-border2)", 
              borderRadius:"2px", 
              width:`${navScrollWidth}px`,
              margin:"1px",
              transition:"background 0.2s"
            }}
          />
        </div>
      </div>
      
   {/* USER INFO & LOGOUT */}
      <div style={{ display:"flex", flexDirection:"column", alignItems:"flex-end", gap:4, paddingLeft: isPhone ? 8 : 16, borderLeft:"1px solid var(--ik-border)", flexShrink:0 }}>
        <div style={{ display:"flex", alignItems:"center", gap:6 }}>
          <button
            onClick={toggleTheme}
            title={theme === "light" ? "Switch to dark" : "Switch to light"}
            aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            style={{ flexShrink:0, width:28, height:26, borderRadius:6, border:"1px solid var(--ik-border2)", background:"var(--ik-panel)", fontSize:13, cursor:"pointer", lineHeight:1, padding:0 }}
          >
            {theme === "light" ? "🌙" : "☀️"}
          </button>
          <button onClick={handleLogout} style={{ background:"var(--ik-red)", border:"none", borderRadius:6, padding:"6px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", flexShrink:0 }}>
            LOGOUT
          </button>
        </div>
        <div style={{ fontSize:11, color:"var(--ik-muted)" }}>{currentUser.username}</div>
      </div>
   {/* FINANCIAL YEAR SELECTOR */}
      <div style={{ display:"flex", alignItems:"center", gap:8, paddingLeft: isPhone ? 8 : 16, borderLeft:"1px solid var(--ik-border)", flexShrink:0 }}>
        <span style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:600, letterSpacing:"0.5px" }}>FY</span>
        <select
          value={activeFY}
          onChange={e => setActiveFY(e.target.value)}
          style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-amber)", borderRadius:8, padding:"6px 10px", color:"var(--ik-amber)", fontSize:13, fontWeight:700, cursor:"pointer", outline:"none" }}
        >
       {financialYears
  .filter(fyObj => {
    if (currentUser.role === "Admin") return true;              // admin sees all
    const allowed = currentUser.allowedFys || [];
    return allowed.length === 0 || allowed.includes(fyObj.fy);  // empty = all allowed
  })
  .map(fy => (
    <option key={fy.fy} value={fy.fy}>{fy.fy}</option>
  ))}
        </select>
      </div>
   
    </div>
  </div>
</header>

      <div style={{ maxWidth:1500, margin:"0 auto", padding:"0" }}>
               
                {view === "entry" && (
          <div style={{ display:"grid", gridTemplateColumns: isPhone ? "minmax(0,1fr)" : "1fr 290px", gap: isPhone ? 14 : 24, alignItems:"start", padding: isPhone ? "12px 10px" : 0 }}>
            <div style={{ minWidth:0 }}>
              <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom: isPhone ? 14 : 20, flexWrap: isPhone ? "wrap" : "nowrap", gap: isPhone ? 10 : 0 }}>
                <div>
                  <h2 style={{ fontSize: isPhone ? 18 : 20, fontWeight:800, color:"var(--ik-text0)" }}>
                    {editMode ? `Editing · Ref #${form.refNo}` : "New Transaction Entry"}
                  </h2>
                  {form.refNo && <div style={{ fontSize:12, color:"var(--ik-muted)", marginTop:2 }}>
                    {editMode ? "EDITING MODE — changes will update existing record" : ""}
                  </div>}
                </div>
                <div style={{ display:"flex", alignItems:"center", gap:10, marginLeft: isPhone ? 0 : "auto", marginRight: isPhone ? 0 : 12, flexWrap:"wrap" }}>
                  {[{ key:"isSpot", label:"SPOT" }, { key:"isAdat", label:"ADAT" }].map(o => {
                    const on = !!form[o.key];
                    return (
                      <label key={o.key} title="Shortage and quality claim will not be deducted"
                        style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 14px", borderRadius:10, cursor:"pointer", fontWeight:800, fontSize:13, letterSpacing:"0.5px",
                          border: `1px solid ${on ? "var(--ik-amber)" : "var(--ik-border2)"}`, background: on ? "#f59e0b1f" : "var(--ik-panel)", color: on ? "var(--ik-amber)" : "var(--ik-text3)" }}>
                        <input type="checkbox" checked={on} style={{ width:16, height:16, cursor:"pointer" }}
                          onChange={e => {
                            const v = e.target.checked;
                            // Only one of SPOT / ADAT at a time
                            setForm(p => ({ ...p, isSpot: o.key === "isSpot" ? v : (v ? false : p.isSpot), isAdat: o.key === "isAdat" ? v : (v ? false : p.isAdat) }));
                          }} />
                        {o.label}
                      </label>
                    );
                  })}
                  {(form.isSpot || form.isAdat) && <span style={{ fontSize:11, color:"var(--ik-amber)" }}>no shortage / claim deduction</span>}
                </div>
                {editMode && <button onClick={handleNew} style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:10, padding:"9px 18px", color:"var(--ik-text3)", fontWeight:600, fontSize:13, cursor:"pointer" }}>✕ Cancel Edit</button>}
              </div>

              {/* Section 1: Transaction Details */}
              <div style={sec}>
                <div style={stitle}>Transaction Details</div>
                <div style={grid}>
               <div style={{ gridColumn: isPhone ? "1 / -1" : undefined }}><label style={lbl}>Ref No *</label>
                    <div style={{ display:"flex", gap:8 }}>
                      <input name="refNo" value={form.refNo} onChange={handleChange} style={{ ...inp, borderColor: form.refNo ? "var(--ik-amber)" : "var(--ik-border)", flex:1 }} placeholder="Enter Ref No" />
                      <button onClick={handleEditByRef} style={{ background:"linear-gradient(135deg,var(--ik-sky),var(--ik-blue2))", border:"none", borderRadius:8, padding:"9px 16px", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer", whiteSpace:"nowrap" }}>
                        ✏ Edit
                      </button>
                    </div>
                    {!editMode && form.refNo.trim() && records.some(r => r.refNo.trim().toUpperCase() === form.refNo.trim().toUpperCase()) && (
                      <div style={{ fontSize:11, color:"var(--ik-red)", fontWeight:600, marginTop:4 }}>
                        ⚠ Ref No {form.refNo.trim()} already exists
                      </div>
                    )}
                  </div>        
                   <div><label style={lbl}>Bill No</label>
                 <input name="billNo" value={form.billNo} onChange={handleChange} style={inp} placeholder="Bill No" />
                 </div>
                  <div><label style={lbl}>Bill Date</label>
                    <input
                    type="date"
                   name="billDate"
                   value={form.billDate}
                   onChange={handleChange}
                   min={`${parseInt(activeFY.split("-")[0], 10)}-04-01`}
                   max={`${parseInt(activeFY.split("-")[0], 10) + 1}-03-31`}
                    style={inp}
                    />
                  </div>
                  <div><label style={lbl}>Truck No</label>
                    <input name="truckNo" value={form.truckNo} onChange={handleChange} style={inp} placeholder="e.g. MP09HG1234" />
                  </div>
                  <div><label style={lbl}>Party Name</label>
                    <AutoComplete name="partyName" value={form.partyName} onChange={handleChange} options={parties} placeholder="Select party..." style={inp} />
                  </div>
                  <div><label style={lbl}>Broker Name</label>
                    <AutoComplete name="brokerName" value={form.brokerName} onChange={handleChange} options={brokers} placeholder="Select broker..." style={inp} />
                  </div>
                  <div style={{ gridColumn:"span 2" }}><label style={lbl}>Delivery At</label>
                    <AutoComplete name="deliveryAt" value={form.deliveryAt} onChange={handleChange} options={deliveries} placeholder="Delivery location..." style={inp} />
                  </div>
                </div>
              </div>

              {/* Section 2: Qty & Rate */}
              <div style={sec}>
                <div style={stitle}>Quantity, Rate & Deductions</div>
                <div style={grid}>
                  <div><label style={lbl}>Bill Qty (Qt)</label>
                    <input type="number" name="billQty" value={form.billQty} onChange={handleChange} style={inp} placeholder="0.00" />
                  </div>
                  <div><label style={lbl}>Rate (per Qt) ₹</label>
                    <input type="number" name="rate" value={form.rate} onChange={handleChange} style={inp} placeholder="0" />
                  </div>
                  <div><label style={lbl}>Receive Qty (Qt)</label>
                    <input type="number" name="receiveQty" value={form.receiveQty} onChange={handleChange} style={inp} placeholder="0.00" />
                  </div>
                  <div><label style={lbl}>0.5 KG Value (e.g. 0.5, 0.3)</label>
                    <input type="number" name="halfKgValue" value={form.halfKgValue} onChange={handleChange} style={inp} placeholder="0" />
                  </div>
                  <div><label style={lbl}>Gunny Bag Wt (Qt)</label>
                    <input type="number" step="0.001" name="gunnyWeight" value={form.gunnyWeight} onChange={handleChange} style={inp} placeholder="0.000" />
                   </div>
                  <div><label style={lbl}>CD %</label>
                    <input type="number" name="cdPct" value={form.cdPct} onChange={handleChange} style={inp} placeholder="0" />
                  </div>
                  <div><label style={lbl}>Quality Claim ₹</label>
                    <div style={{ display:"flex", gap:6 }}>
                      <input type="number" name="qualityClaim" value={form.qualityClaim} onChange={handleChange} style={{ ...inp, flex:1 }} placeholder="0" />
                  <button type="button" onClick={() => {
                          const s = form.claimCalc;
                          if (s && typeof s === "object") {
                            setCcRecWt(s.recWt ?? (form.receiveQty || ""));
                            setCcRate(s.rate ?? (form.rate || ""));
                            setCcRateSource(s.rateSource ?? "");
                            setCcStarchBase(s.starchBase ?? "60");
                            setCcFungus(s.fungus ?? "");
                            setCcAflatoxin(s.aflatoxin ?? "");
                            setCcMoisture(s.moisture ?? "");
                            setCcSpoiled(s.spoiled ?? "");
                            setCcDust("");
                            setCcStarch(s.starch ?? "");
                            setCcWeightDeduct(s.weightDeduct ?? "");
                          } else {
                            setCcRecWt(form.receiveQty || "");
                            setCcRate(form.rate || "");
                            setCcRateSource("");  // or: s?.rateSource ?? ""
                            setCcFungus(""); setCcAflatoxin(""); setCcMoisture("");
                            setCcSpoiled(""); setCcStarch(""); setCcWeightDeduct(""); setCcStarchBase("60");
                          }
                          setClaimCalcOpen(true);
                        }}
                        style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"0 12px", color:"var(--ik-sky)", fontWeight:700, fontSize:16, cursor:"pointer" }}
                        title="Claim Calculator">🧮</button>
                    </div>
                  </div>
                  <div><label style={lbl}>Brokerage Rate</label>
                    <input type="number" name="brokerageRate" value={form.brokerageRate} onChange={handleChange} style={inp} placeholder="0" />
                  </div>
                  <div><label style={lbl}>Brokerage Amt (manual override)</label>
                    <input type="number" name="brokerageAmt" value={form.brokerageAmt} onChange={handleChange} style={inp} placeholder="Auto calculated" />
                  </div>
                  <div><label style={lbl}>TDS/TCS <span style={{ color:"var(--ik-green)", fontWeight:700 }}>AUTO</span></label>
                    <input disabled value={"₹ " + (autoTDS||0).toLocaleString("en-IN")} style={{ ...inp, color:"var(--ik-green)", fontWeight:700, cursor:"not-allowed", opacity:0.8 }} />
                  </div>
                </div>
              </div>

              {/* Section: Adjustments */}
              <div style={sec}>
                <div style={stitle}>Adjustments</div>
                {(() => {
                  // head → { label, field, deductSign }
                  // deductSign = the sign written when "Deduct" is chosen (matches each field's formula convention)
                  const HEADS = [
                    { id:"hammali",       label:"Hammali",        field:"hammali",       deductSign: +1 },
                    { id:"freight",       label:"Freight",        field:"freight",       deductSign: +1 },
                    { id:"mandiTax",      label:"Mandi Exp",      field:"mandiTax",      deductSign: +1 },
                    { id:"driverExpense", label:"Driver Expense", field:"driverExpense", deductSign: +1 },
                    { id:"others",        label:"Others",         field:"others",        deductSign: -1 },
                  ];

                  const addAdjustment = () => {
                    const amt = Math.abs(parseFloat(adjAmount) || 0);
                    if (!(amt > 0)) { showToast("Enter an amount", "error"); return; }
                    const head = HEADS.find(h => h.id === adjHead);
                    if (!head) return;
                    if (String(form[head.field] ?? "").trim() !== "") {
                      showToast(`${head.label} already added — remove it first`, "error");
                      return;
                    }
                    const sign = adjDirection === "deduct" ? head.deductSign : -head.deductSign;
                    setForm(p => ({ ...p, [head.field]: String(sign * amt) }));
                    setAdjAmount("");
                  };

                  const removeAdjustment = (field) => setForm(p => ({ ...p, [field]: "" }));

                  // Existing lines derived from the form's field values
                  const lines = HEADS
                    .map(h => {
                      const raw = parseFloat(form[h.field]);
                      if (isNaN(raw) || raw === 0) return null;
                      const isDeduct = Math.sign(raw) === h.deductSign;
                      return { ...h, amount: Math.abs(raw), isDeduct };
                    })
                    .filter(Boolean);

                  const used = new Set(lines.map(l => l.id));
                  const available = HEADS.filter(h => !used.has(h.id));

                  return (
                    <>
                      {available.length > 0 && (
                        <div style={{ display:"grid", gridTemplateColumns: isPhone ? "repeat(2,minmax(0,1fr))" : "1.2fr 1fr 1fr auto", gap: isPhone ? 10 : 12, alignItems:"end", marginBottom: lines.length ? 16 : 0 }}>
                          <div>
                            <label style={lbl}>Head</label>
                            <select value={available.some(a => a.id === adjHead) ? adjHead : available[0].id}
                              onChange={e => setAdjHead(e.target.value)} style={inp}>
                              {available.map(h => <option key={h.id} value={h.id}>{h.label}</option>)}
                            </select>
                          </div>
                          <div>
                            <label style={lbl}>Amount ₹</label>
                            <input type="number" value={adjAmount} onChange={e => setAdjAmount(e.target.value)}
                              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addAdjustment(); } }}
                              style={inp} placeholder="0" />
                          </div>
                          <div>
                            <label style={lbl}>Direction</label>
                            <select value={adjDirection} onChange={e => setAdjDirection(e.target.value)} style={inp}>
                              <option value="deduct">Deduct (−)</option>
                              <option value="add">Add (+)</option>
                            </select>
                          </div>
                          <button onClick={addAdjustment}
                            style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"9px 20px", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer", height:38 }}>
                            + Add
                          </button>
                        </div>
                      )}

                      {lines.length === 0 ? (
                        <div style={{ fontSize:12, color:"var(--ik-muted)", padding:"8px 0" }}>No adjustments on this bill.</div>
                      ) : (
                        <div>
                          {lines.map(l => (
                            <div key={l.id} style={{ display:"flex", alignItems:"center", gap:12, padding:"9px 12px", background:"var(--ik-bg)", borderRadius:6, marginBottom:6 }}>
                              <span style={{ fontSize:12, color:"var(--ik-text1)", fontWeight:600, minWidth:120 }}>{l.label}</span>
                              <span style={{ fontSize:12, color: l.isDeduct ? "var(--ik-red)" : "var(--ik-green)", fontWeight:700 }}>
                                {l.isDeduct ? "−" : "+"} ₹{l.amount.toLocaleString("en-IN")}
                              </span>
                              <span style={{ fontSize:10, color:"var(--ik-muted)" }}>{l.isDeduct ? "Deduct" : "Add"}</span>
                              <button onClick={() => removeAdjustment(l.field)}
                                style={{ marginLeft:"auto", background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:700, fontSize:11, cursor:"pointer" }}>
                                Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
              
              {/* Section 3: Payments */}
              <div style={sec}>
                <div style={stitle}>Bank Payments Received</div>
                {[1,2,3].map(i => (
                  <div key={i} style={{ display:"grid", gridTemplateColumns: isPhone ? "repeat(2,minmax(0,1fr))" : "1fr 1fr 1fr", gap: isPhone ? 10 : 12, marginBottom: i<3?12:0 }}>
                    <div><label style={lbl}>Bank Amount {i} ₹</label>
                      <input type="number" name={`bankAmt${i}`} value={form[`bankAmt${i}`]} onChange={handleChange} style={inp} placeholder="0" />
                    </div>
                    <div><label style={lbl}>Bank Date {i}</label>
                      <input type="date" name={`bankDate${i}`} value={form[`bankDate${i}`]} onChange={handleChange} style={inp} />
                    </div>
                    <div><label style={lbl}>Bank Name {i}</label>
                      <select name={`bankName${i}`} value={form[`bankName${i}`]} onChange={handleChange} style={{ ...inp }}>
                        <option value="">Select Bank</option>
                        {banks.map(b => <option key={b} value={b}>{b}</option>)}
                        <option value="other">Other</option>
                      </select>
                    </div>
                  </div>
                ))}
              </div>

              {/* Section 4: Ref Links & Note */}
              <div style={sec}>
                <div style={stitle}>Linked References & Note</div>
                <div style={grid}>
                  <div><label style={lbl}>Link Ref A <span style={{ color:"var(--ik-muted)", fontWeight:400 }}>(multi-location)</span></label>
                    <input name="refA" value={form.refA} onChange={handleChange} style={inp} placeholder="Ref No for location A" />
                  </div>
                  <div><label style={lbl}>Link Ref B</label>
                    <input name="refB" value={form.refB} onChange={handleChange} style={inp} placeholder="Ref No for location B" />
                  </div>
                  <div style={{ gridColumn:"span 2" }}><label style={lbl}>Note</label>
                    <input name="note" value={form.note} onChange={handleChange} style={inp} placeholder="Any remarks..." />
                  </div>
                </div>
              </div>

             <div style={{ display:"flex", gap:12, alignItems:"center" }}>
                <button onClick={handleSubmit} style={{ background:"linear-gradient(135deg,var(--ik-amber),var(--ik-red))", border:"none", borderRadius:10, padding:"13px 32px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer", letterSpacing:"0.3px" }}>
                  {editMode ? "✔ Update Record" : "✔ Submit Form"}
                </button>
                <button onClick={handleNew} style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:10, padding:"12px 22px", color:"var(--ik-text3)", fontWeight:600, fontSize:13, cursor:"pointer" }}>
                  Clear Form
                </button>
                {editMode && (
                  <button onClick={handleDeleteEntry} style={{ marginLeft:"auto", background:"var(--ik-red)", border:"none", borderRadius:10, padding:"12px 22px", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer" }}>
                    🗑 Delete Record
                  </button>
                )}
              </div>
            </div>

            {/* LIVE CALC PANEL */}
            <div style={{ background:"linear-gradient(135deg,var(--ik-panel2),var(--ik-bg))", border:"1px solid var(--ik-border2)", borderRadius:14, padding: isPhone ? "14px 12px" : "20px 22px", position: isPhone ? "static" : "sticky", top:20 }}>
              <div style={{ fontSize:11, fontWeight:700, letterSpacing:"1px", textTransform:"uppercase", color:"var(--ik-sky)", marginBottom:16 }}>⚡ Live Calculation</div>
        {(() => {
                // Adjustment display: sign by intent (deductSign = stored sign meaning "deduct")
                const adj = (val, deductSign) => {
                  const v = parseFloat(val) || 0;
                  if (v === 0) return null;
                  const isDeduct = Math.sign(v) === deductSign;
                  return (isDeduct ? "− ₹" : "+ ₹") + fmt(Math.abs(v));
                };
                const rows = [
               ["Party Bill Amt", "₹ " + fmt(calc.partyBillAmt)],
                 ["Bill Qty", (parseFloat(form.billQty) || 0) ? (parseFloat(form.billQty)).toFixed(2) + " Qt" : null],
                  [calc.shortage < 0 ? "Excess Qty" : "Shortage Qty",
                    calc.shortage ? ((form.isSpot || form.isAdat) ? (form.isAdat ? "ADAT" : "SPOT") + " – not deducted (" + Math.abs(calc.shortage).toFixed(2) + " Qt)" : (calc.shortage < 0 ? "+ " : "− ") + Math.abs(calc.shortage).toFixed(2) + " Qt") : null],
                  ["0.5 KG Qty Deduct", calc.halfKgQty ? "− " + Math.abs(calc.halfKgQty).toFixed(2) + " Qt" : null],
                  ["Gunny Deduct", calc.gunnyDeduct ? "− " + Math.abs(calc.gunnyDeduct).toFixed(3) + " Qt" : null],
                  ["Net Qty", calc.netQty.toFixed(2) + " Qt"],
                  ["Gross (Net Qty × Rate)", "₹ " + fmt(calc.netAmt1)],
                  ["CD Amount", calc.cdAmt ? "− ₹" + fmt(calc.cdAmt) : null],
                  ["Quality Claim", (parseFloat(form.qualityClaim) || 0) ? ((form.isSpot || form.isAdat) ? (form.isAdat ? "ADAT" : "SPOT") + " – not deducted (₹" + fmt(parseFloat(form.qualityClaim)) + ")" : "− ₹" + fmt(parseFloat(form.qualityClaim))) : null],
                  ["Hammali", adj(form.hammali, 1)],
                  ["Freight", adj(form.freight, 1)],
                  ["Mandi Exp", adj(form.mandiTax, 1)],
                  ["Driver Expense", adj(form.driverExpense, 1)],
                  ["Others", adj(form.others, -1)],
                  ["Brokerage", calc.brokerageAmt ? "− ₹" + fmt(calc.brokerageAmt) : null],
                  ["TDS (Auto)", autoTDS ? "− ₹" + fmt(autoTDS) : null],
                 ["Final Amount", "₹ " + fmt(calc.finalAmt)],
                  ["Bank Pmt 1", (parseFloat(form.bankAmt1) || 0) ? "− ₹" + fmt(parseFloat(form.bankAmt1)) + (form.bankName1 ? ` (${form.bankName1})` : "") : null],
                  ["Bank Pmt 2", (parseFloat(form.bankAmt2) || 0) ? "− ₹" + fmt(parseFloat(form.bankAmt2)) + (form.bankName2 ? ` (${form.bankName2})` : "") : null],
                  ["Bank Pmt 3", (parseFloat(form.bankAmt3) || 0) ? "− ₹" + fmt(parseFloat(form.bankAmt3)) + (form.bankName3 ? ` (${form.bankName3})` : "") : null],
                ];
                return rows.filter(([, v]) => v !== null);
              })().map(([l,v]) => (
                <div key={l} style={{ display:"flex", justifyContent:"space-between", padding:"7px 0", borderBottom:"1px solid var(--ik-border)", fontSize:13 }}>
                  <span style={{ color:"var(--ik-muted)" }}>{l}</span>
                  <span style={{ fontWeight:600, color:"var(--ik-text1)", fontVariantNumeric:"tabular-nums" }}>{v}</span>
                </div>
              ))}
              <div style={{ display:"flex", justifyContent:"space-between", padding:"10px 0", marginTop:4 }}>
                <span style={{ fontWeight:700, color:"var(--ik-text3)" }}>Balance Due</span>
                <span style={{ fontWeight:800, fontSize:16, fontVariantNumeric:"tabular-nums", color: calc.balance < 0 ? "var(--ik-red)" : calc.balance === 0 ? "var(--ik-green)" : "var(--ik-amber)" }}>
                  ₹ {fmt(calc.balance)}
                </span>
              </div>
              <div style={{ marginTop:12, padding:"10px 14px", background:"var(--ik-bg)", borderRadius:8, fontSize:12, color:"var(--ik-muted)" }}>
               {form.partyName && form.billDate && (() => {
                                   const fyStartYear = parseInt(activeFY.split("-")[0], 10);
                  const FY_START = `${fyStartYear}-04-01`; // April 1 of active FY

                  // If this record is before FY — show not applicable
                  if (form.billDate < FY_START) {
                    return (
                      <div style={{ display:"flex", justifyContent:"space-between" }}>
                        <span>TDS applicable from</span>
                        <span style={{ color:"var(--ik-muted)", fontWeight:600 }}>Apr 1, {fyStartYear}</span>
                      </div>
                    );
                  }
                  // Sort all party records by date+billNo
                  const partyRecs = records
                    .filter(r => r.partyName?.trim() === form.partyName?.trim() && r.billDate)
                    .sort((a,b) => a.billDate.localeCompare(b.billDate) || String(a.billNo).localeCompare(String(b.billNo)));

                  // Cumulative up to and including current ref no — only FY records
                  const seen = new Set();
                  let cumulative = 0;
                  let foundSelf = false;
                  for (const r of partyRecs) {
                    if (r.billDate < FY_START) continue;
                    const key = r.partyName?.trim() + "__" + r.billNo?.trim();
                    if (seen.has(key)) continue;
                    seen.add(key);
                    // Always use Bill Qty x Rate for cumulative
                    const ap = Math.round((parseFloat(r.billQty)||0)*(parseFloat(r.rate)||0));
                    cumulative += ap;
                    if (r.refNo?.trim() === form.refNo?.trim()) { foundSelf = true; break; }
                  }
                  // If new entry (not yet saved), add this bill
                  if (!foundSelf && form.billQty && form.rate) {
                    cumulative += Math.round((parseFloat(form.billQty)||0)*(parseFloat(form.rate)||0));
                  }
                  const crossed = cumulative >= 5000000;
                  const remaining = 5000000 - cumulative;
                  const isExempt = TDS_EXEMPT_PARTIES.has((form.partyName || "").trim());
                  return (
                    <div>
                      {isExempt && (
                        <div style={{ marginBottom:6, color:"var(--ik-amber)", fontWeight:700 }}>TDS EXEMPT party — no TDS deducted</div>
                      )}
                      <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
                        <span>Cumulative till this bill</span>
                        <span style={{ color: crossed?"var(--ik-red)":"var(--ik-text3)", fontWeight:700 }}>₹ {fmt(cumulative)}</span>
                      </div>
                      <div style={{ display:"flex", justifyContent:"space-between" }}>
                        <span>TDS Threshold (₹50L)</span>
                        <span style={{ color: crossed?"var(--ik-red)":"var(--ik-green)", fontWeight:700 }}>
                          {crossed ? "⚠ CROSSED by ₹"+fmt(Math.abs(remaining)) : "₹ "+fmt(remaining)+" left"}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        )}
{view === "users" && currentUser.role === "Admin" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>USER MANAGEMENT</h2>
    
    {currentUser.role === "Admin" && (
  <div
    style={{
      marginBottom: 24,
      padding: "16px 18px",
      background: "var(--ik-panel)",
      border: "1px solid var(--ik-border)",
      borderRadius: 10,
    }}
  >
    <div
      style={{
        fontSize: 13,
        fontWeight: 700,
        color: "var(--ik-amber)",
        marginBottom: 12,
      }}
    >
      🧾 Bulk TDS Recalculation
    </div>
    <div
      style={{
        display: "flex",
        gap: 10,
        alignItems: "center",
        flexWrap: "wrap",
      }}
    >
      <select
        value={recalcTdsFY}
        onChange={(e) => setRecalcTdsFY(e.target.value)}
        style={{
          background: "var(--ik-bg)",
          border: "1px solid var(--ik-border)",
          borderRadius: 8,
          padding: "8px 10px",
          color: "var(--ik-text1)",
          fontSize: 13,
          outline: "none",
        }}
      >
        {financialYears.map((fy) => (
          <option key={fy.fy} value={fy.fy}>
            {fy.fy}
          </option>
        ))}
      </select>
      <button
        onClick={() => handleBulkRecalcTDS(recalcTdsFY)}
        style={{
          background: "var(--ik-amber)",
          border: "none",
          borderRadius: 8,
          padding: "9px 18px",
          color: "var(--ik-bg)",
          fontWeight: 700,
          fontSize: 13,
          cursor: "pointer",
        }}
      >
        Recalculate TDS
      </button>
    </div>
    <div
      style={{ fontSize: 11, color: "var(--ik-muted)", marginTop: 10, lineHeight: 1.5 }}
    >
      Use this after bulk imports, party renames, or claim-rule changes. It
      reloads the selected FY’s records, recomputes TDS for every party, and
      persists the results. If the selected FY is your current view, the table
      refreshes automatically.
    </div>
  </div>
)}
    
    <div style={{ marginBottom:20, padding:"16px 18px", background:"var(--ik-panel)", border:"1px solid var(--ik-border2)", borderRadius:10, display:"flex", alignItems:"center", gap:14, flexWrap:"wrap" }}>
                <div style={{ flex:1, minWidth:200 }}>
                  <div style={{ fontSize:13, fontWeight:700, color:"var(--ik-text1)" }}>Full Backup</div>
                  <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:2 }}>Downloads every table as a JSON file. Keep it somewhere safe (Drive/OneDrive).</div>
                </div>
                <button
                  onClick={async () => {
                    showToast("Preparing backup…");
                    try {
                      const { backup, errors } = await exportFullBackup();
                      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      const d = new Date();
                      const stamp = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}_${String(d.getHours()).padStart(2,"0")}${String(d.getMinutes()).padStart(2,"0")}`;
                      a.href = url;
                      a.download = `ik-backup-${stamp}.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      if (errors.length) {
                        showToast(`Backup done, but ${errors.length} table(s) had errors — check console`, "error");
                        console.error("Backup errors:", errors);
                      } else {
                        showToast("Backup downloaded ✓");
                      }
                    } catch (e) {
                      showToast("Backup failed — check connection", "error");
                      console.error("Backup failed:", e);
                    }
                  }}
                  style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"11px 22px", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer" }}>
                  ⬇ Backup JSON
                </button>
              </div>
    <div style={{ marginBottom:20, padding:"16px 18px", background:"var(--ik-panel)", border:"1px solid var(--ik-amber)", borderRadius:10 }}>
                <div style={{ fontSize:13, fontWeight:700, color:"var(--ik-amber)" }}>Restore from Backup</div>
                <div style={{ fontSize:11, color:"var(--ik-muted)", margin:"2px 0 12px" }}>Uploads a backup JSON and merges it into the database (upsert). Existing rows are updated, missing rows re-created.</div>
                <input
                  type="file"
                  accept="application/json"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";  // reset so same file can be re-picked
                    if (!file) return;
                    let backup;
                    try {
                      backup = JSON.parse(await file.text());
                    } catch { showToast("Not a valid JSON file", "error"); return; }
                    if (!backup?._tables) { showToast("This doesn't look like an ik-app backup", "error"); return; }
                    const tableCount = Object.keys(backup._tables).length;
                    const rowCount = Object.values(backup._tables).reduce((s, r) => s + (Array.isArray(r) ? r.length : 0), 0);
                    if (!confirm(`Restore backup from ${backup._exportedAt || "unknown date"}?\n\n${tableCount} tables, ${rowCount} rows.\n\nThis MERGES into current data (upsert). Existing rows with matching keys are overwritten. Continue?`)) return;
                    showToast("Restoring… do not close this tab");
                    try {
                      const results = await importFullBackup(backup);
                      const failed = results.filter(r => r.status.startsWith("ERROR"));
                      console.table(results);
                      if (failed.length) {
                        showToast(`Restore finished with ${failed.length} table error(s) — check console`, "error");
                      } else {
                        showToast("Restore complete ✓ — refresh to see data");
                      }
                    } catch (err) {
                      showToast("Restore failed — check console", "error");
                      console.error("Restore failed:", err);
                    }
                  }}
                  style={{ fontSize:12, color:"var(--ik-text2)" }}
                />
              </div>
    
    
    <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:24 }}>
      {currentUser.role === "Admin" && (
  <div style={{ marginBottom:24, padding:16, background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:10 }}>
    <div style={{ fontSize:13, fontWeight:700, color:"var(--ik-amber)", marginBottom:12 }}>➕ CREATE FINANCIAL YEAR</div>
    <div style={{ display:"flex", gap:10, alignItems:"center", flexWrap:"wrap" }}>
      <span style={{ fontSize:12, color:"var(--ik-muted)" }}>Start year (April):</span>
      <input
        type="number"
        value={newFYStart}
        onChange={e => setNewFYStart(e.target.value)}
        placeholder="e.g. 2025"
        style={{ width:110, background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"8px 10px", color:"var(--ik-text1)", fontSize:13, outline:"none" }}
      />
      <span style={{ fontSize:12, color:"var(--ik-text2)" }}>
        {newFYStart && /^\d{4}$/.test(newFYStart)
          ? `→ FY ${newFYStart}-${String((parseInt(newFYStart,10)+1)%100).padStart(2,'0')}`
          : ""}
      </span>
      <button
        onClick={async () => {
          const y = parseInt(newFYStart, 10);
          if (!y || newFYStart.length !== 4) { showToast("Enter a valid 4-digit start year", "error"); return; }
          if (financialYears.some(f => f.startYear === y)) { showToast("That FY already exists", "error"); return; }
          const res = await createFinancialYear(y);
          if (!res.ok) { showToast("Failed to create FY: " + res.error, "error"); return; }
          setFinancialYears(await loadFinancialYears());
          setNewFYStart("");
          showToast(`Created FY ${res.fy}`, "success");
        }}
        style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"8px 16px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}
      >
        Create
      </button>
    </div>
    <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:10 }}>
      Existing: {financialYears.map(f => f.fy).join(", ") || "none"}
    </div>
  </div>
)}
      {/* LEFT: ADD NEW USER OR EDIT EXISTING */}
      <div style={sec}>
        <div style={stitle}>{editingUserId ? "✏️ EDIT USER" : "➕ ADD NEW USER"}</div>
        
        <div style={{ marginBottom:12 }}>
          <label style={lbl}>Username</label>
          <input
            value={editingUserId ? editUsername : newUsername}
            onChange={e => editingUserId ? setEditUsername(e.target.value) : setNewUsername(e.target.value)}
            placeholder="Enter username..."
            style={inp}
          />
        </div>
        
        
        
        <div style={{ marginBottom:16 }}>
          <label style={lbl}>Role</label>
          <select 
            value={editingUserId ? editRole : newUserRole} 
            onChange={e => editingUserId ? setEditRole(e.target.value) : setNewUserRole(e.target.value)} 
            style={inp}
          >
            <option value="Admin">Admin</option>
            <option value="Restricted">Restricted</option>
          </select>
        </div>
        
        <div style={{ marginBottom:16 }}>
          <label style={{...lbl, marginBottom:10}}>Tab Access</label>
          <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:12 }}>
            {allTabs.map(tab => (
              <label key={tab} style={{ display:"flex", alignItems:"center", marginBottom:10, cursor:"pointer" }}>
                <input
                  type="checkbox"
                  checked={editingUserId ? editTabs.includes(tab) : selectedTabs.includes(tab)}
                  onChange={() => editingUserId ? handleEditToggleTab(tab) : handleToggleTab(tab)}
                  style={{ marginRight:8, cursor:"pointer", width:16, height:16 }}
                />
                <span style={{ fontSize:12, color:"var(--ik-text2)" }}>{tabLabels[tab]}</span>
              </label>
            ))}
          </div>
        </div>
        
        <div style={{ marginBottom:16 }}>
          <label style={{...lbl, marginBottom:10}}>Financial Year Access</label>
          <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:12 }}>
            {financialYears.length === 0 ? (
              <span style={{ fontSize:11, color:"var(--ik-muted)" }}>No financial years created yet.</span>
            ) : financialYears.map(fyObj => {
              const fy = fyObj.fy;
              return (
                <label key={fy} style={{ display:"flex", alignItems:"center", marginBottom:10, cursor:"pointer" }}>
                  <input
                    type="checkbox"
                    checked={editingUserId ? editFYs.includes(fy) : selectedFYs.includes(fy)}
                    onChange={() => editingUserId ? handleEditToggleFY(fy) : handleToggleFY(fy)}
                    style={{ marginRight:8, cursor:"pointer", width:16, height:16 }}
                  />
                  <span style={{ fontSize:12, color:"var(--ik-text2)" }}>{fy}</span>
                </label>
              );
            })}
            <div style={{ fontSize:10, color:"var(--ik-muted)", marginTop:4 }}>
              Leave all unchecked to allow all years.
            </div>
          </div>
        </div>     
     
        <div style={{ display:"flex", gap:12 }}>
          <button
            onClick={editingUserId ? handleSaveEdit : handleAddUser}
            style={{ flex:1, background: editingUserId ? "linear-gradient(135deg,var(--ik-blue),var(--ik-blue2))" : "linear-gradient(135deg,var(--ik-green),#16a34a)", border:"none", borderRadius:8, padding:"12px 24px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
          >
            {editingUserId ? "✔ SAVE CHANGES" : "+ ADD USER"}
          </button>
          {editingUserId && (
            <button
              onClick={handleCancelEdit}
              style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px 24px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
            >
              ✕ CANCEL
            </button>
          )}
        </div>
      </div>

      {/* RIGHT: ALL USERS LIST */}
      <div style={sec}>
        <div style={stitle}>ALL USERS ({users.length})</div>
        <div style={{ maxHeight:500, overflowY:"auto" }}>
          {users.map(user => (
            <div 
              key={user.id} 
              style={{ 
                display:"flex", 
                flexDirection:"column", 
                padding:"14px", 
                background:"var(--ik-bg)", 
                borderRadius:8, 
                marginBottom:12, 
                border: editingUserId === user.id ? "2px solid var(--ik-green)" : "1px solid var(--ik-border)",
                transition:"all 0.2s"
              }}
            >
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"start", marginBottom:10 }}>
                <div>
                  <div style={{ fontSize:13, fontWeight:600, color:"var(--ik-text1)" }}>{user.username}</div>
                  <div style={{ fontSize:10, color:"var(--ik-muted)", marginTop:4 }}>
                    <span style={{ background: user.role === "Admin" ? "#ef444466" : "#f59e0b66", padding:"2px 6px", borderRadius:4, marginRight:6 }}>
                      {user.role}
                    </span>
                    {new Date(user.created).toLocaleDateString()}
                  </div>
                </div>
                <div style={{ display:"flex", gap:6 }}>
                  {user.id !== currentUser.id ? (
                    <>
                      <button
                        onClick={() => handleStartEdit(user)}
                        style={{ 
                          background: editingUserId === user.id ? "var(--ik-green)" : "var(--ik-blue)", 
                          border:"none", 
                          borderRadius:6, 
                          padding:"4px 10px", 
                          color:"#fff", 
                          fontWeight:700, 
                          fontSize:11, 
                          cursor:"pointer",
                          transition:"background 0.2s"
                        }}
                      >
                        {editingUserId === user.id ? "✏️ EDITING" : "✏️ EDIT"}
                      </button>
                      <button
                        onClick={() => handleDeleteUser(user.id)}
                        style={{ background:"var(--ik-red)", border:"none", borderRadius:6, padding:"4px 10px", color:"#fff", fontWeight:700, fontSize:11, cursor:"pointer" }}
                      >
                        DEL
                      </button>
                    </>
                  ) : (
                    <span style={{ fontSize:10, color:"var(--ik-muted)", fontStyle:"italic" }}>Current User</span>
                  )}
                </div>
              </div>
              
              <div style={{ fontSize:9, color:"var(--ik-text3)", padding:8, background:"var(--ik-panel)", borderRadius:6, display:"flex", flexWrap:"wrap", gap:6 }}>
                {user.tabs && user.tabs.map(tab => (
                  <span key={tab} style={{ background:"#22c55e66", padding:"2px 6px", borderRadius:3, whiteSpace:"nowrap" }}>
                    ✓ {tabLabels[tab]}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  </div>
)}
{view === "banking" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>🏦 BANKING RECONCILIATION</h2>
    
    {/* Bank Sub-Tabs */}
    <div style={{ display:"flex", gap:8, marginBottom:20 }}>
      {["HDFC", "SBI", "VASB"].map(bank => (
        <button
          key={bank}
          onClick={() => { setSelectedBankTab(bank); setPartyFilterBank(""); }}
          style={{
            padding:"10px 20px",
            borderRadius:8,
            border:"none",
            background: selectedBankTab === bank ? "var(--ik-amber)" : "var(--ik-border)",
            color: selectedBankTab === bank ? "var(--ik-bg)" : "var(--ik-text3)",
            fontWeight:700,
            cursor:"pointer"
          }}
        >
          🏢 {bank}
        </button>
      ))}
    </div>
      {/* SUMMARY CARDS */}
<div style={{ display:"flex", gap:12, marginBottom:20, flexWrap:"wrap" }}>
  <div style={{ flex:1, background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)", minWidth:"200px" }}>
    <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>TOTAL TRANSACTIONS</div>
    <div style={{ fontSize:24, fontWeight:800, color:"var(--ik-amber)" }}>{bankingData[selectedBankTab].length}</div>
  </div>
  
  <div style={{ flex:1, background:"var(--ik-panel)", borderRadius:8, padding:16, border:"1px solid var(--ik-border)", minWidth:"200px" }}>
    <div style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>LATEST STATEMENT DATE</div>
    <div style={{ fontSize:24, fontWeight:800, color:"var(--ik-green)" }}>
  {(() => {
    if (bankingData[selectedBankTab].length === 0) return "—";
    
    const convertToComparable = (dateStr) => {
      // Convert DD-MM-YY to YYYYMMDD for proper sorting
      const parts = dateStr.split('-');
      if (parts.length !== 3) return dateStr;
      let [day, month, year] = parts;
      if (year.length === 2) year = "20" + year;
      return year + month.padStart(2, '0') + day.padStart(2, '0');
    };
    
    const sorted = [...bankingData[selectedBankTab]].sort((a, b) => 
      convertToComparable(b.date).localeCompare(convertToComparable(a.date))
    );
    return sorted[0].date;
  })()}
</div>

  </div>
</div>
    {/* Action Buttons */}
    <div style={{ display:"flex", gap:12, marginBottom:20, flexWrap:"wrap" }}>
      <button
        onClick={() => handlePasteBankData(selectedBankTab)}
        style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}
      >
        📋 Paste Bank Data
      </button>
      
      
    </div>

    {/* Search across all columns */}
    <div style={{ marginBottom:20 }}>
      <input
        style={{...inp, maxWidth:"400px"}}
        placeholder="Search by Date, Amount, Narration, Party..."
        value={partyFilterBank}
        onChange={e => setPartyFilterBank(e.target.value)}
      />
    </div>

   {/* Bank Data Table with Validation (virtualized) */}
    <div style={{ width:"100vw", marginLeft:"calc(50% - 50vw)", borderRadius:8, border:"1px solid var(--ik-border)", height:"700px", padding:"0 20px", boxSizing:"border-box" }}>
      {(() => {
 const toComparable = (dateStr) => {
  const parts = String(dateStr || "").split('-');
  if (parts.length !== 3) return "00000000";
  let [p1, p2, p3] = parts;

  // YYYY-MM-DD (loaded from Supabase for 26-27)
  if (p1.length === 4) {
    return p1 + p2.padStart(2, '0') + p3.padStart(2, '0');
  }

  // DD-MM-YY → DD-MM-YYYY
  if (p3.length === 2) p3 = "20" + p3;

  // DD-MM-YYYY (normal app format, same as 25-26)
  return p3 + p2.padStart(2, '0') + p1.padStart(2, '0');
};

        const full = [...bankingData[selectedBankTab]].sort((a, b) => {
          const da = toComparable(a.date), db = toComparable(b.date);
          if (da !== db) return da.localeCompare(db);
          return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
        });

        const first = full[0];
        const opening = first
          ? (parseFloat(first.closingBalance) || 0) + (parseFloat(first.withdrawalAmt) || 0) - (parseFloat(first.depositAmt) || 0)
          : 0;
        let prevBalance = opening;
        const cbMap = {};
        for (const t of full) {
          const calculatedCB = prevBalance + t.depositAmt - t.withdrawalAmt;
          cbMap[t.id] = calculatedCB;
          prevBalance = calculatedCB;
        }

    const fromCompBank = bankFromDate ? bankFromDate.replace(/-/g, '') : "";
        const norm = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const targets = (v) => {
          const raw = String(v ?? "");
          const out = [norm(raw)];
          const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (m) out.push(`${m[3]}${m[2]}${m[1]}`); // DDMMYYYY
          return out;
        };
        let bq = norm(partyFilterBank);
        const bdmy = partyFilterBank.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
        if (bdmy) bq = `${bdmy[1].padStart(2,"0")}${bdmy[2].padStart(2,"0")}${bdmy[3]}`;
        const searchFields = (t) => [t.date, t.narration, t.chqRef, t.withdrawalAmt, t.depositAmt, t.partyName, t.linkedRefNo];
        const filtered = full.filter(t => {
          const matchText = !partyFilterBank ||
            searchFields(t).some(v => targets(v).some(x => x.includes(bq)));
          const matchDate = !fromCompBank || toComparable(t.date) >= fromCompBank;
          return matchText && matchDate;
        });

        const fyOf = (dateStr) => {
          if (!dateStr) return "";
          const parts = String(dateStr).split(/[-/]/);
          if (parts.length !== 3) return "";
          const monthNames = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
          const rawMonth = parts[1].trim().toLowerCase();
          let mm = monthNames[rawMonth.slice(0,3)] || parseInt(parts[1], 10);
          let yy = parseInt(parts[2], 10);
          if (isNaN(mm) || isNaN(yy)) return "";
          if (yy < 100) yy += 2000;
          const startY = mm < 4 ? yy - 1 : yy;
          return `${startY}-${String((startY + 1) % 100).padStart(2, "0")}`;
        };

        const items = [];
        let prevFY = null;
        filtered.forEach(trans => {
          const thisFY = fyOf(trans.date);
          if (thisFY && thisFY !== prevFY) {
            items.push({ type: "separator", fy: thisFY, key: `sep-${thisFY}` });
            prevFY = thisFY;
          }
          const calculatedCB = cbMap[trans.id];
          const isValid = selectedBankTab === "VASB"
            ? Math.abs(Math.abs(calculatedCB) - Math.abs(trans.closingBalance)) < 1
            : Math.abs(calculatedCB - trans.closingBalance) < 1;
          items.push({ type: "row", trans, calculatedCB, isValid, key: trans.id });
        });

        const handleLinkRow = (trans) => {
          const refNo = prompt(`Link to Ref No?\n\nParty: ${trans.narration.split('-')[1] || "Unknown"}`);
          if (refNo) {
            const partyName = prompt("Enter Party Name:");
            if (partyName) handleLinkBankTransaction(trans.id, refNo, partyName);
          }
        };
        const handleUnlinkRow = async (trans) => {
          const newTrans = { ...trans, linkedRefNo: "", linkedFy: "", partyName: "" };
          const ok = await updateBankTransaction(newTrans);
          if (!ok) { showToast("Failed to save — check connection", "error"); return; }
          setBankingData(prev => ({
            ...prev,
            [selectedBankTab]: prev[selectedBankTab].map(t => t.id === trans.id ? newTrans : t)
          }));
          setLinkedTransactions(prev => { const u = { ...prev }; delete u[trans.linkedRefNo]; return u; });
          showToast("Unlinked");
        };

        const cols = BANK_MAIN_COLS.map(c => c.key === "narration" ? { ...c, w: narrationWidth } : c);

        if (filtered.length === 0) {
          return <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>No matching transactions.</div>;
        }

        return (
          <TableVirtuoso
            style={{ height:"100%" }}
            data={items}
            computeItemKey={(_, item) => item.key}
            components={makeBankMainComponents(narrationWidth, chqRefWidth, refNoWidth)}
            fixedHeaderContent={() => (
              <tr style={{ background:"var(--ik-panel)" }}>
                    {cols.map((c, i) => (
      <th key={i} style={{ 
        padding:"8px 6px", 
        textAlign:c.align, 
        color:"var(--ik-muted)", 
        fontWeight:700, 
        whiteSpace:"nowrap", 
        background:"var(--ik-panel)", 
        borderRight: i < cols.length - 1 ? "1px solid var(--ik-border)" : "none", 
            position: (c.key === "narration" || c.key === "chqRef" || c.key === "refNo") ? "relative" : undefined, 
    userSelect: (c.key === "narration" || c.key === "chqRef" || c.key === "refNo") ? "none" : undefined 
      }}>
        {c.key === "valueDt" ? (selectedBankTab === "VASB" ? "Mode" : "Value Dt") : c.label}
        
        {/* Narration resize handle */}
        {c.key === "narration" && (
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const startX = e.clientX;
              const startWidth = narrationWidth;
              const onMove = (ev) => setNarrationWidth(Math.max(150, startWidth + (ev.clientX - startX)));
              const onUp = () => {
                document.removeEventListener("mousemove", onMove);
                document.removeEventListener("mouseup", onUp);
              };
              document.addEventListener("mousemove", onMove);
              document.addEventListener("mouseup", onUp);
            }}
            style={{ position:"absolute", right:0, top:0, width:"5px", height:"100%", cursor:"col-resize", background:"var(--ik-amber)", opacity:0, transition:"opacity .2s" }}
            onMouseEnter={(e) => e.currentTarget.style.opacity = "0.8"}
            onMouseLeave={(e) => e.currentTarget.style.opacity = "0"}
          />
        )}

        {/* Chq/Ref resize handle */}
        {c.key === "chqRef" && (
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const startX = e.clientX;
              const startWidth = chqRefWidth;
              const onMove = (ev) => setChqRefWidth(Math.max(60, startWidth + (ev.clientX - startX)));
              const onUp = () => {
                document.removeEventListener("mousemove", onMove);
                document.removeEventListener("mouseup", onUp);
              };
              document.addEventListener("mousemove", onMove);
              document.addEventListener("mouseup", onUp);
            }}
            style={{ position:"absolute", right:0, top:0, width:"5px", height:"100%", cursor:"col-resize", background:"var(--ik-amber)", opacity:0, transition:"opacity .2s" }}
            onMouseEnter={(e) => e.currentTarget.style.opacity = "0.8"}
            onMouseLeave={(e) => e.currentTarget.style.opacity = "0"}
          />
        )}
      {/* REF NO resize handle */}
{c.key === "refNo" && (
  <div
    onMouseDown={(e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startWidth = refNoWidth;
      const onMove = (ev) => setRefNoWidth(Math.max(60, startWidth + (ev.clientX - startX)));
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    }}
    style={{ position:"absolute", right:0, top:0, width:"5px", height:"100%", cursor:"col-resize", background:"var(--ik-amber)", opacity:0, transition:"opacity .2s" }}
    onMouseEnter={(e) => e.currentTarget.style.opacity = "0.8"}
    onMouseLeave={(e) => e.currentTarget.style.opacity = "0"}
  />
)}
      
      
      </th>
    ))}              
    </tr>
            )}
            itemContent={(_, item) => (
              <BankMainRow item={item} bankTab={selectedBankTab} narrationWidth={narrationWidth} onLink={handleLinkRow} onUnlink={handleUnlinkRow}
                onFreightLink={openFreightLink} onFreightUnlink={freightUnlinkRow} />
            )}
          />
        );
      })()}
    </div>    
    {bankingData[selectedBankTab].length === 0 && (
      <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>No bank data. Click "Paste Bank Data" to import.</div>
    )}
  </div>
)}
{view === "reconcile" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>🔗 RECONCILIATION</h2>
    
    {/* MODE TOGGLE */}
    <div style={{ display:"flex", gap:8, marginBottom:20 }}>
      <button
        onClick={() => { setReconcileMode("pmt"); setReconcileSearch(""); setSelectedBankTransId(null); }}
        style={{
          padding:"10px 20px",
          borderRadius:8,
          border:"none",
          background: reconcileMode === "pmt" ? "var(--ik-amber)" : "var(--ik-border)",
          color: reconcileMode === "pmt" ? "var(--ik-bg)" : "var(--ik-text3)",
          fontWeight:700,
          cursor:"pointer"
        }}
      >
        💳 PMT ↔ BANK
      </button>
      <button
        onClick={() => { setReconcileMode("sales"); setReconcileSearch(""); setSelectedBankTransId(null); setSelectedSalesBills([]); }}
        style={{
          padding:"10px 20px",
          borderRadius:8,
          border:"none",
          background: reconcileMode === "sales" ? "var(--ik-amber)" : "var(--ik-border)",
          color: reconcileMode === "sales" ? "var(--ik-bg)" : "var(--ik-text3)",
          fontWeight:700,
          cursor:"pointer"
        }}
      >
        💰 SALES ↔ BANK
      </button>
    </div>

    {/* BANK SUB-TABS */}
    <div style={{ display:"flex", gap:8, marginBottom:20 }}>
      {["HDFC", "SBI", "VASB"].map(bank => (
        <button
          key={bank}
          onClick={() => { setSelectedReconcileBank(bank); setReconcileSearch(""); setSelectedBankTransId(null); }}
          style={{
            padding:"10px 20px",
            borderRadius:8,
            border:"none",
            background: selectedReconcileBank === bank ? "var(--ik-amber)" : "var(--ik-border)",
            color: selectedReconcileBank === bank ? "var(--ik-bg)" : "var(--ik-text3)",
            fontWeight:700,
            cursor:"pointer"
          }}
        >
          🏢 {bank}
        </button>
      ))}
    </div>

    {/* SEARCH */}
    <div style={{ marginBottom:20 }}>
      <input
        style={{...inp, maxWidth:"400px"}}
        placeholder="Search by Date, Amount, Narration, Party..."
        value={reconcileSearch}
        onChange={e => setReconcileSearch(e.target.value)}
      />
    </div>

  {/* SPLIT VIEW */}
  <div
    id="reconcileSplitContainer"
    style={{ width:"100vw", marginLeft:"calc(50% - 50vw)", display:"grid", gridTemplateColumns:`${reconcileSplit}fr 6px 2.5fr`, gap:6, height:"calc(100vh - 225px)", padding:"0 20px", boxSizing:"border-box" }}>
  

      {/* LEFT — BANK TRANSACTIONS */}
      {(() => {
     const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const q = norm(reconcileSearch);
        const bankFiltered = bankingData[selectedReconcileBank].filter(t => {
     const matchSearch = !reconcileSearch ||
            t.date.includes(reconcileSearch) ||
            norm(t.narration).includes(q) ||
            norm(t.chqRef).includes(q) ||
            (reconcileMode === "pmt" ? t.withdrawalAmt.toString().includes(reconcileSearch) : t.depositAmt.toString().includes(reconcileSearch));
          const matchMode = reconcileMode === "pmt" ? (t.withdrawalAmt > 0 && !t.freightRefNo) : t.depositAmt > 0;
          const toComp = (dateStr) => {
            const p = String(dateStr || "").split('-');
            if (p.length !== 3) return "00000000";
            let [d, m, y] = p;
            if (y.length === 2) y = "20" + y;
            return y + m.padStart(2, '0') + d.padStart(2, '0');
          };
          const fromComp = reconcileFromDate ? reconcileFromDate.replace(/-/g, '') : "";
          const matchDate = !fromComp || toComp(t.date) >= fromComp;
          return matchMode && matchSearch && matchDate;
        });
        const baseCols = reconcileMode === "pmt" ? BANK_TRANS_COLS_PMT : BANK_TRANS_COLS_SALES;
        const cols = baseCols.map(c => c.label === "Narration" ? { ...c, w: reconcileNarrationWidth } : c);
        const colsWidth = cols.reduce((s, c) => s + c.w, 0);
        return (
       <div style={{ border:"1px solid var(--ik-border)", display:"flex", flexDirection:"column", overflow:"hidden" }}>
            <div style={{ padding:"12px 16px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)", flexShrink:0, display:"flex", alignItems:"center", justifyContent:"space-between", gap:10 }}>
              <span style={{ fontWeight:700, color:"var(--ik-amber)", fontSize:12 }}>BANK TRANSACTIONS ({selectedReconcileBank})</span>
              <input
                type="date"
                value={reconcileFromDate}
                onChange={(e) => setReconcileFromDate(e.target.value)}
                title="Show bank transactions from this date onward"
                style={{ background:"var(--ik-bg2)", border:"1px solid var(--ik-border)", borderRadius:6, padding:"4px 8px", color:"var(--ik-text1)", fontSize:11, fontWeight:600 }}
              />
            </div>
            <div style={{ flex:1, overflowX:"auto", overflowY:"hidden" }}>
              <TableVirtuoso
                style={{ height:"100%" }}
                data={bankFiltered}
                computeItemKey={(_, t) => t.id}
                components={{
               Table: ({ children, style, ...rest }) => (
                    <table {...rest} style={{ ...style, width:"100%", minWidth:colsWidth, fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
                      <colgroup>{cols.map((c, i) => <col key={i} style={{ width:c.w }} />)}</colgroup>
                      {children}
                    </table>
                  ),
                  TableRow: ({ style, ...props }) => {
                    const t = bankFiltered[props["data-index"]];
                    const isSelected = t && selectedBankTransId === t.id;
                    return <tr {...props} onClick={() => t && setSelectedBankTransId(t.id)}
                      style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: isSelected ? "#f59e0b33" : props["data-index"] % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", cursor:"pointer", outline: isSelected ? "2px solid var(--ik-amber)" : "none" }} />;
                  },
                }}
            fixedHeaderContent={() => (
                  <tr style={{ background:"var(--ik-panel)" }}>
                    {cols.map((c, i) => (
                      <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < cols.length - 1 ? "1px solid var(--ik-border)" : "none", position: c.label === "Narration" ? "relative" : undefined, userSelect: c.label === "Narration" ? "none" : undefined }}>
                        {c.label}
                        {c.label === "Narration" && (
                          <div
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const startX = e.clientX;
                              const startWidth = reconcileNarrationWidth;
                              const onMove = (ev) => setReconcileNarrationWidth(Math.max(100, startWidth + (ev.clientX - startX)));
                              const onUp = () => {
                                document.removeEventListener("mousemove", onMove);
                                document.removeEventListener("mouseup", onUp);
                              };
                              document.addEventListener("mousemove", onMove);
                              document.addEventListener("mouseup", onUp);
                            }}
                            style={{ position:"absolute", right:0, top:0, width:"5px", height:"100%", cursor:"col-resize", background:"var(--ik-amber)", opacity:0, transition:"opacity .2s" }}
                            onMouseEnter={(e) => e.currentTarget.style.opacity = "0.8"}
                            onMouseLeave={(e) => e.currentTarget.style.opacity = "0"}
                          />
                        )}
                      </th>
                    ))}
                  </tr>
                )}
                itemContent={(_, trans) => (
                  <BankTransRow trans={trans} isSelected={selectedBankTransId === trans.id} reconcileMode={reconcileMode} onSelect={setSelectedBankTransId} />
                )}
              />
            </div>
          </div>
        );
      })()}

      {/* DRAG DIVIDER */}
      <div
        onMouseDown={(e) => {
          e.preventDefault();
          const container = document.getElementById("reconcileSplitContainer");
          if (!container) return;
          const rect = container.getBoundingClientRect();

          const onMove = (ev) => {
            const usable = rect.width - 40 - 6;
            const leftPx = ev.clientX - rect.left - 20;
            const ratio = leftPx / (usable - leftPx);
            const clamped = Math.min(Math.max(ratio, 0.25), 4);
            setReconcileSplit(clamped * 2.5);
          };
          const onUp = () => {
            document.removeEventListener("mousemove", onMove);
            document.removeEventListener("mouseup", onUp);
          };
          document.addEventListener("mousemove", onMove);
          document.addEventListener("mouseup", onUp);
        }}
        style={{ cursor:"col-resize", background:"var(--ik-border)", borderRadius:3, transition:"background .15s" }}
        onMouseEnter={(e) => e.currentTarget.style.background = "var(--ik-amber)"}
        onMouseLeave={(e) => e.currentTarget.style.background = "var(--ik-border)"}
      />

      {/* RIGHT — PMT or SALES */}
      {reconcileMode === "pmt" ? (() => {
        const parseRefPmt = (ref) => {
          const s = String(ref || "").trim();
          const m = s.match(/^(\d+)(.*)$/);
          return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
        };
        const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const q = norm(reconcileSearch);

const pmtFiltered = filtered
  .filter(r => {
    if (!reconcileSearch) return true;
    return norm(r.partyName).includes(q)
        || norm(r.refNo).includes(q)
        || String(Math.round(parseFloat(r._finalAmt) || 0)).includes(reconcileSearch)
        || String(Math.round(parseFloat(r._balance) || 0)).includes(reconcileSearch);
  })
          .sort((a, b) => {
            const pa = parseRefPmt(a.refNo), pb = parseRefPmt(b.refNo);
            return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
          });
        return (
          <div style={{ border:"1px solid var(--ik-border)", display:"flex", flexDirection:"column", overflow:"hidden" }}>
            <div style={{ padding:"12px 16px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)", fontWeight:700, color:"var(--ik-amber)", fontSize:12, flexShrink:0 }}>
              PAYMENT RECORDS
            </div>
            <div style={{ flex:1, overflowX:"auto", overflowY:"hidden" }}>
              <TableVirtuoso
                style={{ height:"100%" }}
                data={pmtFiltered}
                computeItemKey={(_, rec) => rec.refNo}
                components={{
                  Table: ({ children, style, ...rest }) => (
                    <table {...rest} style={{ ...style, width:"100%", minWidth:PMT_RIGHT_WIDTH, fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
                      <colgroup>{PMT_RIGHT_COLS.map((c, i) => <col key={i} style={{ width:c.w }} />)}</colgroup>
                      {children}
                    </table>
                  ),
                  TableRow: ({ style, ...props }) => (
                    <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: props["data-index"] % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />
                  ),
                }}
                fixedHeaderContent={() => (
                  <tr style={{ background:"var(--ik-panel)" }}>
                    {PMT_RIGHT_COLS.map((c, i) => (
                      <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < PMT_RIGHT_COLS.length - 1 ? "1px solid var(--ik-border)" : "none" }}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                )}
                itemContent={(_, rec) => (
              <PmtRightRow
                    rec={rec}
                    linkedSlots={pmtLinkedSlots[rec.refNo] || []}
                    fmt={fmt}
                    fmtDate={fmtDate}
                    onLink={async (rec) => {
                      if (!selectedBankTransId) { showToast("SELECT BANK TRANSACTION FIRST", "error"); return; }
                      const t = bankingData[selectedReconcileBank].find(t => t.id === selectedBankTransId);
                      setLinkingModal({ refNo: rec.refNo, partyName: rec.partyName, bankAmount: t.withdrawalAmt, bankDate: t.date });
                    }}
                    onUnlink={(rec) => setPmtUnlinkModal({
                      refNo: rec.refNo, partyName: rec.partyName,
                      bankAmt1: rec.bankAmt1, bankName1: rec.bankName1,
                      bankAmt2: rec.bankAmt2, bankName2: rec.bankName2,
                      bankAmt3: rec.bankAmt3, bankName3: rec.bankName3
                    })}
                  />
                )}
              />
            </div>
          </div>
        );
      })() : (() => {
      const parseRefRec = (ref) => {
          const s = String(ref || "").trim();
          const m = s.match(/^(\d+)(.*)$/);
          return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
        };
                // Each list narrows to what the other filter allows
        const salesPartyOpts = [...new Set(
          salesWorkingData
            .filter(r => !reconcileSalesBroker || r.broker === reconcileSalesBroker)
            .map(r => r.partyName)
            .filter(Boolean)
        )].sort();

        const salesBrokerOpts = [...new Set(
          salesWorkingData
            .filter(r => !reconcileSalesParty || r.partyName === reconcileSalesParty)
            .map(r => r.broker)
            .filter(Boolean)
        )].sort();

        const salesFiltered = salesWorkingData
          .filter(rec => {
            const matchSearch =
              !reconcileSearchSales ||
              rec.refNo.toString().includes(reconcileSearchSales) ||
              rec.partyName.toLowerCase().includes(reconcileSearchSales.toLowerCase());
            const matchParty = !reconcileSalesParty || rec.partyName === reconcileSalesParty;
            const matchBroker = !reconcileSalesBroker || rec.broker === reconcileSalesBroker;
            // Hide completely empty rows: no party, no qty/rate, no payments or PMT IDs
            const isEmptyRow =
              !String(rec.partyName || "").trim() &&
              !Number(rec.qty) && !Number(rec.rate) &&
              !Number(rec.bankPmt1) && !Number(rec.bankPmt2) && !Number(rec.bankPmt3) &&
              !rec.pmtId1 && !rec.pmtId2 && !rec.pmtId3;
            return !isEmptyRow && matchSearch && matchParty && matchBroker;
          })
          .sort((a, b) => {
            const pa = parseRefRec(a.refNo), pb = parseRefRec(b.refNo);
            return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
          });
        const salesCols = getVisibleSalesCols(salesFiltered);
        const salesColsWidth = salesCols.reduce((s, c) => s + c.w, 0);
        return (
          <div style={{ border:"1px solid var(--ik-border)", display:"flex", flexDirection:"column", overflow:"hidden" }}>
                      <div style={{ padding:"10px 16px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)", flexShrink:0, display:"flex", gap:8, alignItems:"center", flexWrap:"wrap" }}>
              <span style={{ fontWeight:700, color:"var(--ik-amber)", fontSize:12, whiteSpace:"nowrap" }}>SALES WORKING RECORDS</span>
              <select
                value={reconcileSalesParty}
                onChange={e => { setReconcileSalesParty(e.target.value); setReconcileSalesBroker(""); }}
                style={{ ...inp, maxWidth:160, fontSize:10, padding:"5px 8px" }}
              >
                <option value="">All Parties</option>
                {salesPartyOpts.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              <select
                value={reconcileSalesBroker}
                onChange={e => { setReconcileSalesBroker(e.target.value); setReconcileSalesParty(""); }}
                style={{ ...inp, maxWidth:150, fontSize:10, padding:"5px 8px" }}
              >
                <option value="">All Brokers</option>
                {salesBrokerOpts.map(b => <option key={b} value={b}>{b}</option>)}
              </select>
              {(reconcileSalesParty || reconcileSalesBroker) && (
                <button
                  onClick={() => { setReconcileSalesParty(""); setReconcileSalesBroker(""); }}
                  style={{ background:"transparent", border:"none", color:"var(--ik-red)", fontSize:10, fontWeight:700, cursor:"pointer" }}
                >
                  Reset
                </button>
              )}
              <input
                style={{ ...inp, maxWidth:130, fontSize:10, padding:"5px 8px", marginLeft:"auto" }}
                placeholder="Search..."
                value={reconcileSearchSales}
                onChange={e => setReconcileSearchSales(e.target.value)}
              />
            </div>
            <div style={{ flex:1, overflowX:"auto", overflowY:"hidden" }}>
              <TableVirtuoso
                style={{ height:"100%" }}
                data={salesFiltered}
                computeItemKey={(_, rec) => rec.id}
                components={{
                  Table: ({ children, style, ...rest }) => (
                    <table {...rest} style={{ ...style, width:"100%", minWidth:salesColsWidth, fontSize:9, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
                      <colgroup>{salesCols.map((c, i) => <col key={i} style={{ width:c.w }} />)}</colgroup>
                      {children}
                    </table>
                  ),
                  TableRow: ({ style, ...props }) => (
                    <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: props["data-index"] % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />
                  ),
                }}
                fixedHeaderContent={() => (
                  <tr style={{ background:"var(--ik-panel)" }}>
                    {salesCols.map((c, i) => (
                      <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < salesCols.length - 1 ? "1px solid var(--ik-border)" : "none" }}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                )}
                itemContent={(_, rec) => (
                  <SalesRightRow
                    rec={rec}
                    cols={salesCols}
                 onLink={async (rec) => {
  if (!selectedBankTransId) { showToast("SELECT BANK TRANSACTION FIRST", "error"); return; }
  setSelectedSalesBills([rec.id]);
  const t = bankingData[selectedReconcileBank].find(t => t.id === selectedBankTransId);
  // Load bills from all allowed FYs
const allowedFYs = financialYears
  .filter(fyObj => {
    if (currentUser.role === "Admin") return true;
    const allowed = currentUser.allowedFys || [];
    return allowed.length === 0 || allowed.includes(fyObj.fy);
  })
  .map(fyObj => fyObj.fy);

const allFYData = await Promise.all(
  allowedFYs.map(fy => loadSalesWorking(fy))
);

// Tag each record with its FY
const combined = allowedFYs.flatMap((fy, i) =>
  allFYData[i].map(r => ({ ...r, _fy: fy }))
);

setAllFYSalesWorking(combined);
  
  
  setSalesLinkingModal({ 
    bankTransId: selectedBankTransId, 
    chqRef: t?.chqRef, 
    depositAmt: t?.depositAmt, 
    depositDate: t?.date, 
    selectedBills: [rec],
    mode: "single",
    slotForSingle: "",
    multiBillSelections: {}
  });
}}
                    onUnlink={(rec) => setUnlinkSlotModal({ billId: rec.id, billNo: rec.refNo, pmtId1: rec.pmtId1, pmtId2: rec.pmtId2, pmtId3: rec.pmtId3, bankPmt1: rec.bankPmt1, bankPmt2: rec.bankPmt2, bankPmt3: rec.bankPmt3 })}
                  />
                )}
              />
            </div>
          </div>
        );
      })()}
    </div>
    {/* PMT LINKING MODAL */}
    {linkingModal && reconcileMode === "pmt" && (
      <div style={{ position:"fixed", top:0, left:0, right:0, bottom:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999 }}>
        <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"24px", width:"100%", maxWidth:400, boxShadow:"0 10px 40px rgba(0,0,0,.5)" }}>
          <h3 style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:20 }}>LINK PAYMENT</h3>
          
          <div style={{ marginBottom:16 }}>
            <label style={lbl}>Ref No</label>
            <div style={{ padding:"10px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-text2)", fontSize:13 }}>
              {linkingModal.refNo}
            </div>
          </div>

          <div style={{ marginBottom:16 }}>
            <label style={lbl}>Party Name</label>
            <div style={{ padding:"10px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-text2)", fontSize:13 }}>
              {linkingModal.partyName}
            </div>
          </div>

          <div style={{ marginBottom:16 }}>
            <label style={lbl}>Select Payment Slot</label>
            <select id="slotSelect" style={inp}>
              <option value="">-- Choose Slot --</option>
              <option value="1">Slot 1</option>
              <option value="2">Slot 2</option>
              <option value="3">Slot 3</option>
            </select>
          </div>

          <div style={{ marginBottom:16 }}>
            <label style={lbl}>Amount</label>
            <div style={{ padding:"10px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-text2)", fontSize:13 }}>
              ₹ {linkingModal.bankAmount.toLocaleString()}
            </div>
          </div>

          <div style={{ marginBottom:16 }}>
            <label style={lbl}>Date</label>
            <div style={{ padding:"10px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-text2)", fontSize:13 }}>
              {linkingModal.bankDate}
            </div>
          </div>

          <div style={{ marginBottom:20 }}>
            <label style={lbl}>Bank Name</label>
            <div style={{ padding:"10px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-text2)", fontSize:13 }}>
              {selectedReconcileBank}
            </div>
          </div>

          <div style={{ display:"flex", gap:12 }}>
            <button
              onClick={async () => {
  const slot = document.getElementById("slotSelect").value;
  if (!slot) {
    showToast("SELECT A SLOT", "error");
    return;
  }

  const slotNum = parseInt(slot);
  const amtKey = `bankAmt${slotNum}`;
  const dateKey = `bankDate${slotNum}`;
  const nameKey = `bankName${slotNum}`;

  // Build the updated record so we can both save and set state
  const target = records.find(r => r.refNo === linkingModal.refNo);
  if (!target) { showToast("Record not found", "error"); return; }

 const toIso = (d) => {
    if (!d) return "";
    const parts = String(d).split(/[-/]/);
    if (parts.length !== 3) return d;
    let [day, month, year] = parts;
    if (year.length === 2) year = "20" + year;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  };

  const updatedRecord = {
    ...target,
    [amtKey]: linkingModal.bankAmount,
    [dateKey]: toIso(linkingModal.bankDate),
    [nameKey]: selectedReconcileBank
  };
  const totalPaid = (parseFloat(updatedRecord.bankAmt1) || 0) + (parseFloat(updatedRecord.bankAmt2) || 0) + (parseFloat(updatedRecord.bankAmt3) || 0);
  updatedRecord._balance = (parseFloat(updatedRecord._finalAmt) || 0) - totalPaid;

  // Build the updated bank transaction
  const bankTrans = bankingData[selectedReconcileBank].find(t => t.id === selectedBankTransId);
  const updatedBank = { ...bankTrans, linkedRefNo: linkingModal.refNo, linkedSlot: slotNum, partyName: linkingModal.partyName,  linkedFy: activeFY };

  // Build the updated slots list
  const newSlots = [...(pmtLinkedSlots[linkingModal.refNo] || []), slotNum];

  // ---- Persist all three to Supabase ----
  const okRec = await upsertRecord(updatedRecord, activeFY);
  if (!okRec) { showToast("Failed to save payment — check connection", "error"); return; }

  const okBank = await updateBankTransaction(updatedBank);
  if (!okBank) { showToast("Failed to save bank link — check connection", "error"); return; }

  const okSlot = await upsertPmtLinkedSlot(linkingModal.refNo, newSlots, activeFY);
  if (!okSlot) { showToast("Failed to save slot — check connection", "error"); return; }

  // ---- Update state ----
  setRecords(prev => prev.map(r => r.refNo === linkingModal.refNo ? updatedRecord : r));
  setBankingData(prev => ({
    ...prev,
    [selectedReconcileBank]: prev[selectedReconcileBank].map(t =>
      t.id === selectedBankTransId ? updatedBank : t
    )
  }));
  setPmtLinkedSlots(prev => ({ ...prev, [linkingModal.refNo]: newSlots }));

  showToast(`Linked to Ref No ${linkingModal.refNo} - Slot ${slotNum}`);
  setLinkingModal(null);
  setSelectedBankTransId(null);
}}
              style={{ flex:1, background:"var(--ik-green)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
            >
              LINK
            </button>
            <button
              onClick={() => setLinkingModal(null)}
              style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
            >
              CANCEL
            </button>
          </div>
        </div>
      </div>
    )}


{/* PMT UNLINK MODAL */}
    {pmtUnlinkModal && (() => {
      const m = pmtUnlinkModal;
      const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;
      const slots = [1, 2, 3].map(n => ({
        n, amt: parseFloat(m[`bankAmt${n}`]) || 0, name: m[`bankName${n}`]
      })).filter(s => s.amt > 0);

      return (
        <div style={{ position:"fixed", top:0, left:0, right:0, bottom:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999 }}>
          <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"24px", width:"100%", maxWidth:440, boxShadow:"0 10px 40px rgba(0,0,0,.5)" }}>
            <h3 style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:6 }}>UNLINK PAYMENTS</h3>
            <div style={{ fontSize:13, color:"var(--ik-amber)", fontWeight:700, marginBottom:16 }}>Ref No {m.refNo}</div>
            <div style={{ fontSize:12, color:"var(--ik-text3)", marginBottom:12 }}>This clears all bank payment slots on this record and un-links their bank transactions:</div>

            <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"12px 14px", marginBottom:20 }}>
              {slots.map(s => (
                <div key={s.n} style={{ display:"flex", justifyContent:"space-between", fontSize:12, padding:"4px 0", color:"var(--ik-text2)" }}>
                  <span style={{ color:"var(--ik-muted)" }}>Slot {s.n} — {s.name || "—"}</span>
                  <span style={{ fontWeight:600 }}>{money(s.amt)}</span>
                </div>
              ))}
            </div>

            <div style={{ display:"flex", gap:12 }}>
              <button
                onClick={async () => {
                  const target = records.find(r => r.refNo === m.refNo);
                  if (!target) { showToast("Record not found", "error"); setPmtUnlinkModal(null); return; }

                  // 1. Clear all bank slots on the purchase record + recompute balance
                  const cleared = {
                    ...target,
                    bankAmt1:"", bankDate1:"", bankName1:"",
                    bankAmt2:"", bankDate2:"", bankName2:"",
                    bankAmt3:"", bankDate3:"", bankName3:""
                  };
                  cleared._balance = parseFloat(cleared._finalAmt) || 0;

                  const okRec = await upsertRecord(cleared, activeFY);
                  if (!okRec) { showToast("Failed to unlink — check connection", "error"); return; }

                  // 2. Clear any bank transactions linked to this ref (scan all three banks)
                  const updatedBanks = { HDFC:[...bankingData.HDFC], SBI:[...bankingData.SBI], VASB:[...bankingData.VASB] };
                  for (const bank of ["HDFC","SBI","VASB"]) {
                    for (let i = 0; i < updatedBanks[bank].length; i++) {
                      const t = updatedBanks[bank][i];
                      if (t.linkedRefNo === m.refNo) {
                        const clearedT = { ...t, linkedRefNo:"", linkedSlot:null, linkedFy:"", partyName:"" };
                        await updateBankTransaction(clearedT);
                        updatedBanks[bank][i] = clearedT;
                      }
                    }
                  }

                  // 3. Remove the ref's tracked slots
                  await deletePmtLinkedSlot(m.refNo, activeFY);

                  // 4. Update state
                  setRecords(prev => prev.map(r => r.refNo === m.refNo ? cleared : r));
                  setBankingData(updatedBanks);
                  setPmtLinkedSlots(prev => { const u = { ...prev }; delete u[m.refNo]; return u; });
                  setPmtUnlinkModal(null);
                  showToast(`Unlinked all slots on Ref No ${m.refNo}`);
                }}
                style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
              >
                UNLINK ALL
              </button>
              <button onClick={() => setPmtUnlinkModal(null)} style={{ flex:1, background:"var(--ik-muted)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}>
                CANCEL
              </button>
            </div>
          </div>
        </div>
      );
    })()}    
    
    {/* SALES LINKING MODAL */}
   {salesLinkingModal && reconcileMode === "sales" && (
  <div style={{ position:"fixed", top:0, left:0, right:0, bottom:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999 }}>
    <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"24px", width:"100%", maxWidth:600, boxShadow:"0 10px 40px rgba(0,0,0,.5)", maxHeight:"90vh", overflowY:"auto" }}>
      
      {/* HEADER */}
      <h3 style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:20 }}>ALLOCATE BANK DEPOSIT</h3>

      {/* BANK INFO ROW */}
      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:12, marginBottom:20 }}>
        <div>
          <div style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:600, marginBottom:4 }}>PMT ID (CHQ/REF)</div>
          <div style={{ padding:"8px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-amber)", fontSize:13, fontWeight:700 }}>{salesLinkingModal.chqRef}</div>
        </div>
        <div>
          <div style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:600, marginBottom:4 }}>DEPOSIT AMOUNT</div>
          <div style={{ padding:"8px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-green)", fontSize:13, fontWeight:700 }}>₹{salesLinkingModal.depositAmt?.toLocaleString()}</div>
        </div>
        <div>
          <div style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:600, marginBottom:4 }}>DEPOSIT DATE</div>
          <div style={{ padding:"8px 12px", background:"var(--ik-bg)", borderRadius:8, border:"1px solid var(--ik-border)", color:"var(--ik-text2)", fontSize:13 }}>{salesLinkingModal.depositDate}</div>
        </div>
      </div>

      {/* MODE DROPDOWN */}
      <div style={{ marginBottom:20 }}>
        <div style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:600, marginBottom:6 }}>MODE</div>
        <select
          value={salesLinkingModal.mode || "single"}
          onChange={e => setSalesLinkingModal(prev => ({
            ...prev,
            mode: e.target.value,
            // reset selections on mode change
            slotForSingle: "",
            multiBillSelections: {}
          }))}
          style={{ ...inp, maxWidth:200 }}
        >
          <option value="single">Single Bill</option>
          <option value="multi">Multi Bill</option>
        </select>
      </div>

      {/* SINGLE BILL MODE */}
      {(!salesLinkingModal.mode || salesLinkingModal.mode === "single") && (() => {
        const bill = salesLinkingModal.selectedBills?.[0];
        if (!bill) return <div style={{ color:"var(--ik-red)", fontSize:12 }}>No bill selected.</div>;
        const calc = calculateSalesFields(bill);
        const alreadyPaid = (bill.bankPmt1 || 0) + (bill.bankPmt2 || 0) + (bill.bankPmt3 || 0);
        const pending = calc.netAmt - alreadyPaid - (calc.bankCharges || 0);
        const slot = salesLinkingModal.slotForSingle || "";

        // Which slots are already occupied
        const occupiedSlots = [
          bill.bankPmt1 > 0 ? 1 : null,
          bill.bankPmt2 > 0 ? 2 : null,
          bill.bankPmt3 > 0 ? 3 : null,
        ].filter(Boolean);

        return (
          <div>
            <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"14px 16px", marginBottom:16 }}>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr 1fr", gap:10, marginBottom:10 }}>
                <div>
                  <div style={{ fontSize:9, color:"var(--ik-muted)", marginBottom:3 }}>REF NO</div>
                  <div style={{ fontSize:12, fontWeight:700, color:"var(--ik-text2)" }}>{bill.refNo}</div>
                </div>
                <div>
                  <div style={{ fontSize:9, color:"var(--ik-muted)", marginBottom:3 }}>PARTY</div>
                  <div style={{ fontSize:12, color:"var(--ik-text2)" }}>{bill.partyName}</div>
                </div>
                <div>
                  <div style={{ fontSize:9, color:"var(--ik-muted)", marginBottom:3 }}>NET AMT</div>
                  <div style={{ fontSize:12, color:"var(--ik-text2)" }}>₹{calc.netAmt.toLocaleString()}</div>
                </div>
                <div>
                  <div style={{ fontSize:9, color:"var(--ik-muted)", marginBottom:3 }}>PENDING</div>
                  <div style={{ fontSize:12, fontWeight:700, color: pending <= 0 ? "var(--ik-green)" : "var(--ik-amber)" }}>₹{pending.toLocaleString()}</div>
                </div>
              </div>

              <div style={{ display:"flex", alignItems:"center", gap:12 }}>
                <div style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:600 }}>ALLOCATE TO SLOT:</div>
                {[1,2,3].map(s => {
                  const occupied = occupiedSlots.includes(s);
                  const selected = slot === String(s);
                  return (
                    <button
                      key={s}
                      disabled={occupied}
                      onClick={() => setSalesLinkingModal(prev => ({ ...prev, slotForSingle: String(s) }))}
                      style={{
                        padding:"6px 16px", borderRadius:6, border: selected ? "2px solid var(--ik-green)" : "1px solid var(--ik-border)",
                        background: occupied ? "var(--ik-bg)" : selected ? "#22c55e22" : "var(--ik-panel)",
                        color: occupied ? "var(--ik-line)" : selected ? "var(--ik-green)" : "var(--ik-text2)",
                        fontWeight:700, fontSize:12, cursor: occupied ? "not-allowed" : "pointer"
                      }}
                    >
                      Slot {s} {occupied ? "✓" : ""}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* STATUS */}
            <div style={{ background:"var(--ik-panel2)", borderRadius:8, padding:"10px 14px", marginBottom:20, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <span style={{ fontSize:12, color:"var(--ik-muted)" }}>Deposit vs Pending:</span>
              <span style={{ fontSize:13, fontWeight:700, color:
                salesLinkingModal.depositAmt === pending ? "var(--ik-green)" :
                salesLinkingModal.depositAmt > pending ? "var(--ik-amber)" : "var(--ik-red)"
              }}>
                {salesLinkingModal.depositAmt === pending ? "✓ EXACT MATCH" :
                 salesLinkingModal.depositAmt > pending ? `SURPLUS ₹${(salesLinkingModal.depositAmt - pending).toLocaleString()}` :
                 `SHORT ₹${(pending - salesLinkingModal.depositAmt).toLocaleString()}`}
              </span>
            </div>
          </div>
        );
      })()}

 {/* MULTI BILL MODE */}
      {salesLinkingModal.mode === "multi" && (() => {
      const allowedFYs = financialYears
  .filter(fyObj => {
    if (currentUser.role === "Admin") return true;
    const allowed = currentUser.allowedFys || [];
    return allowed.length === 0 || allowed.includes(fyObj.fy);
  })
  .map(fyObj => fyObj.fy)
  .sort((a, b) => a.localeCompare(b));  

      
  
  const filteredBills = allFYSalesWorking.filter(rec =>
  !reconcileSearchSales ||
  rec.refNo.toString().includes(reconcileSearchSales) ||
  rec.partyName.toLowerCase().includes(reconcileSearchSales.toLowerCase())
);

// Group by FY for separator display
const billsByFY = allowedFYs
  .map(fy => ({
    fy,
    bills: filteredBills
      .filter(b => b._fy === fy)
      .sort((a, b) => {
        const parseRef = (ref) => {
          const s = (ref || "").trim();
          const m = s.match(/^(\d+)(.*)$/);
          if (m) return { num: parseInt(m[1], 10), suffix: m[2].toUpperCase() };
          return { num: Infinity, suffix: s.toUpperCase() };
        };
        const pa = parseRef(a.refNo), pb = parseRef(b.refNo);
        if (pa.num !== pb.num) return pa.num - pb.num;
        return pa.suffix.localeCompare(pb.suffix);
      })
  }))
  .filter(group => group.bills.length > 0);
        const selections = salesLinkingModal.multiBillSelections || {};
        const depositAmt = salesLinkingModal.depositAmt || 0;

        // Auto-compute how much of the deposit each selected bill gets (pending amt until deposit runs out)
      const allotments = {};
let remaining = depositAmt;
filteredBills.forEach(bill => {
  const sel = selections[bill.id];
  if (!sel?.checked) return;
  // Guard: skip if this bill is from a different FY than the one the user selected
  if (sel.fy && (bill._fy || activeFY) !== sel.fy) return;
  
  const calc = calcCache[bill.id] || calculateSalesFields(bill);
  const alreadyPaid = (bill.bankPmt1 || 0) + (bill.bankPmt2 || 0) + (bill.bankPmt3 || 0);
  const pending = calc.netAmt - alreadyPaid - (calc.bankCharges || 0);
  // Use custom amount if user edited it, otherwise auto-compute
  const toAllocate = selections[bill.id]?.customAmount !== undefined
    ? selections[bill.id].customAmount
    : Math.min(pending > 0 ? pending : 0, remaining);
  allotments[bill.id] = toAllocate;
  remaining -= toAllocate;
});

        const totalAllocated = depositAmt - remaining;
        const selectedCount = Object.values(selections).filter(s => s?.checked).length;
        const overBy = totalAllocated > depositAmt ? totalAllocated - depositAmt : 0;
           const shortBy = remaining > 0 ? remaining : 0;
        const flatBills = billsByFY.flatMap(({ fy, bills }) => [
  { kind: "header", fy },
  ...bills.map(bill => ({ kind: "row", bill, fy }))
]);
const activeFyIndex = flatBills.findIndex(i => i.kind === "header" && i.fy === activeFY);
           return (
          <div>
            <div style={{ fontSize:11, color:"var(--ik-muted)", marginBottom:10 }}>
              Showing bills matching search: <strong style={{ color:"var(--ik-amber)" }}>"{reconcileSearchSales || "all"}"</strong> — check bills to allocate
            </div>

            <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden", marginBottom:16 }}>
              {/* TABLE HEADER */}
              <div style={{ display:"grid", gridTemplateColumns:"28px 70px 1fr 90px 90px 90px 100px", gap:0, padding:"8px 12px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                {["","Ref No","Party","Net Amt","Pending","Allot","Slot"].map((h,i) => (
                  <div key={i} style={{ fontSize:9, fontWeight:700, color:"var(--ik-muted)" }}>{h}</div>
                ))}
              </div>

                         <Virtuoso
                style={{ height: 320 }}
                data={flatBills}
                initialTopMostItemIndex={Math.max(0, activeFyIndex)}
                itemContent={(_, item) => {
                  if (item.kind === "header") {
                    return (
                      <div style={{
                        padding:"6px 12px",
                        background:"var(--ik-border)",
                        borderBottom:"1px solid var(--ik-border)",
                        fontSize:10, fontWeight:700, color:"var(--ik-amber)", letterSpacing:"1px"
                      }}>
                        FY {item.fy}
                      </div>
                    );
                  }

                  const bill = item.bill;
                  const calc = calcCache[bill.id] || calculateSalesFields(bill);
                  const alreadyPaid = (bill.bankPmt1 || 0) + (bill.bankPmt2 || 0) + (bill.bankPmt3 || 0);
                  const pending = calc.netAmt - alreadyPaid - (calc.bankCharges || 0);
                  const isChecked = !!selections[bill.id]?.checked;
                  const allotted = allotments[bill.id] ?? 0;
                  const slot = selections[bill.id]?.slot || "";
                  const occupiedSlots = [
                    bill.bankPmt1 > 0 ? 1 : null,
                    bill.bankPmt2 > 0 ? 2 : null,
                    bill.bankPmt3 > 0 ? 3 : null,
                  ].filter(Boolean);

                  return (
                    <div style={{
                      display:"grid",
                      gridTemplateColumns:"28px 70px 1fr 90px 90px 90px 100px",
                      gap:0, padding:"8px 12px", borderBottom:"1px solid var(--ik-border)",
                      background: isChecked ? "#22c55e0d" : "transparent",
                      alignItems:"center"
                    }}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                       onChange={e => setSalesLinkingModal(prev => ({
  ...prev,
  multiBillSelections: {
    ...prev.multiBillSelections,
    [bill.id]: { ...(prev.multiBillSelections?.[bill.id] || {}), checked: e.target.checked, fy: item.fy }
  }
}))}
                        style={{ cursor:"pointer", width:14, height:14 }}
                      />
                      <div style={{ fontSize:11, fontWeight:700, color:"var(--ik-text2)" }}>{bill.refNo}</div>
                      <div style={{ fontSize:11, color:"var(--ik-text3)", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{bill.partyName}</div>
                      <div style={{ fontSize:11, color:"var(--ik-text2)" }}>₹{calc.netAmt.toLocaleString()}</div>
                      <div style={{ fontSize:11, color: pending <= 0 ? "var(--ik-green)" : "var(--ik-amber)", fontWeight:600 }}>₹{pending.toLocaleString()}</div>
                      <div>
                        {isChecked ? (
                          <input
                            type="number"
                            value={selections[bill.id]?.customAmount ?? allotted}
                            onChange={e => setSalesLinkingModal(prev => ({
                              ...prev,
                              multiBillSelections: {
                                ...prev.multiBillSelections,
                                [bill.id]: {
                                  ...(prev.multiBillSelections?.[bill.id] || {}),
                                  customAmount: parseFloat(e.target.value) || 0
                                }
                              }
                            }))}
                            style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:6, padding:"4px 6px", color:"var(--ik-green)", fontSize:11, width:"100%", fontWeight:700 }}
                          />
                        ) : (
                          <span style={{ color:"var(--ik-line)", fontSize:11 }}>—</span>
                        )}
                      </div>
                      <div>
                        {isChecked && (
                          <select
                            value={slot}
                            onChange={e => setSalesLinkingModal(prev => ({
                              ...prev,
                              multiBillSelections: {
                                ...prev.multiBillSelections,
                                [bill.id]: { ...(prev.multiBillSelections?.[bill.id] || {}), slot: e.target.value }
                              }
                            }))}
                            style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:6, padding:"4px 6px", color:"var(--ik-text2)", fontSize:11, width:"100%" }}
                          >
                            <option value="">Slot</option>
                            {[1,2,3].map(s => (
                              <option key={s} value={String(s)} disabled={occupiedSlots.includes(s)}>
                                Slot {s}{occupiedSlots.includes(s) ? " ✓" : ""}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>
                  );
                }}
              />
            </div>

            {/* STATUS BAR */}
            <div style={{ background:"var(--ik-panel2)", borderRadius:8, padding:"10px 14px", marginBottom:20 }}>
              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6, fontSize:11 }}>
                <span style={{ color:"var(--ik-muted)" }}>Bills selected:</span>
                <span style={{ color:"var(--ik-text2)", fontWeight:600 }}>{selectedCount}</span>
              </div>
              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6, fontSize:11 }}>
                <span style={{ color:"var(--ik-muted)" }}>Total allocated:</span>
                <span style={{ color:"var(--ik-text2)", fontWeight:600 }}>₹{totalAllocated.toLocaleString()}</span>
              </div>
              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:6, fontSize:11 }}>
                <span style={{ color:"var(--ik-muted)" }}>Deposit amount:</span>
                <span style={{ color:"var(--ik-text2)", fontWeight:600 }}>₹{depositAmt.toLocaleString()}</span>
              </div>
              <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, fontWeight:700 }}>
  <span style={{ color:"var(--ik-muted)" }}>Deposit:</span>
  <span style={{ color: remaining === 0 ? "var(--ik-green)" : "var(--ik-red)" }}>
    {remaining === 0 ? "✓ FULLY ALLOCATED" : `OVER by ₹${Math.abs(remaining).toLocaleString()}`}
  </span>
</div>

{(() => {
  const totalBillsPending = Object.keys(salesLinkingModal.multiBillSelections || {})
    .filter(id => salesLinkingModal.multiBillSelections[id]?.checked)
    .reduce((sum, id) => {
      const bill = allFYSalesWorking.find(b => b.id === id) || salesWorkingData.find(b => b.id === id);
      if (!bill) return sum;
      const calc = calcCache[bill.id] || calculateSalesFields(bill);
      const alreadyPaid = (bill.bankPmt1 || 0) + (bill.bankPmt2 || 0) + (bill.bankPmt3 || 0);
      return sum + Math.max(0, calc.netAmt - alreadyPaid - (calc.bankCharges || 0));
    }, 0);
  const billsShortBy = totalBillsPending - totalAllocated;
  return billsShortBy > 0 ? (
    <div style={{ display:"flex", justifyContent:"space-between", fontSize:12, fontWeight:700, marginTop:6 }}>
      <span style={{ color:"var(--ik-muted)" }}>Bills short by:</span>
      <span style={{ color:"var(--ik-amber)" }}>₹{billsShortBy.toLocaleString()} UNALLOCATED</span>
    </div>
  ) : null;
})()}
            </div>
          </div>
        );
      })()}

      {/* ACTION BUTTONS */}
      <div style={{ display:"flex", gap:12 }}>
        <button
  onClick={async () => {
    try {
      const mode = salesLinkingModal.mode || "single";
      console.log("🟢 SAVE START — mode:", mode);

     if (mode === "single") {
  const bill = salesLinkingModal.selectedBills?.[0];
  if (!bill) { showToast("No bill selected", "error"); return; }

  const slotNum = parseInt(salesLinkingModal.slotForSingle, 10);
  if (!slotNum || slotNum < 1 || slotNum > 3) {
    showToast("SELECT A SLOT", "error");
    return;
  }

  // Bank dates are DD-MM-YYYY; sales working expects YYYY-MM-DD for inputs/display
  const depositDateIso = (() => {
    const d = salesLinkingModal.depositDate;
    if (!d) return "";
    const parts = d.split('-');
    if (parts.length !== 3) return d;
    if (parts[0].length === 4) return d;           // already YYYY-MM-DD
    const [dd, mm, yyyy] = parts;                  // DD-MM-YYYY
    return `${yyyy}-${mm}-${dd}`;
  })();

  const updatedBill = {
    ...bill,
    [`bankPmt${slotNum}`]: salesLinkingModal.depositAmt,
    [`bankDate${slotNum}`]: depositDateIso,
    [`pmtId${slotNum}`]: salesLinkingModal.chqRef
  };

  const billFy = bill._fy || activeFY;
  const ok = await upsertWorkingBatch([updatedBill], billFy);
  if (!ok) { showToast("Failed to save bill — check connection", "error"); return; }

  // Update bank transaction link
  const bankTrans = bankingData[selectedReconcileBank].find(
    t => t.id === salesLinkingModal.bankTransId
  );
  if (bankTrans) {
    const updatedBank = {
      ...bankTrans,
      linkedRefNo: bill.refNo,
      partyName: bill.partyName,
      linkedFy: billFy
    };
    await updateBankTransaction(updatedBank);
    setBankingData(prev => ({
      ...prev,
      [selectedReconcileBank]: prev[selectedReconcileBank].map(t =>
        t.id === bankTrans.id ? updatedBank : t
      )
    }));
  }

  // Sync local state
  setSalesWorkingData(prev => prev.map(b => b.id === bill.id ? updatedBill : b));
  setAllFYSalesWorking(prev => prev.map(b => b.id === bill.id ? updatedBill : b));

  showToast(`Allocated to Ref No ${bill.refNo} | PMT ID: ${salesLinkingModal.chqRef}`);
  setSalesLinkingModal(null);
  setSelectedBankTransId(null);
  return;   // ← IMPORTANT: stop here so it doesn't run the multi code below
}
      
      
       else {
        // MULTI BILL
        const selections = salesLinkingModal.multiBillSelections || {};
        const selectedIds = Object.entries(selections).filter(([,v]) => v?.checked).map(([id]) => id);
        console.log("📋 selectedIds:", selectedIds);

        if (selectedIds.length === 0) { showToast("SELECT AT LEAST ONE BILL", "error"); return; }

        const missingSlot = selectedIds.find(id => !selections[id]?.slot);
        if (missingSlot) { showToast("SELECT A SLOT FOR EACH SELECTED BILL", "error"); return; }

        const depositAmt = salesLinkingModal.depositAmt || 0;
        let remaining = depositAmt;

        const depositDateIso = (() => {
          const d = salesLinkingModal.depositDate;
          if (!d) return "";
          const parts = d.split('-');
          if (parts.length !== 3) return d;
          const [day, month, year] = parts;
          return `${year}-${month}-${day}`;
        })();

        const updatedBills = [];
        for (const id of selectedIds) {
      const fy = selections[id]?.fy || activeFY;
const bill = allFYSalesWorking.find(b => b.id === id && (b._fy || activeFY) === fy) 
  || salesWorkingData.find(b => b.id === id && (b._fy || activeFY) === fy);
if (!bill) { console.warn("⚠️ Bill not found for id:", id, "fy:", fy); continue; }
  // HARD GUARD: never save a bill to a different FY table than its origin
  const billFy = bill._fy || activeFY;
  if (billFy !== fy) {
    console.error("🚨 FY mismatch — skipping corrupt save", { id, billFy, targetFy: fy });
    continue;
  }         

const calc = calculateSalesFields(bill);
          const alreadyPaid = (bill.bankPmt1 || 0) + (bill.bankPmt2 || 0) + (bill.bankPmt3 || 0);
          const pending = calc.netAmt - alreadyPaid - (calc.bankCharges || 0);
          const toAllocate = selections[id]?.customAmount !== undefined
            ? selections[id].customAmount
            : Math.min(pending > 0 ? pending : 0, remaining);
          remaining -= toAllocate;
          const slotNum = parseInt(selections[id].slot);
          updatedBills.push({
            ...bill,
            [`bankPmt${slotNum}`]: toAllocate,
            [`bankDate${slotNum}`]: depositDateIso,
            [`pmtId${slotNum}`]: salesLinkingModal.chqRef
          });
        }
        console.log("💾 updatedBills:", updatedBills.map(b => ({ id: b.id, refNo: b.refNo, _fy: b._fy, pmt1: b.bankPmt1, pmt2: b.bankPmt2, pmt3: b.bankPmt3 })));

        // Group by FY
        const byFY = {};
        updatedBills.forEach(r => {
          const fy = r._fy || activeFY;
          if (!byFY[fy]) byFY[fy] = [];
          byFY[fy].push(r);
        });
        console.log("🗂️ byFY groups:", Object.keys(byFY).map(k => `${k}: ${byFY[k].length} bills`));

                // Strip _fy before saving to avoid DB column mismatch
        for (const [fy, rows] of Object.entries(byFY)) {
          const cleanRows = rows.map(({ _fy, ...rest }) => rest);

          // HARD GUARD: reject if any bill's date doesn't belong in this FY table
const fyStart = parseInt(fy.split("-")[0], 10);
const fyMinComp = `${fyStart}0401`;          // YYYYMMDD
const fyMaxComp = `${fyStart + 1}0331`;      // YYYYMMDD

const toComparableDate = (dateStr) => {
  if (!dateStr) return "";
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return "";
  // Handle both DD-MM-YYYY and YYYY-MM-DD
  if (parts[0].length === 4) {
    return parts[0] + parts[1] + parts[2];   // YYYY MM DD
  } else {
    return parts[2] + parts[1] + parts[0];   // YYYY MM DD
  }
};

const outOfRange = cleanRows.filter(r => {
  const comp = toComparableDate(r.date);
  return comp && (comp < fyMinComp || comp > fyMaxComp);
});

if (outOfRange.length > 0) {
  console.error("🚨 Date/FY mismatch — aborting save for", fy, outOfRange.map(r => r.refNo));
  showToast(`Cannot save: bills have dates outside FY ${fy}`, "error");
  return; // Abort entire save — nothing written
}
        
  const ok = await upsertWorkingBatch(cleanRows, fy);
  if (!ok) {
    showToast(`Failed to save FY ${fy} bills — check connection`, "error");
    return;
  }
}
       
       
        // Update bank transaction
        const linkedRefNos = updatedBills.map(b => b.refNo).join(", ");
        const linkedParties = [...new Set(updatedBills.map(b => b.partyName))].join(", ");
        const linkedFys = [...new Set(updatedBills.map(b => b._fy || activeFY))].join(", ");
        console.log("🏦 Bank update:", { linkedRefNos, linkedParties, linkedFys });

        const bankTrans = bankingData[selectedReconcileBank].find(t => t.id === salesLinkingModal.bankTransId);
        console.log("🏦 Found bankTrans:", bankTrans?.id, bankTrans?.date);

        const updatedBank = { ...bankTrans, linkedRefNo: linkedRefNos, partyName: linkedParties, linkedFy: linkedFys };
        const okBank = await updateBankTransaction(updatedBank);
        console.log("🏦 Bank save result:", okBank);

        if (!okBank) {
          showToast("Bank link failed — check console", "error");
          return;
        }

        // Update bankingData state immediately so UI reflects without reload
setBankingData(prev => ({
  ...prev,
  [selectedReconcileBank]: prev[selectedReconcileBank].map(t => 
    t.id === salesLinkingModal.bankTransId ? updatedBank : t
  )
}));
        
        // Update local state
        setSalesWorkingData(prev => prev.map(b => {
          const updated = updatedBills.find(u => u.id === b.id);
          return updated || b;
        }));

        showToast(`Allocated to ${updatedBills.length} bill(s) | PMT ID: ${salesLinkingModal.chqRef}`);
      }

      setSalesLinkingModal(null);
      setSelectedSalesBills([]);
      setSelectedBankTransId(null);
    } catch (err) {
      console.error("🔴 SAVE CRASH:", err);
      showToast("Save crashed — check console", "error");
    }
  }}
  style={{ flex:1, background:"var(--ik-green)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
>
  ALLOCATE
</button>
          
        <button
          onClick={() => { setSalesLinkingModal(null); setSelectedSalesBills([]); }}
          style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
        >
          CANCEL
        </button>
      </div>
    </div>
  </div>
   )}
    {/* SALES UNLINK MODAL */}
    {unlinkSlotModal && (() => {
      const m = unlinkSlotModal;
      const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;
      const slots = [1, 2, 3].map(n => ({
        n,
        pmtId: m[`pmtId${n}`],
        amt: m[`bankPmt${n}`]
      })).filter(s => s.pmtId || s.amt > 0);
      // Ticked slots get unlinked; all ticked by default
      const isSel = (n) => m.sel?.[n] !== false;
      const toggleSel = (n) => setUnlinkSlotModal(prev => ({ ...prev, sel: { ...(prev.sel || {}), [n]: !(prev.sel?.[n] !== false) } }));
      const chosen = slots.filter(s => isSel(s.n));
      const unlinkingAll = chosen.length === slots.length;

      return (
        <div style={{ position:"fixed", top:0, left:0, right:0, bottom:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999 }}>
          <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"24px", width:"100%", maxWidth:440, boxShadow:"0 10px 40px rgba(0,0,0,.5)" }}>
            <h3 style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:6 }}>UNLINK PAYMENTS</h3>
            <div style={{ fontSize:13, color:"var(--ik-amber)", fontWeight:700, marginBottom:16 }}>Ref No {m.billNo}</div>

            <div style={{ fontSize:12, color:"var(--ik-text3)", marginBottom:12 }}>
              Tick the payments to unlink from this bill:
            </div>

            <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"12px 14px", marginBottom:20 }}>
              {slots.length === 0 ? (
                <div style={{ fontSize:12, color:"var(--ik-muted)" }}>No linked slots found.</div>
              ) : slots.map(s => (
                <label key={s.n} style={{ display:"flex", alignItems:"center", gap:10, fontSize:12, padding:"6px 0", color:"var(--ik-text2)", cursor:"pointer", opacity: isSel(s.n) ? 1 : 0.5 }}>
                  <input type="checkbox" checked={isSel(s.n)} onChange={() => toggleSel(s.n)} />
                  <span style={{ color:"var(--ik-muted)", flex:1 }}>Slot {s.n} — PMT {s.pmtId || "—"}</span>
                  <span style={{ fontWeight:600 }}>{money(s.amt)}</span>
                </label>
              ))}
            </div>

            <div style={{ display:"flex", gap:12 }}>
              <button
                onClick={async () => {
                  const fresh = salesWorkingData.find(b => b.id === m.billId);
                  if (!fresh) { showToast("Bill not found", "error"); setUnlinkSlotModal(null); return; }

                  if (chosen.length === 0) { showToast("Tick at least one payment", "error"); return; }

                  // Clear only the ticked slots; the others stay where they are
                  const cleared = { ...fresh };
                  for (const c of chosen) {
                    cleared[`bankPmt${c.n}`] = 0;
                    cleared[`bankDate${c.n}`] = "";
                    cleared[`pmtId${c.n}`] = "";
                  }
                  // PMT IDs still on the bill after this unlink — their deposits must stay linked
                  const keptPmtIds = new Set([1, 2, 3].map(n => cleared[`pmtId${n}`]).filter(Boolean));
                  const chosenPmtIds = new Set(chosen.map(c => c.pmtId).filter(Boolean));

                  const ok = await upsertWorkingBatch([cleared], activeFY);
                  if (!ok) { showToast("Failed to unlink — check connection", "error"); return; }

                  setSalesWorkingData(prev => prev.map(b => b.id === m.billId ? cleared : b));

// Remove from bank side — EVERY deposit linked to this bill (one per slot, any bank),
// but only links for this bill's FY (the same Ref No can exist in another FY).
const billFy = fresh._fy || activeFY;
let bankFailed = 0;
for (const bank of Object.keys(bankingData)) {
  const linkedTrans = (bankingData[bank] || []).filter(t => {
    if (!t.linkedRefNo || !t.linkedRefNo.split(",").map(r => r.trim()).includes(m.billNo)) return false;
    const fys = String(t.linkedFy || "").split(",").map(f => f.trim()).filter(Boolean);
    if (!(fys.length === 0 || fys.includes(billFy))) return false;
    if (unlinkingAll) return true;
    // Partial unlink: only the deposits whose PMT ID matches a ticked slot,
    // and not one that another (kept) slot still uses
    return chosenPmtIds.has(t.chqRef) && !keptPmtIds.has(t.chqRef);
  });
  for (const bankTrans of linkedTrans) {
    const newLinkedRefNo = bankTrans.linkedRefNo
      .split(",")
      .map(r => r.trim())
      .filter(r => r && r !== m.billNo)
      .join(", ");
    const updatedBank = {
      ...bankTrans,
      linkedRefNo: newLinkedRefNo,
      partyName: newLinkedRefNo === "" ? "" : bankTrans.partyName,
      linkedFy: newLinkedRefNo === "" ? "" : bankTrans.linkedFy
    };
    const okBank = await updateBankTransaction(updatedBank);
    if (!okBank) { bankFailed++; continue; }
    setBankingData(prev => ({
      ...prev,
      [bank]: prev[bank].map(t => t.id === bankTrans.id ? updatedBank : t)
    }));
  }
}
if (bankFailed > 0) {
  setUnlinkSlotModal(null);
  showToast(`Bill cleared, but ${bankFailed} bank entr${bankFailed === 1 ? "y" : "ies"} failed to unlink — check connection`, "error");
  return;
}

                  setUnlinkSlotModal(null);
                  showToast(unlinkingAll
                    ? `Unlinked all slots on Ref No ${m.billNo}`
                    : `Unlinked slot ${chosen.map(c => c.n).join(", ")} on Ref No ${m.billNo}`);
                }}
                style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer", opacity: chosen.length ? 1 : 0.5 }}
              >
                {unlinkingAll ? "UNLINK ALL" : `UNLINK SELECTED (${chosen.length})`}
              </button>
              <button
                onClick={() => setUnlinkSlotModal(null)}
                style={{ flex:1, background:"var(--ik-muted)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
              >
                CANCEL
              </button>
            </div>
          </div>
        </div>
      );
    })()}
    
     </div>
)} 
    {view === "sales" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>💰 SALES</h2>
    
  {/* Sales Sub-Tabs */}
    <div style={{ display:"flex", gap:8, marginBottom:20 }}>
      {["flash", "working", "reconcile"].map(tab => (
        <button
          key={tab}
          onClick={() => { setSelectedSalesTab(tab); setSalesSearch(""); }}
          style={{
            padding:"10px 20px",
            borderRadius:8,
            border:"none",
            background: selectedSalesTab === tab ? "var(--ik-amber)" : "var(--ik-border)",
            color: selectedSalesTab === tab ? "var(--ik-bg)" : "var(--ik-text3)",
            fontWeight:700,
            cursor:"pointer"
          }}
        >
          {tab === "flash" && "📊 As Per Flash"}
          {tab === "working" && "✏️ Full With PMT"}
          {tab === "reconcile" && "🔗 Reconcile"}
        </button>
      ))}
{["partywise", "brokerwise", "groupbypmt"].map((tab, idx) => (
        <button
          key={tab}
          onClick={() => { setSelectedSalesTab(tab); setSalesSearch(""); setSalesFilterParty(""); setSalesFilterBroker(""); setSalesPending({ neg: true, zero: true, pos: true }); }}
          style={{
            marginLeft: idx === 0 ? "auto" : 0,
            padding:"10px 20px",
            borderRadius:8,
            border:"none",
            background: selectedSalesTab === tab ? "var(--ik-amber)" : "var(--ik-border)",
            color: selectedSalesTab === tab ? "var(--ik-bg)" : "var(--ik-text3)",
            fontWeight:700,
            cursor:"pointer"
          }}
        >
          {tab === "partywise" && "👥 Partywise Summary"}
          {tab === "brokerwise" && "🏢 Brokerwise Summary"}
          {tab === "groupbypmt" && "🧾 Group by PMT"}
        </button>
      ))}
    </div>

    {/* FLASH TAB */}
    {selectedSalesTab === "flash" && (
      <div>
        <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center", flexWrap:"wrap" }}>
          <button
           onClick={async () => {
              const pastedData = prompt("Paste FLASH exported data:\n(Copy from Excel and paste)");
              if (!pastedData) return;
              
              const parsed = parseFlashData(pastedData);
              if (parsed.length === 0) {
                showToast("Invalid format!", "error");
                return;
              }
              
                  // 🛡️ FY GUARD
              const check = detectFYMismatch(parsed, activeFY);
              if (!check.ok) {
                showToast(check.reason, "error");
                return;
              }
              
              const ok = await replaceSalesFlash(parsed, activeFY);
              if (!ok) { showToast("Failed to save to database", "error"); return; }
              
              setSalesFlashData(parsed);

              // Auto-absorb new sales party names into Manage deliveries list
              const flashDeliveries = [...new Set(parsed.map(r => r.partyName).filter(Boolean))];
              const newDeliveries = flashDeliveries.filter(d => !deliveries.includes(d));
              for (const d of newDeliveries) {
                await addDelivery(d);
              }
              if (newDeliveries.length > 0) {
                setDeliveries(prev => [...new Set([...prev, ...newDeliveries])].sort());
              }

              showToast(`${parsed.length} entries imported. ${newDeliveries.length} new sales parties added to Manage.`);
            }}
            style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}
          >
            📋 Paste FLASH Data
          </button>
          <input
            style={{...inp, maxWidth:"300px"}}
            placeholder="Search..."
            value={salesSearch}
            onChange={e => setSalesSearch(e.target.value)}
          />
          <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600 }}>
            Total: <span style={{ color:"var(--ik-amber)" }}>{salesFlashData.length}</span> entries
          </div>
        </div>

       {(() => {
      // Bill order: 1, 1A, 2, 3, 4, 5, 5B, 10 … (number first, then the letter suffix)
      const refParts = (v) => {
        const m = /^\s*(\d+)\s*(.*)$/.exec(String(v ?? ""));
        return m ? [0, parseInt(m[1], 10), m[2].trim().toUpperCase()] : [1, 0, String(v ?? "").trim().toUpperCase()];
      };
      const compareRef = (a, b) => {
        const x = refParts(a), y = refParts(b);
        return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0);
      };
      const flashFiltered = salesFlashData.filter(r => !salesSearch ||
        r.refNo.toString().includes(salesSearch) ||
        r.partyName.toLowerCase().includes(salesSearch.toLowerCase())
      ).sort((a, b) => compareRef(a.refNo, b.refNo));
      return (
        <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
          {flashFiltered.length > 0 ? (
            <TableVirtuoso
              style={{ height:600 }}
              data={flashFiltered}
              computeItemKey={(_, rec) => rec.id}
              components={FLASH_TABLE_COMPONENTS}
              fixedHeaderContent={() => (
                <tr style={{ background:"var(--ik-panel)" }}>
                  {FLASH_COLS.map((c, i) => (
                    <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < FLASH_COLS.length - 1 ? "1px solid var(--ik-border)" : "none" }}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              )}
              itemContent={(_, rec) => <FlashTableRow rec={rec} />}
            />
          ) : (
            <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>No data. Click "Paste FLASH Data" to import.</div>
          )}
        </div>
      );
    })()}

  </div>
)}

    {/* WORKING TAB */}
{selectedSalesTab === "working" && (
  <div>
    <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center", flexWrap:"wrap" }}>

<button
  onClick={async () => {
    if (salesFlashData.length === 0) {
      showToast("No FLASH data! Paste data in 'As Per Flash' first", "error");
      return;
    }

    // salesWorkingData is already scoped to active FY by loadSalesWorking
    const workingRefSet = new Set(
      salesWorkingData.map(r => String(r.refNo || "").trim())
    );

    const newRecords = salesFlashData.filter(r => {
      const ref = String(r.refNo || "").trim();
      return !workingRefSet.has(ref);
    });

    if (newRecords.length === 0) {
      showToast("All flash entries already exist in working.", "info");
      return;
    }

    const ok = await upsertWorkingBatch(newRecords, activeFY);
    if (!ok) {
      showToast("Database save failed. Check console.", "error");
      return;
    }

    setSalesWorkingData(prev => [...prev, ...newRecords]);
    showToast(`${newRecords.length} new entries imported into working.`);
  }}
  style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}
>
  📥 Import from Flash
</button>
<button
 onClick={async () => {
  const claimRules = await loadClaimRules();
  const ruleMap = new Map(claimRules.map(r => [r.partyName, r]));
  let updated = 0;
  let skipped = 0;
  let updatedRecords = [];

  // Guards: don't overwrite a field that already has a value (protects manual corrections)
  const hasClaim  = (r) => (parseFloat(r.claim) || 0) > 0;
  const hasRecWt  = (r) => (parseFloat(r.receivedWeight) || 0) > 0;
  const hasGunny  = (r) => (parseFloat(r.gunnyWeight) || 0) > 0;
  const hasTds    = (r) => (parseFloat(r.tdsReceived) || 0) > 0;
  const hasBankChg = (r) => r.bankCharges !== "" && r.bankCharges !== null && r.bankCharges !== undefined;
  let bankChgFilled = 0;
  setSalesWorkingData(prev => {
    const newData = prev.map(salesRec => {
      const rule = ruleMap.get(salesRec.partyName);
      if (!rule) {
        skipped++;
        return salesRec;
      }

      // cdRule always follows the party (not guarded)
      const cdRule = rule.cdRule || "standard";

      // Source from Sales Qty — only sets received weight (guarded)
      if (rule.recWeightSource === 'sales') {
        updated++;
        const updatedRec = {
          ...salesRec,
          receivedWeight: hasRecWt(salesRec) ? salesRec.receivedWeight : (parseFloat(salesRec.qty) || 0),
          cdRule
        };
        updatedRecords.push(updatedRec);
        return updatedRec;
      }

      // Source from Data — need matching Data record
      const dataRec = records.find(r =>
        r.refNo === salesRec.refNo &&
        r.deliveryAt === salesRec.partyName
      );

      if (!dataRec) {
        skipped++;
        return salesRec;
      }

      updated++;
      const newRecWeight = parseFloat(dataRec.receiveQty) || 0;

      // claimRule "nothing" — set received weight only (guarded), leave claim alone
      if (rule.claimRule === 'nothing') {
        const updatedRec = {
          ...salesRec,
          receivedWeight: hasRecWt(salesRec) ? salesRec.receivedWeight : (parseFloat(salesRec.qty) || 0),
           gunnyWeight: hasGunny(salesRec) ? salesRec.gunnyWeight : (parseFloat(dataRec.gunnyWeight) || 0),
          cdRule
        };
        updatedRecords.push(updatedRec);
        return updatedRec;
      }

      // Compute the rule-derived claim (only used if claim is currently blank)
      let newClaim = 0;
      if (rule.claimRule === 'copy') {
        newClaim = Math.round(parseFloat(dataRec.qualityClaim) || 0);
      } else if (rule.claimRule === 'ratio') {
        const dataClaimAmt = parseFloat(dataRec.qualityClaim) || 0;
        const salesRate = parseFloat(salesRec.rate) || 0;
        const dataRate = parseFloat(dataRec.rate) || 0;
        if (dataRate > 0) {
          newClaim = Math.round(dataClaimAmt * (salesRate / dataRate));
        }
      }

    // AUTO-CALCULATE TDS if empty (guarded - don't overwrite existing)
   let newTds = 0;
    if (!hasTds(salesRec)) {
  const matchedRule = rule;
  const tdsRule = matchedRule?.tdsRule || "manual";
  const tdsBase = matchedRule?.tdsBase || "gross";
  
  const recWt = hasRecWt(salesRec) ? salesRec.receivedWeight : newRecWeight;
  const rate = parseFloat(salesRec.rate) || 0;
  const claim = parseFloat(salesRec.claim) || 0;   // ← from DB column "claim"
  const cd = parseFloat(salesRec.cd) || 0;         // ← from DB column "cd"
  
  console.log('Auto-calc inputs:', { tdsRule, tdsBase, recWt, rate, claim, cd });
  
  newTds = calculateTdsFromRule(tdsRule, recWt, rate, claim, cd, tdsBase);
  console.log('Auto-calc result:', newTds);

}
      
      const updatedRec = {
        ...salesRec,
        receivedWeight: hasRecWt(salesRec) ? salesRec.receivedWeight : newRecWeight,
        claim: hasClaim(salesRec) ? salesRec.claim : newClaim,
        gunnyWeight: hasGunny(salesRec) ? salesRec.gunnyWeight : (parseFloat(dataRec.gunnyWeight) || 0),
        tdsReceived: hasTds(salesRec) ? salesRec.tdsReceived : newTds,
        cdRule
      };
      updatedRecords.push(updatedRec);
      return updatedRec;
    });
    // Bank charges: fill only where empty, for parties with slabs (works even without a Data record)
    return newData.map(r => {
      const slabs = ruleMap.get(r.partyName)?.bankChargeSlabs;
      if (!slabs || !slabs.length || hasBankChg(r)) return r;
      const charged = { ...r, bankCharges: bankChargeFromSlabs(slabs, calculateSalesFields({ ...r, bankCharges: 0 }).netAmt) };
      const idx = updatedRecords.findIndex(u => u.id === r.id);
      if (idx >= 0) updatedRecords[idx] = charged; else updatedRecords.push(charged);
      bankChgFilled++;
      return charged;
    });
  });

  if (updatedRecords.length > 0) {
    await upsertWorkingBatch(updatedRecords, activeFY);
  }

  if (updated === 0 && skipped === 0) {
    showToast("No parties found in Claim Management", "info");
  } else {
    showToast(`✅ Updated ${updated} | ⏭️ Skipped ${skipped}${bankChgFilled ? ` | 🏦 Bank chg ${bankChgFilled}` : ""}`, "success");
  }
}}
  style={{ background:"var(--ik-blue)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}
>
  🔄 Auto-Populate Claims
</button>
   
   <button
        onClick={exportSalesWorkingCSV}
        style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"10px 20px", color:"#fff", fontWeight:700, cursor:"pointer" }}
      >
        ⬇️ CSV
      </button>
   
   <input
        style={{...inp, maxWidth:"300px"}}
        placeholder="Search..."
        value={salesSearch}
        onChange={e => setSalesSearch(e.target.value)}
      />
      <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600 }}>
        Total: <span style={{ color:"var(--ik-amber)" }}>{salesWorkingData.length}</span> entries
      </div>
    </div>

    {/* TABLE (virtualized) */}
<div style={{ width:"100vw", marginLeft:"calc(50% - 50vw)", borderRadius:8, border:"1px solid var(--ik-border)", overflow:"hidden", padding:"0 20px", boxSizing:"border-box" }}>
  {(() => {
    const parseRef = (ref) => {
      const s = String(ref || "").trim();
      const m = s.match(/^(\d+)(.*)$/);
      return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
    };
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const targets = (v) => {
      const raw = String(v ?? "");
      const out = [norm(raw)];
      const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (m) out.push(`${m[3]}${m[2]}${m[1]}`); // DDMMYYYY
      return out;
    };
    let q = norm(salesSearch);
    const dmy = salesSearch.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (dmy) q = `${dmy[1].padStart(2,"0")}${dmy[2].padStart(2,"0")}${dmy[3]}`;
    const workingFiltered = salesWorkingData
      .filter(r => !salesSearch ||
        Object.values(r).some(v => targets(v).some(t => t.includes(q)))
      )
      .sort((a, b) => {
        const pa = parseRef(a.refNo), pb = parseRef(b.refNo);
        return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
      });
    return (
      <TableVirtuoso
        style={{ height: 600 }}
        data={workingFiltered}
        computeItemKey={(index, rec) => rec.id}
        components={WORKING_TABLE_COMPONENTS}
        fixedHeaderContent={() => (
          <tr style={{ background:"var(--ik-panel)" }}>
            {WORKING_COLS.map((c, i) => (
              <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < WORKING_COLS.length - 1 ? "1px solid var(--ik-border)" : "none" }}>{c.label}</th>
            ))}
          </tr>
        )}
        itemContent={(index, rec) => (
          <SalesWorkingCells 
          rec={rec} 
          onUpdate={replaceWorkingRow} 
          onSave={saveWorkingRow} 
          claimRules={claimRules}/>
        )}
      />
    );
  })()}
</div>
    {salesWorkingData.length === 0 && <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>No data. Click "Import from Flash" to add entries.</div>}
  </div>
)}

  {/* RECONCILE TAB */}
{selectedSalesTab === "reconcile" && (
  <div>
    <div style={{ display:"flex", gap:20, marginBottom:30 }}>
      <div style={{ flex:1, background:"var(--ik-panel)", borderRadius:8, padding:20, border:"1px solid var(--ik-border)" }}>
        <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600, marginBottom:8 }}>📊 Flash Tab (Source)</div>
        <div style={{ fontSize:28, fontWeight:800, color:"var(--ik-amber)" }}>{salesFlashData.length}</div>
        <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>Total entries</div>
      </div>
      <div style={{ flex:1, background:"var(--ik-panel)", borderRadius:8, padding:20, border:"1px solid var(--ik-border)" }}>
        <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600, marginBottom:8 }}>✏️ Working Tab</div>
        <div style={{ fontSize:28, fontWeight:800, color:"var(--ik-green)" }}>{salesWorkingData.length}</div>
        <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>Total entries</div>
      </div>
      <div style={{ flex:1, background:"var(--ik-panel)", borderRadius:8, padding:20, border:"1px solid var(--ik-border)" }}>
        <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600, marginBottom:8 }}>🔗 Status</div>
        <div style={{ fontSize:28, fontWeight:800, color: salesFlashData.length === salesWorkingData.length ? "var(--ik-green)" : "var(--ik-red)" }}>
          {salesFlashData.length === salesWorkingData.length ? "✅ Synced" : "⚠️ Out of Sync"}
        </div>
        <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>
          {Math.abs(salesFlashData.length - salesWorkingData.length)} entries to sync
        </div>
      </div>
    </div>

    {/* ── SECTION 1: In Flash but NOT in Working ── */}
    <div style={{ marginBottom:30 }}>
      <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:15 }}>
        ➕ In Flash but NOT in Working (Add these)
      </h3>
      {(() => {
        const workingRefNos = new Set(salesWorkingData.map(r => r.refNo));
        const flashNotInWorking = salesFlashData.filter(r => !workingRefNos.has(r.refNo));
        const handleAdd = async (rec) => {
  if (confirm(`Add Ref No ${rec.refNo} to Working?`)) {
    const newRow = {
      ...rec,
      id: rec.refNo,
      receivedWeight:0, gunnyWeight:0, claimPct:0, claim:0, cdPct:0, cd:0, tdsReceived:0,
      bankDate1:"", bankPmt1:0, bankDate2:"", bankPmt2:0, bankDate3:"", bankPmt3:0,
      pmtId1:"", pmtId2:"", pmtId3:"", bankCharges:""
    };
    const ok = await upsertWorkingRow(newRow, activeFY);
    if (!ok) { showToast("Failed to save — check connection", "error"); return; }
    setSalesWorkingData(prev => [...prev, newRow]);
    showToast(`Ref No ${rec.refNo} added to Working`);
  }
};
        return flashNotInWorking.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>✅ No missing entries</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(flashNotInWorking.length * 35 + 40, 500) }}
              data={flashNotInWorking}
              computeItemKey={(_, rec) => rec.id}
              components={RECONCILE_SIMPLE_COMPONENTS}
              fixedHeaderContent={() => RECONCILE_SIMPLE_HEADER}
              itemContent={(_, rec) => <ReconcileAddRow rec={rec} onAdd={handleAdd} />}
            />
          </div>
        );
      })()}
    </div>

    {/* ── SECTION 2: Changed entries ── */}
    <div style={{ marginBottom:30 }}>
      <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:15 }}>
        🔄 Changed in Flash (Update or Keep Current)
      </h3>
      {(() => {
        const workingMap = new Map(salesWorkingData.map(r => [r.refNo, r]));
        const changedEntries = [];
        salesFlashData.forEach(flashRec => {
          const workingRec = workingMap.get(flashRec.refNo);
          if (workingRec) {
            const changed =
              flashRec.date !== workingRec.date ||
              flashRec.partyName !== workingRec.partyName ||
              flashRec.qty !== workingRec.qty ||
              flashRec.rate !== workingRec.rate;
            if (changed) changedEntries.push({ flashRec, workingRec });
          }
        });

        // Flatten into rows for virtualization
        const changeRows = [];
        changedEntries.forEach((item, idx) => {
          const changes = [];
          if (item.flashRec.date !== item.workingRec.date) changes.push({ field:"Date", current:item.workingRec.date, new:item.flashRec.date });
          if (item.flashRec.partyName !== item.workingRec.partyName) changes.push({ field:"Party", current:item.workingRec.partyName, new:item.flashRec.partyName });
          if (item.flashRec.qty !== item.workingRec.qty) changes.push({ field:"Qty", current:item.workingRec.qty, new:item.flashRec.qty });
          if (item.flashRec.rate !== item.workingRec.rate) changes.push({ field:"Rate", current:item.workingRec.rate, new:item.flashRec.rate });
          changes.forEach((change, changeIdx) => {
            changeRows.push({ ...change, refNo: item.flashRec.refNo, flashRec: item.flashRec, workingRec: item.workingRec, isFirst: changeIdx === 0, rowIdx: idx });
          });
        });

        return changedEntries.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>✅ No changed entries</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(changeRows.length * 35 + 40, 600) }}
              data={changeRows}
              computeItemKey={(_, row) => `${row.refNo}-${row.field}`}
              components={{
                Table: ({ children, style, ...rest }) => (
                  <table {...rest} style={{ ...style, width:"100%", fontSize:9, borderCollapse:"separate", borderSpacing:0, tableLayout:"fixed" }}>
                    <colgroup>
                      <col style={{ width:70 }} />
                      <col style={{ width:100 }} />
                      <col style={{ width:100 }} />
                      <col style={{ width:100 }} />
                      <col style={{ width:180 }} />
                    </colgroup>
                    {children}
                  </table>
                ),
                TableRow: ({ style, ...props }) => {
                  const i = props["data-index"];
                  return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
                },
              }}
              fixedHeaderContent={() => (
                <tr style={{ background:"var(--ik-panel)" }}>
                  {["Ref No","Field","Current (Working)","New (Flash)","Action"].map((label, i, arr) => (
                    <th key={label} style={{ padding:"8px 6px", textAlign: i === 4 ? "center" : "left", color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < arr.length - 1 ? "1px solid var(--ik-border)" : "none" }}>
                      {label}
                    </th>
                  ))}
                </tr>
              )}
              itemContent={(_, row) => (
                <>
                  <td style={{ padding:"6px 6px", color:"var(--ik-text2)", fontWeight:600, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" }}>{row.isFirst ? row.refNo : ""}</td>
                  <td style={{ padding:"6px 6px", color:"var(--ik-amber)", fontWeight:600, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" }}>{row.field}</td>
                  <td style={{ padding:"6px 6px", color:"var(--ik-text2)", whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" }}>{row.current}</td>
                  <td style={{ padding:"6px 6px", color:"var(--ik-green)", fontWeight:600, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" }}>{row.new}</td>
                  <td style={{ padding:"6px 6px", textAlign:"center", whiteSpace:"nowrap" }}>
                    {row.isFirst && (
                      <div style={{ display:"flex", gap:6, justifyContent:"center" }}>
                        <button
                         onClick={async () => {
                            if (confirm(`Update Ref No ${row.flashRec.refNo} from Flash?\n\nThis will reset: Received Weight, Claim %, CD %, TDS, Bank Payments`)) {
                              const updated = {
                                ...row.workingRec,
                                date:row.flashRec.date, partyName:row.flashRec.partyName,
                                qty:row.flashRec.qty, rate:row.flashRec.rate,
                                receivedWeight:0, claimPct:0, claim:0, cdPct:0, cd:0, tdsReceived:0,
                                bankDate1:"", bankPmt1:0, bankDate2:"", bankPmt2:0, bankDate3:"", bankPmt3:0,
                                pmtId1:"", pmtId2:"", pmtId3:"", bankCharges:""
                              };
                              const ok = await upsertWorkingRow(updated, activeFY);
                              if (!ok) { showToast("Failed to save — check connection", "error"); return; }
                              setSalesWorkingData(prev => prev.map(r => r.refNo === row.flashRec.refNo ? updated : r));
                              showToast(`Ref No ${row.flashRec.refNo} updated from Flash`);
                            }
                          }}
                          style={{ background:"var(--ik-blue)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:8, cursor:"pointer" }}
                        >
                          🔄 Update
                        </button>
                        <button
                          onClick={() => showToast(`Ref No ${row.flashRec.refNo} kept as-is`)}
                          style={{ background:"var(--ik-muted)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:600, fontSize:8, cursor:"pointer" }}
                        >
                          ✓ Keep
                        </button>
                      </div>
                    )}
                  </td>
                </>
              )}
            />
          </div>
        );
      })()}
    </div>

    {/* ── SECTION 3: In Working but NOT in Flash ── */}
    <div>
      <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:15 }}>
        ❌ In Working but NOT in Flash (Remove these)
      </h3>
      {(() => {
        const flashRefNos = new Set(salesFlashData.map(r => r.refNo));
        const workingNotInFlash = salesWorkingData.filter(r => !flashRefNos.has(r.refNo));
       const handleRemove = async (rec) => {
  if (confirm(`Remove Ref No ${rec.refNo} from Working? (Not in Flash)`)) {
    const ok = await deleteWorkingRow(rec.refNo, activeFY);
    if (!ok) { showToast("Failed to remove — check connection", "error"); return; }
    setSalesWorkingData(prev => prev.filter(r => r.id !== rec.id));
    showToast(`Ref No ${rec.refNo} removed from Working`);
  }
};
        return workingNotInFlash.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>✅ No orphaned entries in Working</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(workingNotInFlash.length * 35 + 40, 500) }}
              data={workingNotInFlash}
              computeItemKey={(_, rec) => rec.id}
              components={RECONCILE_SIMPLE_COMPONENTS}
              fixedHeaderContent={() => RECONCILE_SIMPLE_HEADER}
              itemContent={(_, rec) => <ReconcileRemoveRow rec={rec} onRemove={handleRemove} />}
            />
          </div>
     );
      })()}
    </div>
  </div>
)}

 {(selectedSalesTab === "partywise" || selectedSalesTab === "brokerwise") && (() => {
      const mode = selectedSalesTab === "partywise" ? "party" : "broker";
      const primaryVal = mode === "party" ? salesFilterParty : salesFilterBroker;

      const primaryList = mode === "party"
        ? [...new Set(salesWorkingData.map(r => r.partyName).filter(Boolean))].sort()
        : [...new Set(salesWorkingData.map(r => r.broker).filter(Boolean))].sort();

      const secondaryList = !primaryVal ? [] : (mode === "party"
        ? [...new Set(salesWorkingData.filter(r => r.partyName === salesFilterParty).map(r => r.broker).filter(Boolean))].sort()
        : [...new Set(salesWorkingData.filter(r => r.broker === salesFilterBroker).map(r => r.partyName).filter(Boolean))].sort());

      const secondaryHasBlank = !primaryVal ? false : (mode === "party"
        ? salesWorkingData.some(r => r.partyName === salesFilterParty && !(r.broker || "").trim())
        : salesWorkingData.some(r => r.broker === salesFilterBroker && !(r.partyName || "").trim()));

      const needsSelection = !primaryVal;

      const rowsWithCalc = salesWorkingData.map(r => ({ r, c: calculateSalesFields(r) })).filter(({ r, c }) => {
        const matchPrimary = mode === "party" ? r.partyName === salesFilterParty : r.broker === salesFilterBroker;
        const matchSecondary = mode === "party"
          ? (!salesFilterBroker || (salesFilterBroker === "__BLANK__" ? !(r.broker || "").trim() : r.broker === salesFilterBroker))
          : (!salesFilterParty || (salesFilterParty === "__BLANK__" ? !(r.partyName || "").trim() : r.partyName === salesFilterParty));
        const s = salesSearch.toLowerCase();
        const matchSearch = !s || [r.refNo, r.partyName, r.broker, r.date].some(v => String(v || "").toLowerCase().includes(s));
        const p = c.pendingAmt;
        const matchPending = (p < 0 && salesPending.neg) || (p === 0 && salesPending.zero) || (p > 0 && salesPending.pos);
        return matchPrimary && matchSecondary && matchSearch && matchPending;
      });
      const parseRefSummary = (ref) => {
        const s = String(ref || "").trim();
        const m = s.match(/^(\d+)(.*)$/);
        return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
      };
      rowsWithCalc.sort((a, b) => {
        const pa = parseRefSummary(a.r.refNo), pb = parseRefSummary(b.r.refNo);
        return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
      });
  
      const PMT_KEYS = new Set(["bankDate1","bankPmt1","bankDate2","bankPmt2","bankDate3","bankPmt3","bankCharges","pendingAmt","days"]);
      const visibleCols = SALES_SUMMARY_COLS.filter(col => {
        if (salesHidePmt && PMT_KEYS.has(col.key)) return false;
        if (mode === "party" && col.key === "partyName") return false;
        if (mode === "broker" && col.key === "broker") return false;
        if (mode === "party" && col.key === "broker" && salesFilterBroker && salesFilterBroker !== "__BLANK__") return false;
        if (mode === "broker" && col.key === "partyName" && salesFilterParty && salesFilterParty !== "__BLANK__") return false;
        return rowsWithCalc.some(({ r, c }) => {
          const v = salesColValue(col, r, c);
          const str = String(v ?? "").trim();
          return str !== "" && str !== "0";
        });
      });

     const CALC_KEYS = new Set(["netAmt", "bankCharges", "pendingAmt", "shortageAmount", "gunnyAmount"]);
      const totalFor = (key) => rowsWithCalc.reduce((s, { r, c }) =>
        s + (CALC_KEYS.has(key) ? (parseFloat(c[key]) || 0) : (parseFloat(r[key]) || 0)), 0);

      const rows = rowsWithCalc.map(x => x.r);

      return (
        <div>
          <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center", flexWrap:"wrap" }}>
            <input
              style={{ ...inp, maxWidth:"260px", opacity: needsSelection ? 0.4 : 1 }}
              placeholder={needsSelection ? (mode === "party" ? "Select a party first..." : "Select a broker first...") : "Search..."}
              value={salesSearch}
              onChange={e => setSalesSearch(e.target.value)}
              disabled={needsSelection}
            />
            {mode === "party" ? (
              <>
                <select style={{ ...inp, maxWidth:"220px" }} value={salesFilterParty} onChange={e => { setSalesFilterParty(e.target.value); setSalesFilterBroker(""); }}>
                  <option value="">— Select Party —</option>
                  {primaryList.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
                <select style={{ ...inp, maxWidth:"220px", opacity: salesFilterParty ? 1 : 0.4 }} value={salesFilterBroker} onChange={e => setSalesFilterBroker(e.target.value)} disabled={!salesFilterParty}>
                  <option value="">All Brokers</option>
                  {secondaryHasBlank && <option value="__BLANK__">(No Broker)</option>}
                  {secondaryList.map(b => <option key={b} value={b}>{b}</option>)}
                </select>
              </>
            ) : (
              <>
                <select style={{ ...inp, maxWidth:"220px" }} value={salesFilterBroker} onChange={e => { setSalesFilterBroker(e.target.value); setSalesFilterParty(""); }}>
                  <option value="">— Select Broker —</option>
                  {primaryList.map(b => <option key={b} value={b}>{b}</option>)}
                </select>
                <select style={{ ...inp, maxWidth:"220px", opacity: salesFilterBroker ? 1 : 0.4 }} value={salesFilterParty} onChange={e => setSalesFilterParty(e.target.value)} disabled={!salesFilterBroker}>
                  <option value="">All Parties</option>
                  {secondaryHasBlank && <option value="__BLANK__">(No Party)</option>}
                  {secondaryList.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </>
            )}

            <div style={{ display:"flex", gap:12, alignItems:"center", background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"8px 12px" }}>
              <span style={{ fontSize:11, color:"var(--ik-muted)", fontWeight:600 }}>PENDING:</span>
              {[["neg","< 0"],["zero","0"],["pos","> 0"]].map(([k, label]) => (
                <label key={k} style={{ display:"flex", alignItems:"center", gap:5, cursor:"pointer", fontSize:12, color:"var(--ik-text2)" }}>
                  <input type="checkbox" checked={salesPending[k]} onChange={e => setSalesPending(prev => ({ ...prev, [k]: e.target.checked }))} style={{ cursor:"pointer", width:15, height:15 }} />
                  {label}
                </label>
            ))}
            </div>
            
            <label style={{ display:"flex", alignItems:"center", gap:6, cursor:"pointer", fontSize:12, color:"var(--ik-text2)", background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"8px 12px" }}>
              <input type="checkbox" checked={salesHidePmt} onChange={e => setSalesHidePmt(e.target.checked)} style={{ cursor:"pointer", width:15, height:15 }} />
              Hide PMT details
            </label>

            {!needsSelection && rows.length > 0 && (
              <button onClick={() => printSalesSummary(rowsWithCalc, visibleCols, mode, primaryVal, mode === "party" ? salesFilterBroker : salesFilterParty)} style={{ background:"var(--ik-blue)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
                🖨️ Print
              </button>
            )}
          </div>

          <div style={{ width:"100vw", marginLeft:"calc(50% - 50vw)", borderRadius:8, border:"1px solid var(--ik-border)", overflow:"hidden", padding:"0 20px", boxSizing:"border-box" }}>
            {needsSelection ? (
              <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>
                {mode === "party" ? "Select a party to view its records." : "Select a broker to view its records."}
              </div>
            ) : rows.length === 0 ? (
              <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>NO RECORDS</div>
            ) : (
              <>
                <TableVirtuoso
                  style={{ height:600 }}
                  data={rows}
                  computeItemKey={(_, rec) => rec.id}
                  components={{
                    Table: ({ children, style, ...rest }) => (
                      <table {...rest} style={{ ...style, width:"100%", fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"auto" }}>
                        {children}
                      </table>
                    ),
                    TableRow: ({ style, ...props }) => {
                      const i = props["data-index"];
                      return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
                    },
                  }}
                  fixedHeaderContent={() => (
                    <tr style={{ background:"var(--ik-panel)" }}>
                      {visibleCols.map((col, i) => (
                        <th key={col.key} style={{ padding:"8px 6px", textAlign: col.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < visibleCols.length - 1 ? "1px solid var(--ik-border)" : "none", fontSize:10 }}>
                          {col.label.toUpperCase()}
                        </th>
                      ))}
                    </tr>
                  )}
                  itemContent={(_, rec) => <SalesSummaryRow rec={rec} cols={visibleCols} />}
                />
                <div style={{ display:"flex", flexWrap:"wrap", gap:16, padding:"12px 16px", background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)", fontSize:11 }}>
                  <span style={{ color:"var(--ik-amber)", fontWeight:700, marginRight:8 }}>TOTALS ({rows.length})</span>
                  {visibleCols.filter(col => SALES_SUMMARY_TOTAL_KEYS.has(col.key)).map(col => (
                    <span key={col.key} style={{ color:"var(--ik-text2)" }}>
                      <span style={{ color:"var(--ik-muted)" }}>{col.label.toUpperCase()}:</span>{" "}
                      <strong>₹{Number(totalFor(col.key)).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</strong>
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      );
})()}
 
{selectedSalesTab === "groupbypmt" && (() => {
  const parseBankDate = (d) => {
    if (!d) return null;
    const p = String(d).split('-');
    if (p.length !== 3) return null;
    let [dd, mm, yy] = p;
    if (yy.length === 2) yy = "20" + yy;
    return new Date(parseInt(yy), parseInt(mm) - 1, parseInt(dd));
  };

  const parseRefNo = (ref) => {
    const s = String(ref || "").trim();
    const m = s.match(/^(\d+)(.*)$/);
    return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
  };

  const allBank = [...(bankingData.HDFC || []), ...(bankingData.SBI || []), ...(bankingData.VASB || [])];
  const bankByChq = new Map();
  allBank.forEach(t => { if (t.chqRef) bankByChq.set(String(t.chqRef).trim(), t); });

  const groups = {};
  salesWorkingData.forEach(bill => {
    [1, 2, 3].forEach(slot => {
      const pid = String(bill[`pmtId${slot}`] || "").trim();
      const amt = parseFloat(bill[`bankPmt${slot}`]) || 0;
      if (!pid) return;
      if (!groups[pid]) groups[pid] = [];
      groups[pid].push({ bill, slot, allocated: amt });
    });
  });

  const rawGroupList = Object.entries(groups).map(([pid, rows]) => {
    const bankTrans = bankByChq.get(pid);
    const bankAmt = bankTrans ? (parseFloat(bankTrans.depositAmt) || 0) : 0;
    const bankDate = bankTrans ? bankTrans.date : "";
    const sortedRows = [...rows].sort((a, b) => {
      const pa = parseRefNo(a.bill.refNo), pb = parseRefNo(b.bill.refNo);
      return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
    });
    return { pid, rows: sortedRows, bankAmt, bankDate };
  });

  const filteredGroupList = rawGroupList.map(g => {
    const filteredRows = g.rows.filter(r =>
      groupByPmtSelectedParties.length === 0 ||
      groupByPmtSelectedParties.includes(r.bill.partyName)
    );
    const billsTotal = filteredRows.reduce((s, r) => s + r.allocated, 0);
    return { ...g, rows: filteredRows, billsTotal, diff: billsTotal - g.bankAmt };
  }).filter(g => g.rows.length > 0);

  filteredGroupList.sort((a, b) => {
    const da = parseBankDate(a.bankDate), db = parseBankDate(b.bankDate);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return da - db;
  });

  const allParties = [...new Set(salesWorkingData.map(r => r.partyName).filter(Boolean))].sort();

  const money = (v) => "₹" + Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const th = { padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const thR = { ...th, textAlign:"right" };
  const td = { padding:"8px 10px", color:"var(--ik-text2)", fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
  const tdR = { ...td, textAlign:"right" };

  const handlePrintGroups = () => {
    if (filteredGroupList.length === 0) { showToast("Nothing to print", "error"); return; }
    const w = window.open('', '', 'height=700,width=1100');
    let html = `<style>
      @page { size: A4 landscape; margin: 8mm; }
      body { font-family: Arial, sans-serif; }
      h2 { font-size: 14px; margin: 0 0 4px; }
      .ghead { font-size: 12px; margin: 14px 0 4px; font-weight: bold; }
      table { width:100%; border-collapse: collapse; font-size: 9px; margin-bottom: 6px; }
      th, td { border: 1px solid #000; padding: 3px 5px; white-space: nowrap; }
      th { background: #eee; text-align: left; }
      .r { text-align: right; }
      .tot { font-weight: bold; background: #eee; }
    </style>`;
    html += `<h2>GROUP BY PMT — ${filteredGroupList.length} payments</h2>`;
    if (groupByPmtSelectedParties.length > 0) {
      html += `<p style="font-size:11px;margin:0 0 8px"><strong>Filtered Parties:</strong> ${groupByPmtSelectedParties.join(", ")}</p>`;
    }
    filteredGroupList.forEach(g => {
      const displayBankDate = fmtDisplayDate(g.bankDate);
      html += `<div class="ghead">PMT ${g.pid} — Bank Deposit ₹${Number(g.bankAmt).toLocaleString("en-IN",{maximumFractionDigits:2})} · ${displayBankDate || "—"} · ${g.diff === 0 ? "MATCHED" : (g.diff > 0 ? "OVER ₹"+Number(g.diff).toLocaleString("en-IN",{maximumFractionDigits:2}) : "SHORT ₹"+Number(-g.diff).toLocaleString("en-IN",{maximumFractionDigits:2}))}</div>`;
      html += `<table><thead><tr><th>Ref No</th><th>Date</th><th>Party</th><th class="r">Net Amt</th><th class="r">Slot</th><th class="r">Allocated</th><th class="r">Bank Chg</th><th class="r">Pending</th><th class="r">Days</th></tr></thead><tbody>`;
      g.rows.forEach(r => {
        const c = calculateSalesFields(r.bill);
        const displayDate = fmtDisplayDate(r.bill.date);
        html += `<tr><td>${r.bill.refNo}</td><td>${displayDate || ""}</td><td>${r.bill.partyName || ""}</td><td class="r">₹${Number(c.netAmt).toLocaleString("en-IN",{maximumFractionDigits:2})}</td><td class="r">${r.slot}</td><td class="r">₹${Number(r.allocated).toLocaleString("en-IN",{maximumFractionDigits:2})}</td><td class="r">${c.bankCharges ? "₹"+Number(c.bankCharges).toLocaleString("en-IN",{maximumFractionDigits:2}) : ""}</td><td class="r">₹${Number(c.pendingAmt).toLocaleString("en-IN",{maximumFractionDigits:2})}</td><td class="r">${c.days}</td></tr>`;
      });
      html += `<tr class="tot"><td colspan="5">TOTAL (${g.rows.length})</td><td class="r">₹${Number(g.billsTotal).toLocaleString("en-IN",{maximumFractionDigits:2})}</td><td class="r">₹${Number(g.rows.reduce((s, r) => s + (parseFloat(r.bill.bankCharges) || 0), 0)).toLocaleString("en-IN",{maximumFractionDigits:2})}</td><td colspan="2"></td></tr>`;
      html += `</tbody></table>`;
    });
    w.document.write(html); w.document.close(); w.print();
  };

  if (rawGroupList.length === 0) {
    return <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)" }}>No linked PMTs yet.</div>;
  }

  return (
    <div>
      {/* PARTY FILTER BAR */}
      <div style={{ display: "flex", gap: 16, marginBottom: 20, alignItems: "center", flexWrap: "wrap" }}>
        <MultiSelectDropdown
          options={allParties}
          selected={groupByPmtSelectedParties}
          onChange={setGroupByPmtSelectedParties}
          placeholder="Filter by Party..."
        />

        {groupByPmtSelectedParties.length > 0 && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1, alignItems: "center" }}>
            {groupByPmtSelectedParties.slice(0, 5).map((p) => (
              <span
                key={p}
                style={{
                  background: "#22c55e22",
                  border: "1px solid var(--ik-green)",
                  borderRadius: 6,
                  padding: "4px 10px",
                  fontSize: 11,
                  color: "var(--ik-green)",
                  fontWeight: 600
                }}
              >
                {p}
              </span>
            ))}
            {groupByPmtSelectedParties.length > 5 && (
              <span style={{ fontSize: 11, color: "var(--ik-muted)" }}>
                +{groupByPmtSelectedParties.length - 5} more
              </span>
            )}
            <button
              onClick={() => setGroupByPmtSelectedParties([])}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--ik-red)",
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                marginLeft: 4
              }}
            >
              Reset
            </button>
          </div>
        )}

        <button
          onClick={handlePrintGroups}
          style={{
            background: "var(--ik-blue)",
            border: "none",
            borderRadius: 8,
            padding: "9px 18px",
            color: "#fff",
            fontWeight: 700,
            fontSize: 12,
            cursor: "pointer",
            marginLeft: "auto"
          }}
        >
          🖨️ Print {groupByPmtSelectedParties.length > 0 ? "Filtered" : "All"}
        </button>
      </div>

      {filteredGroupList.length === 0 && (
        <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)" }}>No records match the selected filters.</div>
      )}

      {filteredGroupList.map(g => (
        <div key={g.pid} style={{ marginBottom:28, border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
          <div style={{ padding:"12px 16px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)", display:"flex", gap:16, alignItems:"center", flexWrap:"wrap" }}>
            <span style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:14 }}>PMT {g.pid}</span>
            <span style={{ color:"var(--ik-text2)", fontSize:12 }}>Bank Deposit <strong>{money(g.bankAmt)}</strong></span>
            <span style={{ color:"var(--ik-muted)", fontSize:12 }}>{fmtDisplayDate(g.bankDate) || "—"}</span>
            <span style={{ marginLeft:"auto", fontSize:12, fontWeight:700, color: g.diff === 0 ? "var(--ik-green)" : "var(--ik-red)" }}>
              {g.diff === 0 ? "✓ Matched" : (g.diff > 0 ? `Over ${money(g.diff)}` : `Short ${money(-g.diff)}`)}
            </span>
          </div>
          <div style={{ overflowX:"auto" }}>
            <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0, fontSize:11 }}>
              <thead>
                <tr style={{ background:"var(--ik-bg)" }}>
                  <th style={th}>Ref No</th>
                  <th style={th}>Date</th>
                  <th style={th}>Party</th>
                  <th style={thR}>Net Amt</th>
                  <th style={thR}>Slot</th>
                  <th style={thR}>Allocated</th>
                  <th style={thR}>Bank Chg</th>
                  <th style={thR}>Pending</th>
                  <th style={thR}>Days</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r, i) => {
                  const c = calculateSalesFields(r.bill);
                  return (
                    <tr key={`${g.pid}-${r.bill.id}-${r.slot}`} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                      <td style={td}>{r.bill.refNo}</td>
                      <td style={td}>{fmtDisplayDate(r.bill.date)}</td>
                      <td style={td}>{r.bill.partyName}</td>
                      <td style={tdR}>{money(c.netAmt)}</td>
                      <td style={tdR}>{r.slot}</td>
                      <td style={tdR}>{money(r.allocated)}</td>
                      <td style={tdR}>{money(c.bankCharges)}</td>
                      <td style={tdR}>{money(c.pendingAmt)}</td>
                      <td style={tdR}>{c.days}</td>
                    </tr>
                  );
                })}
                <tr style={{ background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)", fontWeight:700 }}>
                  <td style={td} colSpan={5}>TOTAL ({g.rows.length})</td>
                  <td style={tdR}>{money(g.billsTotal)}</td>
                  <td style={tdR}>{money(g.rows.reduce((s, r) => s + (parseFloat(r.bill.bankCharges) || 0), 0))}</td>
                  <td style={td} colSpan={2}></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
})()}

  </div>
)}
      {view === "data" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>DATA REGISTER</h2>
    <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center" }}>
      {/* SEARCH — disabled in summary modes until primary is selected */}
      <input
        style={{ ...inp, opacity: (summaryType === "party" && !filterParty) || (summaryType === "broker" && !filterBroker) ? 0.4 : 1 }}
        placeholder={
          summaryType === "party" && !filterParty ? "Select a party first..." :
          summaryType === "broker" && !filterBroker ? "Select a broker first..." :
          "Search..."
        }
        value={search}
        onChange={e => setSearch(e.target.value)}
        disabled={(summaryType === "party" && !filterParty) || (summaryType === "broker" && !filterBroker)}
      />

      {summaryType === "party" ? (
        <>
          <select style={inp} value={filterParty} onChange={handlePartyChange}>
            <option value="">— Select Party —</option>
            {parties.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
     <select
            style={{ ...inp, opacity: filterParty ? 1 : 0.4 }}
            value={filterBroker}
            onChange={handleBrokerChange}
            disabled={!filterParty}
          >
            <option value="">All Brokers</option>
           {hasBlankBroker && <option value="__BLANK__">(No Broker)</option>}
            {filteredBrokers.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
        </>
      ) : summaryType === "broker" ? (
        <>
          <select style={inp} value={filterBroker} onChange={handleBrokerChange}>
            <option value="">— Select Broker —</option>
            {brokers.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
     <select
            style={{ ...inp, opacity: filterBroker ? 1 : 0.4 }}
            value={filterParty}
            onChange={handlePartyChange}
            disabled={!filterBroker}
          >
            <option value="">All Parties</option>
            {hasBlankParty && <option value="__BLANK__">(No Party)</option>}
            {filteredParties.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </>
      ) : (
        <>
        <select style={inp} value={filterBroker} onChange={handleBrokerChange}><option value="">All Brokers</option>{hasBlankBroker && <option value="__BLANK__">(No Broker)</option>}{filteredBrokers.map(b => <option key={b} value={b}>{b}</option>)}</select>
          <select style={inp} value={filterParty} onChange={handlePartyChange}><option value="">All Parties</option>{filteredParties.map(p => <option key={p} value={p}>{p}</option>)}</select>
        </>
      )}

      <div style={{ display:"flex", gap:8 }}>
        <button onClick={() => { setSummaryType(summaryType === "party" ? "none" : "party"); setFilterParty(""); setFilterBroker(""); setSearch(""); }} style={{ background: summaryType === "party" ? "var(--ik-amber)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          👥 Party Summary
        </button>
        <button onClick={() => { setSummaryType(summaryType === "broker" ? "none" : "broker"); setFilterParty(""); setFilterBroker(""); setSearch(""); }} style={{ background: summaryType === "broker" ? "var(--ik-amber)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          🏢 Broker Summary
        </button>
     <button onClick={() => printTable(filtered, "DATA REGISTER")} style={{ background:"var(--ik-blue)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          🖨️ Print
        </button>
        <button onClick={exportDataCSV} style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          ⬇️ CSV
        </button>
      </div>
    </div>

    {(() => {
      const allKeys = [...new Set(filtered.flatMap(r => Object.keys(r)))];
      const alwaysShow = ["_balance"];
     const partyBaseColumns = ["refNo", "deliveryAt", "truckNo", "partyName", "brokerName", "billDate", "billNo", "rate", "billQty", "_shortage", "_halfKgQty", "_netQty", "_netAmt1", "_cdAmt", "qualityClaim", "hammali", "freight", "others", "_netAmt", "_tds", "_brokerageAmt","_finalAmt"];
      const brokerBaseColumns = ["refNo", "deliveryAt", "truckNo", "partyName", "brokerName", "billDate", "billNo", "rate", "billQty", "_shortage", "_halfKgQty", "_netQty", "_netAmt1", "_cdAmt", "qualityClaim", "hammali", "freight", "others", "_netAmt", "_tds", "_brokerageAmt","_finalAmt"];
      const summaryColumns = summaryType === "party" ? partyBaseColumns : summaryType === "broker" ? brokerBaseColumns : [];
      const isSummaryMode = summaryType !== "none";
     const columnsToUse = isSummaryMode ? summaryColumns : allKeys.filter(key => key !== "brokerageAmt" && (filtered.some(r => r[key] && String(r[key]).trim()) || alwaysShow.includes(key)));
  const visibleKeys = isSummaryMode 
    ? summaryColumns.filter(key => alwaysShow.includes(key) || filtered.some(r => r[key] && String(r[key]).trim() && String(r[key]).trim() !== "0"))
    : columnsToUse.filter(key => alwaysShow.includes(key) || filtered.some(r => r[key] && String(r[key]).trim()));
     const columnOrder = ["_bankLinked","refNo", "deliveryAt", "truckNo", "partyName", "brokerName", "billDate", "billNo", "rate", "billQty", "receiveQty", "_shortage", "halfKgValue", "gunnyWeight", "_halfKgQty", "_netQty", "_netAmt1", "cdPct", "_cdAmt", "qualityClaim", "hammali", "freight", "mandiTax", "driverExpense", "others", "_netAmt", "brokerageRate","_brokerageAmt", "_tds", "_finalAmt", "bankAmt1", "bankDate1", "bankName1", "bankAmt2", "bankDate2", "bankName2", "bankAmt3", "bankDate3", "bankName3", "_balance", "note"];
      const sortedVisibleKeys = [...visibleKeys].sort((a, b) => {
        const aIdx = columnOrder.indexOf(a);
        const bIdx = columnOrder.indexOf(b);
        return (aIdx === -1 ? 999 : aIdx) - (bIdx === -1 ? 999 : bIdx);
      });
    const finalKeys = sortedVisibleKeys.filter(k => {
        if (summaryType === "party") {
          if (k === "partyName") return false;                 // primary always hidden
          if (k === "brokerName" && filterBroker) return false; // secondary hidden only if a specific broker chosen
        }
        if (summaryType === "broker") {
          if (k === "brokerName") return false;                // primary always hidden
          if (k === "partyName" && filterParty) return false;  // secondary hidden only if a specific party chosen
        }
        return true;
      });
      const needsSelection = (summaryType === "party" && !filterParty) || (summaryType === "broker" && !filterBroker);
     
      // KEY FIX: tableLayout:"auto", NO colgroup — lets browser size dynamic columns naturally
      const DATA_TABLE_COMPONENTS = {
        Table: ({ children, style, ...rest }) => (
          <table {...rest} style={{ ...style, width:"100%", fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"auto" }}>
            {children}
          </table>
        ),
        TableRow: ({ style, ...props }) => {
          const i = props["data-index"];
          return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
        },
      };

    return (
        <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
          {needsSelection ? (
            <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>
              {summaryType === "party" ? "Select a party to view its records." : "Select a broker to view its records."}
            </div>
          ) : filtered.length > 0 ? (
            <TableVirtuoso
              style={{ height:600 }}
              data={filtered}
              computeItemKey={(_, rec) => rec.refNo}
              components={DATA_TABLE_COMPONENTS}
              fixedHeaderContent={() => (
                <tr style={{ background:"var(--ik-panel)" }}>
                  {finalKeys.map(k => (
                    <th key={k} style={{ padding:"8px 6px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight:"1px solid var(--ik-border)", fontSize:10 }}>
                      {k.replace(/([A-Z])/g, ' $1').toUpperCase()}
                    </th>
                  ))}
                </tr>
              )}
          itemContent={(_, rec) => (
                <DataTableRow
                  rec={rec}
                  visibleKeys={finalKeys}
                  fmt={fmt}
                  fmtDate={fmtDate}
                  getLinkedBankStatus={getLinkedBankStatus}
                  onToggleSpotAdat={toggleSpotAdat}
                />
              )}
            />
          ) : (
            <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>NO RECORDS</div>
          )}
          {isSummaryMode && !needsSelection && filtered.length > 0 && (
            <div style={{ display:"flex", flexWrap:"wrap", gap:16, padding:"12px 16px", background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)", fontSize:11 }}>
              <span style={{ color:"var(--ik-amber)", fontWeight:700, marginRight:8 }}>TOTALS ({filtered.length})</span>
              {finalKeys.filter(k => NUMERIC_TOTAL_KEYS.has(k)).map(k => (
                <span key={k} style={{ color:"var(--ik-text2)" }}>
                  <span style={{ color:"var(--ik-muted)" }}>{k.replace(/_/g,"").replace(/([A-Z])/g," $1").trim().toUpperCase()}:</span>{" "}
                  <strong>₹{fmt(Math.round(sumCol(filtered, k)))}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      );
    })()}
  </div>
)}
        {view === "hisab" && (
          <div>
            <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>HISAB PANA (RECEIPT)</h2>
            <HisabPana records={records} calcAll={calcAll} fmt={fmt} />
          </div>
        )}

       {view === "pmt" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>PAYMENT SUMMARY</h2>
   <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center", flexWrap:"wrap" }}>
      <input
        style={{ ...inp, opacity: (summaryType === "party" && !filterParty) || (summaryType === "broker" && !filterBroker) ? 0.4 : 1 }}
        placeholder={
          summaryType === "party" && !filterParty ? "Select a party first..." :
          summaryType === "broker" && !filterBroker ? "Select a broker first..." :
          "Search..."
        }
        value={search}
        onChange={e => setSearch(e.target.value)}
        disabled={(summaryType === "party" && !filterParty) || (summaryType === "broker" && !filterBroker)}
      />

      {summaryType === "party" ? (
        <>
          <select style={inp} value={filterParty} onChange={handlePartyChange}>
            <option value="">— Select Party —</option>
            {parties.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <select style={{ ...inp, opacity: filterParty ? 1 : 0.4 }} value={filterBroker} onChange={handleBrokerChange} disabled={!filterParty}>
            <option value="">All Brokers</option>
            {filteredBrokers.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
        </>
      ) : summaryType === "broker" ? (
        <>
          <select style={inp} value={filterBroker} onChange={handleBrokerChange}>
            <option value="">— Select Broker —</option>
            {brokers.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
          <select style={{ ...inp, opacity: filterBroker ? 1 : 0.4 }} value={filterParty} onChange={handlePartyChange} disabled={!filterBroker}>
            <option value="">All Parties</option>
            {filteredParties.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </>
      ) : (
        <>
          <select style={inp} value={filterBroker} onChange={handleBrokerChange}><option value="">All Brokers</option>{filteredBrokers.map(b => <option key={b} value={b}>{b}</option>)}</select>
          <select style={inp} value={filterParty} onChange={handlePartyChange}><option value="">All Parties</option>{filteredParties.map(p => <option key={p} value={p}>{p}</option>)}</select>
        </>
      )}

      <div style={{ display:"flex", gap:8 }}>
        <button onClick={() => { setSummaryType(summaryType === "party" ? "none" : "party"); setFilterParty(""); setFilterBroker(""); setSearch(""); }} style={{ background: summaryType === "party" ? "var(--ik-amber)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          👥 Party Summary
        </button>
        <button onClick={() => { setSummaryType(summaryType === "broker" ? "none" : "broker"); setFilterParty(""); setFilterBroker(""); setSearch(""); }} style={{ background: summaryType === "broker" ? "var(--ik-amber)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          🏢 Broker Summary
        </button>
      <button onClick={() => printPmtTable(filtered, "PAYMENT SUMMARY")} style={{ background:"var(--ik-blue)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", whiteSpace:"nowrap" }}>
          🖨️ Print
        </button>
      </div>
    </div>

    {(() => {
      const pmtColumns = ["refNo", "deliveryAt", "truckNo", "partyName", "brokerName", "billDate", "billNo", "_finalAmt", "bankAmt1", "bankDate1", "bankName1", "bankAmt2", "bankDate2", "bankName2", "bankAmt3", "bankDate3", "bankName3", "_balance"];
      const partyBasePmt = ["refNo", "deliveryAt", "truckNo", "partyName", "brokerName", "billDate", "billNo", "_finalAmt", "bankAmt1", "bankDate1", "bankName1", "bankAmt2", "bankDate2", "bankName2", "bankAmt3", "bankDate3", "bankName3", "_balance"];
      const brokerBasePmt = ["refNo", "deliveryAt", "truckNo", "partyName", "brokerName", "billDate", "billNo", "_finalAmt", "bankAmt1", "bankDate1", "bankName1", "bankAmt2", "bankDate2", "bankName2", "bankAmt3", "bankDate3", "bankName3", "_balance"];

    const columnsToUse = summaryType === "party" ? partyBasePmt : summaryType === "broker" ? brokerBasePmt : pmtColumns;
      const visibleKeys = columnsToUse.filter(key =>
        filtered.some(r => r[key] && String(r[key]).trim()) || key === "_finalAmt" || key === "_balance"
     
      ).filter(k => {
           if (summaryType === "party") {
          if (k === "partyName") return false;
          if (k === "brokerName" && filterBroker) return false;
        }
        if (summaryType === "broker") {
          if (k === "brokerName") return false;
          if (k === "partyName" && filterParty) return false;
        }
        return true;
      });
    
      const needsSelection = (summaryType === "party" && !filterParty) || (summaryType === "broker" && !filterBroker);
      const PMT_TABLE_COMPONENTS = {
        Table: ({ children, style, ...rest }) => (
          <table {...rest} style={{ ...style, width:"100%", fontSize:10, borderCollapse:"separate", borderSpacing:0, tableLayout:"auto" }}>
            {children}
          </table>
        ),
        TableRow: ({ style, ...props }) => {
          const i = props["data-index"];
          return <tr {...props} style={{ ...style, borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }} />;
        },
      };

      return (
        <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
          {needsSelection ? (
            <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>
              {summaryType === "party" ? "Select a party to view its records." : "Select a broker to view its records."}
            </div>
          ) : filtered.length > 0 ? (
            <TableVirtuoso
              style={{ height:600 }}
              data={filtered}
              computeItemKey={(_, rec) => rec.refNo}
              components={PMT_TABLE_COMPONENTS}
              fixedHeaderContent={() => (
                <tr style={{ background:"var(--ik-panel)" }}>
                  {visibleKeys.map(k => (
                    <th key={k} style={{ padding:"8px 6px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight:"1px solid var(--ik-border)", fontSize:10 }}>
                      {k.replace(/([A-Z])/g, ' $1').toUpperCase()}
                    </th>
                  ))}
                </tr>
              )}
         itemContent={(_, rec) => (
                <PmtTableRow
                  rec={rec}
                  visibleKeys={visibleKeys}
                  fmt={fmt}
                  fmtDate={fmtDate}
                />
              )}
            />
          ) : (
            <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)" }}>NO RECORDS</div>
          )}
          {summaryType !== "none" && !needsSelection && filtered.length > 0 && (
            <div style={{ display:"flex", flexWrap:"wrap", gap:16, padding:"12px 16px", background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)", fontSize:11 }}>
              <span style={{ color:"var(--ik-amber)", fontWeight:700, marginRight:8 }}>TOTALS ({filtered.length})</span>
              {visibleKeys.filter(k => PMT_TOTAL_KEYS.has(k)).map(k => (
                <span key={k} style={{ color:"var(--ik-text2)" }}>
                  <span style={{ color:"var(--ik-muted)" }}>{k.replace(/_/g,"").replace(/([A-Z])/g," $1").trim().toUpperCase()}:</span>{" "}
                  <strong>₹{fmt(Math.round(sumCol(filtered, k)))}</strong>
                </span>
              ))}
            </div>
          )}
        </div>
      );
    })()}
  </div>
)}
       {view === "manage" && (() => {
          const CONFIGS = [
            { title: "PARTIES", list: parties, setList: setParties, newItem: newParty, setNewItem: setNewParty, addFn: addParty, delFn: deleteParty },
            { title: "BROKERS", list: brokers, setList: setBrokers, newItem: newBroker, setNewItem: setNewBroker, addFn: addBroker, delFn: deleteBroker },
            { title: "DELIVERIES", list: deliveries, setList: setDeliveries, newItem: newDelivery, setNewItem: setNewDelivery, addFn: addDelivery, delFn: deleteDelivery },
            { title: "BANKS", list: banks, setList: setBanks, newItem: newBank, setNewItem: setNewBank, addFn: addBank, delFn: deleteBank }
          ];

          const renderCard = ({ title, list, setList, newItem, setNewItem, addFn, delFn }) => {
            const trimmedInput = newItem.trim();
            const exists = list.some(item => item.toLowerCase() === trimmedInput.toLowerCase());
            const suggestions = trimmedInput ? list.filter(item => item.toLowerCase().includes(trimmedInput.toLowerCase())).slice(0, 5) : [];
            const canAdd = trimmedInput && !exists;
            const isParties = title === "PARTIES";
            // Party names found in the current FY's Purchase Flash (exact match, spaces at the ends ignored)
            // Bills per party in the SELECTED FY (purchase party + Delivery At + sales working)
            const partyBillCounts = {};
            if (isParties) {
              const bump = (n) => { const k = (n || "").trim(); if (k) partyBillCounts[k] = (partyBillCounts[k] || 0) + 1; };
              records.forEach(r => { bump(r.partyName); bump(r.deliveryAt); });
              salesWorkingData.forEach(r => bump(r.partyName));
            }
            const flashPartyNames = isParties ? new Set(purchaseFlashData.map(f => (f.partyName || "").trim()).filter(Boolean)) : null;

            const handleAdd = async () => {
              if (!canAdd) {
                showToast(exists ? title.slice(0,-1) + " already exists!" : "Enter a value", "error");
                return;
              }
              if (addFn) {
                const ok = await addFn(trimmedInput);
                if (!ok) { showToast("Failed to save — check connection", "error"); return; }
              }
              setList([...list, trimmedInput]);
              setNewItem("");
              showToast(title.slice(0,-1) + " ADDED!");
            };

            return (
              <div key={title} style={sec}>
                <div style={stitle}>{title}</div>
                <div style={{ display:"flex", gap:8, marginBottom:15, position:"relative" }}>
                  <div style={{ flex:1, position:"relative" }}>
                    <input value={newItem} onChange={e => setNewItem(e.target.value)} onKeyDown={e => { if (e.key === "Enter") handleAdd(); }} style={inp} placeholder={"Add " + title.toLowerCase() + "..."} />
                    {suggestions.length > 0 && (
                      <div style={{ position:"absolute", top:"100%", left:0, right:0, background:"var(--ik-panel2)", border:"1px solid var(--ik-border2)", borderRadius:8, zIndex:1000, maxHeight:150, overflowY:"auto", marginTop:4, boxShadow:"0 4px 12px rgba(0,0,0,.3)" }}>
                        {suggestions.map(sugg => (
                          <div key={sugg} onMouseDown={() => { setNewItem(sugg); }}
                            style={{ padding:"8px 12px", cursor:"pointer", fontSize:12, color:"var(--ik-text2)", borderBottom:"1px solid var(--ik-bg)", transition:"background .1s" }}
                            onMouseEnter={e => e.target.style.background="var(--ik-border2)"}
                            onMouseLeave={e => e.target.style.background="transparent"}>
                            {sugg}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <button onClick={handleAdd} style={{ background: canAdd ? "var(--ik-green)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:"9px 12px", color:"#fff", fontWeight:700, fontSize:12, cursor: canAdd ? "pointer" : "not-allowed", whiteSpace:"nowrap", transition:"background .15s" }}>+ ADD</button>
                </div>
                <div style={{ maxHeight:250, overflowY:"auto" }}>
                {list.map(item => {
                    const panInfo = partyPans[item] || { pan: "", verified: false };
                    const isVerified = !!panInfo.verified;
                    const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

                    return (
                      <div key={item} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:8, padding:"8px 10px", background:"var(--ik-bg)", borderRadius:6, marginBottom:6 }}>
                        <span style={{ fontSize:12, color:"var(--ik-text1)", flex:1, minWidth:0, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{item}</span>
                        {isParties && (() => {
                          const total = partyBillCounts[(item || "").trim()] || 0;
                          return (
                            <span
                              style={{ fontSize:9, fontWeight:700, whiteSpace:"nowrap", flexShrink:0, borderRadius:4, padding:"2px 6px",
                                color: total ? "var(--ik-amber)" : "var(--ik-muted)", background: total ? "#f59e0b1a" : "transparent", border: `1px solid ${total ? "#f59e0b55" : "var(--ik-border)"}` }}>
                              {total} bill{total === 1 ? "" : "s"}
                            </span>
                          );
                        })()}
                        {isParties && flashPartyNames.has((item || "").trim()) && (
                          <span title="This exact name is in the current Purchase Flash" style={{ fontSize:9, fontWeight:700, color:"var(--ik-green)", background:"#22c55e1a", border:"1px solid #22c55e55", borderRadius:4, padding:"2px 6px", whiteSpace:"nowrap", flexShrink:0 }}>As per Flash</span>
                        )}

                        {isParties && (
                          <>
                            <input
                              defaultValue={panInfo.pan}
                              key={`pan-${item}-${panInfo.pan}-${isVerified}`}
                              placeholder="PAN"
                              maxLength={10}
                              disabled={isVerified}
                              onBlur={async (e) => {
                                if (isVerified) return; // locked, shouldn't fire
                                const pan = e.target.value.trim().toUpperCase();
                                if (pan === (panInfo.pan || "")) return;
                                const ok = await updatePartyPan(item, pan);
                                if (!ok) { showToast("Failed to save PAN — check connection", "error"); return; }
                                setPartyPans(prev => ({ ...prev, [item]: { ...(prev[item] || {}), pan, verified: false } }));
                                showToast(`PAN saved for ${item}`);
                              }}
                              style={{
                                width:130, background: isVerified ? "var(--ik-bg)" : "var(--ik-panel)",
                                border:"1px solid var(--ik-border)", borderRadius:4, padding:"4px 6px",
                                color: isVerified ? "var(--ik-muted)" : "var(--ik-text1)", fontSize:11,
                                textTransform:"uppercase", outline:"none", flexShrink:0,
                                cursor: isVerified ? "not-allowed" : "text"
                              }}
                            />

                            <label style={{ display:"flex", alignItems:"center", gap:4, fontSize:10, color: isVerified ? "var(--ik-green)" : "var(--ik-muted)", cursor:"pointer", flexShrink:0, whiteSpace:"nowrap" }}>
                              <input
                                type="checkbox"
                                checked={isVerified}
                                onChange={async (e) => {
                                  const wantVerified = e.target.checked;
                                  if (wantVerified) {
                                    // Gate: only allow verify if PAN is a valid 10-char PAN
                                    const currentPan = (partyPans[item]?.pan || "").trim().toUpperCase();
                                    if (!PAN_RE.test(currentPan)) {
                                      showToast("Enter a valid 10-character PAN first (e.g. ABCDE1234F)", "error");
                                      return;
                                    }
                                  }
                                  const ok = await updatePartyPanVerified(item, wantVerified);
                                  if (!ok) { showToast("Failed to save — check connection", "error"); return; }
                                  setPartyPans(prev => ({ ...prev, [item]: { ...(prev[item] || {}), verified: wantVerified } }));
                                  showToast(wantVerified ? `PAN verified & locked for ${item}` : `Unlocked ${item} for editing`);
                                }}
                                style={{ cursor:"pointer", width:13, height:13 }}
                              />
                              Verified
                            </label>
                            <label title="No TDS will be deducted on this party's purchase bills" style={{ display:"flex", alignItems:"center", gap:3, fontSize:10, color: panInfo.tdsExempt ? "var(--ik-amber)" : "var(--ik-text3)", fontWeight: panInfo.tdsExempt ? 700 : 400, cursor:"pointer", whiteSpace:"nowrap", flexShrink:0 }}>
                              <input
                                type="checkbox"
                                checked={!!panInfo.tdsExempt}
                                onChange={async (e) => {
                                  const want = e.target.checked;
                                  if (!window.confirm(want
                                    ? `Exempt "${item}" from TDS?\n\nTDS on its purchase bills in ${activeFY} will be recalculated to 0.`
                                    : `Remove TDS exemption for "${item}"?\n\nTDS on its purchase bills in ${activeFY} will be recalculated.`)) return;
                                  const ok = await updatePartyTdsExempt(item, want);
                                  if (!ok) { showToast("Failed to save — run the Supabase SQL for tds_exempt first", "error"); return; }
                                  // Update the exempt set now so the recompute below uses it
                                  if (want) TDS_EXEMPT_PARTIES.add(item.trim()); else TDS_EXEMPT_PARTIES.delete(item.trim());
                                  setPartyPans(prev => ({ ...prev, [item]: { ...(prev[item] || {}), tdsExempt: want } }));
                                  const { ok: recOk, records: newRecs } = await recomputePartiesTDS([item], records, claimRules, "changed", activeFY);
                                  setRecords(newRecs);
                                  showToast(recOk
                                    ? (want ? `${item}: TDS exempt — bills recalculated` : `${item}: TDS exemption removed — bills recalculated`)
                                    : "Saved, but TDS recalculation failed — check connection", recOk ? undefined : "error");
                                }}
                                style={{ cursor:"pointer", width:13, height:13 }}
                              />
                              TDS Exempt
                            </label>
                          </>
                        )}

                        <button onClick={async () => {
                          if (delFn) {
                            const ok = await delFn(item);
                            if (!ok) { showToast("Failed to delete — check connection", "error"); return; }
                          }
                          setList(list.filter(x => x !== item));
                          showToast(title.slice(0,-1) + " DELETED!", "error");
                        }} style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"3px 8px", color:"#fff", fontWeight:700, fontSize:11, cursor:"pointer", flexShrink:0 }}>DEL</button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          };

          const partiesCfg = CONFIGS.find(c => c.title === "PARTIES");
          const restCfgs = CONFIGS.filter(c => c.title !== "PARTIES");

          return (
            <div>
              <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>MANAGE LISTS</h2>

              {/* Parties — full width */}
              <div style={{ marginBottom:20 }}>
                {renderCard(partiesCfg)}
              </div>

              {/* Brokers, Deliveries, Banks — below */}
              <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(300px, 1fr))", gap:20 }}>
                {restCfgs.map(renderCard)}
              </div>
            </div>
          );
        })()}
      </div>

{view === "purchaseSalesReconcile" && (() => {
  // Match on a cleaned ref, so hidden spaces / case don't create false orphans
  const refKey = (v) => String(v ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().toUpperCase();
  const salesMap = new Map(salesWorkingData.map(s => [refKey(s.refNo), s]));
  const recordsMap = new Map(records.map(r => [refKey(r.refNo), r]));
  const salesByRefNo = { get: (ref) => salesMap.get(refKey(ref)), has: (ref) => salesMap.has(refKey(ref)) };
  const recordsByRefNo = { has: (ref) => recordsMap.has(refKey(ref)) };

  
  
  const parseRef = (ref) => {
    const s = String(ref || "").trim();
    const m = s.match(/^(\d+)(.*)$/);
    return m ? { num: parseInt(m[1], 10), suf: m[2].toUpperCase() } : { num: Infinity, suf: s.toUpperCase() };
  };
  const byRefNo = (getRef) => (a, b) => {
    const pa = parseRef(getRef(a)), pb = parseRef(getRef(b));
    return pa.num !== pb.num ? pa.num - pb.num : pa.suf.localeCompare(pb.suf);
  };

  const exactMatches = records.filter(r => {
    const s = salesByRefNo.get(r.refNo);
    return s && s.partyName === r.deliveryAt &&
      (!purchaseSalesSearch ||
        r.refNo.toString().includes(purchaseSalesSearch) ||
        r.deliveryAt.toLowerCase().includes(purchaseSalesSearch.toLowerCase()));
  }).map(r => ({ purchase: r, sales: salesByRefNo.get(r.refNo) }))
    .sort(byRefNo(x => x.purchase.refNo));

  const partyMismatch = records.filter(r => {
    const s = salesByRefNo.get(r.refNo);
    return s && s.partyName !== r.deliveryAt &&
      (!purchaseSalesSearch ||
        r.refNo.toString().includes(purchaseSalesSearch) ||
        r.deliveryAt.toLowerCase().includes(purchaseSalesSearch.toLowerCase()));
  }).map(r => ({ purchase: r, sales: salesByRefNo.get(r.refNo) }))
    .sort((a, b) => (a.sales.partyName || "").localeCompare(b.sales.partyName || ""));

const orphanedPurchases = records.filter(r =>
    !salesByRefNo.has(r.refNo) &&
    (!purchaseSalesSearch ||
      r.refNo.toString().includes(purchaseSalesSearch) ||
      r.deliveryAt.toLowerCase().includes(purchaseSalesSearch.toLowerCase()))
  ).sort(byRefNo(r => r.refNo));

const orphanedSales = salesWorkingData.filter(s =>
    !recordsByRefNo.has(s.refNo) &&
    !ignoredSalesParties.includes(s.partyName) &&
    (!purchaseSalesSearch ||
      s.refNo.toString().includes(purchaseSalesSearch) ||
      s.partyName.toLowerCase().includes(purchaseSalesSearch.toLowerCase()))
  ).sort(byRefNo(s => s.refNo));

  const handleLink = (refNo) => showToast(`Linked: ${refNo}`, "success");
 const handleUpdate = async (refNo, newParty) => {
  const rec = records.find(r => r.refNo === refNo);
  if (!rec) return;

  const updated = { ...rec, deliveryAt: newParty };

  const ok = await upsertRecord(updated, activeFY);
  if (!ok) { showToast("Failed to save — check connection", "error"); return; }

  setRecords(prev => prev.map(r => r.refNo === refNo ? updated : r));
  showToast(`Updated: ${refNo}`, "success");
};
  const handleIgnore = async (partyName) => {
  const ok = await addIgnoredSalesParty(partyName);
  if (!ok) { showToast("Failed to save — check connection", "error"); return; }
  setIgnoredSalesParties(prev => [...new Set([...prev, partyName])]);
  showToast(`${partyName} added to ignore list`, "success");
};
const handleUnignore = async (party) => {
  const ok = await deleteIgnoredSalesParty(party);
  if (!ok) { showToast("Failed to remove — check connection", "error"); return; }
  setIgnoredSalesParties(prev => prev.filter(p => p !== party));
  showToast(`${party} removed from ignore list`, "info");
};

  const H = (label) => (cols) => (
    <tr style={{ background:"var(--ik-panel)" }}>
      {cols.map((c, i) => (
        <th key={i} style={{ padding:"8px 6px", textAlign:c.align, color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < cols.length - 1 ? "1px solid var(--ik-border)" : "none", fontSize:9 }}>
          {c.label}
        </th>
      ))}
    </tr>
  );

  return (
    <div>
      <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>🔗 PURCHASE-SALES RECONCILE</h2>

      <div style={{ marginBottom:20 }}>
        <input style={{...inp, maxWidth:"400px"}} placeholder="Search by Ref No, Party, Delivery..." value={purchaseSalesSearch} onChange={e => setPurchaseSalesSearch(e.target.value)} />
      </div>

      {/* SUMMARY CARDS */}
      <div style={{ display:"flex", gap:20, marginBottom:30 }}>
        {[
          { label:"📋 Purchases (Data)", val:records.length, color:"var(--ik-amber)", sub:"Total entries" },
          { label:"💰 Sales",            val:salesWorkingData.length, color:"var(--ik-green)", sub:"Total entries" },
          { label:"✅ Exact Match",      val:exactMatches.length, color:"var(--ik-green)", sub:"Both refNo & party match" },
          { label:"⚠️ Party Mismatch",  val:partyMismatch.length, color:"var(--ik-amber)", sub:"RefNo matches, party doesn't" },
        ].map(({ label, val, color, sub }) => (
          <div key={label} style={{ flex:1, background:"var(--ik-panel)", borderRadius:8, padding:20, border:"1px solid var(--ik-border)" }}>
            <div style={{ fontSize:12, color:"var(--ik-muted)", fontWeight:600, marginBottom:8 }}>{label}</div>
            <div style={{ fontSize:28, fontWeight:800, color }}>{val}</div>
            <div style={{ fontSize:11, color:"var(--ik-muted)", marginTop:4 }}>{sub}</div>
          </div>
        ))}
      </div>

      {/* SECTION 1: EXACT MATCHES */}
      <div style={{ marginBottom:40 }}>
        <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:15 }}>✅ EXACT MATCH (RefNo & Party both match)</h3>
        {exactMatches.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>No exact matches found</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(exactMatches.length * 35 + 40, 600) }}
              data={exactMatches}
              computeItemKey={(_, item) => item.purchase.refNo}
              components={makeTableComponents(PS_EXACT_WIDTH)}
              fixedHeaderContent={() => (
                <tr style={{ background:"var(--ik-panel)" }}>
                  <th colSpan={5} style={{ padding:"12px 6px", textAlign:"center", color:"var(--ik-green)", fontWeight:700, borderRight:"2px solid var(--ik-border)", background:"var(--ik-bg)", fontSize:9 }}>PURCHASE (Data)</th>
                  <th colSpan={5} style={{ padding:"12px 6px", textAlign:"center", color:"var(--ik-green)", fontWeight:700, background:"var(--ik-bg)", fontSize:9 }}>SALES</th>
                </tr>
              )}
              itemContent={(_, item) => <PsExactRow item={item} onLink={handleLink} />}
            />
          </div>
        )}
      </div>

      {/* SECTION 2: PARTY MISMATCH */}
      <div style={{ marginBottom:40 }}>
        <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:15 }}>⚠️ PARTY MISMATCH (RefNo matches, party differs)</h3>
        {partyMismatch.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>✅ No party mismatches</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(partyMismatch.length * 35 + 40, 600) }}
              data={partyMismatch}
              computeItemKey={(_, item) => `mismatch-${item.purchase.refNo}`}
              components={makeTableComponents(PS_MISMATCH_WIDTH)}
              fixedHeaderContent={() => H()(PS_MISMATCH_COLS)}
              itemContent={(_, item) => <PsMismatchRow item={item} onUpdate={handleUpdate} />}
            />
          </div>
        )}
      </div>

      {/* SECTION 3: ORPHANED PURCHASES */}
      <div style={{ marginBottom:40 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:15 }}>
          <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)" }}>❌ ORPHANED PURCHASES (In Data but NOT in Sales)</h3>
          <button
            onClick={() => {
              const w = window.open('', '', 'height=600,width=800');
              let html = '<h2>ORPHANED PURCHASES</h2><table border="1" cellpadding="8" cellspacing="0" style="width:100%;border-collapse:collapse"><thead><tr style="background:#f0f0f0"><th>Ref No</th><th>Delivery At</th><th>Receive Qty</th><th>Rate</th><th>Notes</th></tr></thead><tbody>';
              orphanedPurchases.forEach(r => { html += `<tr><td>${r.refNo}</td><td>${r.deliveryAt}</td><td>${r.receiveQty}</td><td>₹${r.rate}</td><td style="height:40px"></td></tr>`; });
              html += `</tbody></table><p>Total: ${orphanedPurchases.length}</p>`;
              w.document.write(html); w.document.close(); w.print();
            }}
            style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"8px 16px", color:"#fff", fontWeight:600, fontSize:12, cursor:"pointer" }}
          >🖨️ Print</button>
        </div>
        {orphanedPurchases.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>✅ No orphaned purchases</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(orphanedPurchases.length * 35 + 40, 500) }}
              data={orphanedPurchases}
              computeItemKey={(_, rec) => rec.refNo}
              components={makeTableComponents(PS_ORPHAN_PURCHASE_WIDTH)}
              fixedHeaderContent={() => H()(PS_ORPHAN_PURCHASE_COLS)}
              itemContent={(_, rec) => <PsOrphanPurchaseRow rec={rec} />}
            />
          </div>
        )}
      </div>

      {/* SECTION 4: ORPHANED SALES */}
      <div style={{ marginBottom:40 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:15 }}>
          <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)" }}>❌ ORPHANED SALES (In Sales but NOT in Data)</h3>
          <button
            onClick={() => {
              const w = window.open('', '', 'height=600,width=800');
              let html = '<h2>ORPHANED SALES</h2><table border="1" cellpadding="8" cellspacing="0" style="width:100%;border-collapse:collapse"><thead><tr style="background:#f0f0f0"><th>Ref No</th><th>Party</th><th>Qty</th><th>Rate</th><th>Notes</th></tr></thead><tbody>';
              orphanedSales.forEach(r => { html += `<tr><td>${r.refNo}</td><td>${r.partyName}</td><td>${r.qty}</td><td>₹${r.rate}</td><td style="height:40px"></td></tr>`; });
              html += `</tbody></table><p>Total: ${orphanedSales.length}</p>`;
              w.document.write(html); w.document.close(); w.print();
            }}
            style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"8px 16px", color:"#fff", fontWeight:600, fontSize:12, cursor:"pointer" }}
          >🖨️ Print</button>
        </div>
        {orphanedSales.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>✅ No orphaned sales</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(orphanedSales.length * 35 + 40, 500) }}
              data={orphanedSales}
              computeItemKey={(_, rec) => rec.id}
              components={makeTableComponents(PS_ORPHAN_SALES_WIDTH)}
              fixedHeaderContent={() => H()(PS_ORPHAN_SALES_COLS)}
              itemContent={(_, rec) => <PsOrphanSalesRow rec={rec} onIgnore={handleIgnore} />}
            />
          </div>
        )}
      </div>

      {/* SECTION 5: IGNORED PARTIES */}
      <div>
        <h3 style={{ fontSize:14, fontWeight:700, color:"var(--ik-text2)", marginBottom:15 }}>🙈 IGNORED SALES PARTIES</h3>
        {ignoredSalesParties.length === 0 ? (
          <div style={{ padding:20, textAlign:"center", color:"var(--ik-muted)", background:"var(--ik-bg)", borderRadius:8 }}>No ignored parties</div>
        ) : (
          <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflowX:"auto" }}>
            <TableVirtuoso
              style={{ height: Math.min(ignoredSalesParties.length * 35 + 40, 400) }}
             data={[...ignoredSalesParties].sort((a, b) => a.localeCompare(b)).map(party => ({ party, count: salesWorkingData.filter(s => s.partyName === party).length }))}
              computeItemKey={(_, item) => item.party}
              components={makeTableComponents(300)}
              fixedHeaderContent={() => (
                <tr style={{ background:"var(--ik-panel)" }}>
                  {["Party Name","Sales Count","Action"].map((label, i, arr) => (
                    <th key={label} style={{ padding:"8px 6px", textAlign: i === 2 ? "center" : i === 1 ? "right" : "left", color:"var(--ik-muted)", fontWeight:700, whiteSpace:"nowrap", background:"var(--ik-panel)", borderRight: i < arr.length - 1 ? "1px solid var(--ik-border)" : "none", fontSize:9 }}>
                      {label}
                    </th>
                  ))}
                </tr>
              )}
              itemContent={(_, item) => <PsIgnoredRow party={item.party} count={item.count} onRemove={handleUnignore} />}
            />
          </div>
        )}
      </div>
    </div>
  );
})()}
{view === "claimManagement" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>📋 CLAIM MANAGEMENT</h2>
    <ClaimManagementTab claimRules={claimRules} setClaimRules={setClaimRules} activeFY={activeFY} />
  </div>
)}
      
{view === "tds" && (
  <div>
    <h2 style={{ fontSize:20, fontWeight:800, color:"var(--ik-text0)", marginBottom:20 }}>🧾 PURCHASE TDS</h2>
    <PurchaseTDSTab records={records} fmt={fmt} partyPans={partyPans} activeFY={activeFY} />
  </div>
)}

{view === "externalSourcePurchase" && (
<ExternalSourcePurchaseTab
  records={records}
  setRecords={setRecords}
  calcTDS={calcTDS}
  calcAll={calcAll}
  purchaseFlashData={purchaseFlashData}
  setPurchaseFlashData={setPurchaseFlashData}
  showToast={showToast}
  parties={parties}
  setParties={setParties}
  addBroker={addBroker}
  brokers={brokers}
  setBrokers={setBrokers}
  salesWorkingData={salesWorkingData}
  setSalesWorkingData={setSalesWorkingData}
  claimRules={claimRules}
  activeFY={activeFY}
/>
)}
  
{view === "tdsReconcile" && (
  <TDSReconcileTab 
    salesWorkingData={salesWorkingData} 
    activeFY={activeFY} 
    showToast={showToast} 
     claimRules={claimRules}
  />
)}

  {view === "freight" && (
    <FreightTab records={records} bankingData={bankingData} setBankingData={setBankingData} activeFY={activeFY} showToast={showToast} isPhone={isPhone} />
  )}

  {/* 🚚 Freight link popup (opened from the Banking tab) */}
  {freightLinkModal && (() => {
    const { trans, bank, ref } = freightLinkModal;
    const info = parseFreightNarration(trans.narration) || {};
    const payIso = frDateIso(trans.date);
    const spot = records.filter(r => (r.isSpot || r.isAdat) && r.billDate);
    const sameTruck = spot
      .filter(b => b.billDate <= payIso && (info.fullTruck ? frTruckKey(b.truckNo) === info.fullTruck : frLast4(b.truckNo) === info.last4))
      .sort((a, b) => b.billDate.localeCompare(a.billDate));
    const chosenRef = ref || (sameTruck[0] ? sameTruck[0].refNo : "");
    const chosen = spot.find(b => String(b.refNo).trim().toUpperCase() === String(chosenRef).trim().toUpperCase());
    const close = () => setFreightLinkModal(null);
    const doLink = async () => {
      if (!chosen) { showToast(`Ref No ${chosenRef || "—"} is not a SPOT/ADAT bill in ${activeFY}`, "error"); return; }
      const updated = { ...trans, freightRefNo: chosen.refNo, freightFy: activeFY, freightSkip: false };
      if (!(await updateBankTransaction(updated))) { showToast("Failed — check connection", "error"); return; }
      setBankingData(prev => ({ ...prev, [bank]: (prev[bank] || []).map(t => t.id === updated.id ? updated : t) }));
      showToast(`Freight linked to Ref No ${chosen.refNo}`);
      close();
    };
    return (
      <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.65)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999, padding:16 }} onClick={close}>
        <div onClick={e => e.stopPropagation()} style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:20, width:"100%", maxWidth:560 }}>
          <div style={{ fontSize:16, fontWeight:800, color:"var(--ik-text0)", marginBottom:6 }}>🚚 Link freight to a SPOT / ADAT bill</div>
          <div style={{ fontSize:12, color:"var(--ik-text3)", marginBottom:4 }}>{trans.date} · {bank} · <b style={{ color:"var(--ik-text0)" }}>₹{Number(trans.withdrawalAmt).toLocaleString("en-IN")}</b>{info.isAdvance ? " · ADVANCE" : ""}</div>
          <div style={{ fontSize:11, color:"var(--ik-muted)", marginBottom:14, wordBreak:"break-word" }}>{trans.narration}</div>
          <div style={{ fontSize:12, color:"var(--ik-text2)", marginBottom:8 }}>
            Truck read from narration: <b style={{ color:"var(--ik-amber)" }}>{info.fullTruck || info.last4 || "—"}</b>
            {sameTruck.length === 0 && <span style={{ color:"var(--ik-red)", marginLeft:8 }}>no SPOT/ADAT bill with this truck on/before {trans.date} — type a Ref No</span>}
          </div>
          {sameTruck.length > 0 && (
            <div style={{ display:"flex", flexDirection:"column", gap:6, marginBottom:12, maxHeight:220, overflowY:"auto" }}>
              {sameTruck.slice(0, 8).map((b, i) => {
                const sel = chosen && chosen.refNo === b.refNo;
                return (
                  <button key={b.refNo} type="button" onClick={() => setFreightLinkModal(m => ({ ...m, ref: b.refNo }))}
                    style={{ textAlign:"left", padding:"8px 10px", borderRadius:8, cursor:"pointer", fontSize:12,
                      border: `1px solid ${sel ? "var(--ik-amber)" : "var(--ik-border)"}`, background: sel ? "var(--ik-panel3)" : "var(--ik-bg)", color:"var(--ik-text1)" }}>
                    <b>Ref {b.refNo}</b> · {frShowDate(b.billDate)} · {b.partyName} · {b.truckNo}
                    <span style={{ float:"right", color:"var(--ik-muted)" }}>{frDays(b.billDate, payIso)} days{i === 0 ? " · latest" : ""}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div style={{ display:"flex", gap:8, alignItems:"center", marginBottom:16 }}>
            <span style={{ fontSize:12, color:"var(--ik-muted)" }}>Ref No</span>
            <input list="fr-modal-bills" value={chosenRef} onChange={e => setFreightLinkModal(m => ({ ...m, ref: e.target.value }))}
              style={{ ...inp, width:140 }} />
            <datalist id="fr-modal-bills">
              {spot.map(b => <option key={b.refNo} value={b.refNo}>{`${frShowDate(b.billDate)} · ${b.partyName} · ${b.truckNo}`}</option>)}
            </datalist>
            {chosen ? <span style={{ fontSize:11, color:"var(--ik-text3)" }}>{chosen.partyName}</span>
              : chosenRef ? <span style={{ fontSize:11, color:"var(--ik-red)" }}>not a SPOT/ADAT bill</span> : null}
          </div>
          <div style={{ display:"flex", gap:10 }}>
            <button type="button" onClick={doLink} disabled={!chosen}
              style={{ flex:1, background: chosen ? "var(--ik-blue)" : "var(--ik-line)", border:"none", borderRadius:8, padding:12, color:"#fff", fontWeight:700, fontSize:14, cursor: chosen ? "pointer" : "not-allowed" }}>
              LINK FREIGHT
            </button>
            <button type="button" onClick={close}
              style={{ flex:1, background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:12, color:"var(--ik-text3)", fontWeight:700, fontSize:14, cursor:"pointer" }}>
              CANCEL
            </button>
          </div>
        </div>
      </div>
    );
  })()}

  {view === "loan" && (
  <div className={isPhone ? "ik-phone-tables" : undefined} style={isPhone ? { padding:"12px 10px" } : undefined}>
    <h2 style={{ fontSize: isPhone ? 18 : 20, fontWeight:800, color:"var(--ik-text0)", marginBottom: isPhone ? 12 : 16 }}>💰 LOAN</h2>

    {/* Sub-tab navigation */}
    <div style={{ display:"flex", gap:8, marginBottom:20, flexWrap:"wrap" }}>
      {[
        { id:"manage", label:"Manage" },
        { id:"form", label:"Form" },
        { id:"loans", label:"Loans" },
        { id:"interest", label:"Interest Data" },
        { id:"brokerage", label:"Brokerage Data" },
        { id:"tds", label:"TDS Data" },
      ].map(st => (
        <button
          key={st.id}
          onClick={() => setLoanSubTab(st.id)}
          style={{
            padding: isPhone ? "9px 12px" : "9px 18px", borderRadius:8, border:"none", fontWeight:700, fontSize:13, cursor:"pointer",
            background: loanSubTab === st.id ? "var(--ik-amber)" : "var(--ik-panel)",
            color: loanSubTab === st.id ? "var(--ik-bg)" : "var(--ik-text3)"
          }}
        >
          {st.label}
        </button>
      ))}
    </div>

    {/* Sub-tab content */}
   {loanSubTab === "manage" && (() => {
      const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

      const renderList = ({ title, list, newVal, setNewVal, addFn, nameKey, delFn, panFn, verFn, form15hFn, reload }) => (
        <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:10, padding:16 }}>
          <div style={{ fontSize:13, fontWeight:700, color:"var(--ik-amber)", marginBottom:12 }}>{title}</div>
          <div style={{ display:"flex", gap:8, marginBottom:15 }}>
            <input
              value={newVal}
              onChange={e => setNewVal(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") addFn(); }}
              placeholder={`Add ${title.toLowerCase()}...`}
              style={{ flex:1, background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none" }}
            />
            <button onClick={addFn} style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"9px 16px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}>+ ADD</button>
          </div>
          <div style={{ maxHeight:400, overflowY:"auto" }}>
            {list.length === 0 ? (
              <div style={{ fontSize:11, color:"var(--ik-muted)", padding:8 }}>None yet.</div>
            ) : list.map(item => {
              const name = item[nameKey];
              const isVerified = !!item.panVerified;
              return (
                <div key={name} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 10px", background:"var(--ik-bg)", borderRadius:6, marginBottom:6 }}>
                  <span style={{ fontSize:12, color:"var(--ik-text1)", flex:1, minWidth:0, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{name}</span>
                  <input
                    key={`pan-${name}-${item.pan}-${isVerified}`}
                    defaultValue={item.pan}
                    placeholder="PAN"
                    maxLength={10}
                    disabled={isVerified}
                    onBlur={async (e) => {
                      if (isVerified) return;
                      const pan = e.target.value.trim().toUpperCase();
                      if (pan === (item.pan || "")) return;
                      const ok = await panFn(name, pan);
                      if (!ok) { showToast("Failed to save PAN", "error"); return; }
                      reload();
                      showToast(`PAN saved for ${name}`);
                    }}
                    style={{ width:130, background: isVerified ? "var(--ik-bg)" : "var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:4, padding:"4px 6px", color: isVerified ? "var(--ik-muted)" : "var(--ik-text1)", fontSize:11, textTransform:"uppercase", outline:"none", flexShrink:0, cursor: isVerified ? "not-allowed" : "text" }}
                  />
               <label style={{ display:"flex", alignItems:"center", gap:4, fontSize:10, color: isVerified ? "var(--ik-green)" : "var(--ik-muted)", cursor:"pointer", flexShrink:0, whiteSpace:"nowrap" }}>
                    <input
                      type="checkbox"
                      checked={isVerified}
                      onChange={async (e) => {
                        const want = e.target.checked;
                        if (want && !PAN_RE.test((item.pan || "").trim().toUpperCase())) {
                          showToast("Enter a valid 10-character PAN first (e.g. ABCDE1234F)", "error"); return;
                        }
                        const ok = await verFn(name, want);
                        if (!ok) { showToast("Failed to save", "error"); return; }
                        reload();
                        showToast(want ? `PAN verified & locked for ${name}` : `Unlocked ${name}`);
                      }}
                      style={{ cursor:"pointer", width:13, height:13 }}
                    />
                    Verified
                  </label>
                  {form15hFn && (
                    <label style={{ display:"flex", alignItems:"center", gap:4, fontSize:10, color: item.form15h ? "var(--ik-amber)" : "var(--ik-muted)", cursor:"pointer", flexShrink:0, whiteSpace:"nowrap" }}>
                      <input
                        type="checkbox"
                        checked={!!item.form15h}
                        onChange={async (e) => {
                          const want = e.target.checked;
                          const ok = await form15hFn(name, want);
                          if (!ok) { showToast("Failed to save", "error"); return; }
                          reload();
                          showToast(want ? `15G/15H set for ${name} — no TDS on interest` : `15G/15H removed for ${name}`);
                        }}
                        style={{ cursor:"pointer", width:13, height:13 }}
                      />
                      15G/H
                    </label>
                  )}
                  <button
                    onClick={async () => {
                       if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;
                      const ok = await delFn(name);
                      if (!ok) { showToast("Failed to delete", "error"); return; }
                      reload();
                      showToast(`${name} deleted`);
                    }}
                    style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"3px 8px", color:"#fff", fontWeight:700, fontSize:11, cursor:"pointer", flexShrink:0 }}
                  >DEL</button>
                </div>
              );
            })}
          </div>
        </div>
      );

      return (
        <div style={{ display:"grid", gridTemplateColumns: isPhone ? "minmax(0,1fr)" : "repeat(auto-fit, minmax(340px, 1fr))", gap: isPhone ? 14 : 20 }}>
         {renderList({
            title:"LOAN PARTIES", list:loanParties, newVal:newLoanParty, setNewVal:setNewLoanParty,
            addFn:addLoanPartyHandler, nameKey:"partyName",
            delFn:deleteLoanParty, panFn:updateLoanPartyPan, verFn:updateLoanPartyPanVerified,
            form15hFn:updateLoanPartyForm15h,
            reload: async () => setLoanParties(await loadLoanParties())
          })}
          {renderList({
            title:"LOAN BROKERS", list:loanBrokers, newVal:newLoanBroker, setNewVal:setNewLoanBroker,
            addFn:addLoanBrokerHandler, nameKey:"brokerName",
            delFn:deleteLoanBroker, panFn:updateLoanBrokerPan, verFn:updateLoanBrokerPanVerified,
            reload: async () => setLoanBrokers(await loadLoanBrokers())
          })}
        </div>
      );
    })()}
    {loanSubTab === "form" && (() => {
      const f = loanForm;
      const set = (k, v) => setLoanForm(prev => ({ ...prev, [k]: v }));
      const calc = calcLoan({
        principal: f.principal, interestRate: f.interestRate, brokerageRate: f.brokerageRate,
        loanType: f.loanType, months: f.months, days: f.days, noTds: is15h(f.partyName)
      });
      const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%", boxSizing:"border-box" };
      const lbl = { fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:5, display:"block" };
      const money = (n) => `₹${(n||0).toLocaleString("en-IN")}`;

      return (
        <div style={{ maxWidth:900 }}>
          <div style={{ display:"grid", gridTemplateColumns: isPhone ? "minmax(0,1fr)" : "1fr 1fr", gap: isPhone ? 12 : 16, marginBottom:20 }}>
            <div>
              <label style={lbl}>Loan Party (lender)</label>
              <select style={inp} value={f.partyName} onChange={e => set("partyName", e.target.value)}>
                <option value="">— Select —</option>
                {loanParties.map(p => <option key={p.partyName} value={p.partyName}>{p.partyName}</option>)}
              </select>
            </div>
            <div>
              <label style={lbl}>Broker</label>
              <select style={inp} value={f.brokerName} onChange={e => set("brokerName", e.target.value)}>
                <option value="">— Select —</option>
                {loanBrokers.map(b => <option key={b.brokerName} value={b.brokerName}>{b.brokerName}</option>)}
              </select>
            </div>
            <div>
              <label style={lbl}>Principal (₹)</label>
              <input style={inp} type="number" value={f.principal} onChange={e => set("principal", e.target.value)} placeholder="e.g. 10000000" />
            </div>
            <div>
              <label style={lbl}>Loan Type</label>
              <select style={inp} value={f.loanType} onChange={e => set("loanType", e.target.value)}>
                <option value="fixed">Fixed (pre-decided term)</option>
                <option value="non_fixed">Non-fixed (open, daily/30)</option>
              </select>
            </div>
            <div>
              <label style={lbl}>Interest Rate (% per month)</label>
              <input style={inp} type="number" step="0.01" value={f.interestRate} onChange={e => set("interestRate", e.target.value)} placeholder="e.g. 0.95" />
            </div>
            <div>
              <label style={lbl}>Brokerage Rate (% per month)</label>
              <input style={inp} type="number" step="0.01" value={f.brokerageRate} onChange={e => set("brokerageRate", e.target.value)} placeholder="e.g. 0.05" />
            </div>
            <div>
              <label style={lbl}>Start Date</label>
              <input style={inp} type="date" value={f.startDate} onChange={e => set("startDate", e.target.value)} />
            </div>
            {f.loanType === "fixed" ? (
              <div>
                <label style={lbl}>Term (months)</label>
                <input style={inp} type="number" step="0.01" value={f.months} onChange={e => set("months", e.target.value)} placeholder="e.g. 3" />
              </div>
            ) : (
              <div>
                <label style={lbl}>Days (for preview only)</label>
                <input style={inp} type="number" value={f.days} onChange={e => set("days", e.target.value)} placeholder="computed at settlement" />
              </div>
            )}
          </div>

          {/* LIVE BREAKDOWN — verify before saving */}
          <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-amber)", borderRadius:10, padding:16, marginBottom:20 }}>
            <div style={{ fontSize:12, fontWeight:700, color:"var(--ik-amber)", marginBottom:12 }}>CALCULATED BREAKDOWN {f.loanType === "non_fixed" ? "(preview — final at settlement)" : ""}</div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"8px 24px", fontSize:13 }}>
              <span style={{ color:"var(--ik-text3)" }}>Time factor</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{calc.timeFactor}</span>
              <span style={{ color:"var(--ik-text3)" }}>Interest</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(calc.interest)}</span>
              <span style={{ color:"var(--ik-text3)" }}>Interest TDS (10%)</span><span style={{ color:"var(--ik-red)", textAlign:"right" }}>−{money(calc.interestTDS)}</span>
              <span style={{ color:"var(--ik-text3)", fontWeight:700 }}>Net to party</span><span style={{ color:"var(--ik-green)", textAlign:"right", fontWeight:700 }}>{money(calc.netParty)}</span>
              <span style={{ color:"var(--ik-text3)" }}>Brokerage (accrues to broker)</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(calc.brokerage)}</span>
              <span style={{ color:"var(--ik-amber)", fontWeight:800, borderTop:"1px solid var(--ik-border)", paddingTop:8 }}>TOTAL COST TO YOU (interest + brokerage)</span>
              <span style={{ color:"var(--ik-amber)", textAlign:"right", fontWeight:800, borderTop:"1px solid var(--ik-border)", paddingTop:8 }}>{money(calc.interest + calc.brokerage)}</span>
            </div>
          </div>

        <button
            onClick={handleSaveLoan}
            style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"11px 24px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
          >
            SAVE LOAN
          </button>
        {/* ── RENEW EXISTING FIXED LOAN ── */}
          <div style={{ marginTop:32, paddingTop:24, borderTop:"2px solid var(--ik-border)" }}>
            <div style={{ fontSize:14, fontWeight:800, color:"var(--ik-amber)", marginBottom:16 }}>🔄 RENEW FIXED LOAN</div>
            {(() => {
              const rl = activeFixedLoans.find(l => l.id === renewLoanId);
          const rCalc = rl ? calcLoan({
                principal: rl.principal, interestRate: renewInterestRate, brokerageRate: renewBrokerageRate,
                loanType: "fixed", months: renewMonths, days: null, noTds: is15h(rl.partyName)
              }) : null;
              const renewalDueDate = calculateFixedLoanDueDate(rl?.dueDate, renewMonths);
              const rDue = renewalDueDate ? renewalDueDate.split("-").reverse().join("-") : "";
              const money = (n) => `₹${Math.round(n||0).toLocaleString("en-IN")}`;

              return (
                <div style={{ maxWidth:700 }}>
                  <div style={{ display:"grid", gridTemplateColumns: isPhone ? "minmax(0,1fr)" : "2fr 1fr", gap: isPhone ? 12 : 16, marginBottom:16 }}>
                    <div>
                      <label style={lbl}>Select Active Fixed Loan</label>
                      <select style={inp} value={renewLoanId} onChange={e => setRenewLoanId(e.target.value)}>
                        <option value="">— Select —</option>
                        {activeFixedLoans.map(l => (
                          <option key={l.id} value={l.id}>
                            {l.partyName} — {money(l.principal)} — due {l.dueDate ? l.dueDate.split("-").reverse().join("-") : "?"}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label style={lbl}>Renewal Term (months)</label>
                      <input style={inp} type="number" step="0.01" value={renewMonths} onChange={e => setRenewMonths(e.target.value)} placeholder="e.g. 2" />
                    </div>
                    <div>
                      <label style={lbl}>Interest Rate (% per month)</label>
                      <input style={inp} type="number" step="0.01" value={renewInterestRate} onChange={e => setRenewInterestRate(e.target.value)} placeholder="e.g. 0.95" />
                    </div>
                    <div>
                      <label style={lbl}>Brokerage Rate (% per month)</label>
                      <input style={inp} type="number" step="0.01" value={renewBrokerageRate} onChange={e => setRenewBrokerageRate(e.target.value)} placeholder="e.g. 0.05" />
                    </div>
                  </div>

                  {rl && parseFloat(renewMonths) > 0 && (
                    <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-amber)", borderRadius:10, padding:16, marginBottom:16 }}>
                      <div style={{ fontSize:12, fontWeight:700, color:"var(--ik-amber)", marginBottom:10 }}>RENEWAL BREAKDOWN</div>
                      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"6px 24px", fontSize:13 }}>
                        <span style={{ color:"var(--ik-text3)" }}>Interest paid on (current due date)</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{rl.dueDate ? rl.dueDate.split("-").reverse().join("-") : ""}</span>
                        <span style={{ color:"var(--ik-text3)" }}>Interest</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(rCalc.interest)}</span>
                        <span style={{ color:"var(--ik-text3)" }}>Interest TDS (10%)</span><span style={{ color:"var(--ik-red)", textAlign:"right" }}>−{money(rCalc.interestTDS)}</span>
                        <span style={{ color:"var(--ik-text3)", fontWeight:700 }}>Net to party</span><span style={{ color:"var(--ik-green)", textAlign:"right", fontWeight:700 }}>{money(rCalc.netParty)}</span>
                        <span style={{ color:"var(--ik-text3)" }}>Brokerage (accrues)</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(rCalc.brokerage)}</span>
                        <span style={{ color:"var(--ik-amber)", fontWeight:800, borderTop:"1px solid var(--ik-border)", paddingTop:6 }}>New due date</span><span style={{ color:"var(--ik-amber)", textAlign:"right", fontWeight:800, borderTop:"1px solid var(--ik-border)", paddingTop:6 }}>{rDue}</span>
                      </div>
                    </div>
                  )}

                  <button
                    onClick={handleRenewLoan}
                    style={{ background:"var(--ik-amber)", border:"none", borderRadius:8, padding:"11px 24px", color:"var(--ik-bg)", fontWeight:800, fontSize:14, cursor:"pointer" }}
                  >
                    RENEW LOAN
                  </button>
                </div>
              );
            })()}
          </div>
        </div>
      );
    })()}
   {loanSubTab === "loans" && (() => {
      const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
      const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";

      const th = { padding:"7px 10px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, fontSize:10, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const thR = { ...th, textAlign:"right" };
      const td = { padding:"6px 10px", color:"var(--ik-text2)", fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const tdR = { ...td, textAlign:"right" };

      const handleDeleteTerm = async (loan, term, isOnlyTerm) => {
        const msg = isOnlyTerm
          ? `Delete Term ${term.termNumber} — the ONLY term of this loan?\n\nThis removes the loan entirely (${loan.partyName}, ${money(loan.principal)}), its interest event, and its brokerage accrual.\n\nProceed?`
          : `Delete Term ${term.termNumber} (latest) of ${loan.partyName}'s loan?\n\nRemoves this term's interest event and brokerage accrual. The loan's due date falls back to Term ${term.termNumber - 1}.\n\nProceed?`;
        if (!window.confirm(msg)) return;

        const ok = await deleteLoanTerm(loan.id, term.termNumber);
        if (!ok) { showToast("Failed to delete — check connection", "error"); return; }

        setLoansWithTerms(await loadLoansWithTerms());
        setActiveFixedLoans(await loadActiveFixedLoans());
        setLoanInterestEvents(await loadLoanInterestEvents());
        setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());
        showToast(isOnlyTerm ? "Loan deleted" : `Term ${term.termNumber} deleted`);
      };

      const visibleLoans = loansWithTerms
        .filter(loan => (loan.loanType === "fixed") === (loanTypeTab === "fixed"))
        .filter(loan => {
          if (loanTypeTab === "fixed" || openLoanStatus === "all") return true;
          const settled = loan.status === "closed";
          return openLoanStatus === "settled" ? settled : !settled;
        })
        .map(loan => {
          const latestTermNo = loan.terms.length ? Math.max(...loan.terms.map(t => t.termNumber || 0)) : 0;
          const currentDue = loan.terms.find(t => t.termNumber === latestTermNo)?.dueDate;
          return { loan, latestTermNo, currentDue };
        });

      if (loanTypeTab === "fixed") {
        visibleLoans.sort((a, b) => {
          if (!a.currentDue) return b.currentDue ? 1 : 0;
          if (!b.currentDue) return -1;
          return a.currentDue.localeCompare(b.currentDue);
        });
      }

      // ── MONTH-WISE (Fixed only): loans grouped by the month of their CURRENT due date ──
      const showMonthWise = loanMonthWise && loanTypeTab === "fixed";
      const monthGroups = (() => {
        const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
        const num = (v) => parseFloat(v) || 0;
        const map = new Map();
        visibleLoans.forEach(item => {          // already sorted by due date
          const m = /^(\d{4})-(\d{2})/.exec(item.currentDue || "");
          const key = m ? `${m[1]}-${m[2]}` : "9999-99";
          if (!map.has(key)) map.set(key, { key, label: m ? `${MON[parseInt(m[2], 10) - 1]} ${m[1]}` : "No due date", items: [], principal: 0, interest: 0, tds: 0, net: 0, brokerage: 0 });
          const g = map.get(key);
          const dueTerm = item.loan.terms.find(t => t.termNumber === item.latestTermNo) || {};
          g.items.push(item);
          g.principal += num(item.loan.principal);
          g.interest += num(dueTerm.interestAmt); g.tds += num(dueTerm.interestTds);
          g.net += num(dueTerm.netParty); g.brokerage += num(dueTerm.brokerage);
        });
        return [...map.values()].sort((x, y) => x.key.localeCompare(y.key));
      })();
      // ── ACCRUED as of today for unsettled open loans — same maths as the 💸 Pay popup ──
      const todayIso = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
      const accruedToday = (loan) => {
        let days = 0;
        if (loan.startDate) {
          const d = Math.round((new Date(todayIso) - new Date(loan.startDate)) / 86400000);
          days = d > 0 ? d : 0;
        }
        const c = calcLoan({
          principal: loan.principal, interestRate: loan.interestRate, brokerageRate: loan.brokerageRate,
          loanType: "non_fixed", months: null, days, noTds: is15h(loan.partyName)
        });
        return { termDays: days, interestAmt: c.interest, interestTds: c.interestTDS, netParty: c.netParty, brokerage: c.brokerage };
      };
      // Figures to show/total for an open loan: settled → saved settlement; unsettled → accrued today
      const openFigures = (loan) => loan.status === "closed" ? (loan.terms[0] || null) : accruedToday(loan);

      // ── SIMPLE open list: one row per loan, A–Z by party ──
      const showOpenSimple = loanTypeTab === "open" && openLoanSimple;
      const asOfShort = (() => { const [y, m, d] = todayIso.split("-"); return `${d}-${m}-${y.slice(2)}`; })();
      const openSimpleRows = !showOpenSimple ? [] : visibleLoans
        .map(({ loan }) => ({ loan, f: openFigures(loan) || {} }))
        .sort((a, b) => (a.loan.partyName || "").localeCompare(b.loan.partyName || "") || String(a.loan.startDate || "").localeCompare(String(b.loan.startDate || "")));
      const openSimpleTotal = openSimpleRows.reduce((t, { loan, f }) => ({
        principal: t.principal + (parseFloat(loan.principal) || 0),
        interest: t.interest + (parseFloat(f.interestAmt) || 0),
        tds: t.tds + (parseFloat(f.interestTds) || 0),
        net: t.net + (parseFloat(f.netParty) || 0)
      }), { principal: 0, interest: 0, tds: 0, net: 0 });
      const openHasUnsettled = openSimpleRows.some(({ loan }) => loan.status !== "closed");

      // ── PARTY groups: Open tab, Unsettled or Settled filter ──
      const showPartyGroups = loanTypeTab === "open" && openLoanStatus !== "all";
      const partyGroups = (() => {
        if (!showPartyGroups) return [];
        const num = (v) => parseFloat(v) || 0;
        const map = new Map();
        visibleLoans.forEach(item => {
          const name = item.loan.partyName || "(No party)";
          if (!map.has(name)) map.set(name, { name, items: [], principal: 0, interest: 0, tds: 0, net: 0, brokerage: 0 });
          const g = map.get(name);
          g.items.push(item);
          g.principal += num(item.loan.principal);
          const st = openFigures(item.loan);
          if (st) { g.interest += num(st.interestAmt); g.tds += num(st.interestTds); g.net += num(st.netParty); g.brokerage += num(st.brokerage); }
        });
        const groups = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
        groups.forEach(g => g.items.sort((a, b) => String(a.loan.startDate || "").localeCompare(String(b.loan.startDate || ""))));
        return groups;
      })();

      // Which month is shown: picked month, else this month (or the next month that has dues)
      const nowKey = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; })();
      const pickedMonth = (() => {
        if (loanMonthPick === "all") return "all";
        if (loanMonthPick && monthGroups.some(g => g.key === loanMonthPick)) return loanMonthPick;
        const next = monthGroups.find(g => g.key >= nowKey) || monthGroups[monthGroups.length - 1];
        return next ? next.key : "all";
      })();
      const shownGroups = pickedMonth === "all" ? monthGroups : monthGroups.filter(g => g.key === pickedMonth);

      // ── PRINT: the loans on screen (Fixed or Open), with per-loan and grand totals ──
      const printLoans = () => {
        const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const num = (v) => parseFloat(v) || 0;
        const isFixedTab = loanTypeTab === "fixed";
        const grand = { principal: 0, interest: 0, tds: 0, net: 0, brokerage: 0 };
        let body = "";

        const monthOf = (d) => { const m = /^(\d{4})-(\d{2})/.exec(d || ""); return m ? `${m[1]}-${m[2]}` : "9999-99"; };
        let lastMonth = null;
        const printList = showMonthWise && pickedMonth !== "all"
          ? visibleLoans.filter(({ currentDue }) => monthOf(currentDue) === pickedMonth)
          : visibleLoans;
        let lastParty = null;
        const orderedPrintList = showPartyGroups ? partyGroups.flatMap(g => g.items) : printList;
        orderedPrintList.forEach(({ loan, currentDue }) => {
          if (showPartyGroups && (loan.partyName || "(No party)") !== lastParty) {
            lastParty = loan.partyName || "(No party)";
            const g = partyGroups.find(x => x.name === lastParty);
            body += `<div class="mhead">${esc(g.name)} — ${g.items.length} loan${g.items.length === 1 ? "" : "s"} &nbsp;|&nbsp; Principal ${money(g.principal)}${openLoanStatus === "unsettled" ? ` &nbsp;|&nbsp; As of ${fmtDate(todayIso)}:` : ""} &nbsp;|&nbsp; Interest ${money(g.interest)} &nbsp;|&nbsp; TDS ${money(g.tds)} &nbsp;|&nbsp; Net ${money(g.net)} &nbsp;|&nbsp; Brokerage ${money(g.brokerage)}</div>`;
          }
          if (showMonthWise && monthOf(currentDue) !== lastMonth) {
            lastMonth = monthOf(currentDue);
            const g = monthGroups.find(x => x.key === lastMonth);
            body += `<div class="mhead">${esc(g.label)} — ${g.items.length} loan${g.items.length === 1 ? "" : "s"} due &nbsp;|&nbsp; Principal ${money(g.principal)} &nbsp;|&nbsp; Interest ${money(g.interest)} &nbsp;|&nbsp; TDS ${money(g.tds)} &nbsp;|&nbsp; Net ${money(g.net)} &nbsp;|&nbsp; Brokerage ${money(g.brokerage)} &nbsp;|&nbsp; Principal + Net ${money(g.principal + g.net)}</div>`;
          }
          grand.principal += num(loan.principal);
          body += `<div class="lhead">${esc(loan.partyName)} &nbsp;·&nbsp; Broker: ${esc(loan.brokerName)} &nbsp;·&nbsp; Principal ${money(loan.principal)} &nbsp;·&nbsp; Int ${esc(loan.interestRate)}% · Brok ${esc(loan.brokerageRate)}%${isFixedTab && currentDue ? ` &nbsp;·&nbsp; Current due: ${fmtDate(currentDue)}` : ""}</div>`;

          if (isFixedTab) {
            const sub = { interest: 0, tds: 0, net: 0, brokerage: 0 };
            body += `<table><thead><tr><th>Term</th><th>Start</th><th>Due</th><th class="r">Months</th><th class="r">Interest</th><th class="r">TDS</th><th class="r">Net</th><th class="r">Brokerage</th></tr></thead><tbody>`;
            loan.terms.forEach(t => {
              sub.interest += num(t.interestAmt); sub.tds += num(t.interestTds); sub.net += num(t.netParty); sub.brokerage += num(t.brokerage);
              body += `<tr><td>Term ${esc(t.termNumber)}</td><td>${fmtDate(t.startDate)}</td><td>${fmtDate(t.dueDate)}</td><td class="r">${esc(t.months)}</td><td class="r">${money(t.interestAmt)}</td><td class="r">${money(t.interestTds)}</td><td class="r">${money(t.netParty)}</td><td class="r">${money(t.brokerage)}</td></tr>`;
            });
            body += `<tr class="tot"><td colspan="4">TOTAL (${loan.terms.length} term${loan.terms.length === 1 ? "" : "s"})</td><td class="r">${money(sub.interest)}</td><td class="r">${money(sub.tds)}</td><td class="r">${money(sub.net)}</td><td class="r">${money(sub.brokerage)}</td></tr></tbody></table>`;
            grand.interest += sub.interest; grand.tds += sub.tds; grand.net += sub.net; grand.brokerage += sub.brokerage;
          } else {
            const settled = loan.status === "closed";
            const st = openFigures(loan);
            const has = !!st;
            body += `<table><thead><tr><th>Status</th><th>Start</th><th>Settled</th><th class="r">Days</th><th class="r">Interest</th><th class="r">TDS</th><th class="r">Net</th><th class="r">Brokerage</th></tr></thead><tbody>`;
            body += `<tr><td>${settled ? "SETTLED" : "ACTIVE"}</td><td>${fmtDate(loan.startDate)}</td><td>${settled ? (has ? fmtDate(st.dueDate) : "—") : `Today ${fmtDate(todayIso)}`}</td><td class="r">${has && st.termDays != null ? esc(st.termDays) : "—"}</td><td class="r">${has ? money(st.interestAmt) : "—"}</td><td class="r">${has ? money(st.interestTds) : "—"}</td><td class="r">${has ? money(st.netParty) : "—"}</td><td class="r">${has ? money(st.brokerage) : "—"}</td></tr></tbody></table>`;
            if (has) { grand.interest += num(st.interestAmt); grand.tds += num(st.interestTds); grand.net += num(st.netParty); grand.brokerage += num(st.brokerage); }
          }
        });

        const activeCount = isFixedTab ? 0 : visibleLoans.filter(({ loan }) => loan.status !== "closed").length;
        const grandHtml = `<table class="grand"><thead><tr><th>GRAND TOTAL — ${printList.length} loan${printList.length === 1 ? "" : "s"}</th><th class="r">Principal</th><th class="r">Interest</th><th class="r">TDS</th><th class="r">Net</th><th class="r">Brokerage</th></tr></thead><tbody><tr class="tot"><td>${isFixedTab ? "All terms" : (activeCount ? `Active loans: interest & brokerage as of ${fmtDate(todayIso)}` : "Settled loans")}</td><td class="r">${money(grand.principal)}</td><td class="r">${money(grand.interest)}</td><td class="r">${money(grand.tds)}</td><td class="r">${money(grand.net)}</td><td class="r">${money(grand.brokerage)}</td></tr></tbody></table>`;

        // Simple open-loan print: one row per loan, A–Z, totals at bottom
        if (showOpenSimple) {
          body = openHasUnsettled ? `<div class="lhead">Interest calculated as of ${asOfShort}</div>` : "";
          body += `<table><thead><tr><th>Date</th><th class="r">Days</th><th>Party</th><th>Broker</th><th class="r">Principal</th><th class="r">Interest</th><th class="r">TDS</th><th class="r">Net</th></tr></thead><tbody>`;
          openSimpleRows.forEach(({ loan, f }) => {
            body += `<tr><td>${fmtDate(loan.startDate)}</td><td class="r">${f.termDays ?? ""}</td><td>${esc(loan.partyName)}${loan.status === "closed" && openLoanStatus === "all" ? " (settled)" : ""}</td><td>${esc(loan.brokerName)}</td><td class="r">${money(loan.principal)}</td><td class="r">${money(f.interestAmt)}</td><td class="r">${money(f.interestTds)}</td><td class="r">${money(f.netParty)}</td></tr>`;
          });
          body += `<tr class="tot"><td colspan="4">TOTAL (${openSimpleRows.length} loan${openSimpleRows.length === 1 ? "" : "s"})</td><td class="r">${money(openSimpleTotal.principal)}</td><td class="r">${money(openSimpleTotal.interest)}</td><td class="r">${money(openSimpleTotal.tds)}</td><td class="r">${money(openSimpleTotal.net)}</td></tr></tbody></table>`;
        }

        // Simple month-wise print: Due Date, Party, Broker, Principal per month
        if (showMonthWise && loanMonthSimple) {
          const groups = pickedMonth === "all" ? monthGroups : monthGroups.filter(g => g.key === pickedMonth);
          body = "";
          let allPrincipal = 0, allCount = 0;
          groups.forEach(g => {
            allPrincipal += g.principal; allCount += g.items.length;
            body += `<div class="mhead">${esc(g.label)} — ${g.items.length} loan${g.items.length === 1 ? "" : "s"} due</div>`;
            body += `<table><thead><tr><th>Due Date</th><th>Party</th><th>Broker</th><th class="r">Principal</th></tr></thead><tbody>`;
            g.items.forEach(({ loan, currentDue }) => {
              body += `<tr><td>${fmtDate(currentDue)}</td><td>${esc(loan.partyName)}</td><td>${esc(loan.brokerName)}</td><td class="r">${money(loan.principal)}</td></tr>`;
            });
            body += `<tr class="tot"><td colspan="3">TOTAL</td><td class="r">${money(g.principal)}</td></tr></tbody></table>`;
          });
          if (groups.length > 1) body += `<table class="grand"><tbody><tr class="tot"><td>GRAND TOTAL — ${allCount} loans</td><td class="r">${money(allPrincipal)}</td></tr></tbody></table>`;
        }

        const w = window.open("", "", "height=700,width=1100");
        if (!w) { showToast("Pop-up blocked — allow pop-ups to print", "error"); return; }
        w.document.write(`<html><head><title>${isFixedTab ? "Fixed" : "Open"} Loans</title><style>
          body { font-family: Arial, sans-serif; font-size: 11px; color: #000; margin: 16px; }
          h2 { margin: 0 0 4px; font-size: 16px; }
          .sub { margin: 0 0 12px; font-size: 10px; color: #444; }
          .lhead { font-weight: bold; font-size: 12px; margin: 14px 0 4px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 6px; page-break-inside: avoid; }
          th, td { border: 1px solid #999; padding: 4px 6px; white-space: nowrap; }
          th { background: #eee; text-align: left; }
          .r { text-align: right; }
          .tot { font-weight: bold; background: #eee; }
          .grand { margin-top: 18px; }
          .mhead { margin: 22px 0 2px; padding: 6px 8px; background: #000; color: #fff; font-weight: bold; font-size: 12px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .grand th { background: #ddd; }
        </style></head><body>
          <h2>${isFixedTab ? "FIXED" : "OPEN"} LOANS${showMonthWise ? " — MONTH-WISE (by due date)" : ""}${!isFixedTab && openLoanStatus !== "all" ? ` — ${openLoanStatus.toUpperCase()}` : ""}</h2>
          <div class="sub">Printed ${new Date().toLocaleDateString("en-IN")}</div>
          ${body}
          ${(showMonthWise && loanMonthSimple) || showOpenSimple ? "" : grandHtml}
        </body></html>`);
        w.document.close(); w.focus(); w.print();
      };

      return (
        <div>
          <div role="group" aria-label="Loan type" style={{ display:"flex", gap:8, marginBottom:16, flexWrap:"wrap", alignItems:"center" }}>
            {[
              { id:"fixed", label:"Fixed" },
              { id:"open", label:"Open" },
            ].map(({ id, label }) => {
              const selected = loanTypeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setLoanTypeTab(id)}
                  style={{
                    padding:"7px 14px", borderRadius:8, border:"1px solid var(--ik-border)",
                    fontWeight:700, fontSize:12, cursor:"pointer",
                    background:selected ? "var(--ik-amber)" : "var(--ik-panel)",
                    color:selected ? "var(--ik-bg)" : "var(--ik-text3)",
                  }}
                >
                  {label}
                </button>
              );
            })}
            {loanTypeTab === "fixed" && (
              <button
                type="button"
                aria-pressed={loanMonthWise}
                onClick={() => setLoanMonthWise(v => !v)}
                style={{ display:"flex", alignItems:"center", gap:8, padding:"7px 14px", borderRadius:8, border:"1px solid var(--ik-border)", fontWeight:700, fontSize:12, cursor:"pointer", background:"var(--ik-panel)", color: loanMonthWise ? "var(--ik-amber)" : "var(--ik-text3)" }}
              >
                <span style={{ width:30, height:16, borderRadius:8, background: loanMonthWise ? "var(--ik-amber)" : "var(--ik-line)", position:"relative", transition:"background .15s" }}>
                  <span style={{ position:"absolute", top:2, left: loanMonthWise ? 16 : 2, width:12, height:12, borderRadius:6, background:"#fff", transition:"left .15s" }} />
                </span>
                Month-wise
              </button>
            )}
            {loanTypeTab === "open" && (
              <div role="group" aria-label="Open loan status" style={{ display:"flex", border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                {[{ id:"all", label:"All" }, { id:"unsettled", label:"Unsettled" }, { id:"settled", label:"Settled" }].map(o => (
                  <button key={o.id} type="button" aria-pressed={openLoanStatus === o.id} onClick={() => setOpenLoanStatus(o.id)}
                    style={{ padding:"7px 12px", border:"none", fontWeight:700, fontSize:12, cursor:"pointer", background: openLoanStatus === o.id ? "var(--ik-amber)" : "var(--ik-panel)", color: openLoanStatus === o.id ? "var(--ik-bg)" : "var(--ik-text3)" }}>
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {loanTypeTab === "open" && (
              <div role="group" aria-label="Open loans view" style={{ display:"flex", border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                {[{ id:true, label:"Simple" }, { id:false, label:"Detailed" }].map(o => (
                  <button key={o.label} type="button" aria-pressed={openLoanSimple === o.id} onClick={() => setOpenLoanSimple(o.id)}
                    style={{ padding:"7px 12px", border:"none", fontWeight:700, fontSize:12, cursor:"pointer", background: openLoanSimple === o.id ? "var(--ik-amber)" : "var(--ik-panel)", color: openLoanSimple === o.id ? "var(--ik-bg)" : "var(--ik-text3)" }}>
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {showMonthWise && monthGroups.length > 0 && (
              <select
                value={pickedMonth}
                onChange={e => setLoanMonthPick(e.target.value)}
                style={{ padding:"7px 10px", borderRadius:8, border:"1px solid var(--ik-amber)", background:"var(--ik-panel)", color:"var(--ik-amber)", fontWeight:700, fontSize:12, cursor:"pointer" }}
              >
                {monthGroups.map(g => (
                  <option key={g.key} value={g.key}>{g.label} ({g.items.length})</option>
                ))}
                <option value="all">All months</option>
              </select>
            )}
            {showMonthWise && monthGroups.length > 0 && (
              <div role="group" aria-label="Month-wise view" style={{ display:"flex", border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                {[{ id:false, label:"Detailed" }, { id:true, label:"Simple" }].map(o => (
                  <button key={o.label} type="button" aria-pressed={loanMonthSimple === o.id} onClick={() => setLoanMonthSimple(o.id)}
                    style={{ padding:"7px 12px", border:"none", fontWeight:700, fontSize:12, cursor:"pointer", background: loanMonthSimple === o.id ? "var(--ik-amber)" : "var(--ik-panel)", color: loanMonthSimple === o.id ? "var(--ik-bg)" : "var(--ik-text3)" }}>
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {visibleLoans.length > 0 && (
              <button
                type="button"
                onClick={printLoans}
                style={{ marginLeft:"auto", padding:"7px 14px", borderRadius:8, border:"none", fontWeight:700, fontSize:12, cursor:"pointer", background:"var(--ik-blue)", color:"#fff" }}
              >
                🖨️ Print {loanTypeTab === "fixed" ? "Fixed" : "Open"} Loans
              </button>
            )}
          </div>
          {visibleLoans.length === 0 && (
            <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)" }}>
              {loanTypeTab === "fixed" ? "No fixed loans yet."
                : openLoanStatus === "settled" ? "No settled open loans."
                : openLoanStatus === "unsettled" ? "No unsettled open loans."
                : "No open loans yet."}
            </div>
          )}
          {(() => {
          const renderLoanCard = ({ loan, latestTermNo, currentDue }) => {
            const isFixed = loan.loanType === "fixed";

            return (
              <div key={loan.id} style={{ marginBottom:24, border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                {/* LOAN HEADER */}
                <div style={{ padding:"12px 16px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)", display:"flex", gap:16, alignItems:"center", flexWrap:"wrap" }}>
                  <span style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:14 }}>{loan.partyName}</span>
                  <span style={{ fontSize:12, color:"var(--ik-text3)" }}>Broker: {loan.brokerName}</span>
                  <span style={{ fontSize:12, color:"var(--ik-text2)" }}>Principal <strong>{money(loan.principal)}</strong></span>
                  <span style={{ fontSize:11, color:"var(--ik-muted)" }}>Int {loan.interestRate}% · Brok {loan.brokerageRate}%</span>
                  <span style={{ fontSize:11, padding:"2px 8px", borderRadius:4, background: isFixed ? "#3b82f622" : "#64748b22", color: isFixed ? "var(--ik-sky)" : "var(--ik-text3)", fontWeight:700 }}>
                    {isFixed ? "FIXED" : "OPEN"}
                  </span>
                  {isFixed && currentDue && (
                    <span style={{ marginLeft:"auto", fontSize:12, color:"var(--ik-amber)", fontWeight:700 }}>Current due: {fmtDate(currentDue)}</span>
                  )}
                </div>

                {/* TERM CHAIN (fixed only) */}
                {isFixed ? (
                  loan.terms.length === 0 ? (
                    <div style={{ padding:16, textAlign:"center", color:"var(--ik-muted)", fontSize:12 }}>No terms — anomalous. (A fixed loan should have Term 1.)</div>
                  ) : (
                    <div style={{ overflowX:"auto" }}>
                      <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                        <thead>
                          <tr style={{ background:"var(--ik-bg)" }}>
                            <th style={th}>Term</th>
                            <th style={th}>Start</th>
                            <th style={th}>Due</th>
                            <th style={thR}>Months</th>
                            <th style={thR}>Interest</th>
                            <th style={thR}>TDS</th>
                            <th style={thR}>Net</th>
                            <th style={thR}>Brokerage</th>
                            <th style={{ ...th, textAlign:"center", borderRight:"none" }}>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {loan.terms.map((t, i) => {
                            const isLatest = t.termNumber === latestTermNo;
                            const isOnly = loan.terms.length === 1;
                            return (
                              <tr key={t.id} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                                <td style={{ ...td, fontWeight:700, color:"var(--ik-amber)" }}>Term {t.termNumber}</td>
                                <td style={td}>{fmtDate(t.startDate)}</td>
                                <td style={td}>{fmtDate(t.dueDate)}</td>
                                <td style={tdR}>{t.months}</td>
                                <td style={tdR}>{money(t.interestAmt)}</td>
                                <td style={{ ...tdR, color:"var(--ik-red)" }}>{money(t.interestTds)}</td>
                                <td style={{ ...tdR, color:"var(--ik-green)" }}>{money(t.netParty)}</td>
                                <td style={tdR}>{money(t.brokerage)}</td>
                                <td style={{ ...td, textAlign:"center", borderRight:"none" }}>
                                  {isLatest ? (
                                    <button onClick={() => handleDeleteTerm(loan, t, isOnly)}
                                      style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 10px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}>
                                      {isOnly ? "Delete Loan" : "Delete Term"}
                                    </button>
                                  ) : (
                                    <span style={{ fontSize:9, color:"var(--ik-line)" }}>—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )
              ) : (() => {
                  const settled = loan.status === "closed";
                  const s = settled ? loan.terms[0] : accruedToday(loan); // settlement event, or accrued as of today

                  return (
                    <div style={{ overflowX:"auto" }}>
                      <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                        <thead>
                          <tr style={{ background:"var(--ik-bg)" }}>
                            <th style={th}>Status</th>
                            <th style={th}>Start</th>
                            <th style={th}>Settled</th>
                            <th style={thR}>Days</th>
                            <th style={thR}>Interest</th>
                            <th style={thR}>TDS</th>
                            <th style={thR}>Net</th>
                            <th style={thR}>Brokerage</th>
                            <th style={{ ...th, textAlign:"center", borderRight:"none" }}>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr style={{ background:"var(--ik-bg)", borderBottom:"1px solid var(--ik-border)" }}>
                            <td style={{ ...td, fontWeight:700, color: settled ? "var(--ik-green)" : "var(--ik-amber)" }}>
                              {settled ? "SETTLED" : "ACTIVE"}
                            </td>
                            <td style={td}>{fmtDate(loan.startDate)}</td>
                            <td style={{ ...td, color: settled ? "var(--ik-text2)" : "var(--ik-muted)", fontStyle: settled ? "normal" : "italic" }}>{settled ? (s ? fmtDate(s.dueDate) : "—") : `Today ${fmtDate(todayIso)}`}</td>
                            <td style={tdR}>{s && s.termDays != null ? s.termDays : "—"}</td>
                            <td style={{ ...tdR, fontStyle: settled ? "normal" : "italic" }}>{s ? money(s.interestAmt) : "—"}</td>
                            <td style={{ ...tdR, color:"var(--ik-red)", fontStyle: settled ? "normal" : "italic" }}>{s ? money(s.interestTds) : "—"}</td>
                            <td style={{ ...tdR, color:"var(--ik-green)", fontStyle: settled ? "normal" : "italic" }}>{s ? money(s.netParty) : "—"}</td>
                            <td style={{ ...tdR, fontStyle: settled ? "normal" : "italic" }}>{s ? money(s.brokerage) : "—"}</td>
                            <td style={{ ...td, textAlign:"center", borderRight:"none" }}>
                              <div style={{ display:"flex", gap:6, justifyContent:"center" }}>
                                {!settled && (
                                  <button
                                    onClick={() => {
                                      const today = new Date().toISOString().slice(0, 10);
                                      setNonFixedPayModal({ loan, settlementDate: today });
                                    }}
                                    style={{ background:"var(--ik-green)", border:"none", borderRadius:4, padding:"4px 12px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}
                                  >
                                    💸 Pay
                                  </button>
                                )}
                                <button
                                  onClick={async () => {
                                    const msg = settled
                                      ? `Delete this SETTLED non-fixed loan (${loan.partyName}, ${money(loan.principal)})?\n\nRemoves the loan, its interest event, and brokerage accrual.\n\nProceed?`
                                      : `Delete this non-fixed loan (${loan.partyName}, ${money(loan.principal)})?\n\nProceed?`;
                                    if (!window.confirm(msg)) return;
                                    const ok = await deleteNonFixedLoan(loan.id);
                                    if (!ok) { showToast("Failed to delete — check connection", "error"); return; }
                                    setLoansWithTerms(await loadLoansWithTerms());
                                    setLoanInterestEvents(await loadLoanInterestEvents());
                                    setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());
                                    showToast("Non-fixed loan deleted");
                                  }}
                                  style={{ background:"var(--ik-red)", border:"none", borderRadius:4, padding:"4px 12px", color:"#fff", fontWeight:700, fontSize:10, cursor:"pointer" }}
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </div>
            );
          };

          if (showOpenSimple) {
            if (openSimpleRows.length === 0) return null;
            const T = openSimpleTotal;
            const tot = { ...tdR, fontWeight:800, borderTop:"2px solid var(--ik-amber)" };
            return (
              <div style={{ border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                {openHasUnsettled && (
                  <div style={{ padding:"10px 16px", background:"var(--ik-panel3)", borderBottom:"1px solid var(--ik-amber)", fontWeight:800, color:"var(--ik-amber)", fontSize:13 }}>
                    Interest Calculated as of {asOfShort}
                  </div>
                )}
                <div style={{ overflowX:"auto" }}>
                  <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                    <thead>
                      <tr style={{ background:"var(--ik-bg)" }}>
                        <th style={th}>Date</th>
                        <th style={thR}>Days</th>
                        <th style={th}>Party</th>
                        <th style={th}>Broker</th>
                        <th style={thR}>Principal</th>
                        <th style={thR}>Interest</th>
                        <th style={thR}>TDS</th>
                        <th style={{ ...thR, borderRight:"none" }}>Net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {openSimpleRows.map(({ loan, f }, i) => (
                        <tr key={loan.id} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }}>
                          <td style={td}>{fmtDate(loan.startDate)}</td>
                          <td style={tdR}>{f.termDays ?? ""}</td>
                          <td style={td}>
                            {loan.partyName}
                            {loan.status === "closed" && openLoanStatus === "all" && <span style={{ marginLeft:6, fontSize:9, color:"var(--ik-green)", fontWeight:700 }}>SETTLED</span>}
                          </td>
                          <td style={td}>{loan.brokerName}</td>
                          <td style={tdR}>{money(loan.principal)}</td>
                          <td style={tdR}>{money(f.interestAmt)}</td>
                          <td style={{ ...tdR, color:"var(--ik-red)" }}>{money(f.interestTds)}</td>
                          <td style={{ ...tdR, color:"var(--ik-green)", borderRight:"none" }}>{money(f.netParty)}</td>
                        </tr>
                      ))}
                      <tr style={{ background:"var(--ik-panel)" }}>
                        <td style={{ ...td, fontWeight:800, color:"var(--ik-amber)", borderTop:"2px solid var(--ik-amber)" }} colSpan={4}>TOTAL ({openSimpleRows.length} loan{openSimpleRows.length === 1 ? "" : "s"})</td>
                        <td style={{ ...tot, color:"var(--ik-amber)" }}>{money(T.principal)}</td>
                        <td style={tot}>{money(T.interest)}</td>
                        <td style={{ ...tot, color:"var(--ik-red)" }}>{money(T.tds)}</td>
                        <td style={{ ...tot, color:"var(--ik-green)", borderRight:"none" }}>{money(T.net)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            );
          }

          if (showPartyGroups) {
            const T = partyGroups.reduce((t, g) => ({
              count: t.count + g.items.length, principal: t.principal + g.principal, interest: t.interest + g.interest,
              tds: t.tds + g.tds, net: t.net + g.net, brokerage: t.brokerage + g.brokerage
            }), { count: 0, principal: 0, interest: 0, tds: 0, net: 0, brokerage: 0 });
            const isUnsettled = openLoanStatus === "unsettled";
            const box = (label, value, color) => (
              <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"10px 14px", minWidth:120 }}>
                <div style={{ fontSize:10, color:"var(--ik-muted)", fontWeight:700, letterSpacing:"0.5px", textTransform:"uppercase", marginBottom:4 }}>{label}</div>
                <div style={{ fontSize:16, fontWeight:800, color: color || "var(--ik-text1)" }}>{value}</div>
              </div>
            );
            return (<>
              <div style={{ marginBottom:24, padding:"14px 16px", background:"var(--ik-panel)", border:"2px solid var(--ik-amber)", borderRadius:10 }}>
                <div style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:14, marginBottom:10 }}>
                  TOTAL — ALL {isUnsettled ? "UNSETTLED" : "SETTLED"} LOANS
                  {isUnsettled && <span style={{ color:"var(--ik-muted)", fontWeight:600, fontSize:11, marginLeft:8 }}>interest & brokerage as of today {fmtDate(todayIso)}</span>}
                </div>
                <div style={{ display:"flex", gap:10, flexWrap:"wrap" }}>
                  {box("Loans", T.count)}
                  {box("Parties", partyGroups.length)}
                  {box("Principal", money(T.principal), "var(--ik-amber)")}
                  {box("Interest", money(T.interest))}
                  {box("TDS", money(T.tds), "var(--ik-red)")}
                  {box("Net", money(T.net), "var(--ik-green)")}
                  {box("Brokerage", money(T.brokerage))}
                  {isUnsettled && box("Principal + Net", money(T.principal + T.net), "var(--ik-amber)")}
                </div>
              </div>
              {partyGroups.map(g => (
              <div key={g.name} style={{ marginBottom:32 }}>
                <div style={{ position:"sticky", top:0, zIndex:2, padding:"10px 16px", marginBottom:12, background:"var(--ik-panel3)", border:"1px solid var(--ik-amber)", borderRadius:8, display:"flex", gap:18, alignItems:"center", flexWrap:"wrap", fontSize:12, color:"var(--ik-text2)" }}>
                  <span style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:15 }}>👤 {g.name}</span>
                  <span>{g.items.length} loan{g.items.length === 1 ? "" : "s"}</span>
                  <span>Principal <strong>{money(g.principal)}</strong></span>
                  {openLoanStatus === "unsettled" && <span style={{ color:"var(--ik-muted)" }}>as of today:</span>}
                  {(<>
                    <span>Interest <strong>{money(g.interest)}</strong></span>
                    <span style={{ color:"var(--ik-red)" }}>TDS <strong>{money(g.tds)}</strong></span>
                    <span style={{ color:"var(--ik-green)" }}>Net <strong>{money(g.net)}</strong></span>
                    <span>Brokerage <strong>{money(g.brokerage)}</strong></span>
                  </>)}
                </div>
                {g.items.map(renderLoanCard)}
              </div>
            ))}
            </>);
          }

          if (!showMonthWise) return visibleLoans.map(renderLoanCard);

          if (loanMonthSimple) {
            const allPrincipal = shownGroups.reduce((t, g) => t + g.principal, 0);
            const allCount = shownGroups.reduce((t, g) => t + g.items.length, 0);
            return (
              <div>
                {shownGroups.map(g => (
                  <div key={g.key} style={{ marginBottom:24, border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                    <div style={{ padding:"10px 16px", background:"var(--ik-panel3)", borderBottom:"1px solid var(--ik-amber)", display:"flex", gap:16, alignItems:"center", fontSize:12, color:"var(--ik-text2)" }}>
                      <span style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:15 }}>📅 {g.label}</span>
                      <span>{g.items.length} loan{g.items.length === 1 ? "" : "s"} due</span>
                    </div>
                    <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                      <thead>
                        <tr style={{ background:"var(--ik-bg)" }}>
                          <th style={th}>Due Date</th>
                          <th style={th}>Party</th>
                          <th style={th}>Broker</th>
                          <th style={{ ...thR, borderRight:"none" }}>Principal</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.items.map(({ loan, currentDue }, i) => (
                          <tr key={loan.id} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }}>
                            <td style={{ ...td, color:"var(--ik-amber)", fontWeight:700 }}>{fmtDate(currentDue)}</td>
                            <td style={td}>{loan.partyName}</td>
                            <td style={td}>{loan.brokerName}</td>
                            <td style={{ ...tdR, borderRight:"none" }}>{money(loan.principal)}</td>
                          </tr>
                        ))}
                        <tr style={{ background:"var(--ik-panel)" }}>
                          <td style={{ ...td, fontWeight:800, color:"var(--ik-amber)", borderTop:"2px solid var(--ik-amber)" }} colSpan={3}>TOTAL</td>
                          <td style={{ ...tdR, fontWeight:800, borderRight:"none", borderTop:"2px solid var(--ik-amber)" }}>{money(g.principal)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                ))}
                {shownGroups.length > 1 && (
                  <div style={{ padding:"12px 16px", background:"var(--ik-panel3)", border:"1px solid var(--ik-amber)", borderRadius:8, display:"flex", justifyContent:"space-between", fontWeight:800, color:"var(--ik-amber)", fontSize:13 }}>
                    <span>GRAND TOTAL — {allCount} loans</span>
                    <span>{money(allPrincipal)}</span>
                  </div>
                )}
              </div>
            );
          }

          return shownGroups.map(g => (
            <div key={g.key} style={{ marginBottom:32 }}>
              <div style={{ position:"sticky", top:0, zIndex:2, padding:"10px 16px", marginBottom:12, background:"var(--ik-panel3)", border:"1px solid var(--ik-amber)", borderRadius:8, display:"flex", gap:18, alignItems:"center", flexWrap:"wrap", fontSize:12, color:"var(--ik-text2)" }}>
                <span style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:15 }}>📅 {g.label}</span>
                <span>{g.items.length} loan{g.items.length === 1 ? "" : "s"} due</span>
                <span>Principal <strong>{money(g.principal)}</strong></span>
                <span>Interest <strong>{money(g.interest)}</strong></span>
                <span style={{ color:"var(--ik-red)" }}>TDS <strong>{money(g.tds)}</strong></span>
                <span style={{ color:"var(--ik-green)" }}>Net <strong>{money(g.net)}</strong></span>
                <span>Brokerage <strong>{money(g.brokerage)}</strong></span>
                <span style={{ marginLeft:"auto", color:"var(--ik-amber)" }}>Principal + Net <strong>{money(g.principal + g.net)}</strong></span>
              </div>
              {g.items.map(renderLoanCard)}
            </div>
          ));
          })()}
        </div>
      );
    })()}
   
   {loanSubTab === "interest" && (() => {
      const money = (n) => `₹${Math.round(n||0).toLocaleString("en-IN")}`;
      const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";
      const termLabel = (ev) => ev.termMonths != null ? `${ev.termMonths} mo` : (ev.termDays != null ? `${ev.termDays} days` : "");

      // Group by party (already sorted by payment_date from the query)
      const groups = {};
      loanInterestEvents.forEach(ev => {
        const p = ev.partyName || "(unknown)";
        if (!groups[p]) groups[p] = [];
        groups[p].push(ev);
      });
      const partyNames = Object.keys(groups).sort((a,b) => a.localeCompare(b));

      const gTotInt = loanInterestEvents.reduce((s,e) => s + (e.interestAmt||0), 0);
      const gTotTds = loanInterestEvents.reduce((s,e) => s + (e.interestTds||0), 0);
      const gTotNet = loanInterestEvents.reduce((s,e) => s + (e.netParty||0), 0);

      const th = { padding:"9px 10px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const thR = { ...th, textAlign:"right" };
      const td = { padding:"7px 10px", color:"var(--ik-text2)", fontSize:12, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const tdR = { ...td, textAlign:"right" };

      if (loanInterestEvents.length === 0) {
        return <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)" }}>No interest events yet.</div>;
      }

      return (
        <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflow:"hidden" }}>
          <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
            <thead>
              <tr style={{ background:"var(--ik-panel)" }}>
                <th style={th}>Party</th>
                <th style={th}>Broker</th>
                <th style={thR}>Principal</th>
                <th style={thR}>Int %</th>
                <th style={thR}>Brok %</th>
                <th style={thR}>Total %</th>
                <th style={th}>Term</th>
                <th style={thR}>Interest</th>
                <th style={thR}>TDS (10%)</th>
                <th style={thR}>Net</th>
                <th style={th}>Pay Date</th>
                <th style={th}>Due Date</th>
                <th style={{ ...th, borderRight:"none" }}>FY</th>
              </tr>
            </thead>
            <tbody>
              {partyNames.map(pName => {
                const evs = groups[pName];
                const subInt = evs.reduce((s,e) => s + (e.interestAmt||0), 0);
                const subTds = evs.reduce((s,e) => s + (e.interestTds||0), 0);
                const subNet = evs.reduce((s,e) => s + (e.netParty||0), 0);
                return (
                  <React.Fragment key={pName}>
                    {evs.map((e, i) => (
                      <tr key={e.id} style={{ borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }}>
                        <td style={td}>{e.partyName}</td>
                        <td style={td}>{e.brokerName}</td>
                        <td style={tdR}>{money(e.principal)}</td>
                        <td style={tdR}>{e.interestRate}</td>
                        <td style={tdR}>{e.brokerageRate}</td>
                        <td style={tdR}>{(parseFloat(e.interestRate)||0) + (parseFloat(e.brokerageRate)||0)}</td>
                        <td style={td}>{termLabel(e)}</td>
                        <td style={tdR}>{money(e.interestAmt)}</td>
                        <td style={{ ...tdR, color:"var(--ik-red)" }}>{money(e.interestTds)}</td>
                        <td style={{ ...tdR, color:"var(--ik-green)" }}>{money(e.netParty)}</td>
                        <td style={td}>{fmtDate(e.paymentDate)}</td>
                        <td style={td}>{e.dueDate ? fmtDate(e.dueDate) : "—"}</td>
                        <td style={{ ...td, borderRight:"none" }}>{e.financialYear}</td>
                      </tr>
                    ))}
                    <tr style={{ background:"var(--ik-panel2)", borderBottom:"2px solid var(--ik-border)" }}>
                      <td colSpan={7} style={{ ...td, fontWeight:700, color:"var(--ik-text3)" }}>SUBTOTAL — {pName}</td>
                      <td style={{ ...tdR, fontWeight:700 }}>{money(subInt)}</td>
                      <td style={{ ...tdR, fontWeight:700, color:"var(--ik-red)" }}>{money(subTds)}</td>
                      <td style={{ ...tdR, fontWeight:700, color:"var(--ik-green)" }}>{money(subNet)}</td>
                     <td colSpan={3} style={{ ...td, borderRight:"none" }}></td>
                    </tr>
                  </React.Fragment>
                );
              })}
              <tr style={{ background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)" }}>
                <td colSpan={7} style={{ ...td, fontWeight:800, color:"var(--ik-amber)" }}>GRAND TOTAL</td>
                <td style={{ ...tdR, fontWeight:800, color:"var(--ik-amber)" }}>{money(gTotInt)}</td>
                <td style={{ ...tdR, fontWeight:800, color:"var(--ik-amber)" }}>{money(gTotTds)}</td>
                <td style={{ ...tdR, fontWeight:800, color:"var(--ik-amber)" }}>{money(gTotNet)}</td>
                <td colSpan={3} style={{ ...td, borderRight:"none" }}></td>
              </tr>
            </tbody>
          </table>
        </div>
      );
    })()}
    {loanSubTab === "brokerage" && (() => {
      const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
      const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";
      const panFor = (broker) => {
        const b = loanBrokers.find(x => x.brokerName === broker);
        return b ? { pan: b.pan || "", verified: !!b.panVerified } : { pan: "", verified: false };
      };

      // Every broker that appears in either accruals or payments
      const brokerSet = new Set([
        ...loanBrokerageAccruals.map(a => a.brokerName),
        ...loanBrokeragePayments.map(p => p.brokerName)
      ].filter(Boolean));
      const brokerNames = [...brokerSet].sort((a, b) => a.localeCompare(b));

      // Build a combined chronological ledger per broker
      const buildLedger = (broker) => {
        const accr = loanBrokerageAccruals
          .filter(a => a.brokerName === broker)
          .map(a => ({ kind: "accrual", date: a.accrualDate, party: a.partyName, amount: a.amount, tds: 0, net: 0 }));
        const pays = loanBrokeragePayments
          .filter(p => p.brokerName === broker)
          .map(p => ({ kind: "payment", date: p.paymentDate, mode: p.mode, amount: p.amount, tds: p.brokerageTds, net: p.netBroker }));
        return [...accr, ...pays].sort((x, y) => String(x.date).localeCompare(String(y.date)));
      };

      const th = { padding:"8px 10px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const thR = { ...th, textAlign:"right" };
      const td = { padding:"7px 10px", color:"var(--ik-text2)", fontSize:12, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const tdR = { ...td, textAlign:"right" };

      // Grand totals
      const gAccrued = loanBrokerageAccruals.reduce((s, a) => s + (a.amount || 0), 0);
      const gCash = loanBrokeragePayments.filter(p => p.mode === "cash").reduce((s, p) => s + (p.amount || 0), 0);
      const gBank = loanBrokeragePayments.filter(p => p.mode === "bank").reduce((s, p) => s + (p.amount || 0), 0);
      const gTds = loanBrokeragePayments.reduce((s, p) => s + (p.brokerageTds || 0), 0);
      const gPending = gAccrued - gCash - gBank;

      if (brokerNames.length === 0) {
        return <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)" }}>No brokerage accruals yet.</div>;
      }

      return (
        <div>
          {brokerNames.map(broker => {
            const ledger = buildLedger(broker);
            const accrued = loanBrokerageAccruals.filter(a => a.brokerName === broker).reduce((s, a) => s + (a.amount || 0), 0);
            const cashPaid = loanBrokeragePayments.filter(p => p.brokerName === broker && p.mode === "cash").reduce((s, p) => s + (p.amount || 0), 0);
            const bankPaid = loanBrokeragePayments.filter(p => p.brokerName === broker && p.mode === "bank").reduce((s, p) => s + (p.amount || 0), 0);
            const tdsPaid = loanBrokeragePayments.filter(p => p.brokerName === broker).reduce((s, p) => s + (p.brokerageTds || 0), 0);
            const pending = accrued - cashPaid - bankPaid;
            const pan = panFor(broker);

            return (
              <div key={broker} style={{ marginBottom:28, border:"1px solid var(--ik-border)", borderRadius:8, overflow:"hidden" }}>
                {/* BROKER HEADER */}
                <div style={{ padding:"12px 16px", background:"var(--ik-panel)", borderBottom:"1px solid var(--ik-border)", display:"flex", gap:16, alignItems:"center", flexWrap:"wrap" }}>
                  <span style={{ fontWeight:800, color:"var(--ik-amber)", fontSize:14 }}>{broker}</span>
                  {pan.pan
                    ? <span style={{ fontSize:11, color: pan.verified ? "var(--ik-green)" : "var(--ik-amber)" }}>{pan.pan}{pan.verified ? " ✓" : " (unverified)"}</span>
                    : <span style={{ fontSize:11, color:"var(--ik-red)", fontWeight:700 }}>⚠ PAN MISSING</span>}
                  <span style={{ marginLeft:"auto", fontSize:12, fontWeight:700, color: pending === 0 ? "var(--ik-green)" : "var(--ik-amber)" }}>
                    Pending {money(pending)}
                  </span>
                  <button
                    onClick={() => setBrokeragePmtModal({ brokerName: broker, cash: "", bank: "", date: new Date().toISOString().slice(0, 10), pending })}
                    style={{ background:"var(--ik-sky)", border:"none", borderRadius:6, padding:"7px 14px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}
                  >
                    💸 Make Payment
                  </button>
                </div>

                {/* LEDGER TABLE */}
                <div style={{ overflowX:"auto" }}>
                  <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0, fontSize:11 }}>
                    <thead>
                      <tr style={{ background:"var(--ik-bg)" }}>
                        <th style={th}>Date</th>
                        <th style={th}>Type</th>
                        <th style={th}>Detail</th>
                        <th style={thR}>Amount</th>
                        <th style={thR}>TDS</th>
                        <th style={{ ...thR, borderRight:"none" }}>Net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.map((row, i) => (
                        <tr key={i} style={{ background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)", borderBottom:"1px solid var(--ik-border)" }}>
                          <td style={td}>{fmtDate(row.date)}</td>
                          <td style={{ ...td, color: row.kind === "accrual" ? "var(--ik-amber)" : "var(--ik-sky)", fontWeight:600 }}>
                            {row.kind === "accrual" ? "Accrual" : `Payment (${row.mode})`}
                          </td>
                          <td style={td}>{row.kind === "accrual" ? row.party : ""}</td>
                          <td style={{ ...tdR, color: row.kind === "accrual" ? "var(--ik-text2)" : "var(--ik-text3)" }}>
                            {row.kind === "accrual" ? money(row.amount) : `−${money(row.amount)}`}
                          </td>
                          <td style={{ ...tdR, color: row.tds > 0 ? "var(--ik-red)" : "var(--ik-muted)" }}>{row.tds > 0 ? money(row.tds) : "—"}</td>
                          <td style={{ ...tdR, borderRight:"none", color:"var(--ik-green)" }}>{row.kind === "payment" ? money(row.net) : "—"}</td>
                        </tr>
                      ))}
                      {/* SUBTOTAL */}
                      <tr style={{ background:"var(--ik-panel2)", borderTop:"2px solid var(--ik-amber)", fontWeight:700 }}>
                        <td style={td} colSpan={3}>
                          Accrued {money(accrued)} · Cash {money(cashPaid)} · Bank {money(bankPaid)} · TDS {money(tdsPaid)}
                        </td>
                        <td style={tdR}>{money(cashPaid + bankPaid)}</td>
                        <td style={tdR}>{money(tdsPaid)}</td>
                        <td style={{ ...tdR, borderRight:"none", color: pending === 0 ? "var(--ik-green)" : "var(--ik-amber)" }}>Pending {money(pending)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          {/* GRAND TOTAL */}
          <div style={{ border:"1px solid var(--ik-amber)", borderRadius:8, padding:"14px 18px", background:"var(--ik-panel)", display:"flex", gap:24, flexWrap:"wrap", fontSize:12 }}>
            <span style={{ color:"var(--ik-amber)", fontWeight:800 }}>GRAND TOTAL</span>
            <span style={{ color:"var(--ik-text2)" }}><span style={{ color:"var(--ik-muted)" }}>Accrued:</span> <strong>{money(gAccrued)}</strong></span>
            <span style={{ color:"var(--ik-text2)" }}><span style={{ color:"var(--ik-muted)" }}>Cash:</span> <strong>{money(gCash)}</strong></span>
            <span style={{ color:"var(--ik-text2)" }}><span style={{ color:"var(--ik-muted)" }}>Bank:</span> <strong>{money(gBank)}</strong></span>
            <span style={{ color:"var(--ik-text2)" }}><span style={{ color:"var(--ik-muted)" }}>TDS:</span> <strong style={{ color:"var(--ik-red)" }}>{money(gTds)}</strong></span>
            <span style={{ color:"var(--ik-text2)", marginLeft:"auto" }}><span style={{ color:"var(--ik-muted)" }}>Pending:</span> <strong style={{ color: gPending === 0 ? "var(--ik-green)" : "var(--ik-amber)" }}>{money(gPending)}</strong></span>
          </div>
        </div>
      );
    })()}
  {loanSubTab === "tds" && (() => {
      const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
      const fmtDate = (d) => d ? d.split("-").reverse().join("-") : "";

      const fyStartYear = parseInt((activeFY || "2026-27").split("-")[0], 10);
      const FY_MONTHS = [
        { label:"April", y:fyStartYear, m:4 }, { label:"May", y:fyStartYear, m:5 },
        { label:"June", y:fyStartYear, m:6 }, { label:"July", y:fyStartYear, m:7 },
        { label:"August", y:fyStartYear, m:8 }, { label:"September", y:fyStartYear, m:9 },
        { label:"October", y:fyStartYear, m:10 }, { label:"November", y:fyStartYear, m:11 },
        { label:"December", y:fyStartYear, m:12 }, { label:"January", y:fyStartYear+1, m:1 },
        { label:"February", y:fyStartYear+1, m:2 }, { label:"March", y:fyStartYear+1, m:3 },
      ];

      const is194A = loanTdsSection === "194a";
      const is15H = loanTdsSection === "15h";

      const partyPanFor = (name) => {
        const p = loanParties.find(x => x.partyName === name);
        return p ? { pan: p.pan || "", verified: !!p.panVerified } : { pan: "", verified: false };
      };
      const brokerPanFor = (name) => {
        const b = loanBrokers.find(x => x.brokerName === name);
        return b ? { pan: b.pan || "", verified: !!b.panVerified } : { pan: "", verified: false };
      };

      // Build rows for the selected month
    const rows = (() => {
        if (!loanTdsMonth) return [];
        const [y, mo] = loanTdsMonth.split("-").map(Number);
        const inMonth = (dateStr) => {
          if (!dateStr) return false;
          const d = new Date(dateStr);
          return d.getFullYear() === y && (d.getMonth() + 1) === mo;
        };
        if (is194A) {
          // Interest events WITH TDS deducted (exclude 15G/15H — those have no TDS)
          return loanInterestEvents
            .filter(e => inMonth(e.paymentDate) && !e.form15h)
            .map(e => ({ date: e.paymentDate, name: e.partyName, pan: partyPanFor(e.partyName), amount: e.interestAmt, tds: e.interestTds }))
            .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.name.localeCompare(b.name));
        }
        if (is15H) {
          // Interest events under 15G/15H declaration — no TDS deducted
          return loanInterestEvents
            .filter(e => inMonth(e.paymentDate) && e.form15h)
            .map(e => ({ date: e.paymentDate, name: e.partyName, pan: partyPanFor(e.partyName), amount: e.interestAmt, tds: 0 }))
            .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.name.localeCompare(b.name));
        }
        // 194H brokerage
        return loanBrokeragePayments
          .filter(p => p.mode === "bank" && inMonth(p.paymentDate))
          .map(p => ({ date: p.paymentDate, name: p.brokerName, pan: brokerPanFor(p.brokerName), amount: p.amount, tds: p.brokerageTds }))
          .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.name.localeCompare(b.name));
      })();

      const totAmt = rows.reduce((s, r) => s + (r.amount || 0), 0);
      const totTds = rows.reduce((s, r) => s + (r.tds || 0), 0);
      const monthLabel = FY_MONTHS.find(fm => `${fm.y}-${fm.m}` === loanTdsMonth)?.label || "";
      const amtLabel = is194A ? "Interest Amt" : is15H ? "Interest Amt" : "Brokerage";

      const inp = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", maxWidth:220 };
      const th = { padding:"10px 12px", textAlign:"left", color:"var(--ik-muted)", fontWeight:700, fontSize:11, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const thR = { ...th, textAlign:"right" };
      const td = { padding:"8px 12px", color:"var(--ik-text2)", fontSize:12, whiteSpace:"nowrap", borderRight:"1px solid var(--ik-border)" };
      const tdR = { ...td, textAlign:"right" };

      const PanCell = ({ info }) => {
        if (!info.pan) return <span style={{ color:"var(--ik-red)", fontWeight:700 }}>⚠ PAN MISSING</span>;
        return <span>{info.pan} {info.verified ? <span style={{ color:"var(--ik-green)", fontWeight:700 }}>✓</span> : <span style={{ color:"var(--ik-amber)" }}>(unverified)</span>}</span>;
      };

      const printReport = () => {
        if (rows.length === 0) return;
        const w = window.open('', '', 'height=700,width=900');
        let html = `<style>@page{size:A4;margin:10mm}body{font-family:Arial,sans-serif}h2{font-size:15px;margin:0 0 10px}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid #000;padding:4px 8px;white-space:nowrap}th{background:#eee;text-align:left}.r{text-align:right}.tot{font-weight:bold;background:#ddd}.miss{color:#b00;font-weight:bold}</style>`;
        html += `<h2>${is194A ? "194A INTEREST TDS" : is15H ? "15G/15H (NO TDS) — INTEREST" : "194H BROKERAGE TDS"} — ${monthLabel} ${activeFY}</h2>`;
        html += `<table><thead><tr><th>Payment Date</th><th>${is194A ? "Party" : "Broker"}</th><th>PAN</th><th class="r">${amtLabel}</th><th class="r">TDS</th></tr></thead><tbody>`;
        rows.forEach(r => {
          const pan = r.pan.pan ? `${r.pan.pan}${r.pan.verified ? " ✓" : " (unverified)"}` : `<span class="miss">PAN MISSING</span>`;
          html += `<tr><td>${fmtDate(r.date)}</td><td>${r.name}</td><td>${pan}</td><td class="r">₹${Math.round(r.amount).toLocaleString("en-IN")}</td><td class="r">₹${Math.round(r.tds).toLocaleString("en-IN")}</td></tr>`;
        });
        html += `<tr class="tot"><td colspan="3">TOTAL — ${monthLabel}</td><td class="r">₹${Math.round(totAmt).toLocaleString("en-IN")}</td><td class="r">₹${Math.round(totTds).toLocaleString("en-IN")}</td></tr>`;
        html += `</tbody></table>`;
        w.document.write(html); w.document.close(); w.print();
      };

      const exportCSV = () => {
        if (rows.length === 0) return;
        const esc = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s; };
        const lines = [];
        lines.push(["Payment Date", is194A ? "Party" : "Broker", "PAN", amtLabel, "TDS"].map(esc).join(","));
        rows.forEach(r => lines.push([fmtDate(r.date), r.name, r.pan.pan || "PAN MISSING", Math.round(r.amount), Math.round(r.tds)].map(esc).join(",")));
        lines.push(["TOTAL", "", "", Math.round(totAmt), Math.round(totTds)].map(esc).join(","));
        const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type:"text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = `${is194A ? "194A_Interest" : "194H_Brokerage"}_TDS_${monthLabel || "month"}.csv`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
      };

      return (
        <div>
          <div style={{ display:"flex", gap:12, marginBottom:20, alignItems:"center", flexWrap:"wrap" }}>
            {/* SECTION TOGGLE */}
        <div style={{ display:"flex", gap:6 }}>
              {[["194a","194A Interest"],["194h","194H Brokerage"],["15h","15G/15H"]].map(([id, label]) => (
                <button key={id} onClick={() => setLoanTdsSection(id)}
                  style={{ padding:"9px 16px", borderRadius:8, border:"none", fontWeight:700, fontSize:12, cursor:"pointer",
                    background: loanTdsSection === id ? "var(--ik-amber)" : "var(--ik-border)",
                    color: loanTdsSection === id ? "var(--ik-bg)" : "var(--ik-text3)" }}>
                  {label}
                </button>
              ))}
            </div>

            <select style={inp} value={loanTdsMonth} onChange={e => setLoanTdsMonth(e.target.value)}>
              <option value="">— Select Month —</option>
              {FY_MONTHS.map(fm => <option key={`${fm.y}-${fm.m}`} value={`${fm.y}-${fm.m}`}>{fm.label}</option>)}
            </select>

            {loanTdsMonth && rows.length > 0 && (
              <>
                <button onClick={printReport} style={{ background:"var(--ik-blue)", border:"none", borderRadius:8, padding:"9px 16px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}>🖨️ Print</button>
                <button onClick={exportCSV} style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"9px 16px", color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}>⬇️ CSV</button>
              </>
            )}
          </div>

          {!loanTdsMonth ? (<div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>Select a month to view its {is194A ? "194A interest" : is15H ? "15G/15H (no-TDS interest)" : "194H brokerage"} TDS entries.</div>
            
          ) : rows.length === 0 ? (
            <div style={{ padding:40, textAlign:"center", color:"var(--ik-muted)", fontSize:14 }}>No entries for {monthLabel}.</div>
          ) : (
            <div style={{ borderRadius:8, border:"1px solid var(--ik-border)", overflow:"hidden" }}>
              <table style={{ width:"100%", borderCollapse:"separate", borderSpacing:0 }}>
                <thead>
                  <tr style={{ background:"var(--ik-panel)" }}>
                    <th style={th}>Payment Date</th>
                    <th style={th}>{is194A || is15H ? "Party Name" : "Broker Name"}</th>
                    <th style={th}>PAN</th>
                    <th style={thR}>{amtLabel}</th>
                    <th style={{ ...thR, borderRight:"none" }}>TDS</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} style={{ borderBottom:"1px solid var(--ik-border)", background: i % 2 === 0 ? "var(--ik-bg)" : "var(--ik-panel)" }}>
                      <td style={td}>{fmtDate(r.date)}</td>
                      <td style={td}>{r.name}</td>
                      <td style={td}><PanCell info={r.pan} /></td>
                      <td style={tdR}>{money(r.amount)}</td>
                      <td style={{ ...tdR, borderRight:"none" }}>{money(r.tds)}</td>
                    </tr>
                  ))}
                  <tr style={{ background:"var(--ik-panel)", borderTop:"2px solid var(--ik-amber)" }}>
                    <td colSpan={3} style={{ ...td, fontWeight:700, color:"var(--ik-amber)" }}>TOTAL — {monthLabel}</td>
                    <td style={{ ...tdR, fontWeight:800, color:"var(--ik-amber)" }}>{money(totAmt)}</td>
                    <td style={{ ...tdR, borderRight:"none", fontWeight:800, color:"var(--ik-amber)" }}>{money(totTds)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      );
    })()}
  </div>
)}   
   {/* NON-FIXED LOAN PAY / SETTLE MODAL */}
      {nonFixedPayModal && (() => {
        const loan = nonFixedPayModal.loan;
        const settleDate = nonFixedPayModal.settlementDate;
        const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;

        // Day count: start day included, settlement day excluded → plain subtraction
        const days = (() => {
          if (!loan.startDate || !settleDate) return 0;
          const start = new Date(loan.startDate);
          const end = new Date(settleDate);
          const d = Math.round((end - start) / 86400000);
          return d > 0 ? d : 0;
        })();

        // Reuse calcLoan's non-fixed branch (timeFactor = days/30)
      const calc = calcLoan({
          principal: loan.principal, interestRate: loan.interestRate, brokerageRate: loan.brokerageRate,
          loanType: "non_fixed", months: null, days, noTds: is15h(loan.partyName)
        });
        const lblM = { fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:5, display:"block" };
        const inpM = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%", boxSizing:"border-box" };
        const valid = days > 0;

        return (
          <div style={{ position:"fixed", top:0, left:0, right:0, bottom:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999 }}>
            <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"24px", width:"100%", maxWidth:480, boxShadow:"0 10px 40px rgba(0,0,0,.5)" }}>
              <h3 style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:6 }}>SETTLE NON-FIXED LOAN</h3>
              <div style={{ fontSize:13, color:"var(--ik-amber)", fontWeight:700, marginBottom:4 }}>{loan.partyName}</div>
              <div style={{ fontSize:12, color:"var(--ik-muted)", marginBottom:20 }}>
                Principal {money(loan.principal)} · Int {loan.interestRate}%/mo · Brok {loan.brokerageRate}%/mo · Broker {loan.brokerName}
              </div>

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14, marginBottom:16 }}>
                <div>
                  <label style={lblM}>Start Date</label>
                  <div style={{ ...inpM, color:"var(--ik-text3)", background:"var(--ik-bg)" }}>{loan.startDate ? loan.startDate.split("-").reverse().join("-") : "—"}</div>
                </div>
                <div>
                  <label style={lblM}>Settlement Date</label>
                  <input style={inpM} type="date" value={settleDate}
                    onChange={e => setNonFixedPayModal(prev => ({ ...prev, settlementDate: e.target.value }))} />
                </div>
              </div>

              {/* LIVE BREAKDOWN */}
              <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"12px 14px", marginBottom:20, fontSize:13 }}>
                <div style={{ display:"grid", gridTemplateColumns:"1fr auto", gap:"6px 16px" }}>
                  <span style={{ color:"var(--ik-text3)" }}>Days (start → settlement, settle day excluded)</span>
                  <span style={{ color: valid ? "var(--ik-text1)" : "var(--ik-red)", textAlign:"right", fontWeight:700 }}>{days}</span>
                  <span style={{ color:"var(--ik-text3)" }}>Time factor (days ÷ 30)</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{calc.timeFactor}</span>
                  <span style={{ color:"var(--ik-text3)" }}>Interest</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(calc.interest)}</span>
                  <span style={{ color:"var(--ik-text3)" }}>Interest TDS (10%)</span><span style={{ color:"var(--ik-red)", textAlign:"right" }}>−{money(calc.interestTDS)}</span>
                  <span style={{ color:"var(--ik-text3)", fontWeight:700 }}>Net to party</span><span style={{ color:"var(--ik-green)", textAlign:"right", fontWeight:700 }}>{money(calc.netParty)}</span>
                  <span style={{ color:"var(--ik-text3)", borderTop:"1px solid var(--ik-border)", paddingTop:6 }}>Brokerage (accrues to broker)</span>
                  <span style={{ color:"var(--ik-text1)", textAlign:"right", borderTop:"1px solid var(--ik-border)", paddingTop:6 }}>{money(calc.brokerage)}</span>
                </div>
              </div>

              {!valid && <div style={{ fontSize:12, color:"var(--ik-red)", marginBottom:16 }}>Settlement date must be after the start date.</div>}

              <div style={{ display:"flex", gap:12 }}>
                <button
                  disabled={!valid}
                  onClick={async () => {
                    if (!valid) return;
                    const fy = fyFromDate(settleDate);
                   const ok = await settleNonFixedLoan(loan.id, {
                      startDate: loan.startDate,
                      settlementDate: settleDate,
                      days,
                      interest: calc.interest,
                      tds: calc.interestTDS,
                      netParty: calc.netParty,
                      brokerage: calc.brokerage,
                      brokerName: loan.brokerName,
                      form15h: is15h(loan.partyName),
                      financialYear: fy
                    });
                    if (!ok) { showToast("Failed to settle — check connection", "error"); return; }

                    setLoansWithTerms(await loadLoansWithTerms());
                    setLoanInterestEvents(await loadLoanInterestEvents());
                    setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());
                    setActiveFixedLoans(await loadActiveFixedLoans());
                    setNonFixedPayModal(null);
                    showToast(`Settled — ${days} days, interest ${money(calc.interest)}`);
                  }}
                  style={{ flex:1, background: valid ? "var(--ik-green)" : "var(--ik-muted)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor: valid ? "pointer" : "not-allowed" }}
                >
                  SETTLE LOAN
                </button>
                <button
                  onClick={() => setNonFixedPayModal(null)}
                  style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
                >
                  CANCEL
                </button>
              </div>
            </div>
          </div>
        );
      })()}  
  
  {/* BROKERAGE PAYMENT MODAL */}
      {brokeragePmtModal && (() => {
        const m = brokeragePmtModal;
        const cash = parseFloat(m.cash) || 0;
        const bank = parseFloat(m.bank) || 0;
        const bankTds = Math.round(bank * 2 / 100);
        const netBroker = cash + (bank - bankTds);
        const settled = cash + bank;
        const money = (n) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`;
        const lblM = { fontSize:11, color:"var(--ik-muted)", fontWeight:600, marginBottom:5, display:"block" };
        const inpM = { background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"9px 12px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%", boxSizing:"border-box" };

        const set = (k, v) => setBrokeragePmtModal(prev => ({ ...prev, [k]: v }));

        return (
          <div style={{ position:"fixed", top:0, left:0, right:0, bottom:0, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:9999 }}>
            <div style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border)", borderRadius:12, padding:"24px", width:"100%", maxWidth:460, boxShadow:"0 10px 40px rgba(0,0,0,.5)" }}>
              <h3 style={{ fontSize:16, fontWeight:700, color:"var(--ik-text0)", marginBottom:6 }}>PAY BROKERAGE</h3>
              <div style={{ fontSize:13, color:"var(--ik-amber)", fontWeight:700, marginBottom:4 }}>{m.brokerName}</div>
              <div style={{ fontSize:12, color:"var(--ik-muted)", marginBottom:20 }}>Pending: <strong style={{ color:"var(--ik-text2)" }}>{money(m.pending)}</strong></div>

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14, marginBottom:16 }}>
                <div>
                  <label style={lblM}>Cash Amount (₹)</label>
                  <input style={inpM} type="number" value={m.cash} onChange={e => set("cash", e.target.value)} placeholder="0" />
                </div>
                <div>
                  <label style={lblM}>Bank Amount / gross (₹)</label>
                  <input style={inpM} type="number" value={m.bank} onChange={e => set("bank", e.target.value)} placeholder="0" />
                </div>
                <div style={{ gridColumn:"span 2" }}>
                  <label style={lblM}>Payment Date</label>
                  <input style={inpM} type="date" value={m.date} onChange={e => set("date", e.target.value)} />
                </div>
              </div>

              {/* LIVE BREAKDOWN */}
              <div style={{ background:"var(--ik-bg)", border:"1px solid var(--ik-border)", borderRadius:8, padding:"12px 14px", marginBottom:20, fontSize:13 }}>
                <div style={{ display:"grid", gridTemplateColumns:"1fr auto", gap:"6px 16px" }}>
                  <span style={{ color:"var(--ik-text3)" }}>Cash (no TDS)</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(cash)}</span>
                  <span style={{ color:"var(--ik-text3)" }}>Bank gross</span><span style={{ color:"var(--ik-text1)", textAlign:"right" }}>{money(bank)}</span>
                  <span style={{ color:"var(--ik-text3)" }}>Bank TDS (2%)</span><span style={{ color:"var(--ik-red)", textAlign:"right" }}>−{money(bankTds)}</span>
                  <span style={{ color:"var(--ik-text3)", fontWeight:700 }}>Broker receives</span><span style={{ color:"var(--ik-green)", textAlign:"right", fontWeight:700 }}>{money(netBroker)}</span>
                  <span style={{ color:"var(--ik-text3)", borderTop:"1px solid var(--ik-border)", paddingTop:6 }}>Settles against accrual</span>
                  <span style={{ textAlign:"right", borderTop:"1px solid var(--ik-border)", paddingTop:6, fontWeight:700, color: settled > m.pending ? "var(--ik-amber)" : "var(--ik-text2)" }}>
                    {money(settled)}{settled > m.pending ? ` (over by ${money(settled - m.pending)})` : ""}
                  </span>
                </div>
              </div>

              <div style={{ display:"flex", gap:12 }}>
                <button
                  onClick={async () => {
                    if (settled <= 0) { showToast("Enter a cash and/or bank amount", "error"); return; }
                    if (!m.date) { showToast("Enter a payment date", "error"); return; }

                    const fy = fyFromDate(m.date);
                    const rows = [];
                    if (cash > 0) {
                      rows.push({ brokerName: m.brokerName, amount: Math.round(cash), mode: "cash", brokerageTds: 0, netBroker: Math.round(cash), paymentDate: m.date, financialYear: fy });
                    }
                    if (bank > 0) {
                      rows.push({ brokerName: m.brokerName, amount: Math.round(bank), mode: "bank", brokerageTds: bankTds, netBroker: Math.round(bank - bankTds), paymentDate: m.date, financialYear: fy });
                    }

                    const ok = await addLoanBrokeragePayment(rows);
                    if (!ok) { showToast("Failed to save payment — check connection", "error"); return; }

                    setLoanBrokeragePayments(await loadLoanBrokeragePayments(activeFY));
                    setLoanBrokerageAccruals(await loadLoanBrokerageAccruals());
                    setBrokeragePmtModal(null);
                    showToast(`Paid ${money(settled)} to ${m.brokerName}`);
                  }}
                  style={{ flex:1, background:"var(--ik-green)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
                >
                  SAVE PAYMENT
                </button>
                <button
                  onClick={() => setBrokeragePmtModal(null)}
                  style={{ flex:1, background:"var(--ik-red)", border:"none", borderRadius:8, padding:"12px", color:"#fff", fontWeight:700, fontSize:14, cursor:"pointer" }}
                >
                  CANCEL
                </button>
              </div>
            </div>
          </div>
        );
      })()}   
     
      {claimCalcOpen && (() => {
        const recWt = parseFloat(ccRecWt) || 0;
        const rate = parseFloat(ccRate) || 0;
        const base = parseFloat(ccStarchBase) || 60;
        const pctLine = (pctStr) => {
          const p = parseFloat(pctStr) || 0;
          return p > 0 ? Math.round((p / 100) * recWt * rate) : 0;
        };
        const starchPct = (() => {
          const a = parseFloat(ccStarch) || 0;
          if (a <= 0) return 0;
          return (1 - a / base) * 100;
        })();
        const starchLine = starchPct > 0 ? Math.round((starchPct / 100) * recWt * rate) : 0;
        const weightLine = (() => {
          const kg = parseFloat(ccWeightDeduct) || 0;
          return kg > 0 ? Math.round((kg / 100) * rate) : 0;
        })();
      const lines = [
          ["Fungus", ccFungus, setCcFungus, "% excess", pctLine(ccFungus)],
          ["Aflatoxin", ccAflatoxin, setCcAflatoxin, "% excess", pctLine(ccAflatoxin)],
          ["Moisture", ccMoisture, setCcMoisture, "% excess", pctLine(ccMoisture)],
          ["Spoiled", ccSpoiled, setCcSpoiled, "% excess", pctLine(ccSpoiled)],
          ["Dust", ccDust, setCcDust, "% excess", pctLine(ccDust)],
        ];
        const total = lines.reduce((s, l) => s + l[4], 0) + starchLine + weightLine;
        const fld = { background:"var(--ik-bg)", border:"1px solid var(--ik-border2)", borderRadius:6, padding:"7px 9px", color:"var(--ik-text1)", fontSize:13, outline:"none", width:"100%", boxSizing:"border-box" };
        const cell = { padding:"7px 8px", fontSize:12, color:"var(--ik-text2)" };

        return (
          <div onClick={() => setClaimCalcOpen(false)} style={{ position:"fixed", inset:0, background:"rgba(0,0,0,.6)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:2000 }}>
            <div onClick={e => e.stopPropagation()} style={{ background:"var(--ik-panel)", border:"1px solid var(--ik-border2)", borderRadius:14, padding:24, width:560, maxWidth:"92vw", maxHeight:"90vh", overflowY:"auto" }}>
              <div style={{ fontSize:15, fontWeight:800, color:"var(--ik-sky)", marginBottom:16 }}>🧮 Quality Claim Calculator</div>

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:12, marginBottom:16 }}>
                <div><label style={{ fontSize:11, color:"var(--ik-muted)" }}>Received Weight (Qt)</label>
                  <input type="number" value={ccRecWt} onChange={e => setCcRecWt(e.target.value)} style={fld} /></div>
                <div><label style={{ fontSize:11, color:"var(--ik-muted)" }}>Rate Source</label>
                  <select value={ccRateSource} onChange={e => {
                      const src = e.target.value;
                      setCcRateSource(src);
                      if (src === "bill") setCcRate(form?.rate || "");
                      else if (src === "sale") setCcRate("");
                    }} style={fld}>
                    <option value="">— Select —</option>
                    <option value="bill">Party Bill Rate</option>
                    <option value="sale">Sale Rate (Manual)</option>
                  </select>
                </div>
                <div><label style={{ fontSize:11, color:"var(--ik-muted)" }}>Rate (₹/Qt)</label>
                  <input type="number" value={ccRate} onChange={e => setCcRate(e.target.value)} placeholder={ccRateSource ? "" : "select source first"} style={fld} /></div>
              </div>

              <table style={{ width:"100%", borderCollapse:"collapse", marginBottom:16 }}>
                <thead>
                  <tr style={{ background:"var(--ik-bg)" }}>
                    <th style={{ ...cell, textAlign:"left", color:"var(--ik-muted)", fontWeight:700 }}>Parameter</th>
                    <th style={{ ...cell, textAlign:"left", color:"var(--ik-muted)", fontWeight:700 }}>Input</th>
                    <th style={{ ...cell, textAlign:"right", color:"var(--ik-muted)", fontWeight:700 }}>Claim ₹</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map(([label, val, setter, hint, amt]) => (
                    <tr key={label} style={{ borderBottom:"1px solid var(--ik-border)" }}>
                      <td style={cell}>{label}</td>
                      <td style={cell}><input type="number" value={val} onChange={e => setter(e.target.value)} placeholder={hint} style={{ ...fld, width:120 }} /></td>
                      <td style={{ ...cell, textAlign:"right", color:"var(--ik-text1)", fontWeight:600 }}>{amt ? "₹" + amt.toLocaleString("en-IN") : "—"}</td>
                    </tr>
                  ))}
                  {/* Starch */}
                  <tr style={{ borderBottom:"1px solid var(--ik-border)" }}>
                    <td style={cell}>Starch
                      <div style={{ display:"flex", alignItems:"center", gap:4, marginTop:3 }}>
                        <span style={{ fontSize:10, color:"var(--ik-muted)" }}>base</span>
                        <input type="number" value={ccStarchBase} onChange={e => setCcStarchBase(e.target.value)} style={{ ...fld, width:50, padding:"3px 5px", fontSize:11 }} />
                      </div>
                    </td>
                    <td style={cell}>
                      <input type="number" value={ccStarch} onChange={e => setCcStarch(e.target.value)} placeholder="actual (e.g. 59.4)" style={{ ...fld, width:120 }} />
                      {starchPct > 0 && <div style={{ fontSize:10, color:"var(--ik-sky)", marginTop:2 }}>= {starchPct.toFixed(2)}%</div>}
                    </td>
                    <td style={{ ...cell, textAlign:"right", color:"var(--ik-text1)", fontWeight:600 }}>{starchLine ? "₹" + starchLine.toLocaleString("en-IN") : "—"}</td>
                  </tr>
                  {/* Weight Deduction */}
                  <tr style={{ borderBottom:"1px solid var(--ik-border)" }}>
                    <td style={cell}>Weight Deduction</td>
                    <td style={cell}><input type="number" value={ccWeightDeduct} onChange={e => setCcWeightDeduct(e.target.value)} placeholder="kg" style={{ ...fld, width:120 }} /></td>
                    <td style={{ ...cell, textAlign:"right", color:"var(--ik-text1)", fontWeight:600 }}>{weightLine ? "₹" + weightLine.toLocaleString("en-IN") : "—"}</td>
                  </tr>
                </tbody>
              </table>

              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"12px 14px", background:"var(--ik-bg)", borderRadius:8, marginBottom:16 }}>
                <span style={{ fontSize:13, fontWeight:700, color:"var(--ik-text2)" }}>Total Claim</span>
                <span style={{ fontSize:18, fontWeight:800, color:"var(--ik-green)" }}>₹ {total.toLocaleString("en-IN")}</span>
              </div>

              <div style={{ display:"flex", gap:10, justifyContent:"flex-end" }}>
                <button onClick={() => setClaimCalcOpen(false)}
                  style={{ background:"var(--ik-border)", border:"1px solid var(--ik-border2)", borderRadius:8, padding:"9px 18px", color:"var(--ik-text3)", fontWeight:700, fontSize:13, cursor:"pointer" }}>Close</button>
                <button onClick={() => {
                    const snapshot = {
                      recWt: ccRecWt, rate: ccRate, rateSource: ccRateSource, starchBase: ccStarchBase,
                      fungus: ccFungus, aflatoxin: ccAflatoxin, moisture: ccMoisture,
                      spoiled: ccSpoiled,  dust: ccDust, starch: ccStarch, weightDeduct: ccWeightDeduct,
                      total
                    };
                    setForm(p => ({ ...p, qualityClaim: String(total), claimCalc: snapshot }));
                    setClaimCalcOpen(false);
                  }}
                  style={{ background:"var(--ik-green)", border:"none", borderRadius:8, padding:"9px 20px", color:"#fff", fontWeight:700, fontSize:13, cursor:"pointer" }}>Use Total → Claim</button>
              </div>
            </div>
          </div>
        );
      })()}
      
      
      {toast && (
        <div style={{ position:"fixed", bottom:28, right:28, background:toast.type==="error"?"var(--ik-red)":"var(--ik-green)", color:"#fff", padding:"12px 18px", borderRadius:10, fontWeight:600, fontSize:13, zIndex:9999 }}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}