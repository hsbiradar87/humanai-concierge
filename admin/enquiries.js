/* Enquiry log viewer — reads the private log kept by the free Cloudflare Worker (tools/ai-chatbot-worker.js). */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var ITEMS = [], FILTER = "All", PAGE = 50, SHOWN = PAGE, STATUSES = ["New", "Contacted", "Quoted", "Won", "Closed"];
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function toast(m) { var t = $("#toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove("show"); }, 2600); }
  function base() {
    return fetch(new URL("../assets/site.json", location.href).href, { cache: "no-store" }).then(function (r) { return r.json(); })
      .then(function (s) { if (!s.worker_url) throw new Error("Set the chatbot & enquiry service address in Site settings first (ADMIN-GUIDE section 9)."); return s.worker_url.replace(/\/$/, ""); });
  }
  function key() { return $("#enqKey").value.trim(); }
  function call(path, opts) {
    return base().then(function (b) {
      opts = opts || {}; opts.headers = Object.assign({ "Authorization": "Bearer " + key(), "Content-Type": "application/json" }, opts.headers || {});
      var ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, 15000); opts.signal = ctrl.signal;
      return fetch(b + path, opts).catch(function (e) { throw e.name === "AbortError" ? new Error("The service took too long to answer. Please try again.") : new Error("Could not reach the service. Check the internet and try again."); }).then(function (r) { if (r.status === 401) throw new Error("Wrong password (ADMIN_KEY)."); if (!r.ok) throw new Error("Service error " + r.status); return r.json(); }).finally(function () { clearTimeout(timer); });
    });
  }
  function load() {
    if (!key()) return toast("Enter the enquiry log password");
    try { if ($("#enqRemember").checked) localStorage.setItem("hac-enq-key", key()); else localStorage.removeItem("hac-enq-key"); } catch (e) { /* ignore */ }
    $("#enqStatus").textContent = "Loading…"; $("#enqFilter").innerHTML = ""; $("#enqList").innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
    call("/enquiries").then(function (j) { ITEMS = j.items || []; SHOWN = PAGE; render(); }).catch(function (e) { $("#enqList").innerHTML = ""; $("#enqStatus").textContent = e.message; });
  }
  function render() {
    var counts = { All: ITEMS.length }; STATUSES.forEach(function (s) { counts[s] = ITEMS.filter(function (i) { return (i.status || "New") === s; }).length; });
    $("#enqFilter").innerHTML = "";
    ["All"].concat(STATUSES).forEach(function (s) {
      var b = document.createElement("button"); b.className = "btn sm" + (FILTER === s ? " primary" : ""); b.textContent = s + " (" + counts[s] + ")";
      b.onclick = function () { FILTER = s; SHOWN = PAGE; render(); }; $("#enqFilter").appendChild(b);
    });
    var list = ITEMS.filter(function (i) { return FILTER === "All" || (i.status || "New") === FILTER; });
    $("#enqStatus").textContent = list.length + (list.length === 1 ? " enquiry" : " enquiries");
    var box = $("#enqList"); box.innerHTML = "";
    if (!list.length) {
      box.innerHTML = '<div class="empty">' + (ITEMS.length ? "<b>Nothing marked “" + esc(FILTER) + "”</b>Choose another filter above to see the rest." : "<b>No enquiries yet</b>New messages from the website form and WhatsApp will appear here.") + "</div>";
      return;
    }
    list.slice(0, SHOWN).forEach(function (i) {
      var d = new Date(i.time), when = d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
      var digits = (i.phone || "").replace(/\D/g, "");
      var it = document.createElement("div"); it.className = "it"; it.style.cursor = "default"; it.style.flexDirection = "column"; it.style.alignItems = "stretch";
      it.innerHTML = "<div style='display:flex;justify-content:space-between;gap:8px'><b>" + esc(i.name || "(no name)") + "</b><span class='hint'>" + esc(when) + " · " + esc(i.source) + "</span></div>" +
        "<div class='hint'>" + esc([i.phone, i.location, i.service].filter(Boolean).join(" · ")) + "</div>" +
        "<div style='margin:6px 0;white-space:pre-wrap'>" + esc(i.message) + "</div>" +
        "<div class='acts' style='margin:0'><select class='st' style='width:auto'>" + STATUSES.map(function (s) { return "<option" + ((i.status || "New") === s ? " selected" : "") + ">" + s + "</option>"; }).join("") + "</select>" +
        (digits ? "<a class='btn sm' target='_blank' rel='noopener' href='https://wa.me/" + digits + "'>WhatsApp</a><a class='btn sm' href='tel:+" + digits + "'>Call</a>" : "") +
        "<button class='btn sm danger del'>Delete</button></div>";
      it.querySelector(".st").onchange = function (e) { var v = e.target.value; var old = i.status; i.status = v; render();   // show it at once, undo if saving fails
        call("/enquiries/status", { method: "POST", body: JSON.stringify({ id: i.id, status: v }) }).then(function () { toast("Status updated"); }).catch(function (er) { if (i.status === v) i.status = old; render(); toast("Not saved: " + er.message); }); };
      it.querySelector(".del").onclick = function () { if (!confirm("Delete this enquiry permanently?")) return; ITEMS = ITEMS.filter(function (x) { return x !== i; }); render();
        call("/enquiries/delete", { method: "POST", body: JSON.stringify({ id: i.id }) }).catch(function (er) { ITEMS.push(i); ITEMS.sort(function (a, b) { return (b.time || "").localeCompare(a.time || ""); }); render(); toast("Not deleted: " + er.message); }); };
      box.appendChild(it);
    });
    if (list.length > SHOWN) {
      var more = document.createElement("button"); more.className = "btn"; more.textContent = "Show more (" + (list.length - SHOWN) + " left)";
      more.onclick = function () { SHOWN += PAGE; render(); }; box.appendChild(more);
    }
  }
  function csv() {
    if (!ITEMS.length) return toast("Load enquiries first");
    var cols = ["time", "source", "status", "name", "phone", "location", "service", "message"];
    var rows = [cols.join(",")].concat(ITEMS.map(function (i) { return cols.map(function (c) { return '"' + String(i[c] || "").replace(/"/g, '""') + '"'; }).join(","); }));
    var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + rows.join("\n")], { type: "text/csv" }));
    a.download = "enquiries-" + new Date().toISOString().slice(0, 10) + ".csv"; document.body.appendChild(a); a.click(); a.remove();
  }
  document.addEventListener("DOMContentLoaded", function () {
    try { var k = localStorage.getItem("hac-enq-key"); if (k) { $("#enqKey").value = k; $("#enqRemember").checked = true; } } catch (e) { /* ignore */ }
    $("#enqLoad").onclick = load; $("#enqCsv").onclick = csv;
  });
})();
