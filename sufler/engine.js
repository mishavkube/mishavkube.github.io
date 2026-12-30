/* Распознавание речи в самом телефоне (Vosk). Снаружи ведёт себя как SpeechRecognition. */
const Engine = {
  script: [], ready: false, model: null, loading: null, last: 0,
  parts: ['maa', 'mab', 'mac', 'mad', 'mae', 'maf'],
  alive() { return Date.now() - this.last < 3000; },
  load(progress) {
    this.tell = progress;
    return this.loading ||= this.boot().catch(e => { this.loading = null; throw e; });
  },
  async boot() {
    const have = (() => { try { return localStorage.getItem('sufler.model') === '1'; } catch { return false; } })();
    if (have) {
      this.tell(1);
      try { this.model = await Vosk.createModel('missing.bin', -1); this.ready = true; return; } catch { /* телефон почистил память - качаем снова */ }
    }
    const done = this.parts.map(() => 0), total = 46104452;
    const blobs = [];
    for (const [i, p] of this.parts.entries()) {
      const r = await fetch(p + '.bin'); if (!r.ok) throw new Error('файл ' + p + ' ' + r.status);
      const rd = r.body.getReader(), got = [];
      for (;;) { const { done: end, value } = await rd.read(); if (end) break; got.push(value); done[i] += value.length; this.tell(Math.min(.99, done.reduce((a, b) => a + b) / total)); }
      blobs.push(new Blob(got));
    }
    this.tell(1);
    const url = URL.createObjectURL(new Blob(blobs));
    try { this.model = await Vosk.createModel(url, -1); } catch { throw new Error('модель не открылась'); } finally { URL.revokeObjectURL(url); }
    try { localStorage.setItem('sufler.model', '1'); } catch {}
    this.ready = true;
  },
  // Слушаем только слова сценария и команды: так меньше ошибок
  grammar() {
    const out = ['лист назад', 'назад', 'вернись назад', 'вернись к предыдущему блоку', 'вернись на предыдущую страницу', 'предыдущий блок', 'предыдущий лист', 'предыдущая страница', 'следующий лист', 'следующий блок', 'лист сначала'];
    const by = {}; for (const t of this.script) (by[t.sheet] ||= []).push(t.g);
    for (const k in by) out.push(by[k].join(' '));
    return JSON.stringify([...out, '[unk]']);
  },
  async mic() {
    if (this.stream?.active && this.ctx?.state === 'running') return;
    this.closeMic();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new AC(); ctx.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    await ctx.resume();
    const src = ctx.createMediaStreamSource(this.stream), node = this.node = ctx.createScriptProcessor(4096, 1, 1), k = ctx.sampleRate / 16000;
    node.onaudioprocess = e => {
      this.last = Date.now();
      const x = e.inputBuffer.getChannelData(0), y = new Float32Array(Math.floor(x.length / k));
      for (let i = 0; i < y.length; i++) { const a = Math.floor(i * k), b = Math.max(a + 1, Math.floor((i + 1) * k)); let s = 0; for (let j = a; j < b; j++) s += x[j]; y[i] = s / (b - a); }
      try { this.rec?.acceptWaveformFloat(y, 16000); } catch {}
    };
    src.connect(node); node.connect(ctx.destination);
  },
  closeMic() { this.stream?.getTracks().forEach(t => t.stop()); this.node?.disconnect(); this.ctx?.close().catch(() => {}); this.stream = this.node = this.ctx = null; },
  Rec: class {
    async start() {
      this.live = true; let done = '', was = '';
      try {
        const m = Engine.mic(); m.catch(() => {});       // микрофон просим сразу по нажатию
        await Engine.load(Engine.tell || (() => {})); await m;
        if (!this.live) return;
        const r = this.r = new Engine.model.KaldiRecognizer(16000, Engine.grammar());
        // Vosk повторяет один и тот же текст в тишине: пропускаем, иначе команда не дождётся паузы
        const send = t => { t = t.trim(); if (this.live && t && t !== was) { was = t; this.onresult?.({ results: [[{ transcript: t }]] }); } };
        r.on('partialresult', e => send(done + ' ' + (e.result.partial || '')));
        r.on('result', e => { if (e.result.text) { done = (done + ' ' + e.result.text).trim(); send(done); } });
        Engine.rec = r; this.onstart?.(); this.onaudiostart?.();
      } catch (e) {
        if (!this.live) return;
        this.onerror?.({ error: e.name === 'NotAllowedError' ? 'not-allowed' : e.name === 'NotReadableError' || e.name === 'NotFoundError' ? 'audio-capture' : 'network' });
      }
    }
    abort() { this.live = false; if (Engine.rec === this.r) Engine.rec = null; try { this.r?.remove(); } catch {} Engine.closeMic(); }
  }
};
