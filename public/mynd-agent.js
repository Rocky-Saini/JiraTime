/* JiraTime Mynd agent.
 * Runs INSIDE your logged-in Mynd (myemploywise.com) tab, started from the "JiraTime Mynd Agent" bookmark.
 * It talks only to the JiraTime page (origin below) with postMessage and makes requests to this Mynd site with
 * the tab's own login. Only the timesheet / attendance calls listed below are allowed. No cookie or password
 * is read or sent anywhere. */
(function () {
  "use strict";
  var APP_ORIGIN = "__APP_ORIGIN__";
  var host = APP_ORIGIN.replace(/^https?:\/\//, "");
  var st = window.__JTM_STATE = window.__JTM_STATE || { acked: false, timer: null };
  var toApp = function () { return window.opener || (window.parent !== window ? window.parent : null); };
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
    if (msg.type === "MY_PING") return { ok: true, alive: true, href: location.href.split("?")[0], page: pageInfo() };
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
      setTimeout(function () { location.href = g; }, 50);
      return { ok: true };
    }
    return { ok: false, error: "Unknown operation" };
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
    d.querySelector("button").onclick = function () { window.open(APP_ORIGIN + "/#mynd", "_blank"); d.remove(); };
    d.querySelector("span").onclick = function () { d.remove(); };
    document.body.appendChild(d);
  }
  function announce(first) {
    var t = toApp();
    if (first) { st.acked = false; say("Connecting to " + host + "…"); setTimeout(function () { if (!st.acked) showOpenButton(); }, 3500); }
    if (t && !t.closed) { try { t.postMessage({ jtm: "ready" }, APP_ORIGIN); } catch (e) { /* other origin */ } }
  }
  if (window.__JTM_LOADED && window.__JTM_ANNOUNCE) { window.__JTM_ANNOUNCE(true); return; }
  window.__JTM_LOADED = true;
  st.timer = setInterval(function () { announce(false); }, 5000);
  window.addEventListener("message", function (e) {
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
