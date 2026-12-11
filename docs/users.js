// users.js — Admin: users & access. List, add, edit (name, PIN, role, factory, lines / packing floors, active).
(function () {
  'use strict';
  var S = window.SG, $ = S.$, $$ = S.$$, esc = S.esc, api = S.api, state = S.state, toast = S.toast, icon = S.icon;
  var U = { users: [], roles: [], tabs: [], incharges: [] };
  var TAB_NAMES = { matt: 'Attendance', mout: 'Output', mpms: 'PMS', mrep: 'Report', mday: 'Yesterday report', mqa: 'Quality' };

  S.screens.users = function () {
    S.push('users', S.tx('Users & access', 'Users'));
    $('#users-list').innerHTML = '<div class="empty">Loading…</div>';
    api('users.list').then(function (d) { U.users = d.users; U.roles = d.roles; U.tabs = d.tabs || []; U.incharges = d.incharges || []; U.qaFloors = d.qaFloors || []; render(); }).catch(function (e) { $('#users-list').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  };

  function render() {
    var html = '<button class="btn primary big" id="user-new" style="margin:0 0 10px">' + S.tx('+ Naya user', '+ Add user') + '</button>';
    var groups = { Admin: [], Manager: [], 'Stitching Incharge': [], 'Packing Incharge': [], 'Quality Manager': [], 'Quality Incharge': [], 'Quality Supervisor': [], Supervisor: [], 'Data Collector': [] };
    U.users.forEach(function (u) { (groups[u.role] = groups[u.role] || []).push(u); });
    Object.keys(groups).forEach(function (role) {
      if (!groups[role].length) return;
      html += '<h2>' + esc(role) + ' (' + groups[role].length + ')</h2>';
      groups[role].forEach(function (u) {
        var access = u.role === 'Admin' ? S.tx('Pura access', 'Full access') : (u.factory ? 'FAC' + u.factory : S.tx('Dono factory', 'Both factories')) + (u.depts.length ? ' · ' + u.depts.length + ' line/floor' : (u.role === 'Manager' ? S.tx(' · sab lines', ' · all lines') : S.tx(' · koi line nahi', ' · no line')));
        html += '<div class="task' + (u.active ? '' : ' lock') + '" data-uid="' + esc(u.user_id) + '"><div class="ic">' + icon('user') + '</div><div class="b"><div class="n">' + esc(u.name) + (u.active ? '' : ' <span class="pill">' + S.tx('Inactive', 'Removed') + '</span>') + '</div><div class="s">' + esc(access) + '</div></div><span class="chev">' + icon('chev') + '</span></div>';
      });
    });
    $('#users-list').innerHTML = html;
  }

  function deptChips(selected, role) {
    var all = S.M('DEPT'), facs = (state.masters.factories || []);
    var html = '';
    if (/^Quality /.test(role || '')) {   // quality users: quality floors (none = every floor of the factory)
      facs.forEach(function (f) {
        var qf = (U.qaFloors || []).filter(function (x) { return x.indexOf('FAC' + f + '-') === 0; });
        if (qf.length) html += '<label>FAC' + esc(f) + ' · Quality floors</label><div class="chips" style="flex-wrap:wrap">' + qf.map(function (x) { return '<button type="button" data-dept="' + esc(x) + '" class="' + (selected.indexOf(x) >= 0 ? 'on' : '') + '">' + esc(x.replace(/^FAC\d+-/, '')) + '</button>'; }).join('') + '</div>';
      });
      return html + '<p class="hint">Quality floor: endline of that floor\'s lines + final of that packing floor. None selected = every floor.</p>';
    }
    facs.forEach(function (f) {
      var lines = all.filter(function (d) { return d.factory === f && d.extra === 'STITCH'; }), floors = all.filter(function (d) { return d.factory === f && d.extra === 'PACKING'; });
      if (!lines.length && !floors.length) return;
      html += '<label>FAC' + esc(f) + ' · Lines</label><div class="chips" style="flex-wrap:wrap">' + lines.map(function (d) { return '<button type="button" data-dept="' + esc(d.key) + '" class="' + (selected.indexOf(d.key) >= 0 ? 'on' : '') + '">' + esc(S.shortLine(d.key)) + '</button>'; }).join('') + '</div>';
      if (floors.length) html += '<label>FAC' + esc(f) + ' · Packing floors</label><div class="chips" style="flex-wrap:wrap">' + floors.map(function (d) { return '<button type="button" data-dept="' + esc(d.key) + '" class="' + (selected.indexOf(d.key) >= 0 ? 'on' : '') + '">' + esc(S.shortLine(d.key)) + '</button>'; }).join('') + '</div>';
    });
    return html;
  }

  function edit(u) {
    u = u || { user_id: '', name: '', pin: '', role: 'Data Collector', factory: '', depts: [], active: true, tabs: [], staff: '' };
    u.tabs = u.tabs || []; u.staff = u.staff || '';
    // incharge: his name as the sheets write it (from the main stitching sheet / attendance); tabs: what he sees on the phone
    var staffOpts = U.incharges.map(function (x) { return x.code + '-' + x.name.replace(/^[A-Z]{1,4}\d{3,}\s*-\s*/i, ''); });
    if (u.staff && staffOpts.indexOf(u.staff) < 0) staffOpts.unshift(u.staff);
    var withInc = function (r) { return (/Incharge$/.test(r) && !/^Quality /.test(r)) || r === 'Supervisor'; };
    var extra = '<div id="u-inc"' + (withInc(u.role) ? '' : ' hidden') + '><label id="u-inc-l">' + (u.role === 'Supervisor' ? 'His incharge (he gets the incharge\'s lines)' : 'Incharge name (as in the main sheet)') + '</label><select id="u-staff"><option value="">— select —</option>' +
      staffOpts.map(function (s) { return '<option' + (s === u.staff ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('') + '</select>' +
      '<p class="hint">Stitching Incharge: his lines are the lines with his name in the main stitching sheet (MASTER NAME) / attendance. Supervisor: sees and fills only his incharge\'s lines — moved to another incharge? pick the new one here.</p></div>' +
      '<label>Phone tabs</label><div class="chips" id="u-tabs" style="flex-wrap:wrap">' + U.tabs.map(function (t) { return '<button type="button" data-tab-pick="' + t + '" class="' + (u.tabs.indexOf(t) >= 0 ? 'on' : '') + '">' + esc(TAB_NAMES[t] || t) + '</button>'; }).join('') + '</div>' +
      '<p class="hint">None ticked = the usual tabs of the role (Incharge: PMS + Yesterday report · Quality Manager / Incharge / Supervisor: Quality · Recorder: Attendance, Output, PMS, Report).</p>';
    var html = '<label>' + S.tx('Naam (data me yahi save hoga)', 'Name (saved with the data)') + '</label><input id="u-name" type="text" value="' + esc(u.name) + '" placeholder="' + S.tx('Jaise: Ramesh Kumar', 'e.g. Ramesh Kumar') + '">' +
      '<div class="row"><div class="field"><label>PIN (4–8 digit)</label><input id="u-pin" type="tel" inputmode="numeric" value="' + esc(u.pin) + '" placeholder="123456"></div>' +
      '<div class="field"><label>Role</label><select id="u-role">' + U.roles.map(function (r) { return '<option' + (r === u.role ? ' selected' : '') + '>' + esc(r) + '</option>'; }).join('') + '</select></div></div>' +
      '<label>Factory</label><div class="toggle" id="u-fac"><button type="button" data-f="" class="' + (!u.factory ? 'on' : '') + '">' + S.tx('Dono', 'Both') + '</button>' + (state.masters.factories || []).map(function (f) { return '<button type="button" data-f="' + esc(f) + '" class="' + (u.factory === f ? 'on' : '') + '">FAC' + esc(f) + '</button>'; }).join('') + '</div>' +
      extra + '<div id="u-depts">' + deptChips(u.depts, u.role) + '</div>' +
      '<p class="hint">' + S.tx('Manager / Admin: line na chuno to sab lines. Recorder: sirf chuni hui lines / floors dikhengi.', 'Manager / Admin: no line selected = all lines. Recorder: sees only the selected lines / floors.') + '</p>' +
      '<label class="chk" style="margin-top:8px"><input id="u-active" type="checkbox"' + (u.active ? ' checked' : '') + '> ' + S.tx('Active (login kar sakta hai)', 'Active (can log in)') + '</label>' +
      '<button class="btn primary big" id="u-save">Save</button>' +
      (u.user_id && u.active ? '<button class="btn danger big" id="u-remove" style="margin-top:8px">' + S.tx('User hatao', 'Remove user') + '</button>' : '');
    S.sheet.open(u.user_id ? S.tx('User edit', 'Edit user') : S.tx('Naya user', 'Add user'), html);
    var c = $('#sheet-content');
    c.onchange = function (e) {
      if (e.target.id !== 'u-role') return;
      var r = e.target.value; $('#u-inc').hidden = !withInc(r);
      var keep = $$('#u-depts button.on').map(function (x) { return x.dataset.dept; }); $('#u-depts').innerHTML = deptChips(keep, r);   // lines or quality floors
      $('#u-inc-l').textContent = r === 'Supervisor' ? 'His incharge (he gets the incharge\'s lines)' : 'Incharge name (as in the main sheet)';
    };
    c.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.f !== undefined) { $$('#u-fac button').forEach(function (x) { x.classList.toggle('on', x === b); }); return; }
      if (b.dataset.dept || b.dataset.tabPick) { b.classList.toggle('on'); return; }
      if (b.id === 'u-remove') {   // remove = can no longer log in (their saved data stays)
        S.ask(S.tx(u.name + ' ko hatayein? Wo login nahi kar payega, purana data rahega.', 'Remove ' + u.name + '? They can no longer log in; their saved data stays.'), { danger: true, ok: S.tx('Hatao', 'Remove'), cancel: S.tx('Nahi', 'Cancel') }).then(function (ok) {
          if (!ok) return;
          api('users.save', { user_id: u.user_id, name: u.name, pin: u.pin, role: u.role, factory: u.factory, depts: u.depts, active: false, tabs: u.tabs, staff: u.staff })
            .then(function () { toast(S.tx('Hata diya: ', 'Removed: ') + u.name, 'ok'); S.sheet.close(); S.screens.users(); }).catch(function (er) { toast(er.message, 'bad', 6000); });
        });
        return;
      }
      if (b.id === 'u-save') {
        var payload = { user_id: u.user_id, name: $('#u-name').value.trim(), pin: $('#u-pin').value.trim(), role: $('#u-role').value,
          factory: ($('#u-fac button.on') || { dataset: { f: '' } }).dataset.f, depts: $$('#u-depts button.on').map(function (x) { return x.dataset.dept; }), active: $('#u-active').checked,
          tabs: $$('#u-tabs button.on').map(function (x) { return x.dataset.tabPick; }), staff: withInc($('#u-role').value) ? $('#u-staff').value : '' };
        api('users.save', payload).then(function () { toast('Saved: ' + payload.name, 'ok'); S.sheet.close(); S.screens.users(); }).catch(function (er) { toast(er.message, 'bad', 6000); });
      }
    };
  }

  $('#users-list').addEventListener('click', function (e) {
    if (e.target.id === 'user-new') { edit(null); return; }
    var t = e.target.closest('[data-uid]'); if (!t) return;
    edit(U.users.filter(function (u) { return u.user_id === t.dataset.uid; })[0]);
  });
})();
