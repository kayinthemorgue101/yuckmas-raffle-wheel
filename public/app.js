(function () {
  "use strict";
  var TAU = Math.PI * 2;
  var GOLD = "#d4af37", CREAM = "#fbf6ea", INK = "#1f2a24", RED = "#b3202a";
  var FOUNDER = "0x6410f674258260f4f3bd5b85d7116680fbf43bd5";
  var PRIZES = ["1161", "1371", "1846", "2780", "4010", "6500", "1421", "3112"];
  var P4 = ["#b3202a", "#1e7a46", "#f6efdc", "#d4af37"];
  var LIGHT = ["#f6efdc", "#d4af37"];
  var SANS = "Inter, system-ui, sans-serif";
  var MONO = "ui-monospace, Menlo, Consolas, monospace";
  var POLL_MS = 3000;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function shortAddr(a) { return a && a.length > 12 ? a.slice(0, 6) + "…" + a.slice(-4) : (a || ""); }
  function randInt(n) {
    var lim = Math.floor(4294967296 / n) * n, a = new Uint32Array(1);
    do { crypto.getRandomValues(a); } while (a[0] >= lim);
    return a[0] % n;
  }
  function rand01() { var a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; }

  // ---------- state ----------
  var state = null;
  var slices = [];
  var order = null; // {sig, ids}
  var rot = 0, spinning = false, phase = 0;
  var pin = sessionStorage.getItem("yuckmas-host-pin") || "";
  var hostOn = false;
  var seenSpins = null; // highest spin number this page has shown
  var pending = null; // state that arrived while animating
  var lastWinner = null;

  function sigOf(entries) { return entries.map(function (e) { return e.address + ":" + e.tickets; }).sort().join("|"); }
  function ticketSlices(entries) {
    var out = [];
    entries.forEach(function (e) { for (var k = 0; k < e.tickets; k++) out.push({ id: e.address, label: e.name }); });
    return out;
  }
  // Fisher-Yates with crypto.getRandomValues, then a light pass that swaps away same-name neighbours.
  function shuffle(input) {
    var a = input.slice(), i, j, t;
    for (i = a.length - 1; i > 0; i--) { j = randInt(i + 1); t = a[i]; a[i] = a[j]; a[j] = t; }
    var n = a.length;
    function id(x) { return a[((x % n) + n) % n].id; }
    for (var pass = 0; pass < 3 && n >= 3; pass++) {
      var moved = false;
      for (i = 0; i < n; i++) {
        if (id(i) !== id(i - 1)) continue;
        for (var k = 1; k < n; k++) {
          j = (i + k) % n;
          if (j === i || j === (i - 1 + n) % n) continue;
          var okI = a[j].id !== id(i - 1) && (a[j].id !== id(i + 1) || (i + 1) % n === j);
          var okJ = a[i].id !== id(j - 1) || (j - 1 + n) % n === i;
          var okJ2 = a[i].id !== id(j + 1) || (j + 1) % n === i;
          if (okI && okJ && okJ2) { t = a[i]; a[i] = a[j]; a[j] = t; moved = true; break; }
        }
      }
      if (!moved) break;
    }
    return a;
  }
  function buildSlices(entries, force) {
    var fresh = ticketSlices(entries), sig = sigOf(entries);
    if (!force && order && order.sig === sig && order.ids.length === fresh.length) {
      var pool = {}, out = [], ok = true;
      fresh.forEach(function (s) { (pool[s.id] = pool[s.id] || []).push(s); });
      for (var i = 0; i < order.ids.length; i++) { var b = pool[order.ids[i]]; if (!b || !b.length) { ok = false; break; } out.push(b.shift()); }
      if (ok) return out;
    }
    var sh = shuffle(fresh);
    order = { sig: sig, ids: sh.map(function (s) { return s.id; }) };
    return sh;
  }

  // ---------- drawing ----------
  var wheel = $("wheel"), wctx = wheel.getContext("2d");
  function sliceColor(i, n) { return (i === n - 1 && n > 1 && i % 4 === 0) ? P4[3] : P4[i % 4]; }
  function draw(ph) {
    var ctx = wctx, S = 600, cx = 300, cy = 300, R = 262, HUB = 94, n = slices.length;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.beginPath(); ctx.arc(cx, cy, R + 26, 0, TAU); ctx.fillStyle = "#0a2e22"; ctx.fill();
    for (var i = 0; i < 24; i++) {
      var a = (i / 24) * TAU, on = Math.floor(ph / 2 + i) % 2 === 0;
      ctx.save(); ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * (R + 15), cy + Math.sin(a) * (R + 15), on ? 4.5 : 3.5, 0, TAU);
      if (on) { ctx.shadowColor = "#ffe7a3"; ctx.shadowBlur = 10; }
      ctx.fillStyle = on ? "#ffe7a3" : "#8a7a4a"; ctx.fill(); ctx.restore();
    }
    ctx.beginPath(); ctx.arc(cx, cy, R + 5, 0, TAU); ctx.lineWidth = 10; ctx.strokeStyle = GOLD; ctx.stroke();
    if (n <= 0) {
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.fillStyle = "#14583a"; ctx.fill();
      ctx.fillStyle = CREAM; ctx.font = "600 26px " + SANS; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(state ? "No tickets left" : "Loading…", cx, cy - 130);
    } else {
      var step = TAU / n, arcPx = step * (R * 0.82), fs = Math.max(7, Math.min(15, arcPx * 0.66));
      for (var k = 0; k < n; k++) {
        var s = slices[k], a0 = k * step + rot, a1 = (k + 1) * step + rot, col = sliceColor(k, n);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath();
        ctx.fillStyle = col; ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = n > 1 ? 1.5 : 0; if (n > 1) ctx.stroke();
        if (n === 1 || arcPx >= 7) {
          var mid = (a0 + a1) / 2, norm = ((mid % TAU) + TAU) % TAU, flip = norm > Math.PI / 2 && norm < 1.5 * Math.PI;
          ctx.save(); ctx.translate(cx, cy); ctx.rotate(mid);
          if (flip) { ctx.rotate(Math.PI); ctx.textAlign = "left"; } else ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          var isAddr = s.label.indexOf("0x") === 0;
          ctx.font = "700 " + fs.toFixed(1) + "px " + (isAddr ? MONO : SANS);
          var label = s.label, maxW = R - HUB - 20;
          if (ctx.measureText(label).width > maxW) {
            while (label.length > 3 && ctx.measureText(label + "…").width > maxW) label = label.slice(0, -1);
            label += "…";
          }
          ctx.fillStyle = LIGHT.indexOf(col) >= 0 ? INK : "#fffaf0";
          ctx.fillText(label, flip ? -(R - 12) : R - 12, 0);
          ctx.restore();
        }
      }
    }
    ctx.beginPath(); ctx.arc(cx, cy, HUB + 4, 0, TAU); ctx.fillStyle = GOLD; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, HUB, 0, TAU); ctx.fillStyle = "#0a2e22"; ctx.fill();
  }
  setInterval(function () { if (!spinning) { phase++; draw(phase); } }, 900);

  // snow
  (function () {
    var cv = $("snow"), ctx = cv.getContext("2d"), flakes = [], w = 0, h = 0;
    for (var i = 0; i < 45; i++) flakes.push({ x: rand01(), y: rand01(), r: 1 + rand01() * 1.8, s: 0.2 + rand01() * 0.5, d: rand01() * TAU });
    function loop() {
      var W = cv.offsetWidth, H = cv.offsetHeight;
      if (W !== w || H !== h) { w = W; h = H; cv.width = W; cv.height = H; }
      ctx.clearRect(0, 0, w, h); ctx.fillStyle = "rgba(255,255,255,0.6)";
      flakes.forEach(function (f) {
        f.d += 0.01; f.y += (f.s * 1.1) / Math.max(h, 300); f.x += Math.sin(f.d) * 0.0004;
        if (f.y > 1.01) { f.y = -0.01; f.x = rand01(); }
        ctx.beginPath(); ctx.arc(f.x * w, f.y * h, f.r, 0, TAU); ctx.fill();
      });
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  })();

  // confetti
  var pieces = [], confettiOn = false, cctx = $("confetti").getContext("2d");
  function confetti() {
    var cols = ["#b3202a", "#d4af37", "#f6efdc", "#1e7a46", "#ffffff"];
    for (var i = 0; i < 140; i++) {
      var a = -Math.PI / 2 + (rand01() - 0.5) * 1.6, sp = 6 + rand01() * 10;
      pieces.push({ x: 300, y: 300, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: 4 + rand01() * 5, rot: rand01() * TAU, vr: (rand01() - 0.5) * 0.4, color: cols[randInt(cols.length)], life: 1 });
    }
    if (confettiOn) return;
    confettiOn = true;
    (function step() {
      cctx.setTransform(2, 0, 0, 2, 0, 0); cctx.clearRect(0, 0, 600, 600);
      var next = [];
      pieces.forEach(function (p) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.28; p.vx *= 0.992; p.rot += p.vr; p.life -= 0.006;
        if (p.life > 0 && p.y < 640) {
          next.push(p); cctx.save(); cctx.translate(p.x, p.y); cctx.rotate(p.rot);
          cctx.globalAlpha = Math.min(1, p.life * 2); cctx.fillStyle = p.color; cctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); cctx.restore();
        }
      });
      pieces = next;
      if (next.length) requestAnimationFrame(step); else { confettiOn = false; cctx.clearRect(0, 0, 600, 600); }
    })();
  }

  // Animate the wheel so the pointer (top) lands on one of the winner's slices. The winner was already chosen by the server.
  function animateTo(address, done) {
    var n = slices.length, idx = [];
    for (var i = 0; i < n; i++) if (slices[i].id === address) idx.push(i);
    if (!n || !idx.length) { done(); return; }
    spinning = true; updateSpinBtn();
    var pick = idx[randInt(idx.length)], step = TAU / n;
    var target = (pick + 0.12 + 0.76 * rand01()) * step, cur = rot;
    var need = ((1.5 * Math.PI - target - cur) % TAU + TAU) % TAU;
    var delta = need + TAU * (6 + randInt(3)), dur = 7000, t0 = performance.now();
    (function frame(now) {
      var t = Math.min(1, (now - t0) / dur), ease = 1 - Math.pow(1 - t, 4);
      rot = cur + delta * ease;
      draw((now - t0) / (t < 1 ? 110 : 400));
      if (t < 1) { requestAnimationFrame(frame); return; }
      rot = ((rot % TAU) + TAU) % TAU; draw(0);
      done();
    })(performance.now());
  }

  // ---------- rendering ----------
  function pct(t, tot) { return tot > 0 ? ((t / tot) * 100).toFixed(1) + "%" : "–"; }
  function showWinner(w) {
    lastWinner = w;
    var box = $("winnerBox");
    if (!w) { box.hidden = true; return; }
    box.hidden = false;
    box.classList.remove("pop"); void box.offsetWidth; box.classList.add("pop");
    box.innerHTML = '<div class="k">Winner of spin ' + w.spin + (w.prize !== "bonus" ? " · Duck #" + esc(w.prize) : " · Bonus") + '</div>' +
      '<div class="n">' + esc(w.name) + '</div>' +
      '<div class="a">' + esc(w.address) + '</div>' +
      '<div style="color:#4d564f;font-size:16px;margin-top:6px">' + w.tickets + ' of ' + w.total + ' tickets (' + pct(w.tickets, w.total) + ' chance) · ' + esc(w.at) + '</div>';
  }
  function render() {
    if (!state) return;
    var s = state, tot = s.totalTickets;
    $("summary").textContent = "One slice per ticket, one ticket per edition held. " + tot + " tickets across " + s.entries.length + " wallets are on the wheel right now.";
    // prizes: the ducks are in the page from the start; mark the won ones
    var wins = s.winners;
    var extra = "";
    for (var k = PRIZES.length; k < wins.length; k++) {
      extra += '<div class="tag won" data-bonus="' + k + '"><div class="hole"></div><div class="pic"><div class="bonus">Bonus</div></div><div class="tagtext"><div class="lab">Bonus prize (spin ' + wins[k].spin + ')</div><div class="ttl">Extra prize</div><div class="who">' + esc(wins[k].name) + '</div></div><div class="wonbadge">Won</div></div>';
    }
    var pz = $("prizes");
    Array.prototype.forEach.call(pz.querySelectorAll("[data-bonus]"), function (n) { n.remove(); });
    pz.insertAdjacentHTML("beforeend", extra);
    Array.prototype.forEach.call(pz.querySelectorAll("[data-prize]"), function (card) {
      var k = Number(card.getAttribute("data-prize")), w = wins[k];
      card.classList.toggle("won", !!w);
      card.querySelector(".who").textContent = w ? w.name : "Winner to be drawn";
      card.querySelector(".wonbadge").hidden = !w;
    });
    // chances
    $("chances").innerHTML = s.entries.map(function (e) { return '<div><span>' + esc(e.name) + '</span><span>' + e.tickets + " · " + pct(e.tickets, tot) + '</span></div>'; }).join("");
    $("chanceNote").textContent = tot + " tickets left on the wheel. Chance = tickets ÷ tickets left.";
    // entries
    var exNames = s.all.filter(function (e) { return e.excluded; });
    $("founderBox").checked = s.excluded.indexOf(FOUNDER) >= 0;
    $("founderBox").disabled = !hostOn || spinning;
    var exN = $("excludedNote");
    if (exNames.length) { exN.hidden = false; exN.textContent = "Excluded from the draw: " + exNames.map(function (e) { return e.name + " (" + e.tickets + (e.tickets === 1 ? " ticket)" : " tickets)"); }).join(", ") + ". Their slices are off the wheel."; }
    else exN.hidden = true;
    $("dataNote").textContent = "Holders as of " + (s.holdersAsOf || "not yet loaded") + ". " + s.source + ". " + s.totalEditionsHeld + " editions held outside Toph's wallet.";
    $("entriesBody").innerHTML = s.all.map(function (e) {
      var live = e.tickets > 0 && !e.excluded;
      var acts = hostOn ? '<button class="btn" data-act="ex" data-a="' + e.address + '"' + (spinning ? " disabled" : "") + '>' + (e.excluded ? "Include" : "Exclude") + '</button> <button class="btn" data-act="rn" data-a="' + e.address + '"' + (spinning ? " disabled" : "") + '>Rename</button>' : "";
      return '<tr class="' + (live ? "" : "off") + '"><td><div style="font-weight:600" class="' + (e.name.indexOf("0x") === 0 ? "mono" : "") + '">' + esc(e.name) + (e.excluded ? " (excluded)" : "") + '</div>' +
        (e.name !== shortAddr(e.address) ? '<div class="addr">' + esc(shortAddr(e.address)) + '</div>' : "") + '</td>' +
        '<td>' + e.tickets + (e.won ? ' <span class="muted small">(' + e.won + ' won)</span>' : "") + '</td><td>' + (live ? pct(e.tickets, tot) : "–") + '</td><td class="acts">' + acts + '</td></tr>';
    }).join("");
    $("totalCell").textContent = tot; $("totalPct").textContent = tot > 0 ? "100%" : "";
    // past winners
    $("pastPanel").hidden = s.winners.length === 0;
    $("pastBody").innerHTML = s.winners.map(function (w) {
      return '<tr><td>' + w.spin + '</td><td style="font-weight:600">' + esc(w.name) + '</td><td>' + (w.prize !== "bonus" ? "Duck #" + esc(w.prize) : "Bonus") + '</td><td>' + w.tickets + " / " + w.total + '</td><td>' + esc(w.at) + '</td></tr>';
    }).join("");
    $("hostLocked").hidden = hostOn; $("hostUnlocked").hidden = !hostOn;
    $("undoBtn").disabled = spinning || !s.winners.length;
    $("restoreBtn").disabled = spinning || !s.winners.length;
    updateSpinBtn();
  }
  function updateSpinBtn() {
    var b = $("spinBtn"), tot = state ? state.totalTickets : 0;
    b.disabled = spinning || !hostOn || tot <= 0;
    b.textContent = spinning ? "Spinning…" : "Spin";
    b.title = hostOn ? "" : "Only the host can spin";
    $("spinNote").textContent = hostOn ? "After each spin only the one winning ticket comes off the wheel, and everyone's chances update." : "Watching live. Only the host can spin; when they do, the wheel spins here too.";
  }
  function applyState(s, opts) {
    state = s;
    slices = buildSlices(s.entries, opts && opts.reshuffle);
    if (s.winners.length && lastWinner) {
      var still = s.winners.some(function (w) { return w.spin === lastWinner.spin && w.address === lastWinner.address; });
      if (!still) showWinner(null);
    } else if (!s.winners.length) showWinner(null);
    seenSpins = s.winners.length ? s.winners[s.winners.length - 1].spin : 0;
    render(); draw(phase);
  }
  // Finish a spin: show the winner, then take the one winning ticket off (by applying the server state).
  function finishSpin(w, after) {
    showWinner(w); confetti(); render();
    setTimeout(function () { spinning = false; applyState(after); if (pending) { var p = pending; pending = null; onState(p); } }, 2600);
  }

  // A new state from polling. If exactly one new spin happened elsewhere, play it on this screen too.
  function onState(s) {
    if (state && s.serverTime && state.serverTime && s.serverTime < state.serverTime) return; // stale response
    if (spinning) { if (!pending || s.serverTime >= pending.serverTime) pending = s; return; }
    var latest = s.winners.length ? s.winners[s.winners.length - 1] : null;
    if (seenSpins !== null && latest && latest.spin === seenSpins + 1 && state && slices.some(function (x) { return x.id === latest.address; })) {
      seenSpins = latest.spin;
      animateTo(latest.address, function () { finishSpin(latest, s); });
      return;
    }
    applyState(s);
  }

  // ---------- network ----------
  function api(method, url, body) {
    var h = { "content-type": "application/json" };
    if (pin) h["x-host-pin"] = pin;
    return fetch(url, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined, cache: "no-store" }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.status = r.status; e.data = j; throw e; } return j; });
    });
  }
  function poll() {
    api("GET", "/api/state").then(onState).catch(function () {}).then(function () { setTimeout(poll, POLL_MS); });
  }

  // ---------- host ----------
  function unlock(p, quiet) {
    pin = p;
    return api("POST", "/api/host/check").then(function () {
      hostOn = true; sessionStorage.setItem("yuckmas-host-pin", p); $("pinMsg").textContent = ""; render();
    }).catch(function (e) {
      hostOn = false; pin = ""; sessionStorage.removeItem("yuckmas-host-pin");
      if (!quiet) $("pinMsg").textContent = e.message || "Wrong host PIN.";
      render();
    });
  }
  $("pinForm").addEventListener("submit", function (ev) { ev.preventDefault(); var v = $("pinInput").value.trim(); $("pinInput").value = ""; if (v) unlock(v); });
  $("lockBtn").addEventListener("click", function () { hostOn = false; pin = ""; sessionStorage.removeItem("yuckmas-host-pin"); render(); });
  function hostErr(e) { alert(e.message || "That didn't work."); if (e.status === 401) { hostOn = false; pin = ""; sessionStorage.removeItem("yuckmas-host-pin"); render(); } }

  $("spinBtn").addEventListener("click", function () {
    if (spinning || !hostOn || !state || state.totalTickets <= 0) return;
    spinning = true; showWinner(null); updateSpinBtn();
    api("POST", "/api/host/spin").then(function (j) {
      seenSpins = j.winner.spin;
      spinning = false;
      animateTo(j.winner.address, function () { finishSpin(j.winner, j.state); });
    }).catch(function (e) { spinning = false; updateSpinBtn(); hostErr(e); });
  });
  $("undoBtn").addEventListener("click", function () {
    if (!state || !state.winners.length) return;
    var last = state.winners[state.winners.length - 1];
    if (!confirm("Undo spin " + last.spin + " (" + last.name + ")? Their ticket goes back on the wheel.")) return;
    api("POST", "/api/host/undo").then(function (j) { showWinner(null); applyState(j.state); }).catch(hostErr);
  });
  $("restoreBtn").addEventListener("click", function () {
    if (!confirm("Restore all tickets and clear every winner? This can't be undone.")) return;
    api("POST", "/api/host/restore").then(function (j) { showWinner(null); applyState(j.state); }).catch(hostErr);
  });
  $("founderBox").addEventListener("change", function (ev) {
    api("POST", "/api/host/exclude", { address: FOUNDER, excluded: ev.target.checked }).then(function (j) { applyState(j.state); }).catch(hostErr);
  });
  $("entriesBody").addEventListener("click", function (ev) {
    var b = ev.target.closest("button[data-act]"); if (!b || !state) return;
    var a = b.getAttribute("data-a"), e = state.all.filter(function (x) { return x.address === a; })[0]; if (!e) return;
    if (b.getAttribute("data-act") === "ex") {
      api("POST", "/api/host/exclude", { address: a, excluded: !e.excluded }).then(function (j) { applyState(j.state); }).catch(hostErr);
    } else {
      var nm = prompt("Display name for " + a + " (leave empty to reset):", e.name);
      if (nm === null) return;
      api("POST", "/api/host/rename", { address: a, name: nm }).then(function (j) { applyState(j.state); }).catch(hostErr);
    }
  });
  $("refreshBtn").addEventListener("click", function () {
    var b = $("refreshBtn"); b.disabled = true; b.textContent = "Refreshing…";
    api("POST", "/api/refresh").then(function (j) { if (!spinning) applyState(j.state); }).catch(function (e) { alert(e.message); })
      .then(function () { b.disabled = false; b.textContent = "Refresh entries"; });
  });
  $("shuffleBtn").addEventListener("click", function () { if (spinning || !state) return; slices = buildSlices(state.entries, true); draw(phase); });

  draw(0);
  if (pin) unlock(pin, true);
  api("GET", "/api/state").then(function (s) { applyState(s); }).catch(function () { $("summary").textContent = "Waking the server up… this can take up to a minute."; }).then(function () { setTimeout(poll, POLL_MS); });
})();
