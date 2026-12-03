/* Render Animasi — LightJurnal.
 *
 * Mengubah paket ZIP template animasi (manifest.json + render.html, kontrak
 * yang sama dengan .render Alvareth-Bot) menjadi MP4, sepenuhnya di browser:
 *   1. JSZip membuka ZIP di perangkat.
 *   2. render.html dijalankan di iframe sandbox (allow-scripts saja, tanpa
 *      allow-same-origin) sehingga kode template tidak bisa menyentuh
 *      localStorage / data situs ini. Komunikasi hanya via postMessage.
 *   3. Bridge di dalam iframe memanggil window.renderFrameAt(t) lalu
 *      mengirim tiap frame sebagai ImageBitmap ke halaman utama.
 *   4. Halaman utama mengenkode frame dengan WebCodecs VideoEncoder (H.264)
 *      + AudioEncoder (AAC) dan me-mux jadi MP4 dengan mp4-muxer.
 *   5. Bila WebCodecs tidak tersedia, cadangan memakai MediaRecorder
 *      realtime pada canvas (hasil WebM di Chrome/Android, MP4 di Safari).
 *
 * Toleransi template: renderFrameAt boleh bernama lain (render, draw,
 * renderFrame, drawFrame, renderAt, drawAt, animate), boleh dideklarasikan
 * dengan const/let (bukan hanya window.*), dan boleh didefinisikan
 * belakangan (halaman menunggu sampai 8 detik, mis. setelah template
 * memuat words.json); template yang hanya menggambar sekali saat dimuat
 * tetap di-render sebagai video statis bila punya <canvas>; setRenderPhotos
 * boleh tidak ada bila template tidak butuh foto.
 *
 * Tidak ada fetch ke server mana pun setelah halaman dimuat. Library
 * vendor/jszip.min.js (JSZip 3.10.1, MIT/GPL) dan vendor/mp4-muxer.js
 * (mp4-muxer, MIT) dimuat lokal dari folder yang sama.
 */
(function () {
  'use strict';

  // Tidak ada batasan buatan: durasi, fps, ukuran canvas, jumlah frame,
  // dan jumlah foto mengikuti manifest apa adanya. Yang membatasi hanya
  // kemampuan perangkat (memori, CPU/GPU) dan encoder-nya. Satu-satunya
  // pemeriksaan di sini adalah validitas teknis: angka harus berhingga
  // dan positif, kalau tidak halaman tidak bisa menggambar apa-apa.
  var FRAME_TIMEOUT_MS = 20000;

  var $ = function (id) { return document.getElementById(id); };

  var state = {
    zipName: '',
    zipSize: 0,
    zip: null,            // JSZip instance
    files: {},            // path ternormalisasi -> JSZipObject
    manifest: null,       // manifest ternormalisasi
    entryPath: '',
    entryHtml: '',        // HTML entry setelah aset relatif diubah jadi data URL
    photosNeeded: [],     // [{ label }]
    photoDataUrls: [],    // data URL per slot ('' bila kosong)
    audioArrayBuffer: null,
    audioName: '',
    outW: 0, outH: 0, outFps: 30, outDuration: 0, totalFrames: 0,
    frameSeq: 0,
    pendingFrames: {},    // id -> { resolve, reject, timer }
    frameReady: false,
    hooks: null,          // { renderFrameAt, setRenderPhotos }
    cancelled: false,
    rendering: false,
    previewing: false,
    previewTimer: 0,
    resultUrl: '',
    audioCtx: null
  };

  /* ---------------- util ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtBytes(n) {
    if (!n && n !== 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }
  function fmtTime(s) {
    s = Math.max(0, Number(s) || 0);
    var m = Math.floor(s / 60), sec = s - m * 60;
    return (m > 0 ? m + ' mnt ' : '') + sec.toFixed(1) + ' dtk';
  }
  function clampInt(v, lo, hi) { return Math.max(lo, Math.min(hi, Math.round(v))); }
  function even(n) { return Math.max(2, Math.round(n / 2) * 2); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function log(msg) {
    var el = $('render-log');
    var line = '[' + new Date().toLocaleTimeString('id-ID') + '] ' + msg + '\n';
    el.textContent = (el.textContent + line).split('\n').slice(-60).join('\n');
    el.scrollTop = el.scrollHeight;
  }
  function setStatus(msg, tone) {
    var el = $('render-status');
    el.textContent = msg;
    el.className = 'status' + (tone ? ' ' + tone : '');
  }
  function showError(boxId, msg) {
    var el = $(boxId);
    el.textContent = msg || '';
  }
  function setProgress(frac) {
    frac = Math.max(0, Math.min(1, frac || 0));
    $('progress-fill').style.width = (frac * 100).toFixed(1) + '%';
    $('progress-bar').setAttribute('aria-valuenow', String(Math.round(frac * 100)));
  }

  /* ---------------- kemampuan perangkat ---------------- */

  function mediaRecorderMime() {
    if (typeof MediaRecorder === 'undefined') return '';
    var candidates = [
      'video/mp4;codecs="avc1.640033"',
      'video/mp4;codecs="avc1.42E01E"',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm'
    ];
    for (var i = 0; i < candidates.length; i++) {
      try {
        if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
      } catch (e) { /* lanjut */ }
    }
    return '';
  }

  function checkCapabilities() {
    var badges = [];
    var hasVideoEncoder = ('VideoEncoder' in window);
    var hasAudioEncoder = ('AudioEncoder' in window);
    var recMime = mediaRecorderMime();
    badges.push({
      text: hasVideoEncoder ? 'WebCodecs H.264: tersedia' : 'WebCodecs H.264: tidak tersedia',
      ok: hasVideoEncoder
    });
    badges.push({
      text: hasAudioEncoder ? 'Audio AAC: tersedia' : 'Audio AAC: tidak tersedia',
      ok: hasAudioEncoder
    });
    badges.push({
      text: recMime ? 'Perekam cadangan: ' + (recMime.indexOf('mp4') === 0 ? 'MP4' : 'WebM') : 'Perekam cadangan: tidak tersedia',
      ok: !!recMime
    });
    badges.push({ text: 'CPU: ' + (navigator.hardwareConcurrency || '?') + ' core', ok: true });
    if (navigator.deviceMemory) badges.push({ text: 'RAM perangkat: ±' + navigator.deviceMemory + ' GB', ok: true });
    badges.push({ text: 'Semua proses di perangkat ini — tanpa server', ok: true });
    $('cap-badges').innerHTML = badges.map(function (b) {
      return '<span class="badge ' + (b.ok ? 'ok' : 'no') + '">' + esc(b.text) + '</span>';
    }).join('');
    if (!hasVideoEncoder && !recMime) {
      showError('render-error', 'Perangkat/browser ini tidak mendukung WebCodecs maupun MediaRecorder, jadi render video tidak bisa jalan di sini. Coba Chrome terbaru di Android/PC, atau Safari terbaru.');
    }
    return { hasVideoEncoder: hasVideoEncoder, hasAudioEncoder: hasAudioEncoder, recMime: recMime };
  }

  /* ---------------- ZIP + manifest ---------------- */

  function normalizeZipPath(p) {
    var parts = String(p || '').replace(/\\/g, '/').split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') { out.pop(); continue; }
      out.push(seg);
    }
    return out.join('/');
  }

  function findInZip(names) {
    for (var i = 0; i < names.length; i++) {
      if (state.files[names[i]]) return names[i];
    }
    return '';
  }

  function parseManifest(rawText, zipPaths) {
    var m;
    try { m = JSON.parse(rawText); }
    catch (e) { throw new Error('manifest.json tidak valid: bukan JSON yang dapat dibaca. (' + e.message + ')'); }
    if (!m || typeof m !== 'object') throw new Error('manifest.json tidak valid: isi harus berupa objek JSON.');

    var entry = String(m.entry || m.entry_file || m.entryFile || '').trim();
    var width = Number(m.width);
    var height = Number(m.height);
    var fps = Number(m.fps || m.fps_default || m.fpsDefault);
    var duration = Number(m.duration || m.duration_seconds || m.durationSeconds);

    if (!entry) {
      entry = findInZip(['render.html', 'index.html']) ||
        zipPaths.filter(function (p) { return /\.html?$/i.test(p); })[0] || '';
    }
    if (!entry) throw new Error('Entry HTML tidak ditemukan di ZIP (cari render.html / index.html).');
    if (!Number.isFinite(width) || width <= 0) {
      throw new Error('manifest.json: width harus angka positif (terbaca: ' + m.width + ').');
    }
    if (!Number.isFinite(height) || height <= 0) {
      throw new Error('manifest.json: height harus angka positif (terbaca: ' + m.height + ').');
    }
    if (!Number.isFinite(fps) || fps <= 0) {
      throw new Error('manifest.json: fps harus angka positif (terbaca: ' + (m.fps || m.fps_default) + ').');
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error('manifest.json: duration harus angka positif (terbaca: ' + (m.duration || m.duration_seconds) + ').');
    }
    var frames = Math.round(duration * fps);

    var descs = m.photoDescriptions || m.photo_descriptions || m.photos || [];
    var required = Number(m.requiredPhotos || m.required_photos);
    if (!Number.isFinite(required) || required < 0) required = Array.isArray(descs) ? descs.length : 0;
    var labels = [];
    for (var i = 0; i < required; i++) {
      var d = Array.isArray(descs) ? descs[i] : null;
      var label = '';
      if (typeof d === 'string') label = d;
      else if (d && typeof d === 'object') label = String(d.description || d.label || d.id || '');
      labels.push(label || ('Foto #' + (i + 1)));
    }

    var audioFile = String(m.audioFile || m.audio || m.audio_file || '').trim();
    return {
      id: String(m.id || m.name || 'animasi').trim() || 'animasi',
      title: String(m.title || m.name || m.id || 'Animasi tanpa judul').trim(),
      entry: normalizeZipPath(entry),
      width: width, height: height, fps: fps, duration: duration, frames: frames,
      photoLabels: labels,
      audioFile: audioFile ? normalizeZipPath(audioFile) : ''
    };
  }

  /* Aset relatif di entry HTML diubah jadi data URL agar iframe sandbox
     (opaque origin) tetap bisa memuatnya. Hanya file yang ada di ZIP. */
  async function inlineZipAssets(entryHtml, entryDir) {
    var doc = new DOMParser().parseFromString(entryHtml, 'text/html');
    var jobs = [];
    function rewriteAttr(el, attr) {
      var val = el.getAttribute(attr);
      if (!val) return;
      if (/^(https?:|data:|blob:|#|\/\/)/i.test(val)) return;
      var resolved = normalizeZipPath(entryDir ? entryDir + '/' + val.split('#')[0].split('?')[0] : val.split('#')[0].split('?')[0]);
      var file = state.files[resolved];
      if (!file || file.dir) return;
      jobs.push(file.async('base64').then(function (b64) {
        var ext = (resolved.split('.').pop() || '').toLowerCase();
        var mime = {
          png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
          webp: 'image/webp', svg: 'image/svg+xml', css: 'text/css',
          js: 'text/javascript', mjs: 'text/javascript', wav: 'audio/wav',
          mp3: 'audio/mpeg', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
          json: 'application/json', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf'
        }[ext] || 'application/octet-stream';
        el.setAttribute(attr, 'data:' + mime + ';base64,' + b64);
      }));
    }
    Array.prototype.forEach.call(doc.querySelectorAll('[src]'), function (el) { rewriteAttr(el, 'src'); });
    Array.prototype.forEach.call(doc.querySelectorAll('link[href]'), function (el) { rewriteAttr(el, 'href'); });
    Array.prototype.forEach.call(doc.querySelectorAll('[poster]'), function (el) { rewriteAttr(el, 'poster'); });
    await Promise.all(jobs);
    return '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
  }

  /* Bridge: disuntik sebelum </body> entry. Mendengarkan postMessage dari
     halaman utama, memanggil hook template, dan mengirim balik frame
     sebagai ImageBitmap (transferable) — tanpa memberi template akses ke
     halaman utama. */
  var BRIDGE_SCRIPT = [
    '<script>',
    '(function(){',
    '  var canvasOf=function(){return document.querySelector("canvas");};',
    '  var FRAME_ALIASES=["render","draw","renderFrame","drawFrame","renderAt","drawAt","animate"];',
    '  var frameFnName="";',
    '  var resolveFrameFn=function(){',
    '    var names=["renderFrameAt"].concat(FRAME_ALIASES);',
    '    for(var i=0;i<names.length;i++){var n=names[i];',
    '      if(typeof window[n]==="function"){frameFnName=n;return window[n];}',
    '      try{var v=eval(n);if(typeof v==="function"){frameFnName=n;return v;}}catch(e){}',
    '    }',
    '    frameFnName="";return null;',
    '  };',
    '  var resolvePhotosFn=function(){',
    '    if(typeof window.setRenderPhotos==="function")return window.setRenderPhotos;',
    '    try{var v=eval("setRenderPhotos");if(typeof v==="function")return v;}catch(e){}',
    '    return null;',
    '  };',
    '  var settle=function(){return new Promise(function(r){var done=false;var to=setTimeout(function(){if(!done){done=true;r();}},50);try{requestAnimationFrame(function(){requestAnimationFrame(function(){if(!done){done=true;clearTimeout(to);r();}});});}catch(e){}});};',
    '  window.addEventListener("message",function(ev){',
    '    var d=ev.data||{};',
    '    if(!d||typeof d.type!=="string"||d.type.indexOf("lj-render-")!==0)return;',
    '    if(d.type==="lj-render-ping"){',
    '      var fn=resolveFrameFn();',
    '      parent.postMessage({type:"lj-render-ready",hasRenderFrameAt:!!fn,frameFnName:frameFnName,hasSetRenderPhotos:!!resolvePhotosFn(),hasCanvas:!!canvasOf()},"*");',
    '      return;',
    '    }',
    '    if(d.type==="lj-render-photos"){',
    '      var sp=resolvePhotosFn();',
    '      if(!sp){parent.postMessage({type:"lj-render-photos-ok",id:d.id,skipped:true},"*");return;}',
    '      try{var p=sp(d.photos||[]);Promise.resolve(p).then(function(){parent.postMessage({type:"lj-render-photos-ok",id:d.id},"*");},function(e){parent.postMessage({type:"lj-render-error",id:d.id,message:String(e&&e.message||e)},"*");});}',
    '      catch(e){parent.postMessage({type:"lj-render-error",id:d.id,message:String(e&&e.message||e)},"*");}',
    '      return;',
    '    }',
    '    if(d.type==="lj-render-frame"){',
    '      (async function(){',
    '        try{',
    '          var fn=resolveFrameFn();',
    '          if(fn){await fn(d.t);}',
    '          await settle();',
    '          if(!d.capture){parent.postMessage({type:"lj-render-frame-ok",id:d.id},"*");return;}',
    '          var c=canvasOf();',
    '          if(!c)throw new Error("Template tidak punya elemen <canvas>.");',
    '          var bmp;',
    '          if(d.scale&&d.scale!==1){',
    '            var w=Math.max(2,Math.round(c.width*d.scale/2)*2);',
    '            var h=Math.max(2,Math.round(c.height*d.scale/2)*2);',
    '            var off=document.createElement("canvas");off.width=w;off.height=h;',
    '            off.getContext("2d").drawImage(c,0,0,w,h);',
    '            bmp=await createImageBitmap(off);',
    '          } else { bmp=await createImageBitmap(c); }',
    '          parent.postMessage({type:"lj-render-frame-ok",id:d.id,bmp:bmp},"*",[bmp]);',
    '        }catch(e){parent.postMessage({type:"lj-render-frame-error",id:d.id,message:String(e&&e.message||e)},"*");}',
    '      })();',
    '      return;',
    '    }',
    '  });',
    '  parent.postMessage({type:"lj-render-loaded"},"*");',
    '})();',
    '<\/script>'
  ].join('\n');

  function injectBridge(html) {
    if (/window\.renderFrameAt/.test(html) === false && /renderFrameAt/.test(html) === false) {
      // tetap disuntik — bridge yang akan melaporkan hook tidak ditemukan
    }
    if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, BRIDGE_SCRIPT + '\n</body>');
    return html + '\n' + BRIDGE_SCRIPT;
  }

  /* ---------------- komunikasi iframe ---------------- */

  var frameEl = null;
  function postToFrame(msg) {
    if (frameEl && frameEl.contentWindow) frameEl.contentWindow.postMessage(msg, '*');
  }
  function waitForFrameMessage(predicate, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return; done = true;
        window.removeEventListener('message', onMsg);
        reject(new Error('Template tidak merespons dalam ' + Math.round(timeoutMs / 1000) + ' detik.'));
      }, timeoutMs);
      function onMsg(ev) {
        if (frameEl && ev.source !== frameEl.contentWindow) return;
        var d = ev.data || {};
        if (!d || typeof d.type !== 'string' || d.type.indexOf('lj-render-') !== 0) return;
        if (!predicate(d)) return;
        if (done) return; done = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(d);
      }
      window.addEventListener('message', onMsg);
    });
  }

  function requestFrame(t, capture, scale) {
    var id = ++state.frameSeq;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        delete state.pendingFrames[id];
        reject(new Error('Frame pada ' + t.toFixed(2) + ' dtk tidak selesai dalam ' + (FRAME_TIMEOUT_MS / 1000) + ' detik. Perangkat mungkin kewalahan — coba ukuran hasil lebih kecil.'));
      }, FRAME_TIMEOUT_MS);
      state.pendingFrames[id] = { resolve: resolve, reject: reject, timer: timer };
      postToFrame({ type: 'lj-render-frame', id: id, t: t, capture: capture, scale: scale || 1 });
    });
  }
  function sendPhotosToFrame() {
    var id = ++state.frameSeq;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('setRenderPhotos tidak merespons.')); }, FRAME_TIMEOUT_MS);
      var done = false;
      function finish(err) {
        if (done) return; done = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        if (err) reject(err); else resolve();
      }
      function onMsg(ev) {
        if (frameEl && ev.source !== frameEl.contentWindow) return;
        var d = ev.data || {};
        if (d.id !== id) return;
        if (d.type === 'lj-render-photos-ok') finish(null);
        else if (d.type === 'lj-render-error') finish(new Error(d.message || 'setRenderPhotos gagal.'));
      }
      window.addEventListener('message', onMsg);
      postToFrame({ type: 'lj-render-photos', id: id, photos: state.photoDataUrls });
    });
  }

  /* Menangani jawaban frame (frame-ok / frame-error) untuk requestFrame. */
  window.addEventListener('message', function (ev) {
    if (frameEl && ev.source !== frameEl.contentWindow) return;
    var d = ev.data || {};
    if (!d || typeof d.type !== 'string') return;
    if (d.type === 'lj-render-frame-ok' && state.pendingFrames[d.id]) {
      var p = state.pendingFrames[d.id];
      delete state.pendingFrames[d.id];
      clearTimeout(p.timer);
      p.resolve(d.bmp || null);
    } else if (d.type === 'lj-render-frame-error' && state.pendingFrames[d.id]) {
      var q = state.pendingFrames[d.id];
      delete state.pendingFrames[d.id];
      clearTimeout(q.timer);
      q.reject(new Error(d.message || 'renderFrameAt gagal.'));
    }
  });

  async function loadTemplateIntoFrame() {
    frameEl = $('stage-frame');
    // Preview sengaja TIDAK ditampilkan saat ZIP dimuat — stage tetap
    // tersembunyi sampai tombol Preview ditekan (lihat startPreview).
    // Iframe tetap dimuat di latar agar template siap saat dibutuhkan.
    $('stage-empty').hidden = false;
    frameEl.hidden = true;
    // Ukuran iframe = ukuran template (diskalakan via CSS agar muat di kartu).
    var stage = $('stage');
    var stageW = Math.min(340, stage.clientWidth || 340);
    var scaleCss = stageW / state.manifest.width;
    frameEl.style.width = state.manifest.width + 'px';
    frameEl.style.height = state.manifest.height + 'px';
    frameEl.style.transform = 'scale(' + scaleCss + ')';
    stage.style.aspectRatio = state.manifest.width + ' / ' + state.manifest.height;

    // srcdoc (bukan blob URL): iframe sandbox opaque-origin tidak bisa
    // fetch blob URL milik origin halaman, sementara srcdoc dimuat inline.
    var loaded = waitForFrameMessage(function (d) { return d.type === 'lj-render-loaded'; }, 15000);
    frameEl.srcdoc = state.entryHtml;
    await loaded;
    var ready = waitForFrameMessage(function (d) { return d.type === 'lj-render-ready'; }, 10000);
    postToFrame({ type: 'lj-render-ping' });
    var info = await ready;
    // Template bisa mendefinisikan fungsi frame belakangan (mis. setelah
    // memuat words.json atau skrip async): tunggu sampai 8 detik sebelum
    // menyatakan fungsi tidak ada.
    var waitedMs = 0;
    while (!info.hasRenderFrameAt && waitedMs < 8000) {
      setStatus('Menunggu fungsi frame template…');
      await sleep(500);
      waitedMs += 500;
      var again = waitForFrameMessage(function (d) { return d.type === 'lj-render-ready'; }, 10000);
      postToFrame({ type: 'lj-render-ping' });
      info = await again;
    }
    if (waitedMs > 0 && info.hasRenderFrameAt) {
      log('Fungsi frame terdeteksi setelah menunggu ' + (waitedMs / 1000) + ' dtk.');
    }
    state.hooks = info;
    if (info.frameFnName && info.frameFnName !== 'renderFrameAt') {
      log('Template memakai fungsi ' + info.frameFnName + ' sebagai renderFrameAt.');
    }
    if (!info.hasRenderFrameAt) {
      if (info.hasCanvas) {
        log('Template tidak menyediakan renderFrameAt — memakai gambar statis dari canvas untuk semua frame.');
      } else {
        throw new Error('Template tidak menyediakan fungsi gambar frame. ' +
          'Yang terdeteksi: renderFrameAt=tidak ada, setRenderPhotos=' + (info.hasSetRenderPhotos ? 'ada' : 'tidak ada') +
          ', canvas=' + (info.hasCanvas ? 'ada' : 'tidak ada') + '. ' +
          'Tambahkan ke template: window.renderFrameAt = function (t) { /* gambar frame detik t ke canvas */ }; ' +
          '(nama lain yang diterima: render, draw, renderFrame, drawFrame, renderAt, drawAt, animate). ' +
          'Template yang hanya menggambar sekali saat dimuat tetap bisa di-render sebagai video statis bila punya <canvas>.');
      }
    }
    if (info.hasSetRenderPhotos) {
      await sendPhotosToFrame();
    } else if (state.manifest.photoLabels.length) {
      log('Peringatan: template tidak menyediakan setRenderPhotos — foto tidak bisa diterapkan ke template ini.');
    }
    // Frame awal TIDAK digambar di sini: preview baru muncul saat tombol
    // Preview ditekan (startPreview), dan render menggambar frame-nya
    // sendiri saat berjalan.
  }

  /* ---------------- memuat ZIP ---------------- */

  function listZipPaths(limit) {
    return Object.keys(state.files).filter(function (p) { return !state.files[p].dir; }).slice(0, limit || 20);
  }

  function computeOutputSize() {
    var m = state.manifest;
    if (!m) return null;
    var mode = $('opt-scale').value;
    var w = m.width, h = m.height;
    if (mode !== '1') {
      var target = Number(mode);
      var s = target / Math.max(w, h);
      if (s < 1) { w = even(w * s); h = even(h * s); }
    }
    w = even(w); h = even(h);
    var bitrateBase = { low: 4000000, mid: 8000000, high: 16000000 }[$('opt-quality').value] || 8000000;
    var bitrate = clampInt(bitrateBase * (w * h) / (1280 * 720), 2000000, 20000000);
    return { width: w, height: h, bitrate: bitrate, scale: w / m.width };
  }

  function updateScaleNote() {
    var out = computeOutputSize();
    if (!out) { $('scale-note').textContent = '—'; return; }
    $('scale-note').textContent = 'Hasil: ' + out.width + '×' + out.height + ' px · ' +
      state.totalFrames.toLocaleString('id-ID') + ' frame @ ' + state.outFps + ' fps';
    $('quality-note').textContent = 'Bitrate dihitung: ±' + (out.bitrate / 1000000).toFixed(1) + ' Mbps untuk ukuran ini.';
  }

  function showManifestInfo() {
    var m = state.manifest;
    $('manifest-info').hidden = false;
    var audioTxt = m.audioFile
      ? (state.audioArrayBuffer ? m.audioFile + ' (' + fmtBytes(state.audioArrayBuffer.byteLength) + ')' : m.audioFile + ' (tidak ditemukan di ZIP — video tanpa audio)')
      : '—';
    $('manifest-kv').innerHTML =
      '<div><dt>Judul</dt><dd>' + esc(m.title) + '</dd></div>' +
      '<div><dt>Template</dt><dd>' + esc(m.id) + '</dd></div>' +
      '<div><dt>Ukuran</dt><dd>' + m.width + '×' + m.height + ' px</dd></div>' +
      '<div><dt>Frame rate</dt><dd>' + m.fps + ' fps</dd></div>' +
      '<div><dt>Durasi</dt><dd>' + fmtTime(m.duration) + '</dd></div>' +
      '<div><dt>Total frame</dt><dd>' + m.frames.toLocaleString('id-ID') + '</dd></div>' +
      '<div><dt>Audio</dt><dd>' + esc(audioTxt) + '</dd></div>' +
      '<div><dt>Foto diminta</dt><dd>' + m.photoLabels.length + '</dd></div>';
    $('audio-note').textContent = m.audioFile
      ? (state.audioArrayBuffer ? 'Audio: ' + m.audioFile : 'Audio ' + m.audioFile + ' tidak ada di ZIP.')
      : 'Tidak ada audio di ZIP ini.';
    $('manifest-overrides').hidden = true;
    state.outW = m.width; state.outH = m.height; state.outFps = m.fps;
    state.outDuration = m.duration; state.totalFrames = m.frames;
    updateScaleNote();
  }

  function buildPhotoSlots() {
    var grid = $('photo-grid');
    grid.innerHTML = '';
    state.photoDataUrls = state.photosNeeded.map(function () { return ''; });
    state.photosNeeded.forEach(function (slot, i) {
      var div = document.createElement('div');
      div.className = 'photo-slot';
      div.innerHTML =
        '<div class="ph-label">' + esc(slot.label) + '</div>' +
        '<input type="file" accept="image/*" aria-label="Foto untuk ' + esc(slot.label) + '">' +
        '<div class="ph-state">Belum dipilih</div>';
      var input = div.querySelector('input');
      var st = div.querySelector('.ph-state');
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) return;
        var reader = new FileReader();
        reader.onload = function () {
          state.photoDataUrls[i] = String(reader.result);
          var img = div.querySelector('img');
          if (!img) { img = document.createElement('img'); div.insertBefore(img, div.querySelector('.ph-label').nextSibling); }
          img.src = state.photoDataUrls[i];
          img.alt = slot.label;
          st.textContent = 'Terpilih: ' + f.name + ' (' + fmtBytes(f.size) + ')';
          st.className = 'ph-state done';
          log('Foto slot ' + (i + 1) + ' terisi: ' + f.name);
          sendPhotosToFrame().catch(function (e) { log('setRenderPhotos: ' + e.message); });
        };
        reader.onerror = function () { st.textContent = 'Gagal membaca file.'; };
        reader.readAsDataURL(f);
      });
      grid.appendChild(div);
    });
    $('photo-card').hidden = state.photosNeeded.length === 0;
  }

  async function loadZip(file) {
    showError('zip-error', '');
    showError('render-error', '');
    setStatus('Membuka ZIP…');
    log('Membuka ZIP: ' + file.name + ' (' + fmtBytes(file.size) + ')');
    if (typeof JSZip === 'undefined') throw new Error('Library JSZip gagal dimuat (vendor/jszip.min.js). Periksa koneksi/file halaman.');
    var zip = await JSZip.loadAsync(file);
    state.zip = zip;
    state.zipName = file.name;
    state.zipSize = file.size;
    state.files = {};
    Object.keys(zip.files).forEach(function (p) {
      var norm = normalizeZipPath(p);
      if (norm) state.files[norm] = zip.files[p];
    });
    var paths = listZipPaths(1000);
    if (!paths.length) throw new Error('ZIP kosong — tidak ada file di dalamnya.');
    log('ZIP berisi ' + paths.length + ' file: ' + paths.slice(0, 8).join(', ') + (paths.length > 8 ? ' …' : ''));

    // Cari manifest (root atau satu folder dalam).
    var manifestPath = findInZip(['manifest.json']) ||
      paths.filter(function (p) { return /(^|\/)manifest\.json$/i.test(p); })[0] || '';
    var entryPath = '';
    var entryHtmlRaw = '';
    if (manifestPath) {
      var manifestText = await state.files[manifestPath].async('string');
      state.manifest = parseManifest(manifestText, paths);
      // Entry relatif terhadap folder manifest.
      var mDir = manifestPath.indexOf('/') >= 0 ? manifestPath.slice(0, manifestPath.lastIndexOf('/')) : '';
      var entryNorm = normalizeZipPath(mDir ? mDir + '/' + state.manifest.entry : state.manifest.entry);
      if (!state.files[entryNorm]) {
        throw new Error('Entry ' + state.manifest.entry + ' dari manifest tidak ditemukan di ZIP. Isi ZIP: ' + paths.slice(0, 12).join(', '));
      }
      entryPath = entryNorm;
      entryHtmlRaw = await state.files[entryPath].async('string');
      var entryDir = entryPath.indexOf('/') >= 0 ? entryPath.slice(0, entryPath.lastIndexOf('/')) : '';
      state.entryHtml = injectBridge(await inlineZipAssets(entryHtmlRaw, entryDir));
      state.entryPath = entryPath;
      if (state.manifest.audioFile) {
        var audioKey = normalizeZipPath(mDir ? mDir + '/' + state.manifest.audioFile : state.manifest.audioFile);
        var audioFileObj = state.files[audioKey];
        if (audioFileObj) {
          state.audioArrayBuffer = await audioFileObj.async('arraybuffer');
          state.audioName = audioKey;
        } else {
          state.audioArrayBuffer = null;
          log('Peringatan: audio ' + state.manifest.audioFile + ' tidak ada di ZIP — render tanpa audio.');
        }
      } else { state.audioArrayBuffer = null; state.audioName = ''; }
    } else {
      // Tanpa manifest: cari HTML, durasi diisi manual.
      entryPath = findInZip(['render.html', 'index.html']) ||
        paths.filter(function (p) { return /\.html?$/i.test(p); })[0] || '';
      if (!entryPath) throw new Error('Tidak ada manifest.json dan tidak ada file .html di ZIP. ZIP harus berisi minimal render.html.');
      entryHtmlRaw = await state.files[entryPath].async('string');
      var eDir = entryPath.indexOf('/') >= 0 ? entryPath.slice(0, entryPath.lastIndexOf('/')) : '';
      state.entryHtml = injectBridge(await inlineZipAssets(entryHtmlRaw, eDir));
      state.entryPath = entryPath;
      var dur = Number($('opt-duration').value) || 5;
      dur = Math.max(1, dur);
      state.manifest = {
        id: 'tanpa-manifest', title: file.name.replace(/\.zip$/i, ''),
        entry: entryPath, width: 1080, height: 1920, fps: 30, duration: dur,
        frames: Math.round(dur * 30), photoLabels: [], audioFile: ''
      };
      state.audioArrayBuffer = null; state.audioName = '';
      $('manifest-overrides').hidden = false;
      log('ZIP tanpa manifest — memakai default 1080×1920, 30 fps, durasi ' + dur + ' dtk (bisa diubah).');
    }

    state.photosNeeded = state.manifest.photoLabels.map(function (label) { return { label: label }; });
    $('zip-meta').innerHTML = '<b>' + esc(file.name) + '</b> · ' + fmtBytes(file.size) +
      ' · entry: ' + esc(state.entryPath);
    showManifestInfo();
    buildPhotoSlots();
    await loadTemplateIntoFrame();
    $('btn-preview').disabled = false;
    $('btn-render').disabled = false;
    setStatus('Template siap. Tekan ▶ Preview untuk melihat animasi, atau Render untuk membuat MP4.', 'ok');
    log('Template siap: ' + state.manifest.title + ' — ' + state.manifest.width + '×' + state.manifest.height +
      ' @ ' + state.manifest.fps + ' fps, ' + fmtTime(state.manifest.duration) + '.');
  }

  /* ---------------- preview ---------------- */

  async function startPreview() {
    if (state.previewing) { stopPreview(); return; }
    if (!state.manifest) return;
    // Baru di sini preview dimunculkan: stage ditampilkan saat tombol
    // Preview ditekan, bukan saat ZIP dimuat.
    $('stage-empty').hidden = true;
    frameEl.hidden = false;
    state.previewing = true;
    $('btn-preview').textContent = '⏸ Berhenti preview';
    $('btn-render').disabled = true;
    var t0 = performance.now();
    log('Preview diputar (realtime).');
    function tick() {
      if (!state.previewing) return;
      var t = (performance.now() - t0) / 1000;
      if (t >= state.outDuration) { stopPreview(); setStatus('Preview selesai (' + fmtTime(state.outDuration) + ').', 'ok'); return; }
      requestFrame(t, false, 1).catch(function (e) { stopPreview(); showError('render-error', e.message); });
      setStatus('Preview ' + t.toFixed(1) + ' / ' + state.outDuration.toFixed(1) + ' dtk — klik Berhenti untuk menghentikan.');
      // setTimeout (bukan rAF) agar preview tetap jalan saat tab/headless
      // tidak memproduksi frame compositor.
      state.previewTimer = setTimeout(tick, 50);
    }
    tick();
  }
  function stopPreview() {
    state.previewing = false;
    clearTimeout(state.previewTimer);
    $('btn-preview').textContent = '▶ Preview';
    $('btn-render').disabled = false;
  }

  /* ---------------- audio ---------------- */

  function getAudioContext() {
    if (!state.audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      state.audioCtx = new AC();
    }
    if (state.audioCtx.state === 'suspended') { state.audioCtx.resume().catch(function () {}); }
    return state.audioCtx;
  }

  /* Decode audio template jadi satu mix mono Float32 sepanjang durasi
     video. Hanya decode — keputusan AAC diambil belakangan, supaya bila
     perangkat tidak punya encoder AAC, audio tetap bisa diunduh sebagai
     WAV terpisah alih-alih hilang. */
  async function decodeAudioMix() {
    if (!state.audioArrayBuffer || $('opt-audio').value === 'off') return null;
    var ac = getAudioContext();
    if (!ac) return null;
    var buf;
    try {
      buf = await ac.decodeAudioData(state.audioArrayBuffer.slice(0));
    } catch (e) {
      log('Audio dilewati: gagal decode ' + state.audioName + ' (' + e.message + ').');
      return null;
    }
    var sr = buf.sampleRate;
    var totalSamples = Math.ceil(state.outDuration * sr);
    var data = new Float32Array(totalSamples);
    var ch0 = buf.getChannelData(0);
    var ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    var n = Math.min(totalSamples, ch0.length);
    for (var i = 0; i < n; i++) data[i] = (ch0[i] + (ch1[i] || 0)) / 2;
    return { data: data, sampleRate: sr };
  }

  /* Siapkan mix untuk encoder AAC (mp4a.40.2). Bila sample rate asli tidak
     didukung, coba resample ke 48 kHz. Kembalikan null bila perangkat sama
     sekali tidak punya encoder AAC (mis. sebagian build Chromium). */
  async function prepareAacAudio(mix) {
    if (!mix || !('AudioEncoder' in window)) return null;
    var sr = mix.sampleRate;
    try {
      if ((await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: 2, bitrate: 192000 })).supported) {
        return mix;
      }
    } catch (e) { /* lanjut ke resample */ }
    try {
      var off = new OfflineAudioContext(2, Math.ceil(state.outDuration * 48000), 48000);
      var src = off.createBufferSource();
      var tmp = off.createBuffer(1, mix.data.length, sr);
      tmp.getChannelData(0).set(mix.data);
      src.buffer = tmp;
      src.connect(off.destination);
      src.start(0);
      var rendered = await off.startRendering();
      var data = new Float32Array(rendered.length);
      var r0 = rendered.getChannelData(0), r1 = rendered.getChannelData(1);
      for (var i = 0; i < rendered.length; i++) data[i] = (r0[i] + r1[i]) / 2;
      var resampled = { data: data, sampleRate: 48000 };
      if ((await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported) {
        return resampled;
      }
    } catch (e) { /* AAC tetap tidak tersedia */ }
    log('Audio tidak di-mux: perangkat ini tidak punya encoder AAC. Audio tetap tersedia sebagai unduhan WAV terpisah.');
    return null;
  }

  function encodeWav(mix) {
    var sr = mix.sampleRate, data = mix.data;
    var bytes = 44 + data.length * 4; // 16-bit stereo
    var ab = new ArrayBuffer(bytes);
    var v = new DataView(ab);
    function str(off, s) { for (var i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, bytes - 8, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, data.length * 4, true);
    var off = 44;
    for (var i = 0; i < data.length; i++) {
      var s = Math.max(-1, Math.min(1, data[i]));
      var q = s < 0 ? s * 0x8000 : s * 0x7FFF;
      v.setInt16(off, q, true); v.setInt16(off + 2, q, true);
      off += 4;
    }
    return new Blob([ab], { type: 'audio/wav' });
  }

  /* ---------------- render: WebCodecs MP4 ---------------- */

  async function pickVideoConfig(w, h, fps, bitrate) {
    var codecs = ['avc1.640033', 'avc1.64002A', 'avc1.4D0033', 'avc1.4D0028', 'avc1.42001F'];
    for (var i = 0; i < codecs.length; i++) {
      try {
        var cfg = { codec: codecs[i], width: w, height: h, bitrate: bitrate, framerate: fps, avc: { format: 'avc' } };
        var res = await VideoEncoder.isConfigSupported(cfg);
        if (res.supported) return res.config;
      } catch (e) { /* coba berikutnya */ }
    }
    return null;
  }

  async function renderWebCodecs(out, audioMix) {
    if (typeof Mp4Muxer === 'undefined') throw new Error('Library mp4-muxer gagal dimuat (vendor/mp4-muxer.js).');
    var audio = audioMix ? await prepareAacAudio(audioMix) : null;
    var useAudio = !!audio;
    var sr = useAudio ? audio.sampleRate : 48000;
    var muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(),
      video: { codec: 'avc', width: out.width, height: out.height },
      audio: useAudio ? { codec: 'aac', sampleRate: sr, numberOfChannels: 2 } : undefined,
      fastStart: 'in-memory'
    });
    var encErr = null;
    var venc = new VideoEncoder({
      output: function (chunk, meta) { muxer.addVideoChunk(chunk, meta); },
      error: function (e) { encErr = e; }
    });
    var vcfg = await pickVideoConfig(out.width, out.height, state.outFps, out.bitrate);
    if (!vcfg) throw new Error('Encoder H.264 tidak tersedia untuk ' + out.width + '×' + out.height + ' di perangkat ini. Coba ukuran hasil lebih kecil.');
    venc.configure(Object.assign({}, vcfg, { latencyMode: 'quality' }));
    log('Encoder: ' + vcfg.codec + ' ' + out.width + '×' + out.height + ' @ ' + state.outFps + ' fps, ±' + (out.bitrate / 1000000).toFixed(1) + ' Mbps' + (useAudio ? ' + AAC' : ' (tanpa audio)') + '.');

    var t0 = performance.now();
    for (var i = 0; i < state.totalFrames; i++) {
      if (state.cancelled) throw new Error('Dibatalkan pengguna.');
      if (encErr) throw encErr;
      var bmp = await requestFrame(i / state.outFps, true, out.scale);
      if (!bmp) throw new Error('Frame ' + i + ' kosong — template tidak mengembalikan gambar canvas.');
      var vf = new VideoFrame(bmp, { timestamp: Math.round(i * 1e6 / state.outFps), duration: Math.round(1e6 / state.outFps) });
      while (venc.encodeQueueSize > 8) await sleep(4);
      venc.encode(vf, { keyFrame: i % (state.outFps * 2) === 0 });
      vf.close();
      bmp.close();
      if (i % 4 === 0 || i === state.totalFrames - 1) {
        var el = (performance.now() - t0) / 1000;
        var rate = (i + 1) / Math.max(el, 0.001);
        var eta = (state.totalFrames - i - 1) / Math.max(rate, 0.001);
        setProgress((i + 1) / state.totalFrames);
        setStatus('Frame ' + (i + 1) + ' / ' + state.totalFrames.toLocaleString('id-ID') + ' · ' + rate.toFixed(1) + ' fps · sisa ±' + Math.round(eta) + ' dtk');
        await sleep(0);
      }
    }
    await venc.flush();
    venc.close();
    if (encErr) throw encErr;

    if (useAudio) {
      setStatus('Mengenkode audio AAC…');
      var aencErr = null;
      var aenc = new AudioEncoder({
        output: function (chunk, meta) { muxer.addAudioChunk(chunk, meta); },
        error: function (e) { aencErr = e; }
      });
      aenc.configure({ codec: 'mp4a.40.2', sampleRate: sr, numberOfChannels: 2, bitrate: 192000 });
      var N = 4096, d = audio.data;
      for (var s0 = 0; s0 < d.length; s0 += N) {
        if (state.cancelled) throw new Error('Dibatalkan pengguna.');
        var n = Math.min(N, d.length - s0);
        var buf = new Float32Array(n * 2);
        buf.set(d.subarray(s0, s0 + n), 0);
        buf.set(d.subarray(s0, s0 + n), n);
        var ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(s0 / sr * 1e6), data: buf });
        aenc.encode(ad);
        ad.close();
        if ((s0 / N) % 64 === 0) await sleep(0);
      }
      await aenc.flush();
      aenc.close();
      if (aencErr) throw aencErr;
    }
    setStatus('Menyelesaikan file MP4…');
    await sleep(0);
    muxer.finalize();
    return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), audioUsed: useAudio };
  }

  /* ---------------- render: MediaRecorder (cadangan realtime) ---------------- */

  async function renderMediaRecorder(out, recMime) {
    var canvas = document.createElement('canvas');
    canvas.width = out.width; canvas.height = out.height;
    var ctx = canvas.getContext('2d');
    var stream = canvas.captureStream(state.outFps);
    var audioTrack = null;
    var ac = null;
    if (state.audioArrayBuffer && $('opt-audio').value !== 'off') {
      try {
        ac = getAudioContext();
        var buf = await ac.decodeAudioData(state.audioArrayBuffer.slice(0));
        var dest = ac.createMediaStreamDestination();
        var src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(dest);
        audioTrack = dest.stream.getAudioTracks()[0];
        if (audioTrack) stream.addTrack(audioTrack);
        src.start(0);
      } catch (e) { log('Audio cadangan dilewati: ' + e.message); }
    }
    var chunks = [];
    var rec = new MediaRecorder(stream, { mimeType: recMime, videoBitsPerSecond: out.bitrate });
    rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
    var stopped = new Promise(function (res) { rec.onstop = res; });
    rec.start(250);
    log('Perekam cadangan jalan (' + recMime + ') — mode realtime selama ' + fmtTime(state.outDuration) + '.');
    var t0 = performance.now();
    try {
      while (true) {
        if (state.cancelled) throw new Error('Dibatalkan pengguna.');
        var t = (performance.now() - t0) / 1000;
        if (t >= state.outDuration) break;
        var bmp = await requestFrame(Math.min(t, state.outDuration - 1 / state.outFps), true, out.scale);
        if (bmp) { ctx.drawImage(bmp, 0, 0); bmp.close(); }
        setProgress(Math.min(1, t / state.outDuration));
        setStatus('Merekam ' + t.toFixed(1) + ' / ' + state.outDuration.toFixed(1) + ' dtk (realtime)…');
        await sleep(0);
      }
    } finally {
      if (rec.state !== 'inactive') rec.stop();
      stream.getTracks().forEach(function (tr) { tr.stop(); });
    }
    await stopped;
    var type = rec.mimeType || recMime;
    return new Blob(chunks, { type: type.split(';')[0] });
  }

  /* ---------------- orkestrasi render ---------------- */

  function photosComplete() {
    return state.photosNeeded.every(function (_, i) { return !!state.photoDataUrls[i]; });
  }

  async function runRender() {
    if (!state.manifest || state.rendering) return;
    if (state.photosNeeded.length && !photosComplete()) {
      showError('render-error', 'Foto belum lengkap: isi semua slot foto di langkah 2 sebelum render.');
      setStatus('Foto belum lengkap.', 'error');
      return;
    }
    var caps = checkCapabilities();
    if (!caps.hasVideoEncoder && !caps.recMime) {
      showError('render-error', 'Perangkat ini tidak mendukung render video di browser.');
      return;
    }
    stopPreview();
    state.rendering = true;
    state.cancelled = false;
    showError('render-error', '');
    $('render-result').hidden = true;
    if (state.resultUrl) { URL.revokeObjectURL(state.resultUrl); state.resultUrl = ''; }
    $('btn-render').disabled = true;
    $('btn-preview').disabled = true;
    $('btn-cancel').disabled = false;
    setProgress(0);
    var t0 = performance.now();
    var out = computeOutputSize();
    log('Render mulai: ' + state.manifest.title + ' → ' + out.width + '×' + out.height +
      ' @ ' + state.outFps + ' fps, ' + state.totalFrames.toLocaleString('id-ID') + ' frame.');
    try {
      var audioMix = null;
      if (caps.hasVideoEncoder) audioMix = await decodeAudioMix();
      var blob, ext = 'mp4', audioUsed = false;
      if (caps.hasVideoEncoder) {
        var res = await renderWebCodecs(out, audioMix);
        blob = res.blob;
        audioUsed = res.audioUsed;
        ext = 'mp4';
      } else {
        blob = await renderMediaRecorder(out, caps.recMime);
        ext = caps.recMime.indexOf('mp4') === 0 ? 'mp4' : 'webm';
        if (ext === 'webm') log('Mode cadangan menghasilkan WebM (bukan MP4) karena perangkat ini tidak punya encoder H.264.');
      }
      var secs = (performance.now() - t0) / 1000;
      var safeId = state.manifest.id.replace(/[^A-Za-z0-9_-]+/g, '_') || 'animasi';
      var fileName = safeId + '_' + out.width + 'x' + out.height + '_' + state.outFps + 'fps.' + ext;
      state.resultUrl = URL.createObjectURL(blob);
      var video = $('result-video');
      video.src = state.resultUrl;
      var wavOffered = false;
      var wavUrl = '';
      if (audioMix && !audioUsed) {
        var wavBlob = encodeWav(audioMix);
        wavUrl = URL.createObjectURL(wavBlob);
        var wavDl = $('result-audio-dl');
        wavDl.href = wavUrl;
        wavDl.download = safeId + '_audio.wav';
        wavDl.hidden = false;
        wavOffered = true;
      } else {
        $('result-audio-dl').hidden = true;
      }
      $('result-meta').textContent = fileName + ' · ' + fmtBytes(blob.size) + ' · selesai dalam ' + Math.round(secs) + ' dtk di perangkat ini' + (audioUsed || !audioMix ? '' : ' · audio terpisah sebagai WAV (encoder AAC tidak tersedia di perangkat ini)');
      var dl = $('result-download');
      dl.href = state.resultUrl;
      dl.download = fileName;
      dl.textContent = 'Unduh ' + ext.toUpperCase() + ' (' + fmtBytes(blob.size) + ')';
      $('render-result').hidden = false;
      setProgress(1);
      setStatus('Selesai dalam ' + Math.round(secs) + ' dtk — ' + fmtBytes(blob.size) + '.', 'ok');
      log('Render selesai: ' + fileName + ' (' + fmtBytes(blob.size) + ') dalam ' + secs.toFixed(1) + ' dtk.');
    } catch (e) {
      var msg = e && e.message ? e.message : String(e);
      if (state.cancelled || /Dibatalkan/.test(msg)) {
        setStatus('Render dibatalkan.', 'error');
        log('Render dibatalkan pengguna.');
      } else {
        showError('render-error', 'Render gagal: ' + msg);
        setStatus('Render gagal.', 'error');
        log('Render gagal: ' + msg);
      }
    } finally {
      state.rendering = false;
      $('btn-render').disabled = false;
      $('btn-preview').disabled = false;
      $('btn-cancel').disabled = true;
    }
  }

  /* ---------------- init ---------------- */

  function init() {
    var caps = checkCapabilities();
    log('Halaman render siap. Engine: ' + (caps.hasVideoEncoder ? 'WebCodecs H.264 (MP4)' : caps.recMime ? 'MediaRecorder cadangan (' + caps.recMime + ')' : 'tidak ada') + '.');
    var dz = $('dropzone');
    var input = $('zip-input');
    dz.addEventListener('click', function () { input.click(); });
    dz.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); input.click(); }
    });
    ['dragover', 'dragenter'].forEach(function (evt) {
      dz.addEventListener(evt, function (ev) { ev.preventDefault(); dz.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (evt) {
      dz.addEventListener(evt, function (ev) { ev.preventDefault(); dz.classList.remove('drag'); });
    });
    dz.addEventListener('drop', function (ev) {
      var f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (f) handleZipFile(f);
    });
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (f) handleZipFile(f);
      input.value = '';
    });
    $('opt-scale').addEventListener('change', updateScaleNote);
    $('opt-quality').addEventListener('change', updateScaleNote);
    $('opt-duration').addEventListener('change', function () {
      if (!state.manifest || state.manifest.id !== 'tanpa-manifest') return;
      var dur = Math.max(1, Number($('opt-duration').value) || 5);
      state.manifest.duration = dur;
      state.manifest.frames = Math.round(dur * state.manifest.fps);
      state.outDuration = dur;
      state.totalFrames = state.manifest.frames;
      showManifestInfo();
    });
    $('btn-preview').addEventListener('click', function () { startPreview().catch(function (e) { showError('render-error', e.message); }); });
    $('btn-render').addEventListener('click', runRender);
    $('btn-cancel').addEventListener('click', function () { state.cancelled = true; stopPreview(); });
  }

  async function handleZipFile(file) {
    if (!/\.zip$/i.test(file.name)) {
      showError('zip-error', 'File harus .zip (terima: ' + file.name + ').');
      return;
    }
    stopPreview();
    $('btn-preview').disabled = true;
    $('btn-render').disabled = true;
    $('render-result').hidden = true;
    try {
      await loadZip(file);
    } catch (e) {
      var msg = e && e.message ? e.message : String(e);
      showError('zip-error', msg);
      setStatus('ZIP tidak bisa dipakai.', 'error');
      log('Gagal memuat ZIP: ' + msg);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
