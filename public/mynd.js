"use strict";
/* 🟢 Mynd (myemploywise.com) timesheet & attendance, filled from Jira.
   Mynd is reached through the "JiraTime Mynd Agent" bookmark running inside your logged-in Mynd tab (postMessage only),
   so it works wherever that tab works (VDI / office network). Nothing is changed in Mynd before you press Apply,
   and days that already have a timesheet entry or an attendance request are never touched.
   Uses globals from app.js (S, $, esc, toast, loadMonth, monthData, pool, …). */

const MYA = { win: null, ready: false, origin: "https://www.myemploywise.com", info: null, hint: "" };
const MY = {
  uid: "", name: "", weeks: null, requests: null, cal: {}, wk: {}, meta: { acts: null, accts: {}, projs: {}, subs: {} },
  y: new Date().getFullYear(), m: new Date().getMonth(), sel: new Set(), plan: null, busy: false, err: "",
  prefs: (() => { const d = { act: "", acc: "", proj: "", grp: "", sub: "", hours: "jira", fixed: 9, att: true, ts: true, inT: "09:30", outT: "18:30", offDays: false };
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
  const first = !MYA.ready;
  MYA.origin = e.origin; MYA.win = e.source; MYA.ready = true;
  e.source.postMessage({ jtm: "ack" }, e.origin);
  myPill();
  if (first) { toast("Mynd connected ✓"); myAfterConnect(); }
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
    else if (cur && n.tagName === "is_Absent") out[cur].absent = t === "1";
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
function myPill() {
  const p = $("#myPill"); if (!p) return;
  p.className = "pill " + (MYA.ready ? "ok" : "warn");
  p.textContent = MYA.ready ? `● Mynd connected${MY.name ? " · " + MY.name : ""}` : "Mynd not connected";
  $("#mySetup")?.classList.toggle("hidden", MYA.ready);
}
async function myAfterConnect() {
  MY.err = "";
  try { await myWho(); await Promise.all([myLoadWeeks(), myLoadRequests()]); myPill(); }
  catch (e) { MY.err = e.message; }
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
  return { type, holiday: d?.holiday || c.holiday || "", present, absent, inT: d?.in || "", status: d?.status || "", ents, mins, req, leave, avail: d?.avail || 0 };
}
function myRender() {
  const box = $("#myMain"); if (!box) return;
  myPill();
  if (!MYA.ready) { box.innerHTML = `<div class="card my-hero"><h3>🟢 Mynd timesheet</h3><p class="muted">Connect your Mynd tab above to see your attendance and timesheets here.</p></div>`; return; }
  const P = MY.prefs, today = todayStr(), wkThis = MY.weeks?.find((w) => w.start === myMon(today));
  const pendTs = (MY.weeks || []).filter((w) => /pending|draft|saved/i.test(w.status)).length, pendReq = (MY.requests || []).filter((r) => /pending/i.test(r.status)).length;
  const absentCount = Object.entries(MY.cal[monthKey(MY.y, MY.m)] || {}).filter(([d, c]) => c.absent && d <= today).length;
  box.innerHTML = `${MY.err ? `<div class="warnbox">⚠ ${esc(MY.err)}</div>` : ""}
    <div class="stats my-stats">
      <div class="stat"><b>${esc(MY.name || "—")}</b><span>Mynd user ${esc(MY.uid || "")}</span></div>
      <div class="stat"><b>${wkThis ? wkThis.hours + "h" : "0h"}</b><span>timesheet this week</span><small>${esc(wkThis?.status || "not started")}</small></div>
      <div class="stat"><b>${pendTs}</b><span>timesheets pending</span><small>of ${(MY.weeks || []).length} recent weeks</small></div>
      <div class="stat"><b>${pendReq}</b><span>requests pending approval</span></div>
      <div class="stat ${absentCount ? "bad" : ""}" id="myAbs"><b>${absentCount}</b><span>absent days in ${MONTHS[MY.m].slice(0, 3)}</span><small>without attendance</small></div></div>
    <div class="my-grid">
      <div class="card my-cal-card">
        <div class="row-actions" style="margin:0 0 8px"><button class="small" data-myact="prev">◀</button><b class="my-mt">${MONTHS[MY.m]} ${MY.y}</b><button class="small" data-myact="next">▶</button><span class="grow"></span>
          <button class="small" data-myact="selabsent" title="Working days marked absent, without a request">Select absent days</button>
          <button class="small" data-myact="seljira" title="Days with Jira time but no Mynd timesheet entry">Select days to fill</button>
          <button class="small ghost" data-myact="selnone">Clear</button><button class="small ghost" data-myact="reload" title="Read Mynd again">⟳</button></div>
        <div id="myCal" class="my-cal"><p class="muted tiny"><span class="spin"></span> Reading Mynd and Jira…</p></div>
        <div class="legend tiny"><span><i class="lg my-p"></i>present</span><span><i class="lg my-a"></i>absent</span><span><i class="lg my-r"></i>request pending</span><span><i class="lg my-off"></i>off / holiday</span><span>🗒 timesheet hours · 🔷 Jira hours</span></div>
      </div>
      <div class="card my-form">
        <h4 style="margin:0 0 8px">What to do for the selected days <span class="muted tiny" id="mySelN"></span></h4>
        <label class="check"><input type="checkbox" id="myTsOn" ${P.ts ? "checked" : ""}> <b>Fill timesheet</b></label>
        <div class="my-fields" id="myTsBox">
          <label>Activity <select id="myAct"><option>…</option></select></label>
          <label>Account <select id="myAcc"><option>…</option></select></label>
          <label class="wide">Project <input id="myProjQ" placeholder="search project…" autocomplete="off"><select id="myProj" size="5"></select></label>
          <label>Activity group <select id="myGrp"><option>…</option></select></label>
          <label>Sub group <select id="mySub"><option>…</option></select></label>
          <label>Hours <select id="myHrs"><option value="jira" ${P.hours === "jira" ? "selected" : ""}>Hours logged in Jira that day</option><option value="fixed" ${P.hours === "fixed" ? "selected" : ""}>Fixed hours</option><option value="avail" ${P.hours === "avail" ? "selected" : ""}>Mynd available hours (shift)</option></select></label>
          <label id="myFixL" class="${P.hours === "fixed" ? "" : "hidden"}">Fixed <input id="myFix" type="number" min="0.5" max="24" step="0.5" value="${esc(P.fixed)}"></label>
          <p class="muted tiny wide">Description is taken from your Jira worklogs of that day (issue key, summary and your comments); you can edit each one in the preview.</p>
        </div>
        <label class="check" style="margin-top:10px"><input type="checkbox" id="myAttOn" ${P.att ? "checked" : ""}> <b>Request past attendance</b> for absent working days</label>
        <div class="my-fields" id="myAttBox"><label>In <input id="myIn" type="time" value="${esc(P.inT)}"></label><label>Out <input id="myOut" type="time" value="${esc(P.outT)}"></label></div>
        <label class="check tiny"><input type="checkbox" id="myOff" ${P.offDays ? "checked" : ""}> also fill weekly-off / holiday days</label>
        <div class="row-actions" style="margin:12px 0 0"><button class="primary" data-myact="preview" style="width:auto;margin:0">Preview</button><span class="muted tiny">Nothing is sent to Mynd until you press Apply.</span></div>
      </div></div>
    <div id="myPlan"></div>
    <div class="my-grid">
      <div class="card"><h4 style="margin:0 0 8px">My timesheets</h4><table class="gl-tbl">${(MY.weeks || []).slice(0, 10).map((w) => `<tr><td><b>Week ${w.week}</b><small class="muted">${esc(prettyDate(w.start))} – ${esc(prettyDate(w.end))}</small></td><td>${w.hours}h</td><td><span class="eff ${/approv/i.test(w.status) ? "good" : /reject/i.test(w.status) ? "low" : "noest"}">${esc(w.status)}</span></td>
        <td><button class="small" data-myact="openweek:${w.start}">Open in Mynd</button></td></tr>`).join("") || '<tr><td class="muted">No timesheets yet.</td></tr>'}</table></div>
      <div class="card"><h4 style="margin:0 0 8px">My requests</h4><table class="gl-tbl">${(MY.requests || []).slice(0, 12).map((r) => `<tr><td><b>${esc(/OD_PA/.test(r.type) ? "Past attendance" : r.type)}</b><small class="muted">${esc(prettyDate(r.from))}${r.to !== r.from ? " – " + esc(prettyDate(r.to)) : ""} · applied ${esc(prettyDate(r.applied))}</small></td>
        <td><span class="eff ${/approv/i.test(r.status) && !/pending/i.test(r.status) ? "good" : /reject/i.test(r.status) ? "low" : "noest"}">${esc(r.status)}</span></td><td class="muted tiny">${esc(r.approver || "")}</td></tr>`).join("") || '<tr><td class="muted">No requests.</td></tr>'}</table></div></div>`;
  const savePref = () => { Object.assign(P, { ts: $("#myTsOn").checked, att: $("#myAttOn").checked, hours: $("#myHrs").value, fixed: +$("#myFix").value || 9, inT: $("#myIn").value || "09:30", outT: $("#myOut").value || "18:30", offDays: $("#myOff").checked }); mySave(); $("#myFixL").classList.toggle("hidden", P.hours !== "fixed"); $("#myTsBox").classList.toggle("dim", !P.ts); $("#myAttBox").classList.toggle("dim", !P.att); };
  ["#myTsOn", "#myAttOn", "#myHrs", "#myFix", "#myIn", "#myOut", "#myOff"].forEach((s) => $(s).addEventListener("change", savePref));
  savePref(); myPickers(); myCalDraw(); myMonthData().then(myCalDraw);
}
function myCalDraw() {
  const el = $("#myCal"); if (!el) return;
  const first = new Date(MY.y, MY.m, 1), days = new Date(MY.y, MY.m + 1, 0).getDate(), lead = (first.getDay() + 6) % 7, today = todayStr();
  let h = DOW.map((d) => `<div class="dow">${d}</div>`).join("") + '<div class="day empty"></div>'.repeat(lead);
  for (let d = 1; d <= days; d++) {
    const iso = ymd(MY.y, MY.m, d), i = myDayInfo(iso), j = monthData(iso).byDate[iso]?.secs || 0;
    const off = i.type === "WO" || i.type === "H", cls = ["day", "my-day", off ? "my-off" : i.req ? "my-r" : i.present ? "my-p" : i.absent && iso <= today ? "my-a" : "", MY.sel.has(iso) ? "selected" : "", iso === today ? "today" : ""].filter(Boolean).join(" ");
    const tip = [MYDT[i.type] || "", i.holiday, i.status, i.inT ? "in " + i.inT : "", i.req ? `past attendance ${i.req.status}` : "", i.leave ? `leave ${i.leave.status}` : "", i.mins ? `timesheet ${fmtH(i.mins * 60)}: ${i.ents.map((e) => e.project).join(", ")}` : "", j ? `Jira ${fmtH(j)}` : ""].filter(Boolean).join("\n");
    h += `<div class="${cls}" data-myd="${iso}" title="${esc(tip)}"><span class="n">${d}</span><span class="my-b">${i.holiday ? "🎉" : i.leave ? "🏖" : ""}${i.present ? "P" : i.req ? "⏳" : i.leave ? "" : i.absent && !off && iso <= today ? "A" : off ? (i.type === "H" ? "H" : "off") : ""}</span>
      <span class="h">${i.mins ? `🗒${fmtH(i.mins * 60)}` : ""}${j ? ` 🔷${fmtH(j)}` : ""}</span></div>`;
  }
  el.innerHTML = `<div class="calendar">${h}</div>`;
  const abs = Object.keys(MY.cal[monthKey(MY.y, MY.m)] || {}).filter((iso) => { const i = myDayInfo(iso); return iso < today && i.absent && !i.present && !i.req && !i.leave && i.type === "W"; }).length, ab = $("#myAbs");
  if (ab) { ab.classList.toggle("bad", !!abs); ab.innerHTML = `<b>${abs}</b><span>absent days in ${MONTHS[MY.m].slice(0, 3)}</span><small>without attendance or request</small>`; }
  $("#mySelN").textContent = MY.sel.size ? `· ${MY.sel.size} day${MY.sel.size === 1 ? "" : "s"} selected` : "· click days in the calendar";
}

// ---------- project picker ----------
async function myPickers() {
  const P = MY.prefs, opt = (list, cur) => list.map((x) => `<option value="${esc(x.id)}" ${String(x.id) === String(cur) ? "selected" : ""}>${esc(x.name)}</option>`).join("");
  try {
    const acts = await myActs(); if (!$("#myAct")) return;
    if (!acts.some((a) => a.id === P.act)) P.act = (acts.find((a) => /billable/i.test(a.name)) || acts[0]).id;
    $("#myAct").innerHTML = opt(acts, P.act);
    const act = acts.find((a) => a.id === P.act), ag = await myAccGrp(act); if (!$("#myAcc")) return;
    if (!ag.accounts.some((a) => a.id === P.acc)) P.acc = ag.accounts[0]?.id || "";
    if (!ag.groups.some((g) => g.id === P.grp)) P.grp = ag.groups[0]?.id || "";
    $("#myAcc").innerHTML = opt(ag.accounts, P.acc) || "<option value=''>no account</option>";
    $("#myGrp").innerHTML = opt(ag.groups, P.grp);
    const [projs, subs] = await Promise.all([P.acc ? myProjects(act, P.acc, [...MY.sel].sort()[0] || todayStr()) : [], P.grp ? mySubs(P.grp) : []]); if (!$("#myProj")) return;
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

// ================= plan / apply =================
async function myPreview() {
  if (!MY.sel.size) return toast("Select days in the calendar first");
  const P = MY.prefs, dates = [...MY.sel].sort(), today = todayStr();
  if (P.ts && !P.proj) return toast("Choose a project");
  const out = $("#myPlan"); out.innerHTML = '<div class="card"><p class="muted"><span class="spin"></span> Checking Mynd and Jira for the selected days…</p></div>';
  try {
    await Promise.all([...new Set(dates.map((d) => d.slice(0, 7)))].map((k) => { const [y, m] = k.split("-").map(Number); return loadMonth(y, m - 1).catch(() => {}); }));
    await myLoadRequests();
    await pool([...new Set(dates.map(myMon))], 2, (mo) => myLoadWeek(mo, true));
  } catch (e) { out.innerHTML = `<div class="warnbox">⚠ ${esc(e.message)}</div>`; return; }
  const acts = MY.meta.acts, act = acts.find((a) => a.id === P.act), ag = MY.meta.accts[P.act], projs = Object.entries(MY.meta.projs).find(([k]) => k.startsWith(`${P.act}|${P.acc}|`))?.[1];
  const label = `${myNameOf(acts, P.act)} · ${myNameOf(ag?.accounts, P.acc)} · ${myNameOf(projs, P.proj)} · ${myNameOf(ag?.groups, P.grp)} / ${myNameOf(MY.meta.subs[P.grp], P.sub)}`;
  MY.plan = dates.map((iso) => {
    const i = myDayInfo(iso), jd = myJiraDay(iso), off = i.type === "WO" || i.type === "H", row = { iso, i, jd };
    // attendance
    if (!P.att) row.att = { skip: "—" };
    else if (iso >= today) row.att = { skip: "today / future — mark in on Mynd" };
    else if (off) row.att = { skip: i.holiday || MYDT[i.type] };
    else if (i.present) row.att = { skip: `present${i.inT ? " (in " + i.inT + ")" : ""}` };
    else if (i.req) row.att = { skip: `request ${i.req.status.toLowerCase()}` };
    else if (i.leave) row.att = { skip: `on leave (${i.leave.status.toLowerCase()})` };
    else row.att = { todo: true, text: `${myAmPm(P.inT)} – ${myAmPm(P.outT)}` };
    // timesheet
    const secs = P.hours === "jira" ? jd.secs : P.hours === "avail" ? Math.round(i.avail * 3600) : Math.round(P.fixed * 3600);
    if (!P.ts) row.ts = { skip: "—" };
    else if (i.ents.length) row.ts = { skip: `already ${fmtH(i.mins * 60)} (${i.ents.map((e) => e.project).join(", ").slice(0, 60)})` };
    else if (off && !P.offDays) row.ts = { skip: i.holiday || MYDT[i.type] };
    else if (i.leave && /approv/i.test(i.leave.status) && !/pending/i.test(i.leave.status)) row.ts = { skip: "on leave" };
    else if (!secs) row.ts = { skip: P.hours === "jira" ? "no time logged in Jira" : "0 hours" };
    else if (secs > 24 * 3600) row.ts = { skip: "more than 24h" };
    else row.ts = { todo: true, secs, desc: jd.desc || "Development" };
    row.status = row.att.todo || row.ts.todo ? "ready" : "nothing";
    return row;
  });
  myPlanDraw(label, act);
}
function myPlanDraw(label) {
  const out = $("#myPlan"); if (!out || !MY.plan) return;
  const n = MY.plan.filter((r) => r.status === "ready").length, nTs = MY.plan.filter((r) => r.ts.todo).length, nAtt = MY.plan.filter((r) => r.att.todo).length;
  const tot = MY.plan.filter((r) => r.ts.todo).reduce((a, r) => a + r.ts.secs, 0);
  out.innerHTML = `<div class="card my-plan"><div class="row-actions" style="margin:0 0 8px"><h4 style="margin:0">Preview</h4><span class="muted tiny">${nTs} timesheet entr${nTs === 1 ? "y" : "ies"} (${fmtH(tot)}) · ${nAtt} attendance request${nAtt === 1 ? "" : "s"}${MY.prefs.ts ? ` · ${esc(label || "")}` : ""}</span><span class="grow"></span>
      <button class="primary" data-myact="apply" style="width:auto;margin:0" ${n && !MY.busy ? "" : "disabled"}>Apply to Mynd</button></div>
    <table class="gl-tbl my-pt"><tr><th>Day</th><th>Mynd today</th><th>Attendance</th><th>Timesheet</th><th>Status</th></tr>${MY.plan.map((r, k) => `<tr class="${r.status}">
      <td class="nowrap"><b>${esc(prettyDate(r.iso))}</b><small class="muted">${DOW[(myD(r.iso).getDay() + 6) % 7]}</small></td>
      <td class="tiny">${esc(r.i.status || MYDT[r.i.type] || "")}${r.i.mins ? `<small>🗒 ${fmtH(r.i.mins * 60)}</small>` : ""}${r.jd.secs ? `<small>🔷 Jira ${fmtH(r.jd.secs)}</small>` : ""}</td>
      <td class="tiny">${r.att.todo ? `<span class="eff high">request</span> ${esc(r.att.text)}` : `<span class="muted">${esc(r.att.skip)}</span>`}</td>
      <td class="tiny">${r.ts.todo ? `<span class="eff good">${esc(myHM(r.ts.secs))}h</span> <textarea class="my-desc" data-myk="${k}" rows="2">${esc(r.ts.desc)}</textarea>` : `<span class="muted">${esc(r.ts.skip)}</span>`}</td>
      <td class="tiny nowrap">${r.result ? r.result : r.status === "ready" ? "ready" : '<span class="muted">nothing to do</span>'}</td></tr>`).join("")}</table></div>`;
  out.querySelectorAll(".my-desc").forEach((t) => t.addEventListener("input", () => { MY.plan[+t.dataset.myk].ts.desc = t.value; }));
}
async function myApply() {
  const P = MY.prefs, todo = MY.plan.filter((r) => r.status === "ready");
  if (!todo.length || MY.busy) return;
  const nTs = todo.filter((r) => r.ts.todo).length, nAtt = todo.filter((r) => r.att.todo).length;
  if (!await uiConfirm(`Send to Mynd now?\n\n${nTs ? `• ${nTs} timesheet entr${nTs === 1 ? "y" : "ies"}\n` : ""}${nAtt ? `• ${nAtt} past attendance request${nAtt === 1 ? "" : "s"} (they go to your manager for approval)` : ""}`, { title: "Apply to Mynd", ok: "Apply", danger: false })) return;
  MY.busy = true; myPlanDraw();
  const uidv = await myWho().catch((e) => { toast(e.message); return ""; }); if (!uidv) { MY.busy = false; return myPlanDraw(); }
  const act = MY.meta.acts.find((a) => a.id === P.act), acc = MY.meta.accts[P.act]?.accounts.find((a) => a.id === P.acc);
  for (const r of todo) {
    const res = [];
    if (r.att.todo) {
      try {
        let salt = MY.salt;
        if (!salt) { const pg = await myCall({ type: "MY_PAGE", path: "/asperm/servlet/ggs.erm.beans.web.ODRequest" }); salt = (String(pg?.text || "").match(/csrfPreventionSalt["'\s]*(?:value)?\s*[=:]\s*["']?([A-Za-z0-9_-]{8,})/) || [])[1] || ""; MY.salt = salt; }
        if (!salt) throw new Error("security code (csrf) not found — open “Mark In at an earlier time” in the Mynd tab once, then click the bookmark again");
        const chk = myXml(await myPost("setup1.pastAttendenceN", { mode: "chekValidInOutDateTime", startdate: mySlash(r.iso), indate: mySlash(r.iso), outdate: mySlash(r.iso), hhmm_in: myAmPm(P.inT), hhmm_out: myAmPm(P.outT), applied_by: uidv }));
        if (xv(chk.documentElement, "date_validity") === "0") throw new Error("Mynd says the in/out time is not valid for this day");
        await myPost("setup1.pastAttendenceN", { csrfPreventionSalt: salt, mode: "pastinsert", startdate: mySlash(r.iso), indatetime: `${r.iso} ${P.inT}:00`, outdatetime: P.outT, todate: mySlash(r.iso), exclude_weekly_off_holiday: "N", exclude_leave_days: "N", applied_by: uidv });
        res.push('<span class="st-success">✓ attendance requested</span>');
      } catch (e) { res.push(`<span class="st-failed">✕ attendance: ${esc(e.message)}</span>`); }
    }
    if (r.ts.todo) {
      try {
        const mon = myMon(r.iso), sun = ymdOf(addDays(myD(mon), 6));
        const x = myXml(await myPost("timesheet.TimeSheetAjaxS", { mode: "insertTimesheetRecord", ts_user_id: uidv, tsd_date: myDMY(r.iso), ts_start_date: mon, ts_end_date: myLoose(sun), ts_week_no: isoWeek(mon), tsd_time: myHM(r.ts.secs), tsd_bill_time: "",
          tsd_act_type_id: act.id, tsd_acct_id: P.acc, tsd_proj_id: P.proj, tsd_mile_id: 0, tsd_agrp_id: P.grp, tsd_asgrp_id: P.sub, tsd_desc: r.ts.desc.slice(0, 950), acc_mgr_id: 0, proj_mgr_id: 0, tsd_bill_flag: 0, act_tsk_id_str_arr: "" }));
        const tid = xv(x.documentElement, "timesheet_id"); if (!tid || tid === "0") throw new Error(x.documentElement?.textContent.trim().slice(0, 160) || "Mynd did not save the entry");
        res.push(`<span class="st-success">✓ ${esc(myHM(r.ts.secs))}h saved</span>`);
        void acc;
      } catch (e) { res.push(`<span class="st-failed">✕ timesheet: ${esc(e.message)}</span>`); }
    }
    r.result = res.join("<br>"); r.status = /st-failed/.test(r.result) ? "failed" : "done"; myPlanDraw();
  }
  MY.busy = false; MY.wk = {}; MY.cal = {};
  await Promise.all([myLoadWeeks(), myLoadRequests()]).catch(() => {});
  const okAtt = todo.filter((r) => r.att.todo).filter((r) => MY.requests.some((q) => /OD_PA|Past/i.test(q.type) && q.from === r.iso));
  for (const r of todo.filter((x) => x.att.todo && /attendance requested/.test(x.result) && !okAtt.includes(x))) r.result = r.result.replace("✓ attendance requested", "⚠ attendance sent, but not in “My requests” yet — check Mynd");
  const keepPlan = $("#myPlan")?.innerHTML; myRender(); if ($("#myPlan")) $("#myPlan").innerHTML = keepPlan || ""; myPlanDraw();
  toast(`Mynd: ${todo.filter((r) => r.status === "done").length} day(s) done${todo.some((r) => r.status === "failed") ? ", some failed — see the table" : ""}. Submit the week in Mynd when it is complete.`);
}

(function myInit() {
  const view = $("#view-mynd"); if (!view) return;
  view.addEventListener("click", async (e) => {
    const d = e.target.closest("[data-myd]"); if (d) { const iso = d.dataset.myd; MY.sel.has(iso) ? MY.sel.delete(iso) : MY.sel.add(iso); myCalDraw(); return; }
    const b = e.target.closest("[data-myact]"); if (!b) return;
    const [a, arg] = b.dataset.myact.split(/:(.*)/s);
    if (a === "prev" || a === "next") { const t = new Date(MY.y, MY.m + (a === "next" ? 1 : -1), 1); MY.y = t.getFullYear(); MY.m = t.getMonth(); myCalDraw(); myMonthData().then(myCalDraw); }
    else if (a === "selnone") { MY.sel.clear(); myCalDraw(); }
    else if (a === "selabsent" || a === "seljira") {
      const today = todayStr(), n = new Date(MY.y, MY.m + 1, 0).getDate();
      for (let k = 1; k <= n; k++) { const iso = ymd(MY.y, MY.m, k), i = myDayInfo(iso); if (i.type === "WO" || i.type === "H") continue;
        if (a === "selabsent" ? iso < today && i.absent && !i.present && !i.req && !i.leave : !i.mins && (monthData(iso).byDate[iso]?.secs || 0) > 0) MY.sel.add(iso); }
      myCalDraw(); if (!MY.sel.size) toast(a === "selabsent" ? "No absent days without a request this month" : "No days with Jira time that are missing in Mynd");
    }
    else if (a === "reload") { MY.wk = {}; MY.cal = {}; await myAfterConnect(); }
    else if (a === "preview") myPreview();
    else if (a === "apply") myApply();
    else if (a === "openweek") { const r = await myCall({ type: "MY_GOTO", path: "/asperm/servlet/ggs.erm.servlet.timesheet.TimeSheetS?mode=createTimesheet" }).catch((err) => ({ ok: false, error: err.message })); if (r?.ok) { MYA.win?.focus(); toast(`Opened the timesheet in the Mynd tab — go to the week of ${prettyDate(arg)} and press Submit there`); } else toast(r?.error || "Could not open"); }
  });
  $("#myOpen").onclick = () => {
    if (MYA.ready && MYA.win && !MYA.win.closed) { MYA.win.focus(); toast("Already connected — switched to the Mynd tab"); return; }
    MYA.win = window.open(myBase() + MY_HOME, "jt-mynd-" + location.host.replace(/[^a-z0-9]/gi, "-")); myWatch(MYA.win);
  };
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
