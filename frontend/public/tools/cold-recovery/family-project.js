// Classic script (not a module). Lists contract titles from a covenant family file.
// The validation sentences match frontend/src/lib/coldProjectFile.js.
// This script does not sign, broadcast, deploy, fund, or read a private key.
(function () {
  var CLOSED = 'This file does not deploy and does not fund.';
  var input = document.getElementById('familyProjectFile');
  var report = document.getElementById('familyProjectReport');
  if (!input || !report) return;

  function fail(error) {
    return { ok: false, error: error, report: error };
  }

  function parseFamilyProject(text) {
    var data;
    try {
      data = JSON.parse(text);
    } catch {
      return fail('Invalid JSON.');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('Invalid JSON.');
    if (data.kind !== 'covex-covenant-family') return fail('Wrong kind.');
    if (data.version !== 1) return fail('Wrong version.');
    if (!Array.isArray(data.contracts)) return fail('Contracts must be an array.');
    var titles = [];
    for (var i = 0; i < data.contracts.length; i++) {
      var row = data.contracts[i];
      if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.source !== 'string') {
        return fail('Each contract needs a source.');
      }
      titles.push(typeof row.title === 'string' ? row.title : 'Contract');
    }
    return { ok: true, titles: titles, report: titles.concat(CLOSED).join('\n') };
  }

  function show(parsed) {
    report.style.display = 'block';
    report.className = parsed.ok ? 'out ok' : 'out err';
    report.textContent = parsed.report;
  }

  input.addEventListener('change', function () {
    var file = input.files && input.files[0];
    if (!file) return;
    input.value = '';
    var reader = new FileReader();
    reader.onload = function () {
      show(parseFamilyProject(String(reader.result || '')));
    };
    reader.onerror = function () {
      show(fail('Invalid JSON.'));
    };
    reader.readAsText(file);
  });
})();
