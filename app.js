/* Pain log phone app. Talks to the Apps Script backend; works offline with a queue. */
(function () {
  'use strict';

  var LS = {
    get: function (k, d) { try { var v = localStorage.getItem('painlog.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('painlog.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  var settings = LS.get('settings', { url: '', token: '', autoStart: true });
  var config = LS.get('config', { vocab: [], dictionary: [], appointments: [], lastEntry: null, day: '' });
  var queue = LS.get('queue', []);
  var lastLocal = LS.get('last', null); // {clientId, loggedAt, transcript, mode}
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
  var uiMode = params.get('mode') === 'update' ? 'update' : params.get('mode') === 'check' ? 'check' : 'new';

  // ---------------- prompts ----------------
  var PROMPTS = [
    { key: 'pain', lead: 'pain', hint: '+ a number 0–10, or "no pain" for a pain-free day' },
    { key: 'kind', lead: 'migraine', hint: 'or "headache"' },
    { key: 'where', lead: 'left · right · both · front', hint: 'plus where (behind eye, temple, back of head…) and how it feels (throbbing, pressure…)' },
    { key: 'also', lead: 'also', hint: '+ other symptoms: nausea, light sensitive, dizzy…' },
    { key: 'took', lead: 'took · used', hint: '+ what and how much: "Aleve, 2 pills", "Relivion 20 minutes", ice, nap' },
    { key: 'helped', lead: 'helped a lot · some · a little', hint: 'or "didn\'t help", "made it worse"' },
    { key: 'because', lead: 'because', hint: '+ triggers: class, screen, car ride, stress, bad sleep…' },
    { key: 'missed', lead: 'missed · late', hint: '+ a daily med or an appointment, or "missed none"' },
    { key: 'had', lead: 'had · got', hint: '+ Botox, RFA or nerve block, to log a procedure (fills in the Treatments tab)' },
    { key: 'impact', lead: 'impact', hint: '+ how it affected you (optional): couldn\'t study, in bed…' },
    { key: 'note', lead: 'note', hint: '+ anything else, saved word for word. Say it last.' }
  ];
  var UPDATE_KEYS = ['pain', 'helped', 'took', 'note'];
  var CHECK_KEYS = ['pain', 'kind', 'where', 'took', 'helped', 'because', 'missed', 'had', 'impact', 'note'];

  function renderPrompts(got) {
    got = got || {};
    var keys = uiMode === 'update' ? UPDATE_KEYS : uiMode === 'check' ? CHECK_KEYS : PROMPTS.map(function (p) { return p.key; });
    $('prompts').innerHTML = PROMPTS.filter(function (p) { return keys.indexOf(p.key) >= 0; }).map(function (p) {
      var g = got[p.key];
      return '<li class="' + (g ? 'got' : '') + '"><span class="mark">' + (g ? '✓' : '○') + '</span>' +
        '<span><span class="lead">' + esc(p.lead) + '</span> <span class="hint">' + esc(p.hint) + '</span></span></li>';
    }).join('');
    var tips;
    if (uiMode === 'update') tips = 'Example: <b>"pain 3, helped some"</b>. This attaches to your last entry.';
    else if (uiMode === 'check') tips = 'Pain-free day: <b>"no pain"</b>. Made every appointment: <b>"missed none"</b>. Classes cancelled: <b>"no class today"</b>.';
    else tips = 'Quick: <b>"pain 8, took Aleve"</b>.<br>Start with <b>update</b> for a follow-up · <b>continue</b> adds to the last entry · ' +
      '<b>yesterday</b> / <b>started at 3</b> for timing · <b>no class today</b> · <b>ignore</b> + event name stops asking about it.';
    $('tips').innerHTML = tips;
  }

  function setMode(m) {
    uiMode = m;
    ['New', 'Update', 'Check'].forEach(function (n) { $('mode' + n).classList.toggle('on', m === n.toLowerCase()); });
    $('checkBox').classList.toggle('hidden', m !== 'check');
    if (m === 'check') renderAppointments();
    renderPrompts();
  }

  function renderAppointments() {
    var list = config.appointments || [];
    if (!list.length) { $('apptList').innerHTML = '<span class="muted">No appointments today.</span>'; return; }
    $('apptList').innerHTML = list.map(function (a, i) {
      return '<div class="appt"><span class="t">' + esc(a.time || '') + '</span><span class="n">' + esc(a.title) +
        '</span><button class="btn small" data-ignore="' + i + '">Ignore from now on</button></div>';
    }).join('') + '<p class="muted">Missed any? Say <b>"missed"</b> and the name, or <b>"missed none"</b>.</p>';
  }
  $('apptList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-ignore]');
    if (!b) return;
    var a = config.appointments[Number(b.getAttribute('data-ignore'))];
    if (!a) return;
    enqueue({ action: 'ignore', seriesId: a.seriesId, title: a.title });
    config.appointments = config.appointments.filter(function (x) { return x !== a; });
    LS.set('config', config);
    renderAppointments();
  });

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
    // a newer version of the same entry replaces the older queued one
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
    if (!settings.url || !settings.token || !navigator.onLine) return Promise.resolve();
    var url = settings.url + (settings.url.indexOf('?') >= 0 ? '&' : '?') + 'action=config&token=' + encodeURIComponent(settings.token);
    return fetch(url, { redirect: 'follow' }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.ok) { renderStatus(j.error); return; }
      config = { vocab: j.vocab, dictionary: j.dictionary, appointments: j.appointments, lastEntry: j.lastEntry, day: j.day };
      LS.set('config', config);
      if (uiMode === 'check') renderAppointments();
    }).catch(function () { /* keep cached */ });
  }

  // ---------------- parsing + saving ----------------
  function parseOpts() {
    return { vocab: config.vocab, dictionary: config.dictionary, appointments: config.appointments, now: new Date() };
  }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  var lastSaved = null; // {clientId}
  function submit(text) {
    var parsed = PainParser.parse(text, parseOpts());
    if (parsed.empty) { showMessage('Didn\'t catch anything to log', 'Nothing was saved. Tap the mic and try again.'); return; }
    if (parsed.command === 'ignore') {
      enqueue({ action: 'ignore', title: parsed.commandArg });
      showMessage('Ignoring "' + parsed.commandArg + '"', 'Events with that in the title won\'t be asked about anymore. You can turn this off in the Ignored events tab.');
      return;
    }
    var entry;
    var now = new Date();
    if (parsed.isContinue && lastLocal && (now - new Date(lastLocal.loggedAt)) < 10 * 60000) {
      var rest = text.replace(/^\s*(and\s+)?continue[\s,.:]*/i, '');
      var merged = lastLocal.transcript + ' ' + rest;
      var reparsed = PainParser.parse(merged, parseOpts());
      entry = { clientId: lastLocal.clientId, transcript: merged, parsed: reparsed, loggedAt: lastLocal.loggedAt, mode: lastLocal.mode };
      parsed = reparsed;
    } else {
      var mode = (parsed.isUpdate || uiMode === 'update') ? 'update' : uiMode === 'check' ? 'check' : 'new';
      entry = { clientId: newId(), transcript: text, parsed: parsed, loggedAt: now.toISOString(), mode: mode };
    }
    lastLocal = { clientId: entry.clientId, loggedAt: entry.loggedAt, transcript: entry.transcript, mode: entry.mode };
    LS.set('last', lastLocal);
    lastSaved = { clientId: entry.clientId };
    showResult(entry, null);
    enqueue({ action: 'log', entry: entry });
    if (uiMode === 'update') setMode('new');
  }

  function onSaved(clientId, res) {
    if (lastSaved && lastSaved.clientId === clientId) {
      var t = 'Saved ' + res.entryId + (res.kind === 'Update' && res.updates ? ' (update to ' + res.updates + ')' : '');
      if (res.reminder) t += ' · reminder in 1 hour';
      $('resultTitle').textContent = t;
    }
  }

  function showMessage(title, body) {
    $('resultBox').classList.remove('hidden');
    $('resultTitle').textContent = title;
    $('result').innerHTML = '<div class="muted">' + esc(body) + '</div>';
  }

  function showResult(entry, res) {
    var p = entry.parsed;
    var rows = [];
    function add(k, v) { if (v !== '' && v !== null && v !== undefined && !(Array.isArray(v) && !v.length)) rows.push([k, Array.isArray(v) ? v.join(', ') : v]); }
    function meds(l) { return (l || []).map(function (m) { return m.name + (m.amount ? ' (' + m.amount + ')' : ''); }).join(', '); }
    add('Kind', entry.mode === 'update' ? 'Update to last entry' : entry.mode === 'check' ? 'Daily check' : '');
    add('Pain', p.painFree ? '0 (pain-free)' : (p.pain !== null ? p.pain + (p.painRange ? ' (' + p.painRange + ')' : '') : ''));
    add('Type', p.kind);
    add('Side', p.side); add('Where', p.location); add('Feels', p.feel); add('Also', p.symptoms);
    add('Pain meds', meds(p.acuteMeds)); add('Other meds', meds(p.otherMeds));
    add('Treatments', (p.nonDrug || []).map(function (t) { return t.name + (t.minutes ? ' (' + t.minutes + ' min)' : ''); }).join(', '));
    add('Helped?', p.efficacy); add('Because', p.triggers);
    add('Missed', [].concat(p.missedMeds || [], p.missedAppts || [], p.apptsNone ? ['none'] : []));
    add('Procedure', p.procedures);
    add('Late', p.lateMeds); add('No class', p.noClass ? 'yes' : ''); add('Impact', p.impact);
    add('When', p.timeNote); add('Note', p.note);
    add('Not / planned', p.negated);
    var html = rows.map(function (r) { return '<div class="row"><span class="k">' + esc(r[0]) + '</span><span class="v">' + esc(r[1]) + '</span></div>'; }).join('');
    if (p.unrecognized && p.unrecognized.length) {
      html += '<div class="row"><span class="k">Didn\'t know</span><span class="v warn">' + esc(p.unrecognized.join(', ')) + '</span></div>';
    }
    html += '<div class="actions"><button class="btn" id="undoBtn">Undo</button>' +
      (p.unrecognized && p.unrecognized.length ? '<button class="btn" id="teachNow">Teach these</button>' : '') + '</div>';
    $('resultBox').classList.remove('hidden');
    $('resultTitle').textContent = navigator.onLine ? 'Saving…' : 'Saved on phone · will send when online';
    $('result').innerHTML = html;
    $('undoBtn').onclick = function () {
      var id = entry.clientId;
      var wasQueued = queue.some(function (q) { return q.action === 'log' && q.entry.clientId === id; });
      if (wasQueued) { queue = queue.filter(function (q) { return !(q.action === 'log' && q.entry.clientId === id); }); LS.set('queue', queue); }
      enqueue({ action: 'undo', clientId: id });
      if (lastLocal && lastLocal.clientId === id) { lastLocal = null; LS.set('last', null); }
      showMessage('Undone', 'That entry is marked removed. Nothing was deleted.');
    };
    var tn = $('teachNow'); if (tn) tn.onclick = openTeach;
    renderPrompts(p.prompts);
  }

  // ---------------- speech ----------------
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var rec = null, listening = false, committed = '', sessionFinals = [], interim = '', silenceTimer = null,
      lastResultAt = 0, startedAt = 0, userStopped = false, autoAttempt = false;
  var SILENCE_MS = 2600;

  function currentText() { return (committed + ' ' + sessionFinals.join(' ')).replace(/\s+/g, ' ').trim(); }

  function startListening() {
    if (!SR) { $('micLabel').textContent = 'Voice input isn\'t available in this browser. Use Chrome.'; return; }
    if (listening) return;
    committed = ''; sessionFinals = []; interim = ''; userStopped = false;
    startedAt = Date.now(); lastResultAt = 0;
    $('resultBox').classList.add('hidden');
    $('heardTitle').classList.remove('hidden'); $('heardCard').classList.remove('hidden');
    renderTranscript(); renderPrompts();
    openSession();
  }
  function openSession() {
    rec = new SR();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onstart = function () { listening = true; autoAttempt = false; setMic(true); };
    rec.onresult = function (ev) {
      lastResultAt = Date.now();
      var finals = [], intr = '';
      for (var i = 0; i < ev.results.length; i++) {
        var t = ev.results[i][0].transcript.trim();
        if (ev.results[i].isFinal) {
          // some Android versions repeat earlier text in later results
          var prev = finals.length ? finals[finals.length - 1] : '';
          if (prev && t.toLowerCase().indexOf(prev.toLowerCase()) === 0) finals[finals.length - 1] = t;
          else if (!prev || prev.toLowerCase().indexOf(t.toLowerCase()) !== 0) finals.push(t);
        } else intr += ' ' + t;
      }
      sessionFinals = finals; interim = intr.trim();
      renderTranscript();
      var live = PainParser.parse(currentText() + ' ' + interim, parseOpts());
      renderPrompts(live.prompts);
      resetSilence();
    };
    rec.onerror = function (ev) {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        userStopped = true;
        if (autoAttempt) { autoAttempt = false; setTimeout(function () { setMic(false); $('heardCard').classList.add('hidden'); $('heardTitle').classList.add('hidden'); }, 0); return; }
        $('micLabel').textContent = 'Microphone blocked. Allow it in Chrome site settings, then tap again.';
      } else if (ev.error === 'network') {
        userStopped = true;
        $('micLabel').textContent = 'Voice needs a connection. Your typed or saved entries still work offline.';
      }
    };
    rec.onend = function () {
      var text = currentText();
      var quietFor = Date.now() - (lastResultAt || startedAt);
      if (!userStopped && quietFor < SILENCE_MS && Date.now() - startedAt < 120000) {
        // Android ends sessions early; keep listening until a real pause
        committed = text; sessionFinals = [];
        try { openSession(); return; } catch (e) { /* fall through */ }
      }
      listening = false; setMic(false); clearTimeout(silenceTimer);
      if (!text && interim) text = interim;
      interim = '';
      renderTranscript();
      if (text) submit(text);
      else if (!userStopped) showMessage('Didn\'t hear anything', 'Tap the mic and try again.');
    };
    try { rec.start(); } catch (e) { setMic(false); }
    resetSilence();
  }
  function resetSilence() {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(function () {
      if (!listening) return;
      if (!lastResultAt && Date.now() - startedAt < 8000) { resetSilence(); return; } // give time to start talking
      stopListening(false);
    }, lastResultAt ? SILENCE_MS : 8000);
  }
  function stopListening(byUser) {
    if (byUser) userStopped = false; // tapping stop still saves what was said
    userStopped = userStopped || false;
    clearTimeout(silenceTimer);
    lastResultAt = 0; startedAt = 0; // prevents auto-restart in onend
    try { rec && rec.stop(); } catch (e) { /* ignore */ }
  }
  function setMic(on) {
    $('mic').classList.toggle('live', on);
    $('micLabel').textContent = on ? 'Listening… pause when you\'re done' : 'Tap to talk';
  }
  function renderTranscript() {
    $('transcript').innerHTML = esc(currentText()) + (interim ? ' <span class="interim">' + esc(interim) + '</span>' : '');
  }
  $('mic').addEventListener('click', function () { autoAttempt = false; if (listening) stopListening(true); else startListening(); });

  // ---------------- teach ----------------
  var teachItems = [];
  function openTeach() {
    show('teachScreen');
    $('teachPick').classList.add('hidden');
    $('teachList').innerHTML = '<span class="muted">Loading…</span>';
    api({ action: 'teachList' }).then(function (r) {
      teachItems = r.items || [];
      if (!teachItems.length) { $('teachList').innerHTML = '<span class="muted">Nothing to teach right now.</span>'; return; }
      $('teachList').innerHTML = teachItems.map(function (t, i) {
        return '<div class="teach"><div class="w">"' + esc(t.heard) + '"</div><div class="muted">heard ' + t.count + ' time' + (t.count > 1 ? 's' : '') +
          '</div><button class="btn small" data-teach="' + i + '">What did it mean?</button></div>';
      }).join('');
    }, function (e) { $('teachList').innerHTML = '<span class="bad">' + esc(e.message) + '</span>'; });
  }
  var CAT_NAMES = { acute: 'Pain pills', asneeded: 'Other as-needed meds', daily: 'Daily meds', nondrug: 'Treatments',
    side: 'Side', location: 'Where', feel: 'How it feels', symptom: 'Symptoms', trigger: 'Triggers', impact: 'Impact' };
  $('teachList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-teach]'); if (!b) return;
    var item = teachItems[Number(b.getAttribute('data-teach'))];
    var groups = {};
    (config.vocab || []).forEach(function (v) { (groups[v.category] = groups[v.category] || []).push(v.term); });
    var html = '<div class="w">"' + esc(item.heard) + '" means…</div>';
    Object.keys(CAT_NAMES).forEach(function (c) {
      if (!groups[c]) return;
      html += '<h2>' + CAT_NAMES[c] + '</h2>' + groups[c].map(function (t) { return '<button class="pill" data-means="' + esc(t) + '">' + esc(t) + '</button>'; }).join('');
    });
    html += '<div class="actions"><button class="btn" data-means="(skip)">Not important, stop showing it</button></div>';
    $('teachPick').innerHTML = html;
    $('teachPick').classList.remove('hidden');
    $('teachPick').dataset.heard = item.heard;
    $('teachPick').scrollIntoView({ behavior: 'smooth' });
  });
  $('teachPick').addEventListener('click', function (e) {
    var b = e.target.closest('[data-means]'); if (!b) return;
    var heard = $('teachPick').dataset.heard, means = b.getAttribute('data-means');
    $('teachPick').innerHTML = '<span class="muted">Saving…</span>';
    api({ action: 'teach', heard: heard, means: means }).then(function () {
      if (means !== '(skip)') {
        config.dictionary = (config.dictionary || []).concat([{ heard: heard, means: means }]);
        LS.set('config', config);
        return api({ action: 'entriesWithPhrase', phrase: heard }).then(function (r) {
          (r.items || []).forEach(function (it) {
            var p = PainParser.parse(it.transcript, { vocab: config.vocab, dictionary: config.dictionary, appointments: [], now: new Date(it.loggedAt) });
            var old = it.parsed || {};
            // appointments from that day aren't known now; keep what was matched before
            p.missedAppts = (old.missedAppts || []).concat(p.missedAppts.filter(function (x) { return (old.missedAppts || []).indexOf(x) < 0 && x !== 'class'; }));
            p.apptsNone = p.apptsNone || !!old.apptsNone;
            if (old.happenedAt && !p.happenedAt) p.happenedAt = old.happenedAt;
            enqueue({ action: 'log', entry: { clientId: it.clientId, transcript: it.transcript, parsed: p, loggedAt: it.loggedAt, mode: it.mode } });
          });
          return (r.items || []).length;
        });
      }
      return 0;
    }).then(function (n) {
      $('teachPick').innerHTML = '<span class="muted">Got it.' + (n ? ' Fixed ' + n + ' past entr' + (n > 1 ? 'ies' : 'y') + '.' : '') + '</span>';
      openTeach();
    }, function (err) { $('teachPick').innerHTML = '<span class="bad">' + esc(err.message) + '</span>'; });
  });

  // ---------------- settings ----------------
  function openSettings() {
    show('settingsScreen');
    $('setUrl').value = settings.url || ''; $('setToken').value = settings.token || ''; $('setAuto').checked = settings.autoStart !== false;
  }
  $('saveSettings').onclick = function () {
    settings = { url: $('setUrl').value.trim(), token: $('setToken').value.trim(), autoStart: $('setAuto').checked };
    LS.set('settings', settings);
    $('settingsMsg').textContent = 'Testing…';
    loadConfig().then(function () {
      $('settingsMsg').textContent = config.vocab && config.vocab.length ? 'Connected. ' + config.vocab.length + ' words loaded.' : 'Could not connect. Check the URL and token.';
      flush();
    });
  };

  function show(id) {
    ['main', 'teachScreen', 'settingsScreen'].forEach(function (s) { $(s).classList.toggle('hidden', s !== id); });
    $('micbar').classList.toggle('hidden', id !== 'main');
  }
  $('openTeach').onclick = openTeach;
  $('openSettings').onclick = openSettings;
  $('closeTeach').onclick = function () { show('main'); };
  $('closeSettings').onclick = function () { show('main'); };
  $('modeNew').onclick = function () { setMode('new'); };
  $('modeUpdate').onclick = function () { setMode('update'); };
  $('modeCheck').onclick = function () { setMode('check'); loadConfig(); };

  window.__painlog = { submit: submit, setMode: setMode }; // used by tests

  // ---------------- start ----------------
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  setMode(uiMode);
  renderStatus();
  if (!settings.url || !settings.token) { openSettings(); return; }
  flush();
  loadConfig();
  if (settings.autoStart !== false) {
    setTimeout(function () { autoAttempt = true; try { startListening(); } catch (e) { setMic(false); } }, 400);
  }
})();
