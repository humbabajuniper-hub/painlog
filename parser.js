/*
 * Pain log keyword parser.
 * Turns a spoken transcript into structured fields. No AI, no network.
 * All medication names and other vocabulary come from the sheet's
 * Vocabulary tab (sent by the server), so no personal data lives here.
 */
(function (root) {
  'use strict';

  var PARSER_VERSION = '1.0';

  var NUMBER_WORDS = {
    zero: 0, oh: 0, none: null, one: 1, won: 1, two: 2, three: 3, four: 4,
    five: 5, six: 6, seven: 7, eight: 8, ate: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
    thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90
  };
  // Words that sound like numbers. Only treated as numbers right before a unit.
  var SOUNDALIKE_NUMBERS = { to: 2, too: 2, for: 4, fore: 4, won: 1 };
  var DOSE_UNITS = ['pill', 'pills', 'tablet', 'tablets', 'tab', 'tabs', 'capsule',
    'capsules', 'mg', 'milligram', 'milligrams', 'dose', 'doses', 'patch', 'patches'];
  var MINUTE_UNITS = ['minute', 'minutes', 'min', 'mins'];
  var FILLER = ['my', 'the', 'a', 'an', 'of', 'in', 'side', 'sides'];
  var NEGATORS = ['no', 'not', 'didnt', 'never', 'without', 'havent', 'hasnt', 'dont',
    'wasnt', 'isnt', 'nope', 'cant', 'couldnt', 'wont', 'nothing'];
  var FUTURE = [['going', 'to'], ['gonna'], ['will'], ['might'], ['should'],
    ['about', 'to'], ['planning', 'to'], ['plan', 'to'], ['want', 'to'], ['wanna']];

  // Lead words: they switch what the following words mean.
  var LEADS = {
    took: ['took', 'take', 'taken', 'taking', 'used', 'use', 'using', 'tried', 'did'],
    because: [['because'], ['cause'], ['from'], ['due', 'to'], ['caused', 'by'],
      ['triggered', 'by'], ['trigger'], ['triggers']],
    missed: ['missed', 'miss', 'skipped', 'forgot'],
    late: ['late'],
    impact: ['impact', 'impacts'],
    also: ['also', 'plus'],
    had: ['had', 'got', 'received']
  };

  var STOPWORDS = ('i im ive id me my mine and or but so then now just really very ' +
    'kind sort of a an the is was are were be been being am it its it\'s that this ' +
    'there here to too at in on with by for about around like maybe some bit lot ' +
    'today tonight this morning afternoon evening night yesterday earlier later ' +
    'feel feeling felt got get getting have has had having still again more less ' +
    'pretty quite little bad worse better okay ok yeah yes um uh hmm well also ' +
    'side sides of level out pain hurts hurt hurting head started start starting ' +
    'took take used use when what which while since after before until up down ' +
    'pill pills tablet tablets minutes minute min mg dose milligrams and an hour ' +
    'hours ago am pm we it they he she you all any not no going gonna will might should ' +
    'want wanna plan planning break right left light because cause due from x times').split(/\s+/);

  var EFFICACY = [
    { v: 'Worse', p: [['made', 'it', 'worse'], ['made', 'worse'], ['got', 'worse'], ['worse']] },
    { v: 'No', p: [['didnt', 'help'], ['did', 'not', 'help'], ['doesnt', 'help'], ['no', 'help'],
      ['not', 'help'], ['nothing', 'helped'], ['didnt', 'work'], ['did', 'not', 'work'],
      ['not', 'helping'], ['wasnt', 'helpful'], ['no', 'relief'], ['useless']] },
    { v: 'A lot', p: [['helped', 'a', 'lot'], ['helped', 'alot'], ['helped', 'a', 'ton'],
      ['helped', 'so', 'much'], ['really', 'helped'], ['helped', 'tons'], ['helped', 'lots'],
      ['helped', 'completely'], ['fully', 'helped'], ['gone', 'completely']] },
    { v: 'A little', p: [['helped', 'a', 'little'], ['helped', 'a', 'tiny', 'bit'],
      ['helped', 'slightly'], ['barely', 'helped'], ['helped', 'barely'],
      ['helped', 'a', 'little', 'bit']] },
    { v: 'Some', p: [['helped', 'some'], ['helped', 'somewhat'], ['somewhat', 'helped'],
      ['helped', 'a', 'bit'], ['kind', 'of', 'helped'], ['sort', 'of', 'helped'],
      ['helped', 'kind', 'of'], ['helped', 'sort', 'of'], ['helped', 'partly'],
      ['partly', 'helped'], ['helped', 'okay'], ['helped', 'ok']] },
    { v: 'Yes', p: [['helped'], ['it', 'worked'], ['worked'], ['helping']] }
  ];

  function lower(s) { return String(s || '').toLowerCase(); }

  // ---------- normalising ----------
  function normalize(text) {
    var t = lower(text);
    t = t.replace(/[’‘`]/g, "'");
    t = t.replace(/(\d)\s*[-–]\s*(\d)/g, '$1 to $2');   // 6-7 -> 6 to 7
    t = t.replace(/(\d+)\s*\/\s*10\b/g, '$1 out of 10'); // 7/10
    t = t.replace(/(\d)(am|pm)\b/g, '$1 $2');
    t = t.replace(/\ba\.m\.?/g, 'am').replace(/\bp\.m\.?/g, 'pm');
    t = t.replace(/(\d)(mg|min|mins)\b/g, '$1 $2');
    t = t.replace(/'/g, '');                            // didn't -> didnt
    t = t.replace(/[^a-z0-9.\s]/g, ' ');
    t = t.replace(/\.(?!\d)/g, ' ').replace(/(^|\s)\.(\d)/g, '$1 0.$2');
    var toks = t.split(/\s+/).filter(Boolean);
    return toks;
  }

  function numValue(tok) {
    if (/^\d+(\.\d+)?$/.test(tok)) return parseFloat(tok);
    if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, tok) && NUMBER_WORDS[tok] !== null) {
      if (tok === 'won' || tok === 'ate' || tok === 'oh') return null; // only near units
      return NUMBER_WORDS[tok];
    }
    return null;
  }
  function isUnit(tok, list) { return list.indexOf(tok) >= 0; }
  function seqAt(toks, i, seq) {
    for (var k = 0; k < seq.length; k++) if (toks[i + k] !== seq[k]) return false;
    return true;
  }

  // ---------- vocabulary ----------
  // vocab: [{category, term, heardAs: [..]}]
  function buildMatchers(vocab) {
    var list = [];
    (vocab || []).forEach(function (v) {
      var names = [v.term].concat(v.heardAs || []);
      names.forEach(function (n) {
        var toks = normalize(n).filter(function (x) { return FILLER.indexOf(x) < 0 || normalize(n).length === 1; });
        if (toks.length) list.push({ toks: toks, category: v.category, term: v.term, extra: v });
      });
    });
    list.sort(function (a, b) { return b.toks.length - a.toks.length; });
    return list;
  }

  // Try to match matcher m at token i, skipping filler words between alias words.
  // Returns end index (exclusive) or -1.
  function matchAt(toks, used, i, m) {
    var j = i;
    for (var k = 0; k < m.toks.length; k++) {
      if (k > 0) {
        var skips = 0;
        while (j < toks.length && toks[j] !== m.toks[k] && FILLER.indexOf(toks[j]) >= 0 && skips < 2) { j++; skips++; }
      }
      if (j >= toks.length || used[j] || toks[j] !== m.toks[k]) return -1;
      j++;
    }
    return j;
  }

  function applyDictionary(toks, dictionary) {
    if (!dictionary || !dictionary.length) return toks;
    var entries = dictionary.map(function (d) {
      return { heard: normalize(d.heard), means: normalize(d.means) };
    }).filter(function (d) { return d.heard.length; });
    entries.sort(function (a, b) { return b.heard.length - a.heard.length; });
    var out = [];
    for (var i = 0; i < toks.length;) {
      var hit = null;
      for (var e = 0; e < entries.length; e++) {
        if (seqAt(toks, i, entries[e].heard)) { hit = entries[e]; break; }
      }
      if (hit) { out = out.concat(hit.means); i += hit.heard.length; }
      else { out.push(toks[i]); i++; }
    }
    return out;
  }

  // ---------- time ----------
  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function parseTime(toks, used, now) {
    var res = { happenedAt: null, timeNote: '' };
    var base = new Date(now.getTime());
    var dayOffset = 0, hour = null, minute = 0, explicitAgo = null;
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t === 'yesterday') { dayOffset = -1; used[i] = true; res.timeNote = 'yesterday'; }
      else if (t === 'last' && toks[i + 1] === 'night') {
        used[i] = used[i + 1] = true; res.timeNote = 'last night';
        if (now.getHours() >= 4) dayOffset = -1;
        if (hour === null) hour = 21;
      }
      else if ((t === 'this' || t === 'in') && (toks[i + 1] === 'morning')) {
        used[i] = used[i + 1] = true; if (hour === null) hour = 8; res.timeNote = 'this morning';
      }
      else if ((t === 'this' || t === 'in') && toks[i + 1] === 'afternoon') {
        used[i] = used[i + 1] = true; if (hour === null) hour = 14; res.timeNote = 'this afternoon';
      }
      else if (t === 'earlier' && toks[i + 1] === 'today') { used[i] = used[i + 1] = true; res.timeNote = 'earlier today'; }
      else if ((t === 'an' || t === 'a' || numValue(t) !== null) &&
               (toks[i + 1] === 'hour' || toks[i + 1] === 'hours') && toks[i + 2] === 'ago') {
        var n = (t === 'an' || t === 'a') ? 1 : numValue(t);
        explicitAgo = n * 60; used[i] = used[i + 1] = used[i + 2] = true; res.timeNote = n + ' hour(s) ago';
      }
      else if (numValue(t) !== null && isUnit(toks[i + 1], MINUTE_UNITS) && toks[i + 2] === 'ago') {
        explicitAgo = numValue(t); used[i] = used[i + 1] = used[i + 2] = true; res.timeNote = numValue(t) + ' minutes ago';
      }
      else if ((t === 'at' || t === 'around' || t === 'since') && (toks[i - 1] === 'started' || toks[i - 1] === 'start' || toks[i - 1] === 'began' || toks[i + 2] === 'am' || toks[i + 2] === 'pm' || toks[i + 3] === 'am' || toks[i + 3] === 'pm')) {
        var h = numValue(toks[i + 1]);
        if (h !== null && h >= 1 && h <= 12) {
          var j = i + 2, mm = 0;
          var m2 = numValue(toks[j]);
          if (m2 !== null && m2 < 60 && toks[j] !== undefined && /^\d+$/.test(toks[j]) && toks[j].length === 2) { mm = m2; used[j] = true; j++; }
          var ampm = (toks[j] === 'am' || toks[j] === 'pm') ? toks[j] : null;
          if (ampm) used[j] = true;
          var hh = h % 12;
          if (ampm === 'pm') hh += 12;
          else if (!ampm) {
            // most recent past time
            var cand = hh + 12;
            if (dayOffset === 0 && cand <= now.getHours()) hh = cand;
            else if (dayOffset !== 0 && h < 7) hh = cand;
          }
          hour = hh; minute = mm; used[i] = used[i + 1] = true;
          if (toks[i - 1] === 'started' || toks[i - 1] === 'start' || toks[i - 1] === 'began') used[i - 1] = true;
          res.timeNote = 'started ' + (h + (mm ? ':' + (mm < 10 ? '0' : '') + mm : '')) + (ampm ? ' ' + ampm : '');
        }
      }
    }
    if (explicitAgo !== null) {
      res.happenedAt = new Date(now.getTime() - explicitAgo * 60000);
    } else if (dayOffset !== 0 || hour !== null) {
      var d = startOfDay(base);
      d.setDate(d.getDate() + dayOffset);
      if (hour !== null) d.setHours(hour, minute, 0, 0);
      else d.setHours(12, 0, 0, 0);
      res.happenedAt = d;
    }
    return res;
  }

  // ---------- main parse ----------
  function parse(transcript, opts) {
    opts = opts || {};
    var now = opts.now ? new Date(opts.now) : new Date();
    var raw = String(transcript || '').trim();
    var out = {
      parserVersion: PARSER_VERSION,
      pain: null, painRange: '', painFree: false, kind: '',
      side: [], location: [], feel: [], symptoms: [],
      acuteMeds: [], otherMeds: [], nonDrug: [], relivionMinutes: null,
      efficacy: '', triggers: [], missedMeds: [], lateMeds: [],
      missedAppts: [], apptsNone: false, noClass: false, procedures: [],
      impact: '', note: '', negated: [],
      isUpdate: false, isContinue: false, command: null, commandArg: '',
      happenedAt: null, timeNote: '', unrecognized: [], empty: false,
      prompts: {}
    };
    if (!raw) { out.empty = true; return out; }

    // note: everything after "note" is kept word for word (original casing)
    var noteMatch = raw.match(/\bnotes?\b[\s:,.-]*([\s\S]*)$/i);
    var body = raw;
    if (noteMatch) {
      out.note = noteMatch[1].trim();
      body = raw.slice(0, noteMatch.index);
    }

    var toks = applyDictionary(normalize(body), opts.dictionary);
    var used = toks.map(function () { return false; });

    // commands
    if (toks[0] === 'ignore' && toks.length > 1) {
      out.command = 'ignore';
      out.commandArg = raw.replace(/^\s*ignore\s*/i, '').trim();
      return out;
    }
    if (toks[0] === 'continue' || (toks[0] === 'and' && toks[1] === 'continue')) {
      out.isContinue = true; used[0] = true; if (toks[0] === 'and') used[1] = true;
    }
    for (var u = 0; u < Math.min(toks.length, 4); u++) {
      if (toks[u] === 'update' || (toks[u] === 'follow' && toks[u + 1] === 'up') || toks[u] === 'followup') {
        out.isUpdate = true; used[u] = true; if (toks[u] === 'follow') used[u + 1] = true;
        break;
      }
    }

    // time
    var tm = parseTime(toks, used, now);
    if (tm.happenedAt) out.happenedAt = tm.happenedAt.toISOString();
    out.timeNote = tm.timeNote;

    // special phrases
    for (var s = 0; s < toks.length; s++) {
      if (used[s]) continue;
      if ((toks[s] === 'no' || toks[s] === 'not') && (toks[s + 1] === 'class' || toks[s + 1] === 'classes') &&
          (toks[s + 2] === 'today' || toks[s + 2] === undefined || toks[s + 2] !== 'missed')) {
        out.noClass = true; used[s] = used[s + 1] = true; if (toks[s + 2] === 'today') used[s + 2] = true;
      }
      if ((toks[s] === 'class' || toks[s] === 'classes') && (toks[s + 1] === 'cancelled' || toks[s + 1] === 'canceled')) {
        out.noClass = true; used[s] = used[s + 1] = true;
      }
      if (seqAt(toks, s, ['missed', 'none']) || seqAt(toks, s, ['missed', 'nothing']) ||
          seqAt(toks, s, ['didnt', 'miss', 'anything']) || seqAt(toks, s, ['didnt', 'miss', 'any']) ||
          seqAt(toks, s, ['made', 'all']) || seqAt(toks, s, ['nothing', 'missed']) ||
          seqAt(toks, s, ['didnt', 'miss', 'anything']) || seqAt(toks, s, ['no', 'missed'])) {
        out.apptsNone = true;
        var len = (toks[s] === 'didnt' || toks[s] === 'made' ) ? 3 : 2;
        if (toks[s] === 'made') len = 2;
        for (var q = 0; q < len; q++) used[s + q] = true;
        if (toks[s + len] === 'appointments' || toks[s + len] === 'anything') used[s + len] = true;
      }
    }

    // pain-free
    for (var p = 0; p < toks.length; p++) {
      if (used[p]) continue;
      if ((toks[p] === 'no' || toks[p] === 'zero') && (toks[p + 1] === 'pain' || (toks[p + 1] === 'head' && toks[p + 2] === 'pain'))) {
        out.pain = 0; out.painFree = true; used[p] = used[p + 1] = true; if (toks[p + 1] === 'head') used[p + 2] = true;
      } else if (toks[p] === 'pain' && (toks[p + 1] === 'free' || toks[p + 1] === 'freeday')) {
        out.pain = 0; out.painFree = true; used[p] = used[p + 1] = true;
      } else if (toks[p] === 'painfree') { out.pain = 0; out.painFree = true; used[p] = true; }
      else if (toks[p] === 'not' && toks[p + 1] === 'in' && toks[p + 2] === 'pain') { out.pain = 0; out.painFree = true; used[p] = used[p + 1] = used[p + 2] = true; }
    }

    // pain level: lead "pain" (or "migraine"/"headache"/"at") then a number 0-10
    var PAIN_SKIP = ['is', 'was', 'level', 'at', 'about', 'a', 'an', 'around', 'like', 'maybe', 'of',
      'now', 'currently', 'probably', 'roughly', 'its', 'down', 'up', 'went', 'go', 'goes', 'still', 'only', 'to', 'back'];
    for (var i = 0; i < toks.length; i++) {
      if (used[i]) continue;
      if (toks[i] !== 'pain' && toks[i] !== 'migraine' && toks[i] !== 'headache') continue;
      var j = i + 1, steps = 0, fromVal = null;
      while (j < toks.length && steps < 5) {
        if (toks[j] === 'from') { j++; steps++; continue; }
        if (PAIN_SKIP.indexOf(toks[j]) >= 0) { j++; steps++; continue; }
        break;
      }
      if (toks[j - 1] === 'from') fromVal = true;
      var n1 = numValue(toks[j]);
      if (n1 === null || n1 > 10) continue;
      var val = n1, rangeTxt = '';
      used[i] = true; for (var z = i + 1; z <= j; z++) used[z] = true;
      var k = j + 1;
      if ((toks[k] === 'or' || toks[k] === 'to' || toks[k] === 'and') && numValue(toks[k + 1]) !== null && numValue(toks[k + 1]) <= 10) {
        var n2 = numValue(toks[k + 1]);
        if (fromVal) { val = n2; rangeTxt = 'from ' + n1 + ' to ' + n2; }
        else { val = Math.max(n1, n2); rangeTxt = n1 + ' ' + toks[k] + ' ' + n2; }
        used[k] = used[k + 1] = true; k += 2;
      }
      if (toks[k] === 'out' && toks[k + 1] === 'of' && (toks[k + 2] === '10' || toks[k + 2] === 'ten')) {
        used[k] = used[k + 1] = used[k + 2] = true;
      }
      if (out.pain === null || out.painFree || val > out.pain || out.isUpdate) {
        out.pain = val; out.painFree = (val === 0) ? out.painFree : false;
      }
      if (rangeTxt) out.painRange = rangeTxt;
      if (val === 0) out.painFree = true;
      if (toks[i] === 'migraine') out.kind = 'Migraine';
      if (toks[i] === 'headache' && !out.kind) out.kind = 'Head pain';
    }
    // "pain went from 7 to 3" style handled; a lone "7 out of 10" without lead word:
    if (out.pain === null) {
      for (var o = 0; o < toks.length; o++) {
        if (!used[o] && numValue(toks[o]) !== null && numValue(toks[o]) <= 10 && toks[o + 1] === 'out' && toks[o + 2] === 'of') {
          out.pain = numValue(toks[o]); used[o] = used[o + 1] = used[o + 2] = true;
          if (toks[o + 3] === '10' || toks[o + 3] === 'ten') used[o + 3] = true;
          break;
        }
      }
    }

    // kind
    for (var kk = 0; kk < toks.length; kk++) {
      if (toks[kk] === 'migraine' || toks[kk] === 'migraines') { out.kind = 'Migraine'; used[kk] = true; }
      else if ((toks[kk] === 'headache' || (toks[kk] === 'head' && toks[kk + 1] === 'pain')) && out.kind !== 'Migraine') {
        out.kind = 'Head pain'; used[kk] = true; if (toks[kk] === 'head') used[kk + 1] = true;
      }
    }
    if (out.painFree && out.pain === 0) { /* no kind on pain-free days */ }

    // efficacy
    outer:
    for (var e = 0; e < EFFICACY.length; e++) {
      for (var ep = 0; ep < EFFICACY[e].p.length; ep++) {
        var pat = EFFICACY[e].p[ep];
        for (var ei = 0; ei < toks.length; ei++) {
          if (used[ei]) continue;
          if (seqAt(toks, ei, pat)) {
            // "worse" only counts as efficacy if it's not about a trigger ("worse when standing")
            if (pat.length === 1 && pat[0] === 'worse' && (toks[ei + 1] === 'when' || toks[ei + 1] === 'with')) continue;
            if (!out.efficacy) out.efficacy = EFFICACY[e].v;
            for (var w = 0; w < pat.length; w++) used[ei + w] = true;
            break outer;
          }
        }
      }
    }
    // swallow trailing efficacy qualifiers like "helped a lot" leftovers
    // (already consumed above)

    // ---------- vocabulary pass with modes ----------
    var matchers = buildMatchers(opts.vocab || []);
    var appts = (opts.appointments || []).map(function (a) {
      return { title: a.title, isClass: !!a.isClass, toks: normalize(a.title) };
    });

    var leadAt = function (idx) {
      var t = toks[idx];
      if (LEADS.took.indexOf(t) >= 0) {
        if (t === 'did' && !(toks[idx + 1] && matchesAnyAt(idx + 1, ['nondrug']))) return null;
        return { mode: 'took', len: 1 };
      }
      for (var b = 0; b < LEADS.because.length; b++) {
        if (seqAt(toks, idx, LEADS.because[b])) return { mode: 'because', len: LEADS.because[b].length };
      }
      if (t === 'after' && idx > 0 && toks[idx + 1] && !numValue(toks[idx + 1]) &&
          ['an', 'a', 'about', 'that', 'it', 'taking', 'i'].indexOf(toks[idx + 1]) < 0) {
        return { mode: 'because', len: 1, soft: true };
      }
      if (LEADS.missed.indexOf(t) >= 0) return { mode: 'missed', len: 1 };
      if (LEADS.late.indexOf(t) >= 0) return { mode: 'late', len: 1 };
      if (LEADS.impact.indexOf(t) >= 0) return { mode: 'impact', len: 1 };
      if (LEADS.also.indexOf(t) >= 0) return { mode: 'also', len: 1 };
      if (LEADS.had.indexOf(t) >= 0 && matchesAnyAtSkip(idx + 1, ['procedure'])) return { mode: 'had', len: 1 };
      if (t === 'pain' || t === 'update' || t === 'helped') return { mode: null, len: 0 };
      return undefined;
    };
    function matchesAnyAt(idx, cats) {
      for (var m = 0; m < matchers.length; m++) {
        if (cats.indexOf(matchers[m].category) < 0) continue;
        if (matchAt(toks, used, idx, matchers[m]) > 0) return true;
      }
      return false;
    }
    function matchesAnyAtSkip(idx, cats) {
      // allow "had a nerve block", "got my botox"
      var j = idx;
      while (j < toks.length && ['a', 'an', 'my', 'the', 'another', 'new'].indexOf(toks[j]) >= 0) j++;
      return matchesAnyAt(j, cats);
    }
    function negatedBefore(idx, windowSize) {
      for (var b = idx - 1; b >= Math.max(0, idx - windowSize); b--) {
        if (NEGATORS.indexOf(toks[b]) >= 0) return 'not';
        for (var f = 0; f < FUTURE.length; f++) {
          if (seqAt(toks, b, FUTURE[f]) && b + FUTURE[f].length <= idx) return 'planned';
        }
        if (toks[b] === 'and' || toks[b] === 'but' || toks[b] === 'then') break;
      }
      return null;
    }
    function addUnique(arr, v) { if (arr.indexOf(v) < 0) arr.push(v); }
    function addImpact(v) {
      var parts = out.impact ? out.impact.split('; ') : [];
      if (parts.indexOf(v) < 0) parts.push(v);
      out.impact = parts.join('; ');
    }
    function findDose(start, end) {
      // number (+unit) right after the item
      var a = end, steps = 0;
      while (a < toks.length && steps < 2 && (toks[a] === 'x' || toks[a] === 'times' || toks[a] === 'of' || toks[a] === 'and' && false)) { a++; steps++; }
      var n = numValue(toks[a]);
      if (n === null && SOUNDALIKE_NUMBERS[toks[a]] !== undefined && isUnit(toks[a + 1], DOSE_UNITS) && numValue(toks[a + 1]) === null) n = SOUNDALIKE_NUMBERS[toks[a]];
      if (n !== null && n <= 20 && !(isUnit(toks[a + 1], MINUTE_UNITS))) {
        var unit = isUnit(toks[a + 1], DOSE_UNITS) ? toks[a + 1] : '';
        // don't eat course numbers or pain numbers ("aleve pain 7" -> 7 is pain, already used)
        if (!used[a]) {
          used[a] = true; if (unit) used[a + 1] = true;
          return n + (unit && unit !== 'pill' && unit !== 'pills' && unit !== 'tablet' && unit !== 'tablets' ? ' ' + unit : '');
        }
      }
      // number (+unit) before the item: "2 aleve", "2 pills of aleve"
      var b = start - 1;
      if (toks[b] === 'of') b--;
      if (isUnit(toks[b], DOSE_UNITS)) b--;
      var nb = numValue(toks[b]);
      if (nb === null && SOUNDALIKE_NUMBERS[toks[b]] !== undefined && isUnit(toks[b + 1], DOSE_UNITS)) nb = SOUNDALIKE_NUMBERS[toks[b]];
      if (nb !== null && nb <= 20 && !used[b]) {
        for (var c = b; c < start; c++) used[c] = true;
        return String(nb);
      }
      return '';
    }
    function findMinutes(end) {
      var a = end;
      if (toks[a] === 'for' || toks[a] === 'about' || toks[a] === 'around') a++;
      if (toks[a] === 'about' || toks[a] === 'around') a++;
      var n = numValue(toks[a]);
      if (n !== null && isUnit(toks[a + 1], MINUTE_UNITS)) {
        for (var c = end; c <= a + 1; c++) used[c] = true;
        return n;
      }
      if ((toks[a] === 'an' || toks[a] === 'a') && toks[a + 1] === 'hour') {
        for (var c2 = end; c2 <= a + 1; c2++) used[c2] = true;
        return 60;
      }
      // a little further on: "ice on my neck for 10 minutes"
      for (var f = end; f < Math.min(toks.length - 1, end + 6); f++) {
        if (leadAt(f) !== undefined && leadAt(f) !== null) break;
        var nf = numValue(toks[f]);
        if (nf !== null && !used[f] && isUnit(toks[f + 1], MINUTE_UNITS) && toks[f + 2] !== 'ago') {
          used[f] = used[f + 1] = true;
          if (toks[f - 1] === 'for') used[f - 1] = true;
          return nf;
        }
      }
      return null;
    }

    var mode = null, modeNeg = null, impactWords = [];
    for (var x = 0; x < toks.length; x++) {
      var ld = leadAt(x);
      if (ld !== undefined && !used[x]) {
        if (ld && ld.mode) {
          mode = ld.mode;
          modeNeg = negatedBefore(x, 3);
          for (var l = 0; l < ld.len; l++) used[x + l] = true;
          x += ld.len - 1;
          continue;
        } else if (ld === null) {
          // "did" without a following treatment: ignore
        } else { mode = null; modeNeg = null; }
      }
      if (used[x]) continue;

      // vocab match at x
      var best = null, bestEnd = -1;
      for (var mi = 0; mi < matchers.length; mi++) {
        var mt = matchers[mi];
        var endIdx = matchAt(toks, used, x, mt);
        if (endIdx < 0) continue;
        // category preference by mode
        var cat = mt.category;
        if ((mode === 'missed' || mode === 'late') && cat !== 'daily') {
          // prefer a daily-med reading of the same words if one exists
          var dailyAlt = null;
          for (var mj = 0; mj < matchers.length; mj++) {
            if (matchers[mj].category === 'daily' && matchAt(toks, used, x, matchers[mj]) > 0) { dailyAlt = matchers[mj]; break; }
          }
          if (dailyAlt) { mt = dailyAlt; endIdx = matchAt(toks, used, x, dailyAlt); cat = 'daily'; }
        }
        if (mode !== 'missed' && mode !== 'late' && cat === 'daily') {
          // "took <daily med>" -> its as-needed version, if one exists
          var asAlt = null;
          for (var mk = 0; mk < matchers.length; mk++) {
            if ((matchers[mk].category === 'asneeded' || matchers[mk].category === 'acute') && matchAt(toks, used, x, matchers[mk]) > 0) { asAlt = matchers[mk]; break; }
          }
          if (asAlt) { mt = asAlt; endIdx = matchAt(toks, used, x, asAlt); cat = asAlt.category; }
        }
        if (cat === 'procedure' && mode !== 'had') continue;
        if (mode === 'had' && cat !== 'procedure') {
          var procAlt = null;
          for (var mp = 0; mp < matchers.length; mp++) {
            if (matchers[mp].category === 'procedure' && matchAt(toks, used, x, matchers[mp]) > 0) { procAlt = matchers[mp]; break; }
          }
          if (procAlt) { mt = procAlt; endIdx = matchAt(toks, used, x, procAlt); cat = 'procedure'; }
        }
        if (cat === 'trigger' && (mode === 'missed' || mode === 'late' || mode === 'took') && mode !== 'because') continue;
        if (cat === 'impact' && mode !== 'impact' && (mt.term === 'None' || mt.term === 'Reduced' || mode === 'missed')) continue;
        best = mt; bestEnd = endIdx; break;
      }

      if (best) {
        var cat2 = best.category;
        // guards for ambiguous side words
        if (cat2 === 'side' && best.term === 'Right' && (toks[x + 1] === 'now' || toks[x + 1] === 'away' || toks[x + 1] === 'after' || toks[x + 1] === 'before' || toks[x - 1] === 'all' || toks[x + 1] === 'when')) { used[x] = true; continue; }
        if (cat2 === 'side' && best.term === 'Left' && (['class', 'early', 'school', 'work', 'the', 'home', 'lecture', 'campus', 'house', 'for'].indexOf(toks[x + 1]) >= 0 || toks[x - 1] === 'i')) {
          // "left class early" is an impact, not a side
          var imp = matchers.filter(function (mm) { return mm.category === 'impact' && matchAt(toks, used, x, mm) > 0; })[0];
          if (imp) { var ie = matchAt(toks, used, x, imp); for (var q2 = x; q2 < ie; q2++) used[q2] = true; addImpact(imp.term); x = ie - 1; }
          else used[x] = true;
          continue;
        }

        var neg = negatedBefore(x, 3) || (['took', 'missed', 'late'].indexOf(mode) >= 0 ? modeNeg : null);
        for (var uu = x; uu < bestEnd; uu++) used[uu] = true;

        if (neg && cat2 !== 'side') {
          addUnique(out.negated, (neg === 'planned' ? 'planned: ' : 'not: ') + best.term);
          if (cat2 === 'acute' || cat2 === 'asneeded' || cat2 === 'nondrug') { findDose(x, bestEnd); findMinutes(bestEnd); }
          x = bestEnd - 1; continue;
        }

        if (mode === 'missed' && cat2 === 'daily') { addUnique(out.missedMeds, best.term); }
        else if (mode === 'late' && cat2 === 'daily') { addUnique(out.lateMeds, best.term); }
        else if (cat2 === 'acute' || cat2 === 'asneeded') {
          var dose = findDose(x, bestEnd);
          var target = cat2 === 'acute' ? out.acuteMeds : out.otherMeds;
          target.push({ name: best.term, amount: dose });
        } else if (cat2 === 'nondrug') {
          var mins = findMinutes(bestEnd);
          out.nonDrug.push({ name: best.term, minutes: mins });
          if (/relivion/i.test(best.term)) out.relivionMinutes = mins;
        } else if (cat2 === 'daily') {
          // daily med mentioned outside missed/late with no as-needed alternative: note only
          addUnique(out.negated, 'mentioned: ' + best.term);
        } else if (cat2 === 'procedure') { addUnique(out.procedures, best.term); }
        else if (cat2 === 'side') { addUnique(out.side, best.term); }
        else if (cat2 === 'location') { addUnique(out.location, best.term); }
        else if (cat2 === 'feel') { addUnique(out.feel, best.term); }
        else if (cat2 === 'symptom') { addUnique(out.symptoms, best.term); }
        else if (cat2 === 'trigger') { addUnique(out.triggers, best.term); }
        else if (cat2 === 'impact') { addImpact(best.term); }
        x = bestEnd - 1;
        continue;
      }

      // appointments after "missed"
      if (mode === 'missed' && !used[x]) {
        var hitAppt = matchAppointment(x);
        if (hitAppt) continue;
      }
      if (mode === 'impact' && !used[x] && STOPWORDS.indexOf(toks[x]) < 0) {
        impactWords.push(toks[x]); used[x] = true;
      }
    }
    if (impactWords.length) out.impact = out.impact ? out.impact + '; ' + impactWords.join(' ') : impactWords.join(' ');

    function matchAppointment(idx) {
      // gather words until next lead word
      var words = [], end = idx;
      while (end < toks.length && !used[end] && leadAt(end) === undefined && words.length < 6) {
        if (toks[end] === 'and' && words.length) break;
        words.push(toks[end]); end++;
      }
      if (!words.length) return false;
      var generic = ['class', 'classes', 'lecture', 'section', 'quiz', 'appointment', 'appt',
        'dr', 'doctor', 'with', 'the', 'my', 'at', 'today', 'meeting'];
      var bestA = null, bestScore = 0;
      appts.forEach(function (a) {
        var score = 0;
        words.forEach(function (w) {
          if (generic.indexOf(w) >= 0) return;
          if (w.length < 3 && !/^\d+$/.test(w)) return;
          if (a.toks.indexOf(w) >= 0) score += 2;
        });
        if (score > 0 && a.isClass) {
          var wantsSection = words.indexOf('quiz') >= 0 || words.indexOf('section') >= 0;
          var hasSection = /\b[A-Z]{2}\d?$/.test(a.title.trim()) || /quiz|section/i.test(a.title);
          if (wantsSection === hasSection) score += 1;
        }
        if (score > bestScore) { bestScore = score; bestA = a; }
      });
      var isClassWord = words.some(function (w) { return ['class', 'classes', 'lecture', 'section', 'quiz', 'lab'].indexOf(w) >= 0; });
      if (!bestA && isClassWord) {
        var classes = appts.filter(function (a) { return a.isClass; });
        var wantQuiz = words.indexOf('quiz') >= 0 || words.indexOf('section') >= 0;
        var pick = classes.filter(function (a) { return wantQuiz ? /quiz|section|[A-Z]{2}\b/.test(a.title) : true; });
        bestA = pick.length === 1 ? pick[0] : (classes.length === 1 ? classes[0] : null);
        if (!bestA) { addUnique(out.missedAppts, 'class'); markWords(idx, words.length); return true; }
      }
      if (bestA) {
        addUnique(out.missedAppts, bestA.title);
        markWords(idx, words.length);
        return true;
      }
      return false;
    }
    function markWords(idx, n) { for (var c = idx; c < idx + n; c++) used[c] = true; }

    // symptom "no X" (negated symptoms are recorded above in negated)

    // unrecognized: group consecutive unused, non-stopword tokens
    var group = [];
    var flush = function () {
      if (group.length) {
        var phrase = group.join(' ');
        if (out.unrecognized.indexOf(phrase) < 0) out.unrecognized.push(phrase);
      }
      group = [];
    };
    var apptWords = {};
    appts.forEach(function (a) { a.toks.forEach(function (w) { apptWords[w] = true; }); });
    for (var y = 0; y < toks.length; y++) {
      var tk = toks[y];
      if (apptWords[tk]) { flush(); continue; }
      if (used[y] || STOPWORDS.indexOf(tk) >= 0 || /^\d+(\.\d+)?$/.test(tk) || numValue(tk) !== null ||
          NEGATORS.indexOf(tk) >= 0 || tk.length < 2) { flush(); continue; }
      group.push(tk);
    }
    flush();

    if (!out.note && out.pain === null && !out.acuteMeds.length && !out.otherMeds.length &&
        !out.nonDrug.length && !out.efficacy && !out.missedMeds.length && !out.lateMeds.length &&
        !out.missedAppts.length && !out.apptsNone && !out.noClass && !out.symptoms.length &&
        !out.location.length && !out.side.length && !out.feel.length && !out.triggers.length &&
        !out.impact && !out.kind && !out.isContinue && !out.procedures.length && toks.filter(function (t2) { return STOPWORDS.indexOf(t2) < 0; }).length < 2) {
      out.empty = true;
    }

    out.prompts = {
      pain: out.pain !== null,
      kind: !!out.kind,
      where: !!(out.side.length || out.location.length || out.feel.length),
      also: out.symptoms.length > 0,
      took: !!(out.acuteMeds.length || out.otherMeds.length || out.nonDrug.length),
      helped: !!out.efficacy,
      because: out.triggers.length > 0,
      missed: !!(out.missedMeds.length || out.lateMeds.length || out.missedAppts.length || out.apptsNone),
      impact: !!out.impact,
      note: !!out.note,
      had: out.procedures.length > 0
    };
    return out;
  }

  function hasTreatment(p) {
    return !!(p && (p.acuteMeds.length || p.otherMeds.length || p.nonDrug.length));
  }

  var api = { parse: parse, normalize: normalize, version: PARSER_VERSION, hasTreatment: hasTreatment };
  root.PainParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
