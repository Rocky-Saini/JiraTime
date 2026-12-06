/* JiraTime Mynd agent.
 * Runs INSIDE your logged-in Mynd (myemploywise.com) tab, started from the "JiraTime Mynd Agent" bookmark.
 * It talks only to the JiraTime page (origin below) with postMessage and makes requests to this Mynd site with
 * the tab's own login. Only the timesheet / attendance calls listed below are allowed. No cookie or password
 * is read or sent anywhere. */
(function () {
  "use strict";
  var APP_ORIGIN = "__APP_ORIGIN__";
  var VERSION = 9;
  var host = APP_ORIGIN.replace(/^https?:\/\//, "");
  var st = window.__JTM_STATE = window.__JTM_STATE || { acked: false, timer: null };
  st.progress = st.progress || "";
  function prog(t) { st.progress = t ? t + " · " + new Date().toLocaleTimeString() : ""; }
  var toApp = function () { var o = null; try { o = window.opener && !window.opener.closed ? window.opener : null; } catch (e) { /* */ } return o || (window.parent !== window ? window.parent : null) || (st.app && !st.app.closed ? st.app : null); };
  var BASE = "/asperm/servlet/ggs.erm.servlet.";
  // servlet -> modes it may be called with (anything else is refused)
  var ALLOW = {
    "timesheet.TimeSheetAjaxS": ["employee_Attendance", "displaytimesheet", "summary_actgrouptype", "summary_account", "getDailyTimesheetdetails", "acc_ag1",
      "project_by_account", "milestone_by_project", "activity_subgroup", "insertTimesheetRecord", "searchacct"],
    "setup1.pastAttendenceN": ["past", "chekValidInOutDateTime", "pastinsert"],
    "setup8.AttendanceS": ["initial"],
    "AjexServletS": ["homepage_calendar"],
    "setup6.ViewNavigation": ["create"],
    "setup6.MyViewNavigation": ["create"],
  };
  var PAGES = [/^\/asperm\/servlet\/ggs\.erm\.servlet\.timesheet\.TimeSheetS\?mode=(timesheet_new|createTimesheet)\b/, /^\/asperm\/servlet\/ggs\.erm\.beans\.web\.ODRequest(\?|$)/];

  function say(text, bad) {
    try {
      var d = document.createElement("div"); d.textContent = text;
      d.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:420px;background:" + (bad ? "#b91c1c" : "#15803d") + ";color:#fff;padding:10px 16px;border-radius:10px;font:14px system-ui;box-shadow:0 8px 24px rgba(0,0,0,.35)";
      document.body.appendChild(d); setTimeout(function () { d.remove(); }, bad ? 9000 : 3500);
    } catch (e) { /* ignore */ }
  }
  function modeOf(body) { var m = String(body || "").match(/(?:^|&)mode=([^&]*)/); return m ? decodeURIComponent(m[1]) : ""; }
  function decode(buf) {
    var head = new TextDecoder("latin1").decode(buf.slice(0, 120));
    var enc = /encoding="?(ISO-8859-1|latin1|windows-1252)/i.test(head) ? "windows-1252" : "utf-8";
    return new TextDecoder(enc).decode(buf);
  }
  function loggedOut(text, url) {
    return /login|signin|sessionexpired|session expired/i.test(url || "") || (/<form[^>]+(login|j_security_check)/i.test(text) && !/<root/i.test(text));
  }
  async function call(method, path, body) {
    var r = await fetch(path, { method: method, credentials: "same-origin", cache: "no-store", redirect: "follow",
      headers: method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}, body: method === "POST" ? String(body || "") : undefined });
    var text = decode(await r.arrayBuffer());
    if (loggedOut(text, r.url)) return { ok: false, loggedOut: true, error: "The Mynd session has ended — log in to Mynd again in this tab, then click the bookmark." };
    return { ok: r.ok, status: r.status, text: text };
  }
  async function op(msg) {
    if (msg.type === "MY_PING") return { ok: true, alive: true, version: VERSION, href: location.href.split("?")[0], page: pageInfo(), progress: st.progress };
    if (msg.type === "MY_PASTFORM") return pastForm(msg.data || {}, !!msg.readOnly).finally(function () { prog(""); });
    if (msg.type === "MY_SUBMITWEEK") return submitWeek(msg, !!msg.readOnly).finally(function () { prog(""); });
    if (msg.type === "MY_POST") {
      var name = String(msg.servlet || ""), modes = ALLOW[name], mode = modeOf(msg.body);
      if (!modes || modes.indexOf(mode) < 0) return { ok: false, error: "Not allowed: " + name + " / " + mode };
      var q = msg.query ? "?" + String(msg.query).replace(/[^\w.=&%-]/g, "") : "";
      return call("POST", BASE + name + q, msg.body);
    }
    if (msg.type === "MY_GETAJAX") {     // the account search is a GET
      var qs = String(msg.query || "");
      if (!/^mode=searchacct&/.test(qs)) return { ok: false, error: "Not allowed" };
      return call("GET", BASE + "timesheet.TimeSheetAjaxS?" + qs);
    }
    if (msg.type === "MY_PAGE") {
      var p = String(msg.path || "");
      if (!PAGES.some(function (re) { return re.test(p); })) return { ok: false, error: "Not allowed: " + p };
      return call("GET", p);
    }
    if (msg.type === "MY_GOTO") {
      var g = String(msg.path || "");
      if (!PAGES.some(function (re) { return re.test(g); })) return { ok: false, error: "Not allowed" };
      var w = window.open(g, "jtm-mynd-view");          // a separate tab: this tab (and the agent in it) stays as it is
      return { ok: !!w, error: w ? "" : "The browser blocked the new tab — allow pop-ups for Mynd" };
    }
    return { ok: false, error: "Unknown operation" };
  }
  // ---------- driving Mynd's own pages in a hidden frame (same site, your session) ----------
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function frame(url, id, ms, open) {
    id = id || "jtm-frame"; ms = ms || 40000;
    return new Promise(function (resolve, reject) {
      var old = document.getElementById(id); if (old) old.remove();
      var f = document.createElement("iframe"); f.id = id;
      // no allow-modals: Mynd's alerts cannot block this tab. No allow-top-navigation: the page cannot reload this tab —
      // except for the week submit ("open"), where the agent catches that navigation itself (guardTop) and runs it in the frame.
      f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups" + (open ? " allow-top-navigation" : ""));
      f.style.cssText = "position:fixed;left:-3000px;top:0;width:1200px;height:900px;border:0;visibility:hidden";
      var t = setTimeout(function () { reject(new Error("Mynd page did not load in " + Math.round(ms / 1000) + " s")); }, ms);
      f.onload = function () {
        clearTimeout(t);
        try { var w = f.contentWindow; if (!w.document || !w.document.body) throw new Error("empty"); hook(f); resolve(f); }
        catch (e) { reject(new Error("Mynd does not allow its page to open inside JiraTime's helper frame (" + e.message + ")")); }
      };
      f.src = url; document.body.appendChild(f);
    });
  }
  /** Record alert / confirm texts of the framed page; confirms are answered with OK. */
  function hook(f) {
    var w = f.contentWindow; f.msgs = f.msgs || [];
    try { w.parent = w; } catch (e) { /* */ }
    w.alert = function (m) { f.msgs.push(String(m)); }; w.confirm = function (m) { f.msgs.push(String(m)); return true; }; w.prompt = function (m) { f.msgs.push(String(m)); return ""; };
  }
  /** The same for every same-site frame inside the framed page (they may be created later by Mynd's scripts). */
  function hookAll(f) {
    var docs = []; try { docs = docsOf(f.contentDocument); } catch (e) { /* */ }
    docs.forEach(function (d) { try { [].slice.call(d.forms || []).forEach(function (fm) { if (/^_(top|parent)$/i.test(fm.target || "")) fm.target = "_self"; }); } catch (e) { /* */ } });
    docs.forEach(function (d) { try { var w = d.defaultView; if (w && !w.__jtmHooked) { w.__jtmHooked = 1; w.alert = function (m) { f.msgs.push(String(m)); }; w.confirm = function (m) { f.msgs.push(String(m)); return true; }; w.prompt = function () { return ""; }; } } catch (e) { /* */ } });
    return docs;
  }
  function visible(el) { try { return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && el.ownerDocument.defaultView.getComputedStyle(el).visibility !== "hidden"; } catch (e) { return true; } }
  async function waitFor(fn, ms) { var t0 = Date.now(); for (;;) { var r = null; try { r = fn(); } catch (e) { /* */ } if (r || Date.now() - t0 > ms) return r; await sleep(400); } }
  function waitNav(f, ms) {
    return new Promise(function (resolve) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; resolve(false); } }, ms);
      f.addEventListener("load", function once() { f.removeEventListener("load", once); if (!done) { done = true; clearTimeout(t); try { hook(f); } catch (e) { /* */ } resolve(true); } });
    });
  }
  var txt = function (el) { return String(el && el.textContent || "").replace(/\s+/g, " ").trim(); };
  /** The innermost table row whose first cell matches the label. */
  function row(doc, re) {
    var rows = [].slice.call(doc.querySelectorAll("tr")).reverse();
    for (var i = 0; i < rows.length; i++) { var c = rows[i].cells && rows[i].cells[0]; if (c && re.test(txt(c)) && txt(c).length < 60) return rows[i]; }
    return null;
  }
  function fire(el) { ["input", "change", "blur"].forEach(function (t) { try { el.dispatchEvent(new Event(t, { bubbles: true })); } catch (e) { /* */ } }); }
  function setInput(el, v) { if (!el) return false; el.removeAttribute("readonly"); el.removeAttribute("disabled"); el.value = v; fire(el); return true; }
  function pickSelect(sel, want) {
    if (!sel) return false;
    var opts = [].slice.call(sel.options), w = String(want).toLowerCase().trim(), n = parseInt(want, 10);
    var o = opts.filter(function (x) { return x.value.toLowerCase() === w || txt(x).toLowerCase() === w; })[0]
      || (isNaN(n) ? opts.filter(function (x) { return txt(x).toLowerCase().indexOf(w) >= 0; })[0] : opts.filter(function (x) { return parseInt(x.value || txt(x), 10) === n; })[0]);
    if (!o) return false;
    sel.value = o.value; fire(sel); return true;
  }
  /** Set "date + HH + MM + AM/PM" controls in one row. */
  function setDateTime(r, date, hh, mm, ap) {
    if (!r) return "row missing";
    var inp = [].slice.call(r.querySelectorAll("input")).filter(function (x) { return !x.type || x.type === "text" || x.type === "date"; })[0];
    var sels = r.querySelectorAll("select");
    if (date && !setInput(inp, date)) return "date field missing";
    if (sels.length >= 2) {
      if (!pickSelect(sels[0], hh)) return "hour " + hh + " not offered";
      var mOpts = [].slice.call(sels[1].options).map(function (o) { return parseInt(o.value || txt(o), 10); }).filter(function (x) { return !isNaN(x); });
      var mPick = mOpts.filter(function (x) { return x <= mm; }).pop(); if (mPick == null) mPick = mOpts[0];
      pickSelect(sels[1], mPick);
    }
    var radios = [].slice.call(r.querySelectorAll("input[type=radio]"));
    var lab = function (x) { var n = x.nextSibling, t = ""; while (n && t.length < 6 && !(n.tagName === "INPUT")) { t += String(n.textContent || ""); n = n.nextSibling; } return t.trim().toLowerCase(); };
    var rad = radios.filter(function (x) { return (x.value || "").toLowerCase() === ap; })[0]
      || radios.filter(function (x) { return x.id && r.querySelector("label[for='" + x.id + "']") && txt(r.querySelector("label[for='" + x.id + "']")).toLowerCase() === ap; })[0]
      || radios.filter(function (x) { return lab(x).indexOf(ap) === 0; })[0];
    if (radios.length && !rad) rad = radios[ap === "am" ? 0 : 1];
    if (rad) { rad.checked = true; rad.click(); fire(rad); }
    return "";
  }
  function submitBtn(doc) {
    var all = [].slice.call(doc.querySelectorAll("input[type=button],input[type=submit],input[type=image],button,a,img,span[onclick],td[onclick],div[onclick]"));
    return all.filter(function (b) { return /^\s*submit\s*$/i.test(b.value || b.alt || b.title || txt(b)); })[0];
  }
  // ---------- finding fields by their visible label (works for table, div or label layouts) ----------
  var LABELS = { date: /^for\s*date/i, inT: /^in\s*date/i, outT: /^out\s*date/i, reason: /^reason/i, remarks: /^remark/i, planned: /^planned\s*status/i };
  function docsOf(doc) {          // the page and any same-site frames inside it
    var out = [doc];
    [].slice.call(doc.querySelectorAll("iframe,frame")).forEach(function (fr) { try { if (fr.contentDocument && fr.contentDocument.body) out = out.concat(docsOf(fr.contentDocument)); } catch (e) { /* other site */ } });
    return out;
  }
  function ownText(el) { var t = ""; el.childNodes.forEach(function (n) { if (n.nodeType === 3) t += n.textContent; else if (n.nodeType === 1 && /^(B|STRONG|FONT|SPAN|LABEL|NOBR|SMALL|I)$/.test(n.tagName)) t += n.textContent; }); return t.replace(/\s+/g, " ").trim(); }
  function findLabel(doc, re) {
    var els = [].slice.call(doc.querySelectorAll("td,th,label,span,div,b,strong,font,p,li,dt"));
    var hits = els.filter(function (el) { var t = ownText(el); return t && t.length < 50 && re.test(t); });
    return hits.length ? hits[hits.length - 1] : null;          // innermost / last
  }
  function controls(doc) {
    return [].slice.call(doc.querySelectorAll("input,select,textarea")).filter(function (c) { return !/^(hidden|button|submit|reset|image|file)$/i.test(c.type || ""); });
  }
  /** Controls after the label and before the next known label. */
  function segment(doc, key) {
    var lab = findLabel(doc, LABELS[key]); if (!lab) return null;
    var others = Object.keys(LABELS).filter(function (k) { return k !== key; }).map(function (k) { return findLabel(doc, LABELS[k]); }).filter(function (x) { return x && (lab.compareDocumentPosition(x) & 4); });
    var stop = others.sort(function (x, y) { return x.compareDocumentPosition(y) & 4 ? -1 : 1; })[0];
    var list = controls(doc).filter(function (c) { return (lab.compareDocumentPosition(c) & 4) && (!stop || (c.compareDocumentPosition(stop) & 4)); });
    return { label: lab, list: list };
  }
  function findForm(f, timeoutMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function look() {
        var docs = [];
        try { docs = docsOf(f.contentDocument); } catch (e) { /* */ }
        var doc = docs.filter(function (d) { return findLabel(d, LABELS.date) && findLabel(d, LABELS.reason); })[0];
        if (doc || Date.now() - t0 > timeoutMs) return resolve({ doc: doc, docs: docs });
        setTimeout(look, 400);
      })();
    });
  }
  function describe(docs) {
    var parts = [];
    docs.forEach(function (d, i) {
      var cs = controls(d).slice(0, 25).map(function (c) { return c.tagName.toLowerCase() + (c.type ? ":" + c.type : "") + (c.name ? " name=" + c.name : "") + (c.id ? " id=" + c.id : ""); });
      var labs = Object.keys(LABELS).filter(function (k) { return findLabel(d, LABELS[k]); });
      parts.push("frame " + i + " (" + String(d.location && d.location.pathname || "").split(".").pop() + "): labels found [" + labs.join(", ") + "], fields: " + (cs.join("; ") || "none"));
    });
    return parts.join(" | ").slice(0, 1500);
  }
  function setTime(seg, date, hh, mm, ap) {
    if (!seg) return "row not found";
    var inp = seg.list.filter(function (c) { return c.tagName === "INPUT" && /^(text|date|)$/i.test(c.type || ""); })[0];
    var sels = seg.list.filter(function (c) { return c.tagName === "SELECT"; });
    var radios = seg.list.filter(function (c) { return /radio/i.test(c.type || ""); });
    if (inp && date) setInput(inp, date);
    if (sels.length < 2) return "hour / minute lists not found";
    if (!pickSelect(sels[0], hh)) return "hour " + hh + " not offered";
    var mOpts = [].slice.call(sels[1].options).map(function (o) { return parseInt(o.value || txt(o), 10); }).filter(function (x) { return !isNaN(x); });
    var mPick = mOpts.filter(function (x) { return x <= mm; }).pop(); if (mPick == null) mPick = mOpts[0]; pickSelect(sels[1], mPick);
    if (radios.length) {
      var lab = function (x) { var n = x.nextSibling, t = ""; while (n && t.length < 6 && n.tagName !== "INPUT") { t += String(n.textContent || ""); n = n.nextSibling; } return t.trim().toLowerCase(); };
      var rad = radios.filter(function (x) { return (x.value || "").toLowerCase() === ap; })[0] || radios.filter(function (x) { return lab(x).indexOf(ap) === 0; })[0] || radios[ap === "am" ? 0 : 1];
      if (rad) { rad.checked = true; rad.click(); fire(rad); }
    }
    return "";
  }
  /** Mynd's Submit may load a new page in the whole tab (top.location / form target=_top). That would end the agent, and a
   *  sandboxed frame silently blocks it (nothing gets submitted). So that frame may navigate the tab, and while it works every
   *  navigation of this tab is stopped (Navigation API) and done inside the frame instead — Mynd still gets the request. */
  function guardTop(getWin, caught) {
    var nav = window.navigation;
    if (!nav || !nav.addEventListener) return function () {};
    var h = function (e) {
      if (!e.cancelable || e.hashChange || e.downloadRequest) return;
      e.preventDefault();
      var url = e.destination.url, fd = e.formData, w = getWin();
      caught.push((fd ? "POST " : "GET ") + url.split("servlet.").pop().split("csrf")[0].slice(0, 140));
      try {
        if (fd) {
          var form = w.document.createElement("form"); form.method = "post"; form.action = url; form.target = "_self"; form.style.display = "none";
          fd.forEach(function (v, k) { if (typeof v !== "string") return; var i = w.document.createElement("input"); i.type = "hidden"; i.name = k; i.value = v; form.appendChild(i); });
          w.document.body.appendChild(form); w.HTMLFormElement.prototype.submit.call(form);
        } else w.location.href = url;
      } catch (x) { caught.push("replay failed: " + x.message); }
    };
    nav.addEventListener("navigate", h);
    return function () { nav.removeEventListener("navigate", h); };
  }
  /** While a form runs, alerts / confirms of this tab (called by the framed page via parent.alert) must not block the agent. */
  function quietTop(f) {
    var a = window.alert, c = window.confirm;
    window.alert = function (m) { (f.msgs = f.msgs || []).push(String(m)); };
    window.confirm = function (m) { (f.msgs = f.msgs || []).push(String(m)); return true; };
    return function () { window.alert = a; window.confirm = c; };
  }
  async function pastForm(d, readOnly) {
    prog(readOnly ? "reading the past-attendance form" : "opening the past-attendance form for " + d.date);
    var f = await frame("/asperm/servlet/ggs.erm.beans.web.ODRequest?mode=past", readOnly ? "jtm-frame-ro" : "jtm-frame-att");
    var found = await findForm(f, 12000), doc = found.doc;
    if (!doc) return { ok: false, error: "Mynd's past-attendance form was not found in the page. " + describe(found.docs.length ? found.docs : [f.contentDocument]) };
    var rs = segment(doc, "reason"), reasonSel = rs && rs.list.filter(function (c) { return c.tagName === "SELECT"; })[0];
    var reasons = reasonSel ? [].slice.call(reasonSel.options).map(function (o) { return txt(o); }).filter(Boolean) : [];
    var apEl = [].slice.call(doc.querySelectorAll("b,td,span,div")).filter(function (x) { return /^Approval By/i.test(ownText(x) || txt(x)) && txt(x).length < 200; })[0];
    if (readOnly) return { ok: true, reasons: reasons, approver: txt(apEl).slice(0, 160) };
    var ds = segment(doc, "date"), dateInp = ds && ds.list.filter(function (c) { return c.tagName === "INPUT"; })[0];
    if (!dateInp) return { ok: false, error: "“For date” field not found. " + describe([doc]) };
    prog("filling the form for " + d.date);
    setInput(dateInp, d.date);
    await sleep(1800);                                 // Mynd reads the planned shift for the date
    var err = setTime(segment(doc, "inT"), d.date, d.inH, d.inM, d.inAP); if (err) return { ok: false, error: "In time: " + err + ". " + describe([doc]) };
    err = setTime(segment(doc, "outT"), d.outDate || d.date, d.outH, d.outM, d.outAP); if (err) return { ok: false, error: "Out time: " + err + ". " + describe([doc]) };
    if (!reasonSel || !pickSelect(reasonSel, d.reason)) return { ok: false, error: "Reason “" + d.reason + "” not found (Mynd offers: " + (reasons.join(", ") || "none") + ")" };
    var rm = segment(doc, "remarks"), rmEl = rm && rm.list.filter(function (c) { return /TEXTAREA|INPUT/.test(c.tagName); })[0];
    if (rmEl) setInput(rmEl, d.remarks || "");
    await sleep(600);
    var btn = submitBtn(doc); if (!btn) return { ok: false, error: "Submit button not found. " + describe([doc]) };
    f.msgs = []; try { var w = doc.defaultView; if (w && w !== f.contentWindow) { w.alert = function (m) { f.msgs.push(String(m)); }; w.confirm = function (m) { f.msgs.push(String(m)); return true; }; } } catch (e) { /* */ }
    var restore = quietTop(f);
    prog("submitting the request for " + d.date);
    try { var nav = waitNav(f, 20000); btn.click(); var navigated = await nav; await sleep(800); }
    finally { restore(); }
    return { ok: true, navigated: navigated, alerts: f.msgs.slice() };
  }
  /** Submit one week. Tries the week's own page first (direct link), then Mynd's timesheet page with the ◀ arrow.
   *  Every step is time-boxed (about 75 s in total) and reported in st.progress, so the app never waits blindly. */
  async function submitWeek(m, readOnly) {
    var monday = String(m.monday || ""), t0 = Date.now(), budget = 120000;
    var left = function () { return budget - (Date.now() - t0); };
    var MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    var isoOf = function (s) { var x = String(s).match(/(\d{1,2})-([A-Za-z]{3})-(\d{4})/); if (!x || MON[x[2].toLowerCase()] == null) return ""; var d = new Date(+x[3], MON[x[2].toLowerCase()], +x[1]); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); };
    var entryPage = function (d) { try { return /timesheet_new|viewtype=add/i.test(d.location.href); } catch (e) { return false; } };
    var want = +m.week || 0, same = function (x) { return x.iso ? x.iso === monday : !!want && x.wn === want; }, older = function (x) { return x.iso ? x.iso < monday : !!want && x.wn < want; };
    var head = function (f) {
      var docs = hookAll(f);
      for (var i = 0; i < docs.length; i++) {
        if (entryPage(docs[i])) continue;
        var el = [].slice.call(docs[i].querySelectorAll("td,div,span,th,b,font,label")).filter(function (x) { return /Week\s*No/i.test(txt(x)) && txt(x).length < 90; }).pop();
        if (el) { var wn = +((txt(el).match(/Week\s*No\.?\s*:?\s*(\d{1,2})/i) || [])[1] || 0); return { el: el, doc: docs[i], iso: isoOf(txt(el)), wn: wn, key: isoOf(txt(el)) || (wn ? "W" + wn : ""), text: txt(el) }; }
      }
      return { el: null, iso: "", wn: 0, key: "", text: "" };
    };
    // the week's Submit lives on createTimesheet; "Submit" inside the add-entry page (timesheet_new) only saves one entry
    var findSubmit = function (f) {
      var docs = hookAll(f);
      for (var i = 0; i < docs.length; i++) { if (entryPage(docs[i])) continue; var b = submitBtn(docs[i]); if (b && visible(b)) return { doc: docs[i], btn: b }; }
      return null;
    };
    // record which Mynd calls the page makes after Submit (shown in the error if the week stays a draft)
    var calls = [];
    var spy = function (f) {
      hookAll(f).forEach(function (d) {
        try {
          var w = d.defaultView; if (!w || w.__jtmSpy) return; w.__jtmSpy = 1;
          var X = w.XMLHttpRequest && w.XMLHttpRequest.prototype; if (!X) return;
          var o = X.open, s = X.send;
          X.open = function (mt, u) { this.__u = String(u || ""); return o.apply(this, arguments); };
          X.send = function (b) { var m = (String(b || "") + "&" + this.__u).match(/mode=([\w]+)/); calls.push((this.__u.split("servlet.").pop().split("?")[0] || "?") + (m ? ":" + m[1] : "")); return s.apply(this, arguments); };
          [].slice.call(d.forms || []).forEach(function (fm) { fm.addEventListener("submit", function () { calls.push("form:" + String(fm.action || "").split("servlet.").pop().slice(0, 60)); }); });
        } catch (e) { /* */ }
      });
    };
    var buttons = function (f) {
      var out = []; hookAll(f).forEach(function (d) { [].slice.call(d.querySelectorAll("input[type=button],input[type=submit],button")).forEach(function (b) { var t = (b.value || txt(b)).trim(); if (t && out.indexOf(t) < 0) out.push(t); }); });
      return out.slice(0, 15).join(", ") || "none";
    };
    var f = null, hit = null, wk = "", unguard = function () {};
    try { return await submitWeekIn(); } finally { unguard(); }
    async function submitWeekIn() {
    // Mynd's weekly timesheet page, going back week by week
    {
      prog("opening Mynd's timesheet page");
      unguard = guardTop(function () { return f.contentWindow; }, calls);
      f = await frame("/asperm/servlet/ggs.erm.servlet.timesheet.TimeSheetS?mode=createTimesheet", "jtm-frame-ts", Math.max(8000, Math.min(30000, left() - 15000)), true); f.msgs = [];
      var h = await waitFor(function () { var x = head(f); return x.key ? x : null; }, Math.min(12000, left()));
      if (!h) return { ok: false, error: "Mynd timesheet page: week header (Week No …) not found. Buttons seen: " + buttons(f) };
      for (var step = 0; step < 12 && !same(h); step++) {
        if (left() < 15000) return { ok: false, error: "Mynd was too slow going back to the week of " + monday + " (now at " + h.text + ")" };
        if (older(h)) return { ok: false, error: "Mynd shows " + h.text + ", which is before the week of " + monday };
        prog("going back one week in Mynd (now " + (h.iso || h.text) + ")");
        var cands = [].slice.call(h.doc.querySelectorAll("a,img,span,td,input,button")).filter(function (x) {
          var oc = (x.getAttribute("onclick") || "") + " " + (x.getAttribute("href") || ""), src = x.getAttribute("src") || "", t = txt(x) || x.value || x.title || x.alt || "";
          return /^\s*(◀|◄|<|<<|«|prev(ious)?( week)?)\s*$/i.test(t) || /prev/i.test(oc) || /prev|left|back/i.test(src);
        });
        // the clickable one: has its own click handler / link, or is the innermost match (not the cell around the arrow)
        var prev = cands.filter(function (x) { return x.getAttribute("onclick") || x.tagName === "A" || x.tagName === "BUTTON" || x.tagName === "INPUT"; })[0]
          || cands.filter(function (x) { return !cands.some(function (y) { return y !== x && x.contains(y); }); })[0];
        if (!prev) return { ok: false, error: "Mynd timesheet page: previous-week arrow not found (" + h.text + ")" };
        var before = h.key; prev.click();
        h = await waitFor(function () { var x = head(f); return x.key && x.key !== before ? x : null; }, Math.min(10000, left()));
        if (!h) return { ok: false, error: "Mynd did not change the week after ◀ (still " + before + ")" };
      }
      if (!same(h)) return { ok: false, error: "Could not open the week of " + monday + " (Mynd shows " + h.text + ")" };
      wk = h.text;
      hit = await waitFor(function () { return findSubmit(f); }, Math.min(8000, left()));
    }
    if (readOnly) return { ok: true, week: wk, canSubmit: !!hit };
    if (!hit) return { ok: false, error: "Mynd shows no Submit button for " + (wk || monday) + " (already submitted, or not every day is filled?). Buttons seen: " + buttons(f) };
    // Mynd fills the week's hours (tot_avail_hrs) a moment after the page appears; submit_ts() sends that number to the
    // confirmation box (hidden_total_hours). Pressing Submit too early sends 0 hours and Mynd does not submit the week.
    prog("waiting for Mynd to load the week's hours");
    var hrs = 0;
    for (var tw = Date.now(); Date.now() - tw < 25000 && left() > 40000;) {
      var hv; try { hv = hit.doc.defaultView.tot_avail_hrs; } catch (e) { hv = undefined; }
      if (+hv > 0) { hrs = +hv; break; }
      if (hv === undefined && Date.now() - tw > 5000) break;          // another Mynd version without that variable
      await sleep(400);
      var again = findSubmit(f); if (again) hit = again;                  // the page may have redrawn the button
    }
    await sleep(1500);
    // 3) press Submit. Mynd's submit_ts() first shows its own "Are you sure you want to submit…" box (OK / Cancel)
    //    and then opens TimeSheetS?mode=confirmation&… — the week is only submitted on that confirmation page.
    var subWin = hit.doc.defaultView, fnName = (String(hit.btn.getAttribute("onclick") || "").match(/([A-Za-z_$][\w$]*)\s*\(/) || [])[1] || "", fnSrc = "";
    try { if (fnName && typeof subWin[fnName] === "function") fnSrc = String(subWin[fnName]); } catch (e) { /* */ }
    var code = fnSrc.replace(/\s+/g, " ").slice(0, 1500), confUrl = confirmationUrl(subWin, fnSrc, hit.doc);
    var btnInfo = (hit.btn.tagName + " " + (hit.btn.value || txt(hit.btn)) + " onclick=" + String(hit.btn.getAttribute("onclick") || "").slice(0, 80)).trim();
    var before = okButtons(f), clicked = [hit.btn], yes = 0, navigated = false, path = "page", asked = [];
    prog("pressing Submit for " + (wk || monday));
    spy(f); f.msgs = []; var restore = quietTop(f);
    var nav = waitNav(f, Math.max(5000, left() - 3000)); nav.then(function (x) { navigated = navigated || x; });
    try {
      hit.btn.click();
      var t1 = Date.now();
      while (Date.now() - t1 < 20000 && left() > 25000 && !navigated) {
        await sleep(700); spy(f); tickDialogs(f);
        var fresh = okButtons(f).filter(function (b) { return before.indexOf(b) < 0 && clicked.indexOf(b) < 0; });
        if (fresh.length && yes < 3) {
          yes++; clicked.push(fresh[0]);
          var fb = fresh[0], where = ""; try { where = String(fb.ownerDocument.location.search).match(/mode=\w+/)[0]; } catch (e) { /* */ }
          asked.push((fb.value || txt(fb)) + (where ? " in " + where : "") + " onclick=" + String(fb.getAttribute("onclick") || "").slice(0, 120));
          prog("answering Mynd's question (" + (fb.value || txt(fb)) + ")"); fb.click(); continue;
        }
        if (f.msgs.length && Date.now() - t1 > 3000) break;
        if (Date.now() - t1 > 10000) break;
      }
      await sleep(1200);
    } finally { restore(); }
    prog("checking the week in Mynd");
    var status = "";
    for (var k = 0; k < 6 && left() > 8000; k++) { status = await weekStatus(monday); if (!draft(status)) break; await sleep(2000); }
    if (draft(status) && hrs > 0) {
      var onConf = false; try { onConf = /mode=confirmation/i.test(f.contentWindow.location.href); } catch (e) { /* */ }
      if (!onConf && confUrl && left() > 15000) { prog("opening Mynd's confirmation page"); f = await frame(confUrl, "jtm-frame-ts", Math.min(25000, left() - 5000), true); f.msgs = []; onConf = true; }
      if (onConf) { path = "confirmation"; yes += await confirmPage(f, monday, left, spy); status = await weekStatus(monday); }
    }
    return { ok: true, week: wk, navigated: navigated, confirmed: yes, path: path, status: status, hours: hrs, asked: asked, confUrl: confUrl ? confUrl.split("?")[1].replace(/contextUserId=\d+/, "contextUserId=…").slice(0, 200) : "",
      alerts: f.msgs.slice(), calls: calls.slice(0, 12), button: btnInfo, buttons: buttons(f), code: code };
    }
  }
  var OKRE = /^\s*(yes|ok|okay|confirm|submit|proceed|continue)\s*$/i;
  function okButtons(f) {
    var out = [];
    hookAll(f).forEach(function (d) { [].slice.call(d.querySelectorAll("button,input[type=button],input[type=submit],a,span[onclick],div[onclick]")).forEach(function (b) { if (visible(b) && OKRE.test(b.value || txt(b))) out.push(b); }); });
    return out;
  }
  /** Declaration tick boxes and an empty remarks box inside a visible Mynd dialog / confirmation page. */
  function tickDialogs(f, whole) {
    hookAll(f).forEach(function (d) {
      var boxes = whole ? [d.body] : [].slice.call(d.querySelectorAll(".ui-dialog, .modal, [role=dialog], .popup, .dialog, #dialog, .swal2-popup, .bootbox")).filter(visible);
      boxes.forEach(function (box) {
        if (!box) return;
        [].slice.call(box.querySelectorAll("input[type=checkbox]")).forEach(function (c) { if (!c.checked && visible(c)) { c.checked = true; fire(c); } });
        [].slice.call(box.querySelectorAll("textarea")).forEach(function (t) { if (!t.value && visible(t) && /remark|comment|reason/i.test(t.name + t.id)) setInput(t, "Submitted from JiraTime (hours as per Jira worklogs)"); });
      });
    });
  }
  var draft = function (s) { return !s || /draft|saved|new/i.test(s); };
  /** Status of the week in Mynd's own "My timesheets" list (empty = not in the list). */
  async function weekStatus(monday) {
    try {
      var r = await call("POST", BASE + "setup6.MyViewNavigation?modulename=mytimesheet_view&viewname=my", "mode=create");
      var rows = String(r.text || "").split(/<row\d+>/).slice(1);
      for (var i = 0; i < rows.length; i++) {
        var v = (rows[i].match(/CDATA\[[\s\S]*?\]\]/g) || []).map(function (x) { return x.slice(6, -2).trim(); });
        if ((v[1] || "").slice(0, 10) === monday) return v[5] || "";
      }
    } catch (e) { /* */ }
    return "";
  }
  /** The confirmation address exactly as Mynd's submit function builds it: run its own statements up to "url = …". */
  function confirmationUrl(win, src, doc) {
    try {
      var i = src.search(/\burl\s*=\s*["']/), b = src.indexOf("{"); if (i < 0 || b < 0 || b > i) return "";
      var q = "", j = i;
      for (; j < src.length; j++) { var c = src[j]; if (q) { if (c === "\\") j++; else if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === ";" || c === "\n") break; }
      var head = src.slice(b + 1, j + 1);
      if (/\b(confirm|alert|submit|open|location|ajax|XMLHttpRequest|showModal)\b/i.test(head.replace(/(["'])(?:\\.|(?!\1).)*\1/g, "''"))) return "";     // only plain assignments may run
      var u = new win.Function(head + "\n;return url;").call(win);
      if (!u || !/mode=confirmation/i.test(u)) return "";
      var abs = new URL(u, doc.location.href);
      if (abs.origin !== location.origin || !/\/ggs\.erm\.servlet\.timesheet\.TimeSheetS$/.test(abs.pathname)) return "";
      return abs.pathname + abs.search;
    } catch (e) { return ""; }
  }
  /** On Mynd's confirmation page: tick the declaration, press Submit / OK, answer the questions; up to 3 rounds. */
  async function confirmPage(f, monday, left, spy) {
    var n = 0;
    for (var round = 0; round < 3 && left() > 6000; round++) {
      var btn = await waitFor(function () { var docs = hookAll(f); for (var i = 0; i < docs.length; i++) { var s = submitBtn(docs[i]); if (s && visible(s)) return s; } return okButtons(f)[0] || null; }, Math.min(8000, left() - 3000));
      if (!btn) break;
      tickDialogs(f, true);
      prog("confirming the submit on Mynd's confirmation page (" + (btn.value || txt(btn)) + ")");
      spy(f); var restore = quietTop(f), moved = false, nv = waitNav(f, Math.min(15000, left() - 2000)); nv.then(function (x) { moved = x; });
      var seen = okButtons(f);
      try {
        btn.click(); n++;
        for (var t = Date.now(); !moved && Date.now() - t < 12000 && left() > 3000;) {
          await sleep(600); tickDialogs(f);
          var fr = okButtons(f).filter(function (x) { return seen.indexOf(x) < 0; })[0];      // a question Mynd just showed
          if (fr) { seen.push(fr); fr.click(); n++; }
        }
        await sleep(1000);
      }
      finally { restore(); }
      if (!draft(await weekStatus(monday))) break;
      if (!moved) break;
    }
    return n;
  }
  /** Who is logged in, from this page (best effort; the app has other ways too). */
  function pageInfo() {
    var html = document.documentElement ? document.documentElement.innerHTML : "";
    var m = html.match(/contextUserId=(\d{4,})/) || html.match(/applied_by=(\d{4,})/) || html.match(/user_id["'=:\s]+(\d{4,})/);
    var salt = html.match(/csrfPreventionSalt["'\s]*(?:value)?\s*[=:]\s*["']?([A-Za-z0-9_-]{8,})/);
    var nameEl = document.querySelector("b, strong");
    return { userId: m ? m[1] : "", salt: salt ? salt[1] : "", name: nameEl ? String(nameEl.textContent || "").trim().slice(0, 60) : "" };
  }
  function showOpenButton() {
    if (document.getElementById("jtm-open")) return;
    var d = document.createElement("div"); d.id = "jtm-open";
    d.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#111827;color:#fff;padding:12px 14px;border-radius:12px;font:13px system-ui;box-shadow:0 8px 24px rgba(0,0,0,.4);max-width:340px";
    d.innerHTML = '<div style="margin-bottom:8px">This Mynd tab is not linked to JiraTime yet.</div><button style="background:#16a34a;color:#fff;border:0;border-radius:8px;padding:7px 12px;cursor:pointer;font-weight:600">↗ Open JiraTime (linked)</button> <span style="cursor:pointer;opacity:.7;margin-left:8px">✕</span>';
    d.querySelector("button").onclick = function () { st.app = window.open(APP_ORIGIN + "/#mynd", "_blank"); d.remove(); };
    d.querySelector("span").onclick = function () { d.remove(); };
    document.body.appendChild(d);
  }
  function announce(first) {
    var t = toApp();
    if (first) { st.acked = false; say("Connecting to " + host + "…"); setTimeout(function () { if (!st.acked) showOpenButton(); }, 3500); }
    if (t && !t.closed) { try { t.postMessage({ jtm: "ready" }, APP_ORIGIN); } catch (e) { /* other origin */ } }
  }
  if (window.__JTM_LOADED && window.__JTM_ANNOUNCE && window.__JTM_VERSION === VERSION) { window.__JTM_ANNOUNCE(true); return; }
  if (window.__JTM_LOADED && !window.__JTM_HANDLER) {          // an agent from before v5 runs here and cannot be switched off
    say("An older JiraTime agent is running in this tab. Press F5 to reload this Mynd page, then click the bookmark again.", true);
    return;
  }
  if (window.__JTM_HANDLER) { window.removeEventListener("message", window.__JTM_HANDLER); clearInterval(st.timer); }   // newer version replaces the old one
  window.__JTM_LOADED = true; window.__JTM_VERSION = VERSION;
  st.timer = setInterval(function () { announce(false); }, 5000);
  window.addEventListener("message", window.__JTM_HANDLER = function (e) {
    if (e.origin !== APP_ORIGIN || !e.data || !e.source) return;
    if (e.data.jtm === "ack" || e.data.jtm === "req") {
      if (!st.acked) { st.acked = true; say("JiraTime connected ✓ (" + host + ")"); var ob = document.getElementById("jtm-open"); if (ob) ob.remove(); }
      if (e.data.jtm === "ack") return;
    }
    if (e.data.jtm !== "req") return;
    var id = e.data.id, src = e.source;
    op(e.data.msg || {}).then(function (res) { src.postMessage({ jtm: "res", id: id, res: res }, APP_ORIGIN); },
      function (err) { src.postMessage({ jtm: "res", id: id, res: { ok: false, error: String(err && err.message || err) } }, APP_ORIGIN); });
  });
  window.__JTM_ANNOUNCE = announce;
  announce(true);
})();
