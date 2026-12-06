"use strict";
/* 🟢 Mynd (myemploywise.com) timesheet & attendance, filled from Jira.
   Mynd is reached through the "JiraTime Mynd Agent" bookmark running inside your logged-in Mynd tab (postMessage only),
   so it works wherever that tab works (VDI / office network). Nothing is changed in Mynd before you press Apply,
   and days that already have a timesheet entry or an attendance request are never touched.
   Uses globals from app.js (S, $, esc, toast, loadMonth, monthData, pool, …). */

const MYA = { win: null, ready: false, origin: "https://www.myemploywise.com", info: null, hint: "" };
const MY = {
  uid: "", name: "", weeks: null, requests: null, cal: {}, wk: {}, meta: { acts: null, accts: {}, projs: {}, subs: {} },
  y: new Date().getFullYear(), m: new Date().getMonth(), mode: "ts", selTs: new Set(), selAtt: new Set(), plan: null, busy: false, err: "",
  prefs: (() => { const d = { act: "", acc: "", proj: "", grp: "", sub: "", hours: "jira", fixed: 9, inT: "09:30", outT: "18:30", reason: "Forgot to mark attendance", remarks: "", offDays: false };
    try { return { ...d, ...JSON.parse(localStorage.getItem("jiratime.mynd.prefs") || "{}") }; } catch { return d; } })(),
};
const myDev = () => localStorage.getItem("jiratime.mynd.devOrigin") || "";
const myBase = () => myDev() || MYA.origin;
const MY_HOME = "/asperm/servlet/ggs.erm.servlet.setup6.ViewNavigation?modulename=homepage&viewname=needtoact&status=true";
const MON3 = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const mySave = () => localStorage.setItem("jiratime.mynd.prefs", JSON.stringify(MY.prefs));
function myOriginOk(o) {
  if (myDev() && o === myDev()) return true;
  try { const u = new URL(o); return u.protocol === "https:" && (u.hostname === "myemploywise.com" || u.hostname.endsWith(".myemploywise.com")); } catch { return false; }
}

// ================= agent channel =================
window.addEventListener("message", (e) => {
  if (!e.data || e.data.jtm !== "ready") return;
  if (!myOriginOk(e.origin)) return;
  const first = !MYA.ready, wasSeen = !!MY.uid;
  MYA.origin = e.origin; MYA.win = e.source; MYA.ready = true; MYA.lost = 0;
  e.source.postMessage({ jtm: "ack" }, e.origin);
  myPill();
  if (first) { toast(wasSeen ? "Mynd reconnected ✓" : "Mynd connected ✓"); myAfterConnect(); }
});
function myCall(msg, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    if (!MYA.win || MYA.win.closed) { MYA.ready = false; myPill(); return reject(new Error("The Mynd tab is not connected. Open Mynd from this page and click the JiraTime Mynd Agent bookmark there.")); }
    const id = uid();
    const onMsg = (e) => { const d = e.data; if (!d || d.jtm !== "res" || d.id !== id || !myOriginOk(e.origin)) return; clearTimeout(t); window.removeEventListener("message", onMsg); resolve(d.res); };
    const t = setTimeout(() => { window.removeEventListener("message", onMsg); reject(new Error("The Mynd tab did not answer. Is it still open? Click the bookmark in it again.")); }, timeoutMs);
    window.addEventListener("message", onMsg);
    MYA.win.postMessage({ jtm: "req", id, msg }, MYA.origin);
  });
}
let myWatchT = null;
function myWatch(win, seconds = 180) {
  clearInterval(myWatchT); const t0 = Date.now();
  myWatchT = setInterval(async () => {
    if (MYA.ready || !win || win.closed || Date.now() - t0 > seconds * 1000) { clearInterval(myWatchT); return; }
    MYA.win = win;
    try { const r = await myCall({ type: "MY_PING" }, 900); if (r?.ok) { MYA.ready = true; myPill(); toast("Mynd connected ✓"); clearInterval(myWatchT); myAfterConnect(); } } catch { /* not yet */ }
  }, 1500);
}
const myQs = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v ?? "")}`).join("&");
async function myPost(servlet, params, query) {
  const r = await myCall({ type: "MY_POST", servlet, body: myQs(params), query });
  if (!r?.ok) { if (r?.loggedOut) { MYA.ready = false; myPill(); } throw new Error(r?.error || `Mynd answered ${r?.status || "?"}`); }
  return r.text || "";
}
const myXml = (t) => new DOMParser().parseFromString(String(t || "").replace(/^\s+/, ""), "text/xml");
const xv = (el, tag) => { const n = el?.getElementsByTagName(tag)[0]; const v = n ? n.textContent.trim() : ""; return v === "null" ? "" : v; };

// ================= dates =================
const myD = (iso) => new Date(iso + "T00:00:00");
const myMon = (iso) => ymdOf(mondayOf(myD(iso)));
function isoWeek(iso) { const d = myD(iso); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); const w1 = new Date(d.getFullYear(), 0, 4); return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7); }
const myDMY = (iso) => `${iso.slice(8)}-${MON3[+iso.slice(5, 7) - 1]}-${iso.slice(0, 4)}`;          // 30-NOV-2026
const mySlash = (iso) => `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;                     // 30/11/2026
const myLoose = (iso) => `${+iso.slice(0, 4)}-${+iso.slice(5, 7)}-${+iso.slice(8)}`;                 // 2026-12-6
const myHM = (secs) => `${pad(Math.floor(secs / 3600))}:${pad(Math.round((secs % 3600) / 60))}`;
const myAmPm = (hm) => { let [h, m] = hm.split(":").map(Number); const ap = h >= 12 ? "pm" : "am"; h = h % 12 || 12; return `${pad(h)}:${pad(m)}${ap}`; };

// ================= reading Mynd =================
async function myWho() {
  const p = (await myCall({ type: "MY_PING" }))?.page || {};
  MY.uid = p.userId || MY.uid; MY.salt = p.salt || MY.salt; if (p.name && !MY.name) MY.name = p.name;
  if (!MY.uid) { await myLoadWeeks(); if (!MY.uid) await myLoadRequests(); }
  if (!MY.uid) throw new Error("Could not find your Mynd user id. Open the Mynd home page in the linked tab and click the bookmark again.");
  return MY.uid;
}
const myRows = (xml) => [...myXml(xml).getElementsByTagName("values")[0]?.children || []].map((r) => [...r.getElementsByTagName("displayvalue")].map((v) => v.textContent.trim()));
async function myLoadWeeks() {
  const rows = myRows(await myPost("setup6.MyViewNavigation", { mode: "create" }, "modulename=mytimesheet_view&viewname=my"));
  MY.weeks = rows.map((v) => ({ tsId: v[0], start: v[1].slice(0, 10), end: v[2].slice(0, 10), week: +v[3], hours: +v[4] || 0, status: v[5], user: v[6] })).filter((w) => /^\d{4}-/.test(w.start));
  if (!MY.uid && MY.weeks[0]?.user) MY.uid = MY.weeks[0].user;
  return MY.weeks;
}
async function myLoadRequests() {
  const rows = myRows(await myPost("setup6.ViewNavigation", { mode: "create", viewname: "my", modulename: "homepage" }));
  MY.requests = rows.map((v) => ({ type: v[0].trim(), id: v[1], user: v[2], name: v[3], applied: v[4].slice(0, 10), from: v[5].slice(0, 10), to: v[6].slice(0, 10), days: v[7], status: v[8], approver: v[10] })).filter((r) => /^\d{4}-/.test(r.from));
  if (!MY.uid && MY.requests[0]?.user) MY.uid = MY.requests[0].user;
  if (!MY.name && MY.requests[0]?.name) MY.name = MY.requests[0].name;
  return MY.requests;
}
/** Month calendar: day type (W working, WO weekly off, H holiday), holiday name, absent. */
async function myLoadCal(y, m) {
  const doc = myXml(await myPost("AjexServletS", { mode: "homepage_calendar", month: m + 1, year: y })), out = {};
  const vals = doc.getElementsByTagName("values")[0]; let cur = null;
  for (const n of vals ? [...vals.children] : []) {
    const t = n.textContent.trim();
    if (n.tagName === "roster_date") { cur = ymd(y, m, +t); out[cur] = { type: "", holiday: "", absent: false }; }
    else if (cur && n.tagName === "day_type") out[cur].type = t;
    else if (cur && n.tagName === "HOLIDAY_TEXT") out[cur].holiday = t === "null" ? "" : t;
    else if (cur && n.tagName === "is_Absent") { out[cur].absent = t === "1"; out[cur].absFlag = t; }
  }
  for (const a of doc.getElementsByTagName("AbsentDate")) { const d = a.textContent.slice(0, 10); if (out[d]) out[d].absent = true; }
  MY.cal[monthKey(y, m)] = out; return out;
}
/** One week: attendance per day + timesheet entries (weekday index 0 = Monday). */
async function myLoadWeek(monday, force) {
  if (!force && MY.wk[monday] && Date.now() - MY.wk[monday].at < 120e3) return MY.wk[monday];
  const uidv = await myWho(), tsId = MY.weeks?.find((w) => w.start === monday)?.tsId || "0", wn = isoWeek(monday);
  const [att, ts] = await Promise.all([
    myPost("timesheet.TimeSheetAjaxS", { mode: "employee_Attendance", week_no: wn, startdate: monday, ts_id: tsId, user_id: uidv }, String(Math.random())),
    myPost("timesheet.TimeSheetAjaxS", { mode: "displaytimesheet", week_no: wn, start: monday, ts_id: tsId, user_id: uidv }, String(Math.random())),
  ]);
  const days = {};
  [...myXml(att).getElementsByTagName("childvalues")].forEach((c, i) => {
    const date = ymdOf(addDays(myD(monday), i));
    days[date] = { type: xv(c, "day_type"), actual: xv(c, "actual_day_type"), status: xv(c, "day_status_1"), status2: xv(c, "day_status_2"), in: xv(c, "actual_in_time").replace("NA", ""), out: xv(c, "actual_out_time").replace("NA", ""), avail: +xv(c, "day_available_hours") || 0, holiday: xv(c, "HOLIDAY_TEXT") };
  });
  const entries = [], root = myXml(ts).documentElement; let e = null;
  for (const n of root ? [...root.children] : []) {
    if (n.tagName === "day") { e = { date: ymdOf(addDays(myD(monday), +n.textContent)), mins: 0 }; entries.push(e); continue; }
    if (!e) continue;
    const v = n.textContent.trim();
    if (n.tagName === "TSD_HR") e.mins += +v * 60; else if (n.tagName === "TSD_MIN") e.mins += +v;
    else if (n.tagName === "TSD_DESC") e.desc = v; else if (n.tagName === "TSD_ACTIVITY") e.activity = v; else if (n.tagName === "TSD_ACCOUNT") e.account = v;
    else if (n.tagName === "TSD_PROJECT") e.project = v; else if (n.tagName === "TSD_ID") e.id = v;
  }
  return (MY.wk[monday] = { at: Date.now(), monday, tsId, days, entries });
}

// ---------- activity / account / project lists ----------
async function myActs() {
  if (MY.meta.acts) return MY.meta.acts;
  let acts = [];
  try {
    const mon = myMon(todayStr()), end = ymdOf(addDays(myD(mon), 6)), uidv = await myWho();
    const r = await myCall({ type: "MY_PAGE", path: `/asperm/servlet/ggs.erm.servlet.timesheet.TimeSheetS?mode=timesheet_new&ts_main_id=0&delegation=false&contextUserId=${uidv}&timesheetid=0&viewtype=add&week_no=${isoWeek(mon)}&startdate=${mon}&enddate=${end}&mydate1=${mon}` });
    const doc = new DOMParser().parseFromString(r?.text || "", "text/html");
    const sel = [...doc.querySelectorAll("select")].find((s) => /activ/i.test(s.name + s.id) && !/group/i.test(s.name + s.id)) || [...doc.querySelectorAll("select")].find((s) => [...s.options].some((o) => /billable/i.test(o.text)));
    acts = [...(sel?.options || [])].map((o) => { const n = String(o.value).match(/\d+/g) || []; return { id: n[0] || "", type: n[1] || "1", name: o.text.trim() }; }).filter((a) => a.id && a.id !== "0");
  } catch { /* use the default */ }
  if (!acts.length) acts = [{ id: "728", type: "1", name: "Billable" }];
  return (MY.meta.acts = acts);
}
async function myAccGrp(act) {
  if (MY.meta.accts[act.id]) return MY.meta.accts[act.id];
  const doc = myXml(await myPost("timesheet.TimeSheetAjaxS", { mode: "acc_ag1", act_type_id: act.id, act_type_type_id: act.type }));
  const accounts = [...doc.getElementsByTagName("account_list")].map((a) => ({ id: xv(a, "account_id"), name: xv(a, "account_name"), mgr: xv(a, "account_mgr_id") }));
  const groups = [...doc.getElementsByTagName("act_grp")].filter((g) => xv(g, "act_grp_status") !== "0").map((g) => ({ id: xv(g, "act_grp_id"), name: xv(g, "act_grp_name") }));
  return (MY.meta.accts[act.id] = { accounts, groups });
}
async function myProjects(act, accId, iso) {
  const k = `${act.id}|${accId}|${iso.slice(0, 7)}`; if (MY.meta.projs[k]) return MY.meta.projs[k];
  const doc = myXml(await myPost("timesheet.TimeSheetAjaxS", { mode: "project_by_account", act_type_id: act.id, act_type_type_id: act.type, acc_id: accId, start_date: myDMY(iso) }));
  const list = [...doc.getElementsByTagName("project_list")].filter((p) => xv(p, "select_allow") !== "0" && xv(p, "project_status") !== "0").map((p) => ({ id: xv(p, "project_id"), name: xv(p, "project_name"), mgr: xv(p, "project_mgr_id") }));
  return (MY.meta.projs[k] = list);
}
async function mySubs(grp) {
  if (MY.meta.subs[grp]) return MY.meta.subs[grp];
  const doc = myXml(await myPost("timesheet.TimeSheetAjaxS", { mode: "activity_subgroup", grp_id: grp }));
  return (MY.meta.subs[grp] = [...doc.getElementsByTagName("subgrp_list")].filter((s) => xv(s, "subgrp_status") !== "0").map((s) => ({ id: xv(s, "subgrp_id"), name: xv(s, "subgrp_name") })));
}

// ================= Jira side =================
/** Description for a day from your Jira worklogs: "KEY summary — comment; …" */
function myJiraDay(iso) {
  const md = monthData(iso), list = md.byDate[iso]?.entries || [], by = new Map();
  for (const e of list) { const g = by.get(e.issueId) || { key: e.issueKey, summary: md.issues[e.issueId]?.summary || "", secs: 0, cm: [] }; g.secs += e.secs; if (e.comment && !g.cm.includes(e.comment)) g.cm.push(e.comment); by.set(e.issueId, g); }
  const items = [...by.values()].sort((a, b) => b.secs - a.secs);
  const desc = items.map((i) => `${i.key} ${i.summary}${i.cm.length ? ` — ${i.cm.join(", ")}` : ""} (${secsToDur(i.secs)})`).join("; ");
  return { secs: md.byDate[iso]?.secs || 0, desc: desc.replace(/[\r\n]+/g, " ").slice(0, 950), items };
}

// ================= page =================
const MY_AGENT_VERSION = 9;
function myPill() {
  const p = $("#myPill"); if (!p) return;
  p.className = "pill " + (MYA.ready ? "ok" : "warn");
  p.textContent = MYA.ready ? `● Mynd connected${MY.name ? " · " + MY.name : ""}` : MYA.lost ? "⟳ Mynd tab not answering — click the bookmark in it again" : "Mynd not connected";
  $("#mySetup")?.classList.toggle("hidden", MYA.ready && !MY.oldAgent);
}
async function myAfterConnect() {
  MY.err = "";
  try {
    const ping = await myCall({ type: "MY_PING" }); MY.oldAgent = (ping?.version || 1) < MY_AGENT_VERSION;
    await myWho(); await Promise.all([myLoadWeeks(), myLoadRequests()]); myPill();
  } catch (e) { MY.err = e.message; }
  myRender();
}
const MYDT = { W: "Working", WO: "Weekly off", H: "Holiday" };
async function myMonthData() {
  const key = monthKey(MY.y, MY.m);
  await loadMonth(MY.y, MY.m).catch(() => {});
  if (!MYA.ready) return;
  if (!MY.cal[key]) await myLoadCal(MY.y, MY.m).catch((e) => { MY.err = e.message; });
  const first = ymd(MY.y, MY.m, 1), last = ymd(MY.y, MY.m, new Date(MY.y, MY.m + 1, 0).getDate());
  const mons = []; for (let d = myMon(first); d <= last; d = ymdOf(addDays(myD(d), 7))) mons.push(d);
  await pool(mons, 2, (mo) => myLoadWeek(mo).catch(() => null));
}
function myDayInfo(iso) {
  const w = MY.wk[myMon(iso)], d = w?.days[iso], c = MY.cal[iso.slice(0, 7)]?.[iso] || {};
  const ents = (w?.entries || []).filter((e) => e.date === iso), mins = ents.reduce((a, e) => a + e.mins, 0);
  const req = (MY.requests || []).find((r) => /OD_PA|Past/i.test(r.type) && r.from <= iso && r.to >= iso && !/reject|cancel/i.test(r.status));
  const leave = (MY.requests || []).find((r) => /leave/i.test(r.type) && r.from <= iso && r.to >= iso && !/reject|cancel/i.test(r.status));
  const type = d?.type || c.type || "", present = d ? d.actual === "P" || /PRESENT/i.test(d.status) : false;
  const absent = d ? /ABSENT/i.test(d.status) : !!c.absent;
  // Mynd's "My requests" list only returns the newest 10, so an older request may be missing there. Two more signs that a
  // day was already applied for: the home calendar stops flagging a past working day as absent once a request is pending,
  // and JiraTime's own History of what it sent.
  const pend = !present && !req && !leave && type === "W" && c.absFlag === "0" && iso < todayStr();
  const sent = myHist.get().find((h) => h.kind === "att" && h.date === iso && !/reject|cancel|withdraw/i.test(h.status || ""));
  const jt = S.holidays?.[iso];                                    // Leave / holiday marked in JiraTime ⚙ Settings
  return { type, holiday: d?.holiday || c.holiday || "", present, absent, inT: d?.in || "", status: d?.status || "", ents, mins, req, leave, avail: d?.avail || 0, pend, sent, jt };
}
const mySel = () => (MY.mode === "att" ? (MY.selAtt ||= new Set()) : (MY.selTs ||= new Set()));
const myCanAtt = (iso, i) => iso < todayStr() && i.type === "W" && !i.present && !i.req && !i.leave && !i.pend && !i.sent && !i.jt;
const myJtLbl = (i) => `${i.jt.type === "holiday" ? "holiday" : "leave"} in JiraTime settings${i.jt.label && !/^(leave|holiday)$/i.test(i.jt.label) ? ` (${i.jt.label})` : ""}`;
function myStats() {
  const today = todayStr(), wkThis = MY.weeks?.find((w) => w.start === myMon(today));
  const draft = (MY.weeks || []).filter((w) => /draft|saved|new/i.test(w.status)).length, pendReq = (MY.requests || []).filter((r) => /pending/i.test(r.status)).length;
  const abs = Object.keys(MY.cal[monthKey(MY.y, MY.m)] || {}).filter((iso) => myCanAtt(iso, myDayInfo(iso)) && myDayInfo(iso).absent).length;
  return `<div class="stat"><b>${esc(MY.name || "—")}</b><span>Mynd user ${esc(MY.uid || "")}</span></div>
    <div class="stat"><b>${wkThis ? wkThis.hours + "h" : "0h"}</b><span>timesheet this week</span><small>${esc(wkThis?.status || "not started")}</small></div>
    <div class="stat ${draft ? "warn" : ""}"><b>${draft}</b><span>week${draft === 1 ? "" : "s"} not submitted</span><small>of ${(MY.weeks || []).length} recent weeks</small></div>
    <div class="stat"><b>${pendReq}</b><span>requests waiting for approval</span></div>
    <div class="stat ${abs ? "bad" : ""}"><b>${abs}</b><span>absent days in ${MONTHS[MY.m].slice(0, 3)}</span><small>no attendance, no request</small></div>`;
}
function myRender() {
  const box = $("#myMain"); if (!box) return;
  myPill();
  if (!MYA.ready) { box.innerHTML = `<div class="card my-hero"><h3>🟢 Mynd timesheet</h3><p class="muted">Connect your Mynd tab above to see your attendance and timesheets here.</p></div>`; return; }
  const att = MY.mode === "att";
  box.innerHTML = `${MY.err ? `<div class="warnbox">⚠ ${esc(MY.err)}</div>` : ""}
    ${MY.oldAgent ? '<div class="warnbox">⚠ Your <b>JiraTime Mynd Agent</b> bookmark is an older version. Delete it, drag the ⭐ link above to the bookmarks bar again, press <b>F5 in the Mynd tab</b> (so the old agent stops), then click the new bookmark there — needed for attendance and for submitting weeks.</div>' : ""}
    <div class="stats my-stats" id="myStats">${myStats()}</div>
    <div class="card my-sync"><div><b>⚡ Sync Mynd with Jira</b><p class="muted tiny" style="margin:2px 0 0">Step by step: ① attendance for absent days → ② billable timesheet from Jira (one week or the whole month) → ③ submit complete weeks. Days already applied, on leave (Mynd or JiraTime settings) or holidays are left out.</p></div>
      <span class="grow"></span><label class="tiny muted">Period <select id="mySyncP"><option value="week" ${MY.prefs.syncPeriod === "week" ? "selected" : ""}>This week</option><option value="month" ${(MY.prefs.syncPeriod || "month") === "month" ? "selected" : ""}>${MONTHS[MY.m]} (shown month)</option><option value="last" ${MY.prefs.syncPeriod === "last" ? "selected" : ""}>Month before</option></select></label>
      <label class="check tiny"><input type="checkbox" id="mySyncA" ${MY.prefs.syncAtt !== false ? "checked" : ""}> include attendance</label>
      <button class="primary my-syncbtn" data-myact="sync" style="width:auto;margin:0">⚡ Sync with Jira</button></div>
    <div class="my-modes"><button class="${MY.mode === "ts" ? "on" : ""}" data-myact="mode:ts"><b>📝 Billable timesheet</b><span>pick days, project and hours yourself</span></button>
      <button class="${att ? "on" : ""}" data-myact="mode:att"><b>🕘 Past attendance</b><span>days you forgot to mark, with a reason</span></button>
      <button class="${MY.mode === "hist" ? "on" : ""}" data-myact="mode:hist"><b>🗂 History</b><span>everything sent, proof, status, modify / undo</span></button></div>
    ${MY.mode === "hist" ? myHistHtml() : `
    <div class="my-grid">
      <div class="card my-cal-card">
        <div class="row-actions" style="margin:0 0 8px"><button class="small" data-myact="prev">◀</button><b class="my-mt">${MONTHS[MY.m]} ${MY.y}</b><button class="small" data-myact="next">▶</button><span class="grow"></span>
          ${att ? '<button class="small" data-myact="selauto" title="Past working days marked absent, without a request or leave">Select absent days</button>' : '<button class="small" data-myact="selauto" title="Working days with Jira time but no Mynd timesheet entry">Select days to fill</button>'}
          <button class="small ghost" data-myact="selnone">Clear</button><button class="small ghost" data-myact="reload" title="Read Mynd again">⟳</button></div>
        <div id="myCal" class="my-cal"><p class="muted tiny"><span class="spin"></span> Reading Mynd and Jira…</p></div>
        <div class="legend tiny">${att ? '<span><i class="lg my-p"></i>present</span><span><i class="lg my-a"></i>absent — can be requested</span><span><i class="lg my-r"></i>request pending</span><span><i class="lg my-off"></i>off / holiday / leave</span>'
          : '<span><i class="lg my-p"></i>timesheet filled</span><span><i class="lg my-a"></i>Jira time, no timesheet</span><span><i class="lg my-off"></i>off / holiday</span><span>🗒 Mynd · 🔷 Jira hours</span>'}</div>
      </div>
      <div class="card my-form">${att ? myAttForm() : myTsForm()}</div></div>`}
    <div class="my-grid">
      <div class="card"><h4 style="margin:0 0 8px">My timesheets</h4><table class="gl-tbl">${(MY.weeks || []).slice(0, 10).map((w) => { const draft = /draft|saved|new/i.test(w.status);
        return `<tr><td><b>Week ${w.week}</b><small class="muted">${esc(prettyDate(w.start))} – ${esc(prettyDate(w.end))}</small></td><td>${w.hours}h</td><td><span class="eff ${/approv/i.test(w.status) ? "good" : /reject/i.test(w.status) ? "low" : draft ? "over" : "noest"}">${esc(w.status)}</span></td>
        <td class="nowrap">${draft ? `<button class="small primary-s" data-myact="submitweek:${w.start}">Submit</button>` : ""} <button class="small ghost" data-myact="openweek:${w.start}">Open in Mynd</button></td></tr>`; }).join("") || '<tr><td class="muted">No timesheets yet.</td></tr>'}</table></div>
      <div class="card"><h4 style="margin:0 0 8px">My requests</h4><table class="gl-tbl">${(MY.requests || []).slice(0, 12).map((r) => `<tr><td><b>${esc(/OD_PA/.test(r.type) ? "Past attendance" : r.type)}</b><small class="muted">${esc(prettyDate(r.from))}${r.to !== r.from ? " – " + esc(prettyDate(r.to)) : ""} · applied ${esc(prettyDate(r.applied))} · #${esc(r.id)}</small></td>
        <td><span class="eff ${/approv/i.test(r.status) && !/pending/i.test(r.status) ? "good" : /reject/i.test(r.status) ? "low" : "noest"}">${esc(r.status)}</span></td><td class="muted tiny">${esc(r.approver || "")}</td></tr>`).join("") || '<tr><td class="muted">No requests.</td></tr>'}</table></div></div>`;
  const P = MY.prefs, save = () => {
    if (att) Object.assign(P, { inT: $("#myIn").value || "09:30", outT: $("#myOut").value || "18:30", reason: $("#myReason").value, remarks: $("#myRemarks").value, attDirect: $("#myAttDirect").checked });
    else { Object.assign(P, { hours: $("#myHrs").value, fixed: +$("#myFix").value || 9, offDays: $("#myOff").checked }); $("#myFixL").classList.toggle("hidden", P.hours !== "fixed"); }
    mySave();
  };
  $("#mySyncP").onchange = (e) => { MY.prefs.syncPeriod = e.target.value; mySave(); };
  $("#mySyncA").onchange = (e) => { MY.prefs.syncAtt = e.target.checked; mySave(); };
  if (MY.mode === "hist") return;
  box.querySelectorAll(".my-form input, .my-form select, .my-form textarea").forEach((el) => { if (!/myProj|myAct|myAcc|myGrp|mySub/.test(el.id)) el.addEventListener("change", save); });
  if (att) myReasons(); else myPickers();
  myCalDraw(); myMonthData().then(() => { myCalDraw(); const st = $("#myStats"); if (st) st.innerHTML = myStats(); });
}
function myTsForm() {
  const P = MY.prefs;
  return `<h4 style="margin:0 0 4px">📝 Billable timesheet <span class="muted tiny" id="mySelN"></span></h4>
    <p class="muted tiny" style="margin:0 0 8px">One entry per selected day. Days that already have an entry in Mynd are never changed.</p>
    <div class="my-fields">
      <label>Activity <select id="myAct"><option>…</option></select></label>
      <label>Account <select id="myAcc"><option>…</option></select></label>
      <label class="wide">Project <input id="myProjQ" placeholder="search project…" autocomplete="off"><select id="myProj" size="5"></select></label>
      <label>Activity group <select id="myGrp"><option>…</option></select></label>
      <label>Sub group <select id="mySub"><option>…</option></select></label>
      <label>Hours <select id="myHrs"><option value="jira" ${P.hours === "jira" ? "selected" : ""}>Hours logged in Jira that day</option><option value="fixed" ${P.hours === "fixed" ? "selected" : ""}>Fixed hours</option><option value="avail" ${P.hours === "avail" ? "selected" : ""}>Shift hours from Mynd</option></select></label>
      <label id="myFixL" class="${P.hours === "fixed" ? "" : "hidden"}">Fixed hours <input id="myFix" type="number" min="0.5" max="24" step="0.5" value="${esc(P.fixed)}"></label>
      <p class="muted tiny wide" style="margin:0">Description = your Jira worklogs of that day (issue key, summary, your comments). You can edit each one in the preview.</p>
      <label class="check tiny wide"><input type="checkbox" id="myOff" ${P.offDays ? "checked" : ""}> also allow weekly-off / holiday days</label>
    </div>
    <div class="row-actions" style="margin:12px 0 0"><button class="primary" data-myact="preview" style="width:auto;margin:0">Preview timesheet</button><span class="muted tiny">Nothing is sent before you press Apply.</span></div>`;
}
function myAttForm() {
  const P = MY.prefs, reasons = MY.reasons || ["Access not available", "Forgot to mark attendance", "Forgot to swipe"];
  return `<h4 style="margin:0 0 4px">🕘 Past attendance <span class="muted tiny" id="mySelN"></span></h4>
    <p class="muted tiny" style="margin:0 0 8px">For past working days marked absent. Each day is sent as Mynd's own “Apply for Past Attendance” form and goes to ${esc(MY.approver || "your manager")} for approval.</p>
    <div class="my-fields">
      <label>In time <input id="myIn" type="time" value="${esc(P.inT)}"></label>
      <label>Out time <input id="myOut" type="time" value="${esc(P.outT)}"></label>
      <label class="wide">Reason for not marking <select id="myReason">${reasons.map((r) => `<option ${r === P.reason ? "selected" : ""}>${esc(r)}</option>`).join("")}</select></label>
      <label class="wide">Remarks <textarea id="myRemarks" rows="2" placeholder="e.g. Worked from office, swipe card not working">${esc(P.remarks || "")}</textarea></label>
      <label class="check tiny wide"><input type="checkbox" id="myAttDirect" ${P.attDirect ? "checked" : ""}> If Mynd's form cannot be filled, send directly (Mynd's quick request — the reason is not attached)</label>
      <p class="muted tiny wide" style="margin:0">Tip: the preview shows your Jira work of each day as proof that you were working.</p>
    </div>
    <div class="row-actions" style="margin:12px 0 0"><button class="primary" data-myact="preview" style="width:auto;margin:0">Preview attendance</button><span class="muted tiny">Nothing is sent before you press Apply.</span></div>`;
}
async function myReasons() {
  if (MY.reasons) return;
  try {
    const r = await myCall({ type: "MY_PASTFORM", readOnly: true }, 50000);
    if (r?.ok && r.reasons?.length) { MY.reasons = r.reasons; MY.approver = (r.approver || "").replace(/^Approval By\s*/i, "").trim(); if (MY.mode === "att" && $("#myReason")) { const keep = $("#myReason").value; $("#myReason").innerHTML = MY.reasons.map((x) => `<option ${x === (MY.prefs.reason || keep) ? "selected" : ""}>${esc(x)}</option>`).join(""); } }
  } catch { /* keep the defaults */ }
}
function myCalDraw() {
  const el = $("#myCal"); if (!el) return;
  const first = new Date(MY.y, MY.m, 1), days = new Date(MY.y, MY.m + 1, 0).getDate(), lead = (first.getDay() + 6) % 7, today = todayStr(), att = MY.mode === "att", sel = mySel();
  let h = DOW.map((d) => `<div class="dow">${d}</div>`).join("") + '<div class="day empty"></div>'.repeat(lead);
  for (let d = 1; d <= days; d++) {
    const iso = ymd(MY.y, MY.m, d), i = myDayInfo(iso), j = monthData(iso).byDate[iso]?.secs || 0;
    const off = i.type === "WO" || i.type === "H" || (i.leave && !/reject/i.test(i.leave.status)) || !!i.jt, applied = i.req || i.pend || i.sent;
    const state = att ? (off ? "my-off" : applied ? "my-r" : i.present ? "my-p" : i.absent && iso < today ? "my-a" : "")
      : (i.type === "WO" || i.type === "H" || i.jt ? "my-off" : i.mins ? "my-p" : j ? "my-a" : "");
    const badge = att ? (i.holiday ? "🎉" : i.leave || i.jt ? "🏖" : applied ? "⏳" : i.present ? "P" : i.absent && iso < today && !off ? "A" : off ? "off" : "")
      : (i.holiday ? "🎉" : i.jt ? "🏖" : i.type === "WO" ? "off" : i.mins ? "✓" : "");
    const tip = [MYDT[i.type] || "", i.holiday, i.jt ? myJtLbl(i) : "", i.status, i.inT ? "in " + i.inT : "", i.req ? `past attendance ${i.req.status}` : i.pend || i.sent ? "past attendance already applied — waiting for approval" : "", i.leave ? `leave ${i.leave.status}` : "", i.mins ? `timesheet ${fmtH(i.mins * 60)}: ${i.ents.map((e) => e.project).join(", ")}` : "", j ? `Jira ${fmtH(j)}` : ""].filter(Boolean).join("\n");
    h += `<div class="${["day", "my-day", state, sel.has(iso) ? "selected" : "", iso === today ? "today" : ""].filter(Boolean).join(" ")}" data-myd="${iso}" title="${esc(tip)}"><span class="n">${d}</span><span class="my-b">${badge}</span>
      <span class="h">${att ? (i.inT ? "in " + esc(i.inT) : j ? `🔷${fmtH(j)}` : "") : `${i.mins ? `🗒${fmtH(i.mins * 60)}` : ""}${j ? ` 🔷${fmtH(j)}` : ""}`}</span></div>`;
  }
  el.innerHTML = `<div class="calendar">${h}</div>`;
  const n = $("#mySelN"); if (n) n.textContent = sel.size ? `· ${sel.size} day${sel.size === 1 ? "" : "s"} selected` : "· click days in the calendar";
}

// ---------- project picker ----------
async function myPickers() {
  const P = MY.prefs, opt = (list, cur) => list.map((x) => `<option value="${esc(x.id)}" ${String(x.id) === String(cur) ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  try {
    const acts = await myActs(); if (!$("#myAct")) return;
    if (!acts.some((a) => a.id === P.act)) P.act = (acts.find((a) => /billable/i.test(a.name) && !/non/i.test(a.name)) || acts[0]).id;
    $("#myAct").innerHTML = opt(acts, P.act);
    const act = acts.find((a) => a.id === P.act), ag = await myAccGrp(act); if (!$("#myAcc")) return;
    if (!ag.accounts.some((a) => a.id === P.acc)) P.acc = ag.accounts[0]?.id || "";
    if (!ag.groups.some((g) => g.id === P.grp)) P.grp = ag.groups[0]?.id || "";
    $("#myAcc").innerHTML = opt(ag.accounts, P.acc) || "<option value=''>no account</option>";
    $("#myGrp").innerHTML = opt(ag.groups, P.grp);
    const [projs, subs] = await Promise.all([P.acc ? myProjects(act, P.acc, [...mySel()].sort()[0] || todayStr()) : [], P.grp ? mySubs(P.grp) : []]); if (!$("#myProj")) return;
    if (!subs.some((s) => s.id === P.sub)) P.sub = subs[0]?.id || "";
    $("#mySub").innerHTML = opt(subs, P.sub);
    const drawP = () => { const q = $("#myProjQ").value.toLowerCase().split(/\s+/).filter(Boolean); const list = projs.filter((p) => q.every((t) => p.name.toLowerCase().includes(t)));
      $("#myProj").innerHTML = opt(list, P.proj) || "<option value='' disabled>no project matches</option>"; };
    if (!projs.some((p) => p.id === P.proj)) P.proj = "";
    drawP(); $("#myProjQ").oninput = drawP; mySave();
    const p = projs.find((x) => x.id === P.proj); $("#myProjQ").placeholder = p ? `selected: ${p.name}` : `search ${projs.length} projects…`;
    $("#myAct").onchange = (e) => { P.act = e.target.value; P.acc = P.proj = ""; mySave(); myPickers(); };
    $("#myAcc").onchange = (e) => { P.acc = e.target.value; P.proj = ""; mySave(); myPickers(); };
    $("#myGrp").onchange = (e) => { P.grp = e.target.value; P.sub = ""; mySave(); myPickers(); };
    $("#mySub").onchange = (e) => { P.sub = e.target.value; mySave(); };
    $("#myProj").onchange = (e) => { P.proj = e.target.value; mySave(); const x = projs.find((y) => y.id === P.proj); $("#myProjQ").value = ""; $("#myProjQ").placeholder = x ? `selected: ${x.name}` : ""; drawP(); };
  } catch (e) { toast("Mynd lists: " + e.message); }
}
const myNameOf = (list, id) => list?.find((x) => String(x.id) === String(id))?.name || "";

// ================= history (what JiraTime sent, with proof) =================
const myHist = {
  get() { try { return JSON.parse(localStorage.getItem("jiratime.mynd.hist") || "[]"); } catch { return []; } },
  add(e) { const l = this.get(); l.unshift({ id: uid(), at: new Date().toISOString(), ...e }); localStorage.setItem("jiratime.mynd.hist", JSON.stringify(l.slice(0, 1000))); },
  set(l) { localStorage.setItem("jiratime.mynd.hist", JSON.stringify(l)); },
};

// ================= one Mynd action each, with proof read back =================
async function mySendAtt(iso, uidv) {
  const P = MY.prefs, [ih, im] = P.inT.split(":").map(Number), [oh, om] = P.outT.split(":").map(Number);
  if (MY.oldAgent) throw new Error("update the JiraTime Mynd Agent bookmark first");
  let res;
  try { res = await myCall({ type: "MY_PASTFORM", data: { date: mySlash(iso), inH: ih % 12 || 12, inM: im, inAP: ih >= 12 ? "pm" : "am", outH: oh % 12 || 12, outM: om, outAP: oh >= 12 ? "pm" : "am", reason: P.reason, remarks: P.remarks || "" } }, 75000); }
  catch (e) { res = { ok: false, error: e.message, noAnswer: true }; }
  if (res?.noAnswer) {                     // the form may have gone through although the tab stopped answering: look in Mynd
    for (let k = 0; k < 15 && !MYA.ready; k++) await sleep(2000);
    if (MYA.ready) { await myLoadRequests().catch(() => {}); const q0 = MY.requests?.find((x) => /OD_PA|Past/i.test(x.type) && x.from === iso && !/reject|cancel/i.test(x.status)); if (q0) res = { ok: true, alerts: [] }; }
    if (!res.ok) throw new Error("the Mynd tab stopped answering. Click the bookmark in the Mynd tab again, then use ⟳ Check status in History before retrying");
  }
  let direct = false;
  if (!res?.ok) {
    if (!P.attDirect) throw new Error((res?.error || "Mynd form failed") + " — tick “send directly if the form cannot be filled” to send without the reason");
    await myAttDirect(iso, uidv); direct = true; res = { alerts: [] };
  }
  const bad = (res.alerts || []).find((m) => !/success|submitted|saved|sent/i.test(m));
  await sleep(1200); await myLoadRequests();
  const q = MY.requests.find((x) => /OD_PA|Past/i.test(x.type) && x.from === iso && !/reject|cancel/i.test(x.status));
  if (!q) throw new Error(bad ? `Mynd said: ${bad}` : "submitted, but the request does not appear in My requests — check Mynd");
  myHist.add({ kind: "att", date: iso, ref: q.id, status: q.status, detail: `${myAmPm(P.inT)} – ${myAmPm(P.outT)} · ${direct ? "sent directly, no reason" : P.reason}${P.remarks && !direct ? " · " + P.remarks : ""}` });
  return `request #${esc(q.id)} · ${esc(q.status)}${q.approver ? " · " + esc(q.approver) : ""}${direct ? " · <i>sent directly, reason not attached</i>" : ""}`;
}
/** Mynd's own XHR calls (as captured): check the times, then insert the request. No reason field. */
async function myAttDirect(iso, uidv) {
  const P = MY.prefs;
  let salt = MY.salt;
  if (!salt) { const pg = await myCall({ type: "MY_PAGE", path: "/asperm/servlet/ggs.erm.beans.web.ODRequest?mode=past" }); salt = (String(pg?.text || "").match(/csrfPreventionSalt["'\s]*(?:value)?\s*[=:]\s*["']?([A-Za-z0-9_-]{8,})/) || [])[1] || ""; MY.salt = salt; }
  if (!salt) throw new Error("Mynd's security code (csrfPreventionSalt) was not found on the past-attendance page");
  const chk = myXml(await myPost("setup1.pastAttendenceN", { mode: "chekValidInOutDateTime", startdate: mySlash(iso), indate: mySlash(iso), outdate: mySlash(iso), hhmm_in: myAmPm(P.inT), hhmm_out: myAmPm(P.outT), applied_by: uidv }));
  if (xv(chk.documentElement, "date_validity") === "0") throw new Error("Mynd says the in/out time is not valid for this day");
  await myPost("setup1.pastAttendenceN", { csrfPreventionSalt: salt, mode: "pastinsert", startdate: mySlash(iso), indatetime: `${iso} ${P.inT}:00`, outdatetime: P.outT, todate: mySlash(iso), exclude_weekly_off_holiday: "N", exclude_leave_days: "N", applied_by: uidv });
}
async function mySendTs(iso, secs, desc, uidv) {
  const P = MY.prefs, act = MY.meta.acts?.find((a) => a.id === P.act); if (!act || !P.proj) throw new Error("choose activity and project first");
  const mon = myMon(iso), sun = ymdOf(addDays(myD(mon), 6));
  const x = myXml(await myPost("timesheet.TimeSheetAjaxS", { mode: "insertTimesheetRecord", ts_user_id: uidv, tsd_date: myDMY(iso), ts_start_date: mon, ts_end_date: myLoose(sun), ts_week_no: isoWeek(mon), tsd_time: myHM(secs), tsd_bill_time: "",
    tsd_act_type_id: act.id, tsd_acct_id: P.acc, tsd_proj_id: P.proj, tsd_mile_id: 0, tsd_agrp_id: P.grp, tsd_asgrp_id: P.sub, tsd_desc: String(desc).slice(0, 950), acc_mgr_id: 0, proj_mgr_id: 0, tsd_bill_flag: 0, act_tsk_id_str_arr: "" }));
  const tid = xv(x.documentElement, "timesheet_id"); if (!tid || tid === "0") throw new Error(x.documentElement?.textContent.trim().slice(0, 160) || "Mynd did not save the entry");
  await myLoadWeeks().catch(() => {});
  const w = await myLoadWeek(mon, true), e = w.entries.find((y) => y.id === tid) || w.entries.find((y) => y.date === iso);
  if (!e) throw new Error(`Mynd answered entry ${tid}, but it is not in the week when read back`);
  myHist.add({ kind: "ts", date: iso, ref: e.id, mins: e.mins, project: e.project || "", detail: String(desc).slice(0, 300), week: mon, status: MY.weeks?.find((y) => y.start === mon)?.status || "Draft" });
  return `entry #${esc(e.id)} · ${fmtH(e.mins * 60)} · ${esc(e.project || "")}`;
}
/** Submit one week for approval. The agent opens the week (direct link first), presses Submit and answers Mynd's question;
 *  Mynd's own "My timesheets" list is then read to prove it. Progress from the agent is shown while it works. */
async function mySendSubmit(w) {
  const monday = w.monday;
  if (MY.oldAgent) throw new Error("update the JiraTime Mynd Agent bookmark first (agent v9 is needed to submit weeks)");
  const poll = setInterval(async () => { try { const p = await myCall({ type: "MY_PING" }, 3000); if (p?.progress) { w.progress = p.progress.replace(/ · [^·]*$/, ""); myPlanDraw(); } } catch { /* busy */ } }, 2500);
  let r;
  try { r = await myCall({ type: "MY_SUBMITWEEK", monday, week: MY.weeks?.find((x) => x.start === monday)?.week || isoWeek(monday) }, 150000); }
  catch (e) { r = { ok: false, error: e.message }; }
  finally { clearInterval(poll); w.progress = ""; }
  // whatever the agent reported, Mynd's own list decides
  let now;
  for (let k = 0; k < 3; k++) {
    w.progress = "checking the week status in Mynd"; myPlanDraw();
    await sleep(k ? 2500 : 1200); await myLoadWeeks().catch(() => {});
    now = MY.weeks?.find((x) => x.start === monday); if (now && !/draft|saved|new/i.test(now.status)) break;
    if (!r?.ok) break;
  }
  w.progress = "";
  if (!now || /draft|saved|new/i.test(now.status)) {
    const said = (r?.alerts?.length ? ` — Mynd said: ${r.alerts.join(" / ")}` : "")
      + (r?.ok ? ` · details for JiraTime support: pressed [${r.button || "?"}], Mynd calls after it [${(r.calls || []).join(", ") || "none"}], week hours ${r.hours ?? "?"}, answered ${r.confirmed || 0} question(s)${r.asked?.length ? ` [${r.asked.join(" / ")}]` : ""}, went via ${r.path || "?"}${r.confUrl ? ` [${r.confUrl}]` : ""}, buttons on the page [${r.buttons || "?"}]${r.code ? `, Submit code [${r.code}]` : ""}` : "");
    throw new Error(!r?.ok ? `${r?.error || "Submit failed"}${said}` : `Submit was pressed, but Mynd still shows the week as ${now?.status || "not started"}${said}`);
  }
  myHist.add({ kind: "submit", date: monday, ref: now.tsId, status: now.status, detail: `week ${now.week} · ${now.hours}h` });
  return `week ${now.week} · ${now.hours}h · now “${esc(now.status)}”`;
}

// ================= building a plan =================
const myOff = (i) => i.type === "WO" || i.type === "H";
function myAttRow(iso) {
  const i = myDayInfo(iso), jd = myJiraDay(iso), r = { kind: "att", iso, i, jd };
  if (iso >= todayStr()) r.skip = "today / future — use Mark In on Mynd";
  else if (myOff(i)) r.skip = i.holiday || MYDT[i.type];
  else if (i.jt) r.skip = myJtLbl(i);
  else if (i.present) r.skip = `already present${i.inT ? " (in " + i.inT + ")" : ""}`;
  else if (i.req) r.skip = `request #${i.req.id} already ${i.req.status.toLowerCase()}`;
  else if (i.pend || i.sent) r.skip = `already applied${i.sent?.ref ? ` (request #${i.sent.ref})` : ""} — waiting for approval`;
  else if (i.leave) r.skip = `on leave (${i.leave.status.toLowerCase()})`;
  else r.todo = { text: `${myAmPm(MY.prefs.inT)} – ${myAmPm(MY.prefs.outT)}`, reason: MY.prefs.reason, remarks: MY.prefs.remarks || "" };
  return r;
}
function myTsRow(iso, hoursMode) {
  const P = MY.prefs, i = myDayInfo(iso), jd = myJiraDay(iso), r = { kind: "ts", iso, i, jd }, how = hoursMode || P.hours;
  // "day": a full Mynd working day (its shift hours, usually 9h) on every day that has Jira work
  const secs = how === "jira" ? jd.secs : how === "day" ? (jd.secs ? Math.round((i.avail || P.fixed || 9) * 3600) : 0) : how === "avail" ? Math.round(i.avail * 3600) : Math.round(P.fixed * 3600);
  if (i.ents.length) r.skip = `already ${fmtH(i.mins * 60)} (${i.ents.map((e) => e.project).join(", ").slice(0, 60)})`;
  else if (myOff(i) && !P.offDays) r.skip = i.holiday || MYDT[i.type];
  else if (i.jt && (i.jt.type !== "holiday" || !P.offDays)) r.skip = myJtLbl(i);
  else if (i.leave && /approv/i.test(i.leave.status) && !/pending/i.test(i.leave.status)) r.skip = "on leave";
  else if (!secs) r.skip = how === "jira" || how === "day" ? "no time logged in Jira" : "0 hours";
  else if (secs > 24 * 3600) r.skip = "more than 24h";
  else r.todo = { secs, desc: jd.desc || "Development" };
  return r;
}
async function myReadDays(dates) {
  await Promise.all([...new Set(dates.map((d) => d.slice(0, 7)))].map((k) => { const [y, m] = k.split("-").map(Number); return Promise.all([loadMonth(y, m - 1).catch(() => {}), myLoadCal(y, m - 1).catch(() => {})]); }));
  await Promise.all([myLoadRequests(), myLoadWeeks()]);
  await pool([...new Set(dates.map(myMon))], 2, (mo) => myLoadWeek(mo, true));
}
const myDays = (a, b) => { const out = []; for (let d = a; d <= b; d = ymdOf(addDays(myD(d), 1))) out.push(d); return out; };
/** Weeks that can be submitted: the week is over (or it is Fri–Sun of this week) and still a draft. */
function myWeeksFor(mons) {
  const today = todayStr();
  return [...new Set(mons)].sort().filter((mo) => ymdOf(addDays(myD(mo), 6)) < today || (myMon(today) === mo && [0, 5, 6].includes(new Date().getDay()))).map((mo) => {
    const w = MY.weeks?.find((x) => x.start === mo), st = w?.status || "not started";
    if (w && !/draft|saved|new/i.test(st)) return null;
    const work = myDays(mo, ymdOf(addDays(myD(mo), 6))).filter((d) => { const i = myDayInfo(d); return d <= today && !myOff(i) && !i.leave && !i.jt; });
    const missing = work.filter((d) => !myDayInfo(d).ents.length);
    return { monday: mo, status: st, week: w?.week || isoWeek(mo), missing, on: !missing.length };
  }).filter(Boolean);
}
async function myPreview() {
  const sel = mySel(), att = MY.mode === "att";
  if (MY.busy) { if (MY.plan) { MY.plan.hidden = false; myPlanDraw(); } return toast("Still sending to Mynd — wait for it to finish"); }
  if (!sel.size) return toast("Select days in the calendar first");
  if (!att && !MY.prefs.proj) return toast("Choose a project");
  if (att && !MY.prefs.reason) MY.prefs.reason = $("#myReason")?.value || "";
  const dates = [...sel].sort();
  myModal({ title: att ? "🕘 Past attendance" : "📝 Billable timesheet", loading: "Checking Mynd and Jira for the selected days…" });
  try { await myReadDays(dates); } catch (e) { return myModal({ title: "Mynd", error: e.message }); }
  MY.plan = { kind: att ? "att" : "ts", rows: dates.map((d) => (att ? myAttRow(d) : myTsRow(d))), weeks: [] };
  myPlanDraw();
}
/** ⚡ Sync with Jira, step by step: 1 attendance for absent days → 2 billable timesheet (a week or the whole month) → 3 submit weeks. */
async function mySync() {
  const P = MY.prefs;
  if (MY.busy) { if (MY.plan) { MY.plan.hidden = false; myPlanDraw(); } return toast("Still sending to Mynd — wait for it to finish"); }
  if (!P.proj) { MY.mode = "ts"; myRender(); return toast("Choose the project for your timesheet once, then press Sync again"); }
  const per = P.syncPeriod || "month", today = todayStr();
  let from, to;
  if (per === "week") { from = myMon(today); to = today; }
  else if (per === "last") { const d = new Date(MY.y, MY.m - 1, 1); from = ymdOf(d); to = ymdOf(new Date(d.getFullYear(), d.getMonth() + 1, 0)); }
  else { from = ymd(MY.y, MY.m, 1); to = [ymd(MY.y, MY.m, new Date(MY.y, MY.m + 1, 0).getDate()), today].sort()[0]; }
  const dates = myDays(from, to);
  myModal({ title: "⚡ Sync Mynd with Jira", loading: `Comparing ${prettyDate(from)} – ${prettyDate(to)} in Mynd and Jira…` });
  try { await myReadDays(dates); } catch (e) { return myModal({ title: "Sync", error: e.message }); }
  const pl = MY.plan = { kind: "sync", from, to, dates, tsScope: per === "week" ? myMon(today) : "period", weeks: [], rows: [] };
  pl.attRows = P.syncAtt !== false ? dates.map(myAttRow) : [];
  await myStage(pl.attRows.some((r) => r.todo) ? "att" : "ts");
}
function myScopeDates(pl) {
  const today = todayStr(), s = pl.tsScope || "period";
  if (s === "period") return myDays(pl.from, pl.to);
  if (s === "month") { const d = myD(pl.to); return myDays(ymd(d.getFullYear(), d.getMonth(), 1), [ymdOf(new Date(d.getFullYear(), d.getMonth() + 1, 0)), today].sort()[0]); }
  return myDays(s, [ymdOf(addDays(myD(s), 6)), today].sort()[0]);
}
const myNote = (r) => r.skip && /applied|request|leave|JiraTime|holiday in/i.test(r.skip);
async function myStage(stage) {
  const pl = MY.plan; if (!pl) return;
  pl.stage = stage; pl.step = "preview"; pl.weeks = []; pl.mis = []; pl.notes = [];
  if (stage === "att") {
    pl.rows = pl.attRows.filter((r) => r.todo); pl.notes = pl.attRows.filter(myNote);
  } else if (stage === "ts") {
    const dates = myScopeDates(pl);
    myModal({ title: "📝 Billable timesheet", loading: `Reading Mynd and Jira for ${prettyDate(dates[0])} – ${prettyDate(dates[dates.length - 1])}…` });
    try { await myReadDays(dates); } catch (e) { return myModal({ title: "Sync", error: e.message }); }
    const all = dates.map((d) => myTsRow(d, MY.prefs.syncHours === "jira" ? "jira" : "day"));
    pl.rows = all.filter((r) => r.todo); pl.notes = all.filter(myNote);
    for (const d of dates) { const i = myDayInfo(d), j = myJiraDay(d).secs; if (i.ents.length && j && j - i.mins * 60 >= 900) pl.mis.push({ iso: d, mynd: i.mins * 60, jira: j }); }
  } else {
    const dates = myScopeDates(pl), mons = dates.map(myMon);
    myModal({ title: "📤 Submit weeks", loading: "Checking which weeks are complete in Mynd…" });
    try { await myLoadWeeks(); await pool([...new Set(mons)], 2, (mo) => myLoadWeek(mo, true)); } catch (e) { return myModal({ title: "Sync", error: e.message }); }
    pl.rows = []; pl.weeks = myWeeksFor(mons); pl.step = "submit";
  }
  myPlanDraw();
}

// ================= the popup =================
function myModal({ title, loading, error }) {
  openModal(`<div class="my-modal"><div class="my-mh"><h3>${esc(title)}</h3><span class="grow"></span><button class="small ghost" data-myact="close">✕</button></div>
    ${loading ? `<p class="muted"><span class="spin"></span> ${esc(loading)}</p>` : ""}${error ? `<div class="warnbox">⚠ ${esc(error)}</div>` : ""}</div>`);
}
const mySecs = (x) => (x.t0 ? ` ${Math.round((Date.now() - x.t0) / 1000)}s` : "");
function myPlanDraw() {
  const pl = MY.plan; if (!pl || pl.hidden) return;
  const P = MY.prefs, acts = MY.meta.acts, ag = MY.meta.accts[P.act], projs = Object.entries(MY.meta.projs).find(([k]) => k.startsWith(`${P.act}|${P.acc}|`))?.[1];
  const tsLabel = `${myNameOf(acts, P.act)} · ${myNameOf(ag?.accounts, P.acc)} · ${myNameOf(projs, P.proj) || "project not loaded"} · ${myNameOf(ag?.groups, P.grp)} / ${myNameOf(MY.meta.subs[P.grp], P.sub)}`;
  const attLabel = `${myAmPm(P.inT)} – ${myAmPm(P.outT)} · “${P.reason}”${P.remarks ? " · " + P.remarks : ""}`;
  const sync = pl.kind === "sync", kind = sync ? pl.stage : pl.kind;
  const rows = pl.rows || [], ready = rows.filter((r) => r.todo && r.on !== false && !r.proof && !r.error);
  const sent = rows.some((r) => r.proof || r.error), step = pl.step || (sent ? "result" : "preview");
  const title = sync ? `⚡ Sync Mynd with Jira <small class="muted">${esc(prettyDate(pl.from))} – ${esc(prettyDate(pl.to))}</small>` : kind === "att" ? "🕘 Past attendance" : "📝 Billable timesheet";
  const ORD = { att: 0, ts: 1, submit: 2 };
  const stepper = sync ? `<div class="my-steps">${[["att", "🕘 Attendance"], ["ts", "📝 Billable timesheet"], ["submit", "📤 Submit weeks"]].map(([k, l], n) =>
    `<span class="${k === pl.stage ? "on" : ORD[k] < ORD[pl.stage] ? "done" : ""}">${ORD[k] < ORD[pl.stage] ? "✓" : n + 1}. ${l}</span>`).join("<i>›</i>")}</div>` : "";
  const row = (r, k) => `<tr class="${r.proof ? "done" : r.error ? "failed" : r.todo ? (r.on === false ? "off" : "ready") : "nothing"}">
      <td>${r.todo && !sent && step === "preview" ? `<input type="checkbox" data-myon="${k}" ${r.on === false ? "" : "checked"}>` : ""}</td>
      <td class="nowrap"><b>${esc(prettyDate(r.iso))}</b><small class="muted">${DOW[(myD(r.iso).getDay() + 6) % 7]}</small></td>
      <td>${r.kind === "att" ? '<span class="my-k att">🕘 attendance</span>' : '<span class="my-k ts">📝 timesheet</span>'}</td>
      <td class="tiny">${esc(r.i.status || MYDT[r.i.type] || "")}${r.i.inT ? `<small>in ${esc(r.i.inT)}</small>` : ""}${r.i.mins ? `<small>🗒 ${fmtH(r.i.mins * 60)}</small>` : ""}</td>
      <td class="tiny my-jw">${r.jd.items.length ? r.jd.items.slice(0, 3).map((x) => `<div><b>${esc(x.key)}</b> ${esc(secsToDur(x.secs))} <span class="muted">${esc(x.summary.slice(0, 50))}</span></div>`).join("") : '<span class="muted">no Jira worklog</span>'}</td>
      <td class="tiny">${!r.todo ? `<span class="muted">skip — ${esc(r.skip)}</span>` : r.kind === "att" ? `${esc(r.todo.text)}<small>${esc(r.todo.reason)}</small>`
        : `<b>${esc(myHM(r.todo.secs))}h</b>${sent || step !== "preview" ? `<small>${esc(r.todo.desc)}</small>` : `<textarea class="my-desc" data-myk="${k}" rows="2">${esc(r.todo.desc)}</textarea>`}`}</td>
      <td class="tiny">${r.proof ? `<span class="st-success">✓ ${r.proof}</span>` : r.error ? `<span class="st-failed">✕ ${esc(r.error)}</span>` : r.running ? `<span class="spin"></span> sending…${mySecs(r)}` : r.todo ? (r.on === false ? '<span class="muted">left out</span>' : '<span class="muted">not sent yet</span>') : ""}</td></tr>`;
  const canSub = (pl.weeks || []).filter((w) => w.on && !w.missing.length && !w.proof);
  const weeksHtml = pl.weeks?.length ? `<h4>📤 Final submission</h4><p class="muted tiny" style="margin:0 0 6px">Submitted weeks go to your manager and cannot be changed in Mynd any more.</p>
    <table class="gl-tbl my-pt">${pl.weeks.map((w, k) => `<tr class="${w.proof ? "done" : w.error ? "failed" : ""}"><td>${!w.proof && !w.missing.length && step === "submit" ? `<input type="checkbox" data-mywk="${k}" ${w.on ? "checked" : ""}>` : ""}</td>
      <td><b>Week ${w.week}</b><small class="muted">${esc(prettyDate(w.monday))} – ${esc(prettyDate(ymdOf(addDays(myD(w.monday), 6))))}</small></td><td class="tiny">${esc(w.status)}</td>
      <td class="tiny">${w.missing.length ? `<span class="muted">not complete — no entry for ${w.missing.map((d) => esc(prettyDate(d).slice(0, 6))).join(", ")}</span>` : "all working days filled"}</td>
      <td class="tiny">${w.proof ? `<span class="st-success">✓ ${w.proof}</span>` : w.error ? `<span class="st-failed">✕ ${esc(w.error)}</span><div style="margin-top:6px"><button class="small primary-s" data-myact="assist:${k}" title="Opens the week in a new Mynd tab; you press Submit → Yes, JiraTime watches until Mynd shows it as submitted">🖐 Submit it in Mynd — JiraTime watches</button></div>` : w.running ? `<span class="spin"></span> submitting…${mySecs(w)}${w.progress ? `<small class="muted">${esc(w.progress)}</small>` : ""}` : ""}</td></tr>`).join("")}</table>`
    : kind === "submit" ? '<div class="my-ok">✅ No draft week to submit in this period — every week is already submitted, or not over yet.</div>' : "";
  const misHtml = pl.mis?.length ? `<details class="my-mis"><summary>⚖ ${pl.mis.length} day${pl.mis.length === 1 ? "" : "s"} with fewer hours in Mynd than in Jira</summary><table class="gl-tbl">${pl.mis.map((m) => `<tr><td>${esc(prettyDate(m.iso))}</td><td>Mynd ${fmtH(m.mynd)}</td><td>Jira ${fmtH(m.jira)}</td><td class="muted tiny">already in Mynd — change it there if needed</td></tr>`).join("")}</table></details>` : "";
  const notesHtml = pl.notes?.length ? `<details class="my-mis"><summary>⏭ ${pl.notes.length} day${pl.notes.length === 1 ? "" : "s"} left out — already applied, leave or holiday</summary><table class="gl-tbl">${pl.notes.map((r) => `<tr><td>${esc(prettyDate(r.iso))}</td><td class="muted tiny">${esc(r.skip)}</td></tr>`).join("")}</table></details>` : "";
  const okN = rows.filter((r) => r.proof).length, badN = rows.filter((r) => r.error).length;
  const nextBtn = (st, label) => `<button class="primary" data-myact="stage:${st}" style="width:auto;margin:0">${label}</button>`;
  const what = kind === "att" ? "attendance" : "timesheet";
  const foot = step === "running" ? `<span class="spin"></span><span class="muted tiny">Sending to Mynd — keep the Mynd tab open…</span><span class="grow"></span><button class="small ghost" data-myact="hide" title="Close this window; JiraTime keeps sending and shows a message when done">Hide — keep running</button>`
    : step === "preview" ? `<span class="muted tiny">Nothing has been sent yet.</span><span class="grow"></span>${sync ? `<button data-myact="stage:${kind === "att" ? "ts" : "submit"}">Skip ${kind === "att" ? "attendance" : "timesheet"} →</button>` : '<button data-myact="close">Cancel</button>'}
      <button class="primary" data-myact="apply" style="width:auto;margin:0" ${ready.length ? "" : "disabled"}>Apply ${ready.length} ${what} to Mynd</button>`
    : step === "submit" ? `<span class="tiny">${canSub.length ? "<b>Submit the completed weeks for approval?</b>" : ""}</span><span class="grow"></span><button data-myact="close">${canSub.length ? "Not now" : "Close"}</button>
      ${canSub.length ? `<button class="primary" data-myact="submitweeks" style="width:auto;margin:0">📤 Submit ${canSub.length} week${canSub.length === 1 ? "" : "s"}</button>` : ""}`
    : step === "result" && sync && kind === "att" ? `<span class="tiny">${okN} sent${badN ? `, <span class="st-failed">${badN} failed</span>` : ""}. Every ✓ was read back from Mynd.</span><span class="grow"></span><button data-myact="close">Close</button>${nextBtn("ts", "Next: 📝 Billable timesheet →")}`
    : step === "result" && (sync || kind === "ts") && kind !== "submit" ? `<span class="tiny">${okN} sent${badN ? `, <span class="st-failed">${badN} failed</span>` : ""}. Every ✓ was read back from Mynd.</span><span class="grow"></span><button data-myact="close">Close</button>${nextBtn("submit", "Next: 📤 Submit weeks →")}`
    : `<span class="tiny">${okN + (pl.weeks || []).filter((w) => w.proof).length} done${badN ? `, <span class="st-failed">${badN} failed — reasons in the table</span>` : ""}. Every ✓ was read back from Mynd.</span><span class="grow"></span><button class="primary" data-myact="close" style="width:auto;margin:0">Close</button>`;
  const scopeSel = sync && kind === "ts" && step === "preview" ? (() => {
    const d = myD(pl.to), mons = [...new Set(myDays(pl.from, pl.to).map(myMon))];
    const opts = [["period", `This period (${prettyDate(pl.from).slice(0, 6)} – ${prettyDate(pl.to).slice(0, 6)})`], ["month", `Whole ${MONTHS[d.getMonth()]}`], ...mons.map((mo) => [mo, `Week ${isoWeek(mo)} (${prettyDate(mo).slice(0, 6)} – ${prettyDate(ymdOf(addDays(myD(mo), 6))).slice(0, 6)})`])];
    return `<div><label class="tiny">Fill timesheet for <select data-myscope>${opts.map(([v, l]) => `<option value="${v}" ${v === (pl.tsScope || "period") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
      <label class="tiny" style="margin-left:14px">Hours per day <select data-myhours><option value="day" ${P.syncHours !== "jira" ? "selected" : ""}>full Mynd day (9h) on days with Jira work</option><option value="jira" ${P.syncHours === "jira" ? "selected" : ""}>same as Jira</option></select></label></div>`;
  })() : "";
  const setLine = kind === "submit" ? "" : `<div class="my-set tiny">${kind === "ts" ? `<div>📝 <b>Timesheet:</b> ${esc(tsLabel)} · hours ${sync ? "" : "from " + esc(P.hours)}</div>` : ""}${kind === "att" ? `<div>🕘 <b>Attendance:</b> ${esc(attLabel)}</div>` : ""}
      ${scopeSel}${step === "preview" ? '<button class="small ghost" data-myact="close">change settings</button>' : ""}</div>`;
  const okMsg = kind === "att" ? "✅ No attendance needed — every past working day is present, already applied, or on leave." : "✅ Mynd timesheet already matches Jira for these days — nothing to send.";
  const table = kind === "submit" || (!rows.length && pl.weeks?.length) ? "" : rows.length ? `<div class="my-tw"><table class="gl-tbl my-pt"><tr><th></th><th>Day</th><th>What</th><th>Mynd now</th><th>Jira work</th><th>Will send</th><th>Proof from Mynd</th></tr>${rows.map(row).join("")}</table></div>` : `<div class="my-ok">${okMsg}</div>`;
  const box = document.querySelector("#modalBox .my-modal") ? $("#modalBox") : null;
  const html = `<div class="my-modal" ${step === "running" ? "data-sticky" : ""}><div class="my-mh"><h3>${title}</h3><span class="grow"></span>${step === "running" ? "" : '<button class="small ghost" data-myact="close">✕</button>'}</div>
    ${stepper}${setLine}${table}${notesHtml}${misHtml}${weeksHtml}<div class="my-foot">${foot}</div></div>`;
  if (box) box.innerHTML = html; else openModal(html);
  $("#modalBox").querySelectorAll(".my-desc").forEach((t) => t.addEventListener("input", () => { pl.rows[+t.dataset.myk].todo.desc = t.value; }));
}
function myDoneToast(pl) {
  if (!pl.hidden) return;
  pl.hidden = false;
  const ok = (pl.rows || []).filter((r) => r.proof).length + (pl.weeks || []).filter((w) => w.proof).length, bad = (pl.rows || []).filter((r) => r.error).length + (pl.weeks || []).filter((w) => w.error).length;
  toast(`Mynd: ${ok} done${bad ? `, ${bad} failed` : ""} — opening the result`); myPlanDraw();
}
async function myApply() {
  const pl = MY.plan, todo = pl.rows.filter((r) => r.todo && r.on !== false && !r.proof);
  if (!todo.length || MY.busy) return;
  const nAtt = todo.filter((r) => r.kind === "att").length, nTs = todo.length - nAtt;
  if (!await uiConfirm(`Send to Mynd now?\n\n${nTs ? `📝 ${nTs} timesheet entr${nTs === 1 ? "y" : "ies"}\n` : ""}${nAtt ? `🕘 ${nAtt} past-attendance request${nAtt === 1 ? "" : "s"} (to ${MY.approver || "your manager"} for approval)` : ""}`, { title: "Final check", ok: "Send to Mynd", danger: false })) return;
  MY.busy = true; pl.step = "running"; myPlanDraw();
  const uidv = await myWho().catch((e) => { toast(e.message); return ""; });
  if (uidv) for (const r of todo) {
    r.running = true; r.t0 = Date.now(); myPlanDraw();
    const tick = setInterval(() => { if (r.running) myPlanDraw(); }, 1000);
    try { r.proof = r.kind === "att" ? await mySendAtt(r.iso, uidv) : await mySendTs(r.iso, r.todo.secs, r.todo.desc, uidv); }
    catch (e) { r.error = e.message; }
    clearInterval(tick); r.running = false; myPlanDraw();
  }
  MY.busy = false; MY.wk = {}; MY.cal = {};
  for (const r of todo) if (r.proof) (r.kind === "att" ? MY.selAtt : MY.selTs).delete(r.iso);
  await Promise.all([myLoadWeeks(), myLoadRequests()]).catch(() => {});
  if (pl.kind === "ts") {          // picked days by hand: offer to submit their weeks right away
    const mons = pl.rows.map((r) => myMon(r.iso));
    await pool([...new Set(mons)], 2, (mo) => myLoadWeek(mo, true).catch(() => null));
    pl.weeks = myWeeksFor(mons); pl.step = pl.weeks.some((w) => !w.missing.length) ? "submit" : "done";
  } else pl.step = pl.kind === "sync" ? "result" : "done";
  myPlanDraw(); myDoneToast(pl); myRefreshPage();
}
async function mySubmitWeeks() {
  const pl = MY.plan, list = pl.weeks.filter((w) => w.on && !w.missing.length && !w.proof); if (!list.length || MY.busy) return;
  if (!await uiConfirm(`Submit ${list.length} week${list.length === 1 ? "" : "s"} for approval?\n\n${list.map((w) => `Week ${w.week} (${prettyDate(w.monday)})`).join("\n")}\n\nAfter submitting they cannot be changed in Mynd.`, { title: "Final submission", ok: "Submit", danger: false })) return;
  MY.busy = true; pl.step = "running"; myPlanDraw();
  for (const w of list) {
    w.running = true; w.t0 = Date.now(); myPlanDraw();
    const tick = setInterval(() => { if (w.running) myPlanDraw(); }, 1000);
    try { w.proof = await mySendSubmit(w); } catch (e) { w.error = e.message; }
    w.status = MY.weeks?.find((x) => x.start === w.monday)?.status || w.status;
    clearInterval(tick); w.running = false; myPlanDraw();
  }
  MY.busy = false; pl.step = "done"; myPlanDraw(); myDoneToast(pl); myRefreshPage();
}
/** Backup that always works: the user presses Submit → Yes in a Mynd tab, JiraTime reads My timesheets until the week is submitted. */
async function myAssist(k) {
  const pl = MY.plan, w = pl?.weeks?.[k]; if (!w || MY.busy) return;
  // opened from this click (not by the agent), so the browser never blocks it; the linked Mynd tab stays as it is
  const tab = window.open(myBase() + "/asperm/servlet/ggs.erm.servlet.timesheet.TimeSheetS?mode=createTimesheet", "jtm-mynd-view");
  if (!tab) return toast("The browser blocked the new tab — allow pop-ups for this site");
  toast(`Mynd opened in a new tab: go to week ${w.week}, press Submit, then Yes`);
  w.error = ""; w.running = true; w.t0 = Date.now(); w.progress = `in the new Mynd tab: week ${w.week} → Submit → Yes. JiraTime is watching…`; MY.busy = true; myPlanDraw();
  const tick = setInterval(myPlanDraw, 1000);
  try {
    for (let i = 0; i < 100 && !w.proof; i++) {
      await sleep(3000); await myLoadWeeks().catch(() => {});
      const now = MY.weeks?.find((x) => x.start === w.monday);
      if (now && !/draft|saved|new/i.test(now.status)) {
        w.status = now.status; w.proof = `week ${now.week} · ${now.hours}h · now “${esc(now.status)}”`;
        myHist.add({ kind: "submit", date: w.monday, ref: now.tsId, status: now.status, detail: `week ${now.week} · ${now.hours}h · submitted in Mynd` });
      }
    }
    if (!w.proof) w.error = "Still a draft after 5 minutes — submit it in Mynd, then press ⟳ Check status in History";
  } finally { clearInterval(tick); w.running = false; w.progress = ""; MY.busy = false; myPlanDraw(); myRefreshPage(); }
}
async function mySubmitWeek(monday) {
  if (MY.busy) return toast("Still sending to Mynd — wait for it to finish");
  const w = MY.weeks?.find((x) => x.start === monday);
  MY.plan = { kind: "ts", rows: [], weeks: [{ monday, week: w?.week || isoWeek(monday), status: w?.status || "", missing: [], on: true }], step: "submit" };
  myPlanDraw();
}
function myRefreshPage() { if (document.querySelector('.nav.active')?.dataset.view === "mynd") myRender(); }

// ================= history tab =================
function myHistHtml() {
  const l = myHist.get(), ico = { att: "🕘", ts: "📝", submit: "📤" }, nm = { att: "Past attendance", ts: "Timesheet entry", submit: "Week submitted" };
  return `<div class="card"><div class="row-actions" style="margin:0 0 8px"><h4 style="margin:0">🗂 History — everything JiraTime sent to Mynd</h4><span class="grow"></span>
      <button class="small" data-myact="histrefresh">⟳ Check status in Mynd</button><button class="small ghost" data-myact="histcsv">⬇ CSV</button></div>
    <table class="gl-tbl my-ht"><tr><th>When</th><th>What</th><th>Day</th><th>Details</th><th>Mynd proof</th><th>Status now</th><th></th></tr>${l.map((h) => `<tr>
      <td class="muted tiny nowrap">${esc(fmtDateTime(h.at))}</td><td class="nowrap">${ico[h.kind] || ""} ${nm[h.kind] || h.kind}</td><td class="nowrap">${esc(prettyDate(h.date))}</td>
      <td class="tiny">${h.mins ? `<b>${fmtH(h.mins * 60)}</b> · ${esc(h.project || "")}<small class="muted">${esc(h.detail || "")}</small>` : esc(h.detail || "")}</td>
      <td class="tiny nowrap">#${esc(h.ref || "")}</td>
      <td><span class="eff ${/approv/i.test(h.status) && !/pending/i.test(h.status) ? "good" : /reject|gone|deleted/i.test(h.status) ? "low" : /draft/i.test(h.status) ? "over" : "noest"}">${esc(h.status || "")}</span>${h.checked ? `<small class="muted">checked ${esc(agoText(Date.parse(h.checked)))}</small>` : ""}</td>
      <td class="nowrap">${h.kind === "ts" && /draft|saved|new/i.test(h.status) ? `<button class="small" data-myact="modify:${esc(h.id)}" title="Change hours / description before you submit">✎ Modify</button> <button class="small ghost danger" data-myact="undo:${esc(h.id)}" title="Remove this entry before you submit">↶ Undo</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="muted">Nothing sent yet.</td></tr>'}</table>
    <p class="muted tiny" style="margin:8px 0 0">Modify and Undo are possible while a week is still a draft (not submitted). Submitted or approved weeks can only be changed by your manager in Mynd.</p></div>`;
}
async function myHistRefresh() {
  toast("Checking in Mynd…");
  try {
    await Promise.all([myLoadWeeks(), myLoadRequests()]);
    const l = myHist.get();
    await pool([...new Set(l.filter((h) => h.kind === "ts").map((h) => h.week))], 2, (mo) => myLoadWeek(mo, true).catch(() => null));
    for (const h of l) {
      if (h.kind === "att") { const q = MY.requests.find((x) => x.id === h.ref); h.status = q ? q.status : "not in My requests"; }
      else if (h.kind === "ts") { const e = MY.wk[h.week]?.entries.find((x) => x.id === h.ref); const w = MY.weeks.find((x) => x.start === h.week); h.status = !e ? "gone from Mynd" : w?.status || "Draft"; if (e) h.mins = e.mins; }
      else if (h.kind === "submit") { const w = MY.weeks.find((x) => x.start === h.date); h.status = w?.status || h.status; }
      h.checked = new Date().toISOString();
    }
    myHist.set(l); myRender();
  } catch (e) { toast(e.message); }
}
async function myHistChange(act, id) {
  const h = myHist.get().find((x) => x.id === id); if (!h) return;
  const ok = await uiConfirm(`${act === "undo" ? "Remove" : "Change"} the ${fmtH(h.mins * 60)} entry of ${prettyDate(h.date)}?\n\nJiraTime opens this week in your Mynd tab; ${act === "undo" ? "delete the entry there" : "edit hours / description there"} and come back — the History is checked again automatically.`, { title: act === "undo" ? "Undo timesheet entry" : "Modify timesheet entry", ok: "Open in Mynd", danger: false });
  if (!ok) return;
  const r = await myCall({ type: "MY_GOTO", path: "/asperm/servlet/ggs.erm.servlet.timesheet.TimeSheetS?mode=createTimesheet" }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) return toast(r?.error || "Could not open the week");
  MYA.win?.focus();
  const back = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", back); setTimeout(myHistRefresh, 800); } };
  document.addEventListener("visibilitychange", back);
}

(function myInit() {
  const view = $("#view-mynd"); if (!view) return;
  view.addEventListener("click", async (e) => {
    const d = e.target.closest("[data-myd]"); if (d) { const iso = d.dataset.myd, sel = mySel(); sel.has(iso) ? sel.delete(iso) : sel.add(iso); myCalDraw(); return; }
    const b = e.target.closest("[data-myact]"); if (!b) return;
    const [a, arg] = b.dataset.myact.split(/:(.*)/s);
    if (a === "prev" || a === "next") { const t = new Date(MY.y, MY.m + (a === "next" ? 1 : -1), 1); MY.y = t.getFullYear(); MY.m = t.getMonth(); myCalDraw(); myMonthData().then(myCalDraw); }
    else if (a === "mode") { MY.mode = arg; myRender(); }
    else if (a === "sync") mySync();
    else if (a === "histrefresh") myHistRefresh();
    else if (a === "histcsv") download(`mynd-history-${todayStr()}.csv`, csv([["sent at", "what", "day", "minutes", "project", "details", "mynd ref", "status"], ...myHist.get().map((h) => [h.at, h.kind, h.date, h.mins || "", h.project || "", h.detail || "", h.ref || "", h.status || ""])]));
    else if (a === "modify" || a === "undo") myHistChange(a, arg);
    else if (a === "selnone") { mySel().clear(); myCalDraw(); }
    else if (a === "selauto") {
      const n = new Date(MY.y, MY.m + 1, 0).getDate(), sel = mySel(); let added = 0;
      for (let k = 1; k <= n; k++) { const iso = ymd(MY.y, MY.m, k), i = myDayInfo(iso); if (i.type === "WO" || i.type === "H" || i.jt) continue;
        if (MY.mode === "att" ? myCanAtt(iso, i) && i.absent : !i.mins && (monthData(iso).byDate[iso]?.secs || 0) > 0) { sel.add(iso); added++; } }
      myCalDraw(); if (!added) toast(MY.mode === "att" ? "No absent days without a request this month" : "No days with Jira time that are missing in Mynd");
    }
    else if (a === "submitweek") mySubmitWeek(arg);
    else if (a === "reload") { MY.wk = {}; MY.cal = {}; await myAfterConnect(); }
    else if (a === "preview") myPreview();
    else if (a === "apply") myApply();
    else if (a === "openweek") { const r = await myCall({ type: "MY_GOTO", path: "/asperm/servlet/ggs.erm.servlet.timesheet.TimeSheetS?mode=createTimesheet" }).catch((err) => ({ ok: false, error: err.message })); if (r?.ok) { MYA.win?.focus(); toast(`Opened the timesheet in the Mynd tab — go to the week of ${prettyDate(arg)} and press Submit there`); } else toast(r?.error || "Could not open"); }
  });
  // the preview popup
  $("#modalBox").addEventListener("click", (e) => {
    if (!e.target.closest(".my-modal")) return;
    const b = e.target.closest("[data-myact]");
    if (b) {
      e.stopPropagation(); const a = b.dataset.myact;
      if (a === "close") { if (!MY.busy) { closeModal(); myRefreshPage(); } }
      else if (a === "hide") { if (MY.plan) MY.plan.hidden = true; closeModal(); toast("Still sending to Mynd in the background — the result opens here when it is done"); }
      else if (a === "apply") myApply(); else if (a === "submitweeks") mySubmitWeeks();
      else if (a.startsWith("stage:") && !MY.busy) myStage(a.slice(6));
      else if (a.startsWith("assist:")) myAssist(+a.slice(7));
      return;
    }
  });
  $("#modalBox").addEventListener("change", (e) => {
    if (!MY.plan || !e.target.closest(".my-modal")) return;
    const sc = e.target.closest("[data-myscope]"); if (sc) { MY.plan.tsScope = sc.value; myStage("ts"); return; }
    const hs = e.target.closest("[data-myhours]"); if (hs) { MY.prefs.syncHours = hs.value; mySave(); myStage("ts"); return; }
    const on = e.target.closest("[data-myon]"); if (on) { MY.plan.rows[+on.dataset.myon].on = on.checked; myPlanDraw(); }
    const wk = e.target.closest("[data-mywk]"); if (wk) { MY.plan.weeks[+wk.dataset.mywk].on = wk.checked; myPlanDraw(); }
  });
  $("#myOpen").onclick = () => {
    if (MYA.ready && MYA.win && !MYA.win.closed) { MYA.win.focus(); toast("Already connected — switched to the Mynd tab"); return; }
    MYA.win = window.open(myBase() + MY_HOME, "jt-mynd-" + location.host.replace(/[^a-z0-9]/gi, "-")); myWatch(MYA.win);
  };
  // stay linked: the agent re-announces every 5 s; we also check it every 20 s and after this page is reloaded
  if (window.opener && !window.opener.closed) myWatch(window.opener, 90);
  setInterval(async () => {
    if (!MYA.ready || MY.busy) return;
    try { const r = await myCall({ type: "MY_PING" }, 6000); if (!r?.ok) throw new Error("no"); }
    catch { MYA.ready = false; MYA.lost = Date.now(); myPill(); if (MYA.win && !MYA.win.closed) myWatch(MYA.win, 600); }
  }, 20000);
  if (location.hash === "#mynd") { history.replaceState(null, "", location.pathname); setTimeout(() => document.querySelector('.nav[data-view="mynd"]')?.click(), 300); if (window.opener && !window.opener.closed) myWatch(window.opener, 60); }
  JT.on("view", (v) => { if (v === "mynd") myRender(); });
  fetch("/mynd-agent.js").then((r) => r.text()).then((code) => {
    code = code.replace(/__APP_ORIGIN__/g, location.origin);
    $("#myBm").setAttribute("href", "javascript:" + encodeURIComponent(code));
    $("#myBm").addEventListener("click", (e) => { e.preventDefault(); toast("Drag this to your bookmarks bar, then click it inside the Mynd tab."); });
    $("#myCopy").onclick = async () => { await navigator.clipboard.writeText(code); toast("Script copied — paste it in the Mynd tab's DevTools console (type “allow pasting” first)."); };
  }).catch(() => {});
  myPill();
})();
window.MYND = MY;
