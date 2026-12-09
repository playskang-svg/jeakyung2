(function () {
  var URL_ = window.HL_UPLOAD_URL;
  var MAX = 20 * 1024 * 1024;
  var pin = document.getElementById('up-pin');
  if (!URL_ || !pin) return;
  try { pin.value = localStorage.getItem('hl-up-pin') || ''; } catch (e) {}

  function readB64(file) {
    return new Promise(function (ok, fail) {
      var r = new FileReader();
      r.onload = function () { ok(String(r.result).split(',')[1]); };
      r.onerror = fail;
      r.readAsDataURL(file);
    });
  }

  function refresh(box) {
    var f = box.closest('.field-folder').querySelector('iframe');
    if (f) f.src = f.src.replace(/&t=\d+/, '').replace('#', '&t=' + Date.now() + '#');
  }

  async function send(box, files) {
    var list = box.querySelector('.up-list');
    if (!pin.value) { alert('올리기 확인 번호를 먼저 넣어 주세요.'); pin.focus(); return; }
    try { localStorage.setItem('hl-up-pin', pin.value); } catch (e) {}
    var done = 0;
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      var li = document.createElement('li');
      li.textContent = file.name + ' · 올리는 중';
      list.prepend(li);
      if (file.size > MAX) { li.textContent = file.name + ' · 20MB를 넘어 올리지 못했습니다'; li.className = 'err'; continue; }
      try {
        var data = await readB64(file);
        var res = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ pin: pin.value, target: box.dataset.target, name: file.name, type: file.type, data: data }) });
        var j = await res.json();
        if (j.ok) { li.textContent = file.name + ' · 올림 완료'; li.className = 'ok'; done++; }
        else { li.textContent = file.name + ' · ' + j.error; li.className = 'err'; }
      } catch (e) { li.textContent = file.name + ' · 올리지 못했습니다. 다시 시도해 주세요'; li.className = 'err'; }
    }
    if (done) setTimeout(function () { refresh(box); }, 1500);
  }

  document.querySelectorAll('.uploader').forEach(function (box) {
    var input = box.querySelector('input[type=file]');
    box.querySelector('.up-btn').addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { send(box, input.files); input.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.preventDefault(); box.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.preventDefault(); box.classList.remove('drag'); });
    });
    box.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files.length) send(box, e.dataTransfer.files); });
  });
})();
