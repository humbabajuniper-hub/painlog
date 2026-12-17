/* Pain log phone app: tap buttons, optional voice fill-in, offline queue. */
(function () {
  'use strict';

  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem('painlog.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('painlog.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  var settings = LS.get('settings', { url: '', token: '' });
  var config = LS.get('config', { vocab: [], dictionary: [], appointments: [], lastEntry: null, day: '' });
  var queue = LS.get('queue', []);
  var usage = LS.get('usage', {});
  var HIDDEN_TERMS = ['Ice', 'Nap'];

  // ---------------- Adderall doses ----------------
  function todayKey() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function localDoses() { var o = LS.get('doses', {}); return o.day === todayKey() ? o : { day: todayKey() }; }
  function doseStatus(which) {
    var l = localDoses()[which];
    if (l) return l;
    var s = (config.dosesToday || []).filter(function (d) { return d.which === which && new Date(d.time).toDateString() === new Date().toDateString(); })[0];
    return s ? { time: s.time, id: s.clientId } : null;
  }
  function timeText(iso) { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function renderDoses() {
    $('doses').innerHTML = [['afternoon', 'Afternoon'], ['morning', 'Morning']].map(function (w) {
      var s = doseStatus(w[0]);
      return '<button class="chip' + (s ? ' sel' : '') + '" data-dose="' + w[0] + '">' +
        (s ? '✓ ' + w[1] + ' ' + esc(timeText(s.time)) : w[1] + ': tap when taken') + '</button>';
    }).join('');
  }
  function logDose(which) {
    if (doseStatus(which)) return;
    var now = new Date();
    var id = newId();
    var p = {
      parserVersion: 'tap-1', source: 'tap', pain: null, painRange: '', painFree: false, kind: '',
      side: [], location: [], feel: [], symptoms: [], acuteMeds: [], otherMeds: [], nonDrug: [], relivionMinutes: null,
      efficacy: '', triggers: [], missedMeds: [], lateMeds: [], missedAppts: [], apptsNone: false, noClass: false,
      procedures: [], impact: '', note: '', negated: [], isUpdate: false, isContinue: false, command: null, commandArg: '',
      happenedAt: null, timeNote: '', unrecognized: [], empty: false,
      doses: [{ med: 'Amphetamine mix', which: which, time: now.toISOString() }]
    };
    var o = localDoses(); o[which] = { time: now.toISOString(), id: id }; LS.set('doses', o);
    lastSavedId = id;
    showToast(navigator.onLine ? 'Saving…' : 'Saved on phone · will send when online',
      (which === 'morning' ? 'Morning' : 'Afternoon') + ' Adderall ' + timeText(now.toISOString()), id);
    enqueue({ action: 'log', entry: { clientId: id, transcript: 'Tapped: ' + which + ' Adderall', parsed: p, loggedAt: now.toISOString(), mode: 'dose' } });
    renderDoses();
  }

  // one-time setup link: .../#setup=<base64 {url, token}>
  (function () {
    var m = location.hash.match(/setup=([A-Za-z0-9_\-=]+)/);
    if (!m) return;
    try {
      var s = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
      if (s.url && s.token) { settings.url = s.url; settings.token = s.token; LS.set('settings', settings); }
    } catch (e) { /* bad link */ }
    history.replaceState(null, '', location.pathname + location.search);
  })();

  var params = new URLSearchParams(location.search);
  var mode = params.get('mode') === 'update' ? 'update' : params.get('mode') === 'check' ? 'check' : 'new';

  // ---------------- state ----------------
  var state;
  function resetState() {
    state = {
      pain: null, kind: '', helped: '',
      took: [], side: [], location: [], feel: [], symptom: [], trigger: [], procedure: [], impact: [],
      daily: {}, missedAppts: [], apptsNone: false, noClass: false,
      when: 'now', whenTime: '', note: '', voice: ''
    };
    $('note').value = '';
    $('whenTime').value = '';
    $('heardCard').classList.add('hidden');
    document.querySelectorAll('details').forEach(function (d) { d.open = false; });
  }

  function vocabOf(cats) {
    return (config.vocab || []).filter(function (v) { return cats.indexOf(v.category) >= 0 && HIDDEN_TERMS.indexOf(v.term) < 0; });
  }
  function sortByUse(list) {
    return list.map(function (v, i) { return { v: v, i: i }; }).sort(function (a, b) {
      return (usage[b.v.term] || 0) - (usage[a.v.term] || 0) || a.i - b.i;
    }).map(function (x) { return x.v; });
  }
  function catOf(term) {
    var v = (config.vocab || []).filter(function (x) { return x.term === term && ['acute', 'asneeded', 'nondrug'].indexOf(x.category) >= 0; })[0];
    return v ? v.category : '';
  }

  // ---------------- rendering ----------------
  function chipsHtml(items, selected, attr) {
    return items.map(function (t) {
      var on = selected.indexOf(t) >= 0;
      return '<button class="chip' + (on ? ' sel' : '') + '" data-' + attr + '="' + esc(t) + '">' + (on ? '✓ ' : '') + esc(t) + '</button>';
    }).join('');
  }
  function render() {
    // pain
    var ph = '';
    for (var n = 0; n <= 10; n++) {
      ph += '<button class="' + (n === 0 ? 'zero ' : '') + (state.pain === n ? 'sel' : '') + '" data-pain="' + n + '">' + (n === 0 ? 'No<br>pain' : n) + '</button>';
    }
    $('pain').innerHTML = ph;
    $('painTitle').textContent = mode === 'update' ? 'Pain now' : mode === 'check' ? 'Worst pain today' : 'Pain right now';

    $('helped').innerHTML = chipsHtml(['A lot', 'Some', 'A little', 'No', 'Worse'], [state.helped], 'helped');
    $('kind').innerHTML = chipsHtml(['Migraine', 'Head pain'], [state.kind], 'kind');
    $('took').innerHTML = chipsHtml(sortByUse(vocabOf(['acute', 'asneeded', 'nondrug'])).map(function (v) { return v.term; }), state.took, 'took') ||
      '<span class="muted">Connect the app (⚙) to load your list.</span>';

    ['side', 'location', 'feel', 'symptom', 'trigger', 'procedure', 'impact'].forEach(function (cat) {
      var items = vocabOf([cat]);
      if (cat !== 'side' && cat !== 'procedure') items = sortByUse(items);
      $(cat).innerHTML = chipsHtml(items.map(function (v) { return v.term; }), state[cat], 'multi-' + cat);
    });

    $('daily').innerHTML = vocabOf(['daily']).map(function (v) {
      var s = state.daily[v.term] || '';
      return '<button class="chip ' + s + '" data-daily="' + esc(v.term) + '">' + esc(v.term) + (s ? '<span class="tag">' + s + '</span>' : '') + '</button>';
    }).join('');

    var apptHtml = renderAppts();
    $('appts').innerHTML = apptHtml;
    $('checkAppts').innerHTML = apptHtml;

    $('when').innerHTML = [['now', 'Now'], ['earlier', 'Earlier today'], ['yesterday', 'Yesterday']].map(function (w) {
      return '<button class="chip' + (state.when === w[0] ? ' sel' : '') + '" data-when="' + w[0] + '">' + w[1] + '</button>';
    }).join('');
    $('whenTimeBox').classList.toggle('hidden', state.when === 'now');

    // which sections show
    ['New', 'Update', 'Check'].forEach(function (n) { $('tab' + n).classList.toggle('on', mode === n.toLowerCase()); });
    $('helpedBox').classList.toggle('hidden', mode !== 'update');
    $('newBox').classList.toggle('hidden', mode !== 'new');
    $('checkBox').classList.toggle('hidden', mode !== 'check');
    ['dWhere', 'dAlso', 'dBecause', 'dDaily', 'dAppts', 'dProc', 'dImpact', 'dWhen'].forEach(function (id) {
      $(id).classList.toggle('hidden', mode === 'update' || (mode === 'check' && id === 'dAppts'));
    });

    // counts on collapsed sections
    setCount('dWhere', state.side.length + state.location.length + state.feel.length);
    setCount('dAlso', state.symptom.length);
    setCount('dBecause', state.trigger.length);
    setCount('dDaily', Object.keys(state.daily).length);
    setCount('dAppts', state.missedAppts.length + (state.apptsNone ? 1 : 0) + (state.noClass ? 1 : 0));
    setCount('dProc', state.procedure.length);
    setCount('dImpact', state.impact.length);
    setCount('dWhen', state.when === 'now' ? 0 : 1);
    setCount('dNote', state.note.trim() ? 1 : 0);

    $('save').disabled = !hasContent();
    $('doseBox').classList.toggle('hidden', mode !== 'new');
    renderDoses();
  }
  function setCount(id, n) { $(id).querySelector('.count').textContent = n ? '· ' + n + ' selected' : ''; }

  function renderAppts() {
    var list = config.appointments || [];
    var h = '';
    if (!list.length) h += '<div class="muted">No appointments today.</div>';
    list.forEach(function (a, i) {
      var missed = state.missedAppts.indexOf(a.title) >= 0;
      h += '<div class="appt"><span class="t">' + esc(a.time || '') + '</span><span class="n">' + esc(a.title) + '</span>' +
        '<button class="chip' + (missed ? ' missed' : '') + '" data-appt="' + i + '">' + (missed ? 'Missed' : 'Missed?') + '</button></div>' +
        '<div style="text-align:right"><button class="link" data-ignore="' + i + '">Never ask about this one</button></div>';
    });
    h += '<div class="chips" style="margin-top:10px">' +
      (list.length ? '<button class="chip' + (state.apptsNone ? ' sel' : '') + '" data-apptsnone="1">' + (state.apptsNone ? '✓ ' : '') + 'Made them all</button>' : '') +
      '<button class="chip' + (state.noClass ? ' sel' : '') + '" data-noclass="1">' + (state.noClass ? '✓ ' : '') + 'No class today</button></div>';
    return h;
  }

  function hasContent() {
    var s = state;
    if (mode === 'update') return s.pain !== null || !!s.helped || !!s.note.trim();
    return s.pain !== null || s.kind || s.took.length || s.side.length || s.location.length || s.feel.length ||
      s.symptom.length || s.trigger.length || s.procedure.length || s.impact.length || Object.keys(s.daily).length ||
      s.missedAppts.length || s.apptsNone || s.noClass || !!s.note.trim();
  }

  // ---------------- taps ----------------
  function toggle(arr, v) { var i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    var d = b.dataset;
    if (d.dose !== undefined) { logDose(d.dose); return; }
    if (d.pain !== undefined) { var p = Number(d.pain); state.pain = state.pain === p ? null : p; }
    else if (d.helped !== undefined) state.helped = state.helped === d.helped ? '' : d.helped;
    else if (d.kind !== undefined) state.kind = state.kind === d.kind ? '' : d.kind;
    else if (d.took !== undefined) toggle(state.took, d.took);
    else if (d.daily !== undefined) {
      var cur = state.daily[d.daily];
      if (!cur) state.daily[d.daily] = 'missed';
      else if (cur === 'missed') state.daily[d.daily] = 'late';
      else delete state.daily[d.daily];
    }
    else if (d.appt !== undefined) { var a = config.appointments[Number(d.appt)]; if (a) { toggle(state.missedAppts, a.title); if (state.missedAppts.length) state.apptsNone = false; } }
    else if (d.apptsnone !== undefined) { state.apptsNone = !state.apptsNone; if (state.apptsNone) state.missedAppts = []; }
    else if (d.noclass !== undefined) state.noClass = !state.noClass;
    else if (d.ignore !== undefined) {
      var ig = config.appointments[Number(d.ignore)];
      if (ig && confirm('Stop asking about "' + ig.title + '" from now on?')) {
        enqueue({ action: 'ignore', seriesId: ig.seriesId, title: ig.title });
        config.appointments = config.appointments.filter(function (x) { return x !== ig; });
        state.missedAppts = state.missedAppts.filter(function (t) { return t !== ig.title; });
        LS.set('config', config);
      }
    }
    else if (d.when !== undefined) state.when = d.when;
    else {
      var multi = Object.keys(d).filter(function (k) { return k.indexOf('multi') === 0; })[0];
      if (!multi) return;
      var cat = multi.replace(/^multi/, '');
      cat = cat.charAt(0).toLowerCase() + cat.slice(1);
      toggle(state[cat], d[multi]);
    }
    render();
  });
  $('note').addEventListener('input', function () { state.note = $('note').value; $('save').disabled = !hasContent(); setCount('dNote', state.note.trim() ? 1 : 0); });
  $('whenTime').addEventListener('input', function () { state.whenTime = $('whenTime').value; });

  // ---------------- building the entry ----------------
  function happenedAt() {
    if (state.when === 'now') return null;
    var d = new Date();
    if (state.when === 'yesterday') d.setDate(d.getDate() - 1);
    var t = state.whenTime || (state.when === 'yesterday' ? '12:00' : '');
    if (!t) return state.when === 'earlier' ? null : d.toISOString();
    var hm = t.split(':');
    d.setHours(Number(hm[0]), Number(hm[1] || 0), 0, 0);
    return d.toISOString();
  }
  function buildParsed() {
    var s = state;
    var took = s.took.slice();
    var p = {
      parserVersion: 'tap-1', source: s.voice ? 'tap+voice' : 'tap',
      pain: s.pain, painRange: '', painFree: s.pain === 0, kind: mode === 'update' ? '' : s.kind,
      side: s.side.slice(), location: s.location.slice(), feel: s.feel.slice(), symptoms: s.symptom.slice(),
      acuteMeds: took.filter(function (t) { return catOf(t) === 'acute'; }).map(function (t) { return { name: t, amount: '1 dose' }; }),
      otherMeds: took.filter(function (t) { return catOf(t) === 'asneeded'; }).map(function (t) { return { name: t, amount: '1 dose' }; }),
      nonDrug: took.filter(function (t) { return catOf(t) === 'nondrug'; }).map(function (t) { return { name: t, minutes: null }; }),
      relivionMinutes: null,
      efficacy: s.helped, triggers: s.trigger.slice(),
      missedMeds: Object.keys(s.daily).filter(function (k) { return s.daily[k] === 'missed'; }),
      lateMeds: Object.keys(s.daily).filter(function (k) { return s.daily[k] === 'late'; }),
      missedAppts: s.missedAppts.slice(), apptsNone: s.apptsNone, noClass: s.noClass,
      procedures: s.procedure.slice(), impact: s.impact.join('; '), note: s.note.trim(), negated: [],
      isUpdate: mode === 'update', isContinue: false, command: null, commandArg: '',
      happenedAt: happenedAt(), timeNote: s.when === 'yesterday' ? 'yesterday' : s.when === 'earlier' ? 'earlier today' + (s.whenTime ? ' ' + s.whenTime : '') : '',
      unrecognized: [], empty: false
    };
    return p;
  }
  function summary(p) {
    var parts = [];
    if (p.pain !== null) parts.push(p.painFree ? 'no pain' : 'pain ' + p.pain);
    if (p.kind) parts.push(p.kind.toLowerCase());
    if (p.efficacy) parts.push('helped: ' + p.efficacy.toLowerCase());
    [].concat(p.acuteMeds, p.otherMeds).forEach(function (m) { parts.push(m.name + ' (1 dose)'); });
    p.nonDrug.forEach(function (t) { parts.push(t.name); });
    if (p.side.length) parts.push(p.side.join('/'));
    if (p.location.length) parts.push(p.location.join(', '));
    if (p.feel.length) parts.push(p.feel.join(', '));
    if (p.symptoms.length) parts.push('also ' + p.symptoms.join(', '));
    if (p.triggers.length) parts.push('because ' + p.triggers.join(', '));
    if (p.missedMeds.length) parts.push('missed ' + p.missedMeds.join(', '));
    if (p.lateMeds.length) parts.push('late ' + p.lateMeds.join(', '));
    if (p.missedAppts.length) parts.push('missed ' + p.missedAppts.join(', '));
    if (p.apptsNone) parts.push('made all appointments');
    if (p.noClass) parts.push('no class today');
    if (p.procedures.length) parts.push('had ' + p.procedures.join(', '));
    if (p.impact) parts.push('impact ' + p.impact);
    if (p.timeNote) parts.push(p.timeNote);
    if (p.note) parts.push('note: ' + p.note);
    return parts.join('; ');
  }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  var lastSavedId = null;
  $('save').addEventListener('click', function () {
    if (!hasContent()) return;
    var p = buildParsed();
    var sum = summary(p);
    var transcript = 'Tapped: ' + sum + (state.voice ? ' | Voice: ' + state.voice : '');
    var entry = { clientId: newId(), transcript: transcript, parsed: p, loggedAt: new Date().toISOString(), mode: mode };
    [].concat(state.took, state.trigger, state.symptom, state.location, state.feel, state.impact).forEach(function (t) { usage[t] = (usage[t] || 0) + 1; });
    LS.set('usage', usage);
    lastSavedId = entry.clientId;
    showToast(navigator.onLine ? 'Saving…' : 'Saved on phone · will send when online', sum, entry.clientId);
    enqueue({ action: 'log', entry: entry });
    var wasMode = mode;
    resetState();
    if (wasMode !== 'new') mode = 'new';
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  function showToast(title, body, clientId) {
    var t = $('toast');
    t.classList.remove('hidden');
    t.innerHTML = '<div class="ttl" id="toastTitle">' + esc(title) + '</div>' + (body ? '<div class="sum">' + esc(body) + '</div>' : '') +
      (clientId ? '<div class="actions"><button class="btn" id="undoBtn">Undo</button></div>' : '');
    var u = $('undoBtn');
    if (u) u.onclick = function () {
      queue = queue.filter(function (q) { return !(q.action === 'log' && q.entry.clientId === clientId); });
      LS.set('queue', queue);
      enqueue({ action: 'undo', clientId: clientId });
      var od = localDoses();
      ['morning', 'afternoon'].forEach(function (w) { if (od[w] && od[w].id === clientId) delete od[w]; });
      LS.set('doses', od);
      config.dosesToday = (config.dosesToday || []).filter(function (x) { return x.clientId !== clientId; });
      renderDoses();
      showToast('Undone', 'That entry is marked removed. Nothing was deleted.', null);
    };
  }
  function onSaved(clientId, res) {
    if (clientId !== lastSavedId || !$('toastTitle')) return;
    var t = 'Saved ' + res.entryId + (res.kind === 'Update' && res.updates ? ' (update to ' + res.updates + ')' : '');
    if (res.reminder) t += ' · reminder in 1 hour';
    $('toastTitle').textContent = t;
  }

  // ---------------- network + queue ----------------
  function api(body) {
    if (!settings.url || !settings.token) return Promise.reject(new Error('Not set up'));
    body.token = settings.token;
    return fetch(settings.url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j.ok) throw new Error(j.error || 'Failed'); return j; });
  }
  function enqueue(item) {
    item.queuedAt = new Date().toISOString();
    if (item.action === 'log') queue = queue.filter(function (q) { return !(q.action === 'log' && q.entry.clientId === item.entry.clientId); });
    queue.push(item);
    LS.set('queue', queue);
    renderStatus();
    return flush();
  }
  var flushing = null;
  function flush() {
    if (flushing) return flushing;
    flushing = (function next() {
      if (!queue.length || !navigator.onLine) return Promise.resolve();
      var item = queue[0];
      var body = JSON.parse(JSON.stringify(item));
      delete body.queuedAt;
      return api(body).then(function (res) {
        queue.shift(); LS.set('queue', queue); renderStatus();
        if (item.action === 'log' && res.entryId) onSaved(item.entry.clientId, res);
        return next();
      }, function (err) {
        renderStatus(err.message);
        if (/token|Bad request|Unknown action|Missing/i.test(err.message)) { queue.shift(); LS.set('queue', queue); return next(); }
      });
    })().then(function () { flushing = null; }, function () { flushing = null; });
    return flushing;
  }
  window.addEventListener('online', function () { renderStatus(); flush(); loadConfig(); });
  window.addEventListener('offline', function () { renderStatus(); });
  function renderStatus(err) {
    var parts = [];
    if (!navigator.onLine) parts.push('<span class="warn">Offline</span>');
    if (queue.length) parts.push(queue.length + ' waiting to send');
    if (err) parts.push('<span class="bad">' + esc(err) + '</span>');
    $('status').innerHTML = parts.join('<br>');
  }
  function loadConfig() {
    if (!settings.url || !settings.token || !navigator.onLine) return Promise.resolve(false);
    var url = settings.url + (settings.url.indexOf('?') >= 0 ? '&' : '?') + 'action=config&token=' + encodeURIComponent(settings.token);
    return fetch(url, { redirect: 'follow' }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) { renderStatus(j.error); return false; }
      config = { vocab: j.vocab, dictionary: j.dictionary, appointments: j.appointments, lastEntry: j.lastEntry, day: j.day, dosesToday: j.dosesToday || [] };
      // the sheet is the record once nothing is waiting to send (covers doses logged or undone on the watch)
      if (!queue.length) LS.set('doses', { day: todayKey() });
      LS.set('config', config);
      render();
      return true;
    }).catch(function () { return false; });
  }

  // ---------------- optional voice: fills in the buttons ----------------
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var rec = null, listening = false, finals = [], interim = '', silenceTimer = null, lastResultAt = 0, startedAt = 0;
  function heardText() { return finals.join(' ').replace(/\s+/g, ' ').trim(); }
  function startVoice() {
    if (!SR) { showToast('Voice isn\'t available here', 'Open the app in Chrome to use the mic.', null); return; }
    finals = []; interim = ''; startedAt = Date.now(); lastResultAt = 0;
    $('heardCard').classList.remove('hidden'); renderHeard();
    rec = new SR(); rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
    rec.onstart = function () { listening = true; $('mic').classList.add('live'); };
    rec.onresult = function (ev) {
      lastResultAt = Date.now();
      var f = [], intr = '';
      for (var i = 0; i < ev.results.length; i++) {
        var t = ev.results[i][0].transcript.trim();
        if (ev.results[i].isFinal) {
          var prev = f.length ? f[f.length - 1] : '';
          if (prev && t.toLowerCase().indexOf(prev.toLowerCase()) === 0) f[f.length - 1] = t;
          else if (!prev || prev.toLowerCase().indexOf(t.toLowerCase()) !== 0) f.push(t);
        } else intr += ' ' + t;
      }
      finals = f; interim = intr.trim(); renderHeard(); armSilence();
    };
    rec.onerror = function (ev) {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') showToast('Microphone blocked', 'Allow it in Chrome site settings, then try again.', null);
      else if (ev.error === 'network') showToast('Voice needs a connection', 'You can still tap everything in.', null);
    };
    rec.onend = function () {
      listening = false; $('mic').classList.remove('live'); clearTimeout(silenceTimer);
      var text = heardText() || interim; interim = ''; renderHeard();
      if (text) applyVoice(text); else $('heardCard').classList.add('hidden');
    };
    try { rec.start(); } catch (e) { $('mic').classList.remove('live'); }
    armSilence();
  }
  function armSilence() {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(function () {
      if (!listening) return;
      if (!lastResultAt && Date.now() - startedAt < 8000) { armSilence(); return; }
      try { rec.stop(); } catch (e) { /* ignore */ }
    }, lastResultAt ? 2600 : 8000);
  }
  function renderHeard() { $('heard').innerHTML = esc(heardText()) + (interim ? ' <span class="interim">' + esc(interim) + '</span>' : ''); }
  $('mic').addEventListener('click', function () { if (listening) { try { rec.stop(); } catch (e) { /* ignore */ } } else startVoice(); });

  function addAll(arr, items) { (items || []).forEach(function (x) { if (arr.indexOf(x) < 0) arr.push(x); }); }
  function applyVoice(text) {
    var p = PainParser.parse(text, { vocab: config.vocab, dictionary: config.dictionary, appointments: config.appointments, now: new Date() });
    state.voice = (state.voice ? state.voice + ' ' : '') + text;
    if (p.isUpdate || (p.efficacy && mode !== 'check')) mode = p.isUpdate ? 'update' : mode;
    if (p.pain !== null) state.pain = p.pain;
    if (p.kind) state.kind = p.kind;
    if (p.efficacy) state.helped = p.efficacy;
    addAll(state.took, [].concat(p.acuteMeds, p.otherMeds, p.nonDrug).map(function (m) { return m.name; }).filter(function (t) { return HIDDEN_TERMS.indexOf(t) < 0; }));
    addAll(state.side, p.side); addAll(state.location, p.location); addAll(state.feel, p.feel);
    addAll(state.symptom, p.symptoms); addAll(state.trigger, p.triggers); addAll(state.procedure, p.procedures);
    p.missedMeds.forEach(function (m) { state.daily[m] = 'missed'; });
    p.lateMeds.forEach(function (m) { state.daily[m] = 'late'; });
    addAll(state.missedAppts, p.missedAppts.filter(function (t) { return t !== 'class'; }));
    if (p.apptsNone) state.apptsNone = true;
    if (p.noClass) state.noClass = true;
    var impactTerms = vocabOf(['impact']).map(function (v) { return v.term; });
    var extraNote = [];
    (p.impact ? p.impact.split('; ') : []).forEach(function (i) { if (impactTerms.indexOf(i) >= 0) addAll(state.impact, [i]); else extraNote.push('impact: ' + i); });
    if (p.timeNote === 'yesterday' || p.timeNote === 'last night') state.when = 'yesterday';
    else if (p.timeNote) state.when = 'earlier';
    if (p.happenedAt && state.when !== 'now') {
      var d = new Date(p.happenedAt);
      state.whenTime = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      $('whenTime').value = state.whenTime;
    }
    if (p.note) extraNote.push(p.note);
    if (p.unrecognized.length) extraNote.push('(heard: ' + p.unrecognized.join(', ') + ')');
    if (extraNote.length) { state.note = (state.note ? state.note + ' ' : '') + extraNote.join(' '); $('note').value = state.note; }
    // open the sections that got something
    if (state.side.length || state.location.length || state.feel.length) $('dWhere').open = true;
    if (state.symptom.length) $('dAlso').open = true;
    if (state.trigger.length) $('dBecause').open = true;
    if (Object.keys(state.daily).length) $('dDaily').open = true;
    if (state.missedAppts.length || state.noClass || state.apptsNone) $('dAppts').open = true;
    if (state.procedure.length) $('dProc').open = true;
    if (state.impact.length) $('dImpact').open = true;
    if (state.when !== 'now') $('dWhen').open = true;
    if (state.note) $('dNote').open = true;
    render();
    $('heard').innerHTML = esc(text) + '<div class="muted" style="margin-top:6px">Filled in below. Check it, then tap Save.</div>';
  }

  // ---------------- settings + teach ----------------
  function show(id) {
    $('main').classList.toggle('hidden', id !== 'main');
    $('settingsScreen').classList.toggle('hidden', id !== 'settings');
    $('bar').classList.toggle('hidden', id !== 'main');
  }
  $('openSettings').onclick = function () {
    show('settings');
    $('setUrl').value = settings.url || ''; $('setToken').value = settings.token || '';
  };
  $('closeSettings').onclick = function () { show('main'); };
  $('saveSettings').onclick = function () {
    settings = { url: $('setUrl').value.trim(), token: $('setToken').value.trim() };
    LS.set('settings', settings);
    $('settingsMsg').textContent = 'Testing…';
    loadConfig().then(function (ok) {
      $('settingsMsg').textContent = ok ? 'Connected. ' + config.vocab.length + ' words loaded.' : 'Could not connect. Check the URL and token.';
      flush();
    });
  };
  var teachItems = [];
  var CAT_NAMES = { acute: 'Pain meds', asneeded: 'Other as-needed meds', daily: 'Daily meds', nondrug: 'Treatments', side: 'Side',
    location: 'Where', feel: 'How it feels', symptom: 'Symptoms', trigger: 'Triggers', procedure: 'Procedures', impact: 'Impact' };
  $('loadTeach').onclick = loadTeach;
  function loadTeach() {
    $('teachList').innerHTML = '<span class="muted">Loading…</span>';
    api({ action: 'teachList' }).then(function (r) {
      teachItems = r.items || [];
      $('teachList').innerHTML = teachItems.length ? teachItems.map(function (t, i) {
        return '<div class="teach">"' + esc(t.heard) + '" <span class="muted">×' + t.count + '</span> <button class="btn" data-teach="' + i + '">What did it mean?</button></div>';
      }).join('') : '<span class="muted">Nothing to teach.</span>';
    }, function (e) { $('teachList').innerHTML = '<span class="bad">' + esc(e.message) + '</span>'; });
  }
  $('teachList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-teach]'); if (!b) return;
    e.stopPropagation();
    var item = teachItems[Number(b.dataset.teach)];
    var groups = {};
    (config.vocab || []).forEach(function (v) { (groups[v.category] = groups[v.category] || []).push(v.term); });
    var h = '<div>"' + esc(item.heard) + '" means…</div>';
    Object.keys(CAT_NAMES).forEach(function (c) {
      if (groups[c]) h += '<div class="sub">' + CAT_NAMES[c] + '</div>' + groups[c].map(function (t) { return '<button class="pill" data-means="' + esc(t) + '">' + esc(t) + '</button>'; }).join('');
    });
    h += '<div class="actions"><button class="btn" data-means="(skip)">Not important</button></div>';
    $('teachPick').innerHTML = h; $('teachPick').dataset.heard = item.heard; $('teachPick').classList.remove('hidden');
  }, true);
  $('teachPick').addEventListener('click', function (e) {
    var b = e.target.closest('[data-means]'); if (!b) return;
    e.stopPropagation();
    var heard = $('teachPick').dataset.heard, means = b.dataset.means;
    api({ action: 'teach', heard: heard, means: means }).then(function () {
      if (means !== '(skip)') { config.dictionary = (config.dictionary || []).concat([{ heard: heard, means: means }]); LS.set('config', config); }
      $('teachPick').classList.add('hidden'); loadTeach();
    }, function (err) { $('teachPick').innerHTML = '<span class="bad">' + esc(err.message) + '</span>'; });
  }, true);

  // ---------------- tabs + start ----------------
  $('tabNew').onclick = function () { mode = 'new'; render(); };
  $('tabUpdate').onclick = function () { mode = 'update'; render(); };
  $('tabCheck').onclick = function () { mode = 'check'; render(); loadConfig(); };

  window.__painlog = { state: function () { return state; }, setMode: function (m) { mode = m; render(); }, applyVoice: function (t) { applyVoice(t); } };

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  resetState();
  render();
  renderStatus();
  if (!settings.url || !settings.token) { $('openSettings').onclick(); return; }
  flush();
  loadConfig();
})();
