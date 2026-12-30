/* Слежение за голосом: где в тексте находится чтец. Без браузера, поэтому проверяется отдельно (проверка.js). */
const Follow = (() => {
  const ONES = ['ноль','один','два','три','четыре','пять','шесть','семь','восемь','девять','десять','одиннадцать','двенадцать','тринадцать','четырнадцать','пятнадцать','шестнадцать','семнадцать','восемнадцать','девятнадцать'];
  const TENS = ['','','двадцать','тридцать','сорок','пятьдесят','шестьдесят','семьдесят','восемьдесят','девяносто'];
  const HUND = ['','сто','двести','триста','четыреста','пятьсот','шестьсот','семьсот','восемьсот','девятьсот'];

  function numWords(n) {
    if (n < 20) return [ONES[n]];
    if (n < 100) return [TENS[Math.floor(n / 10)], ...(n % 10 ? numWords(n % 10) : [])];
    if (n < 1000) return [HUND[Math.floor(n / 100)], ...(n % 100 ? numWords(n % 100) : [])];
    if (n < 1e6) {
      const k = Math.floor(n / 1000);
      return [...(k > 1 ? numWords(k) : []), 'тысяч', ...(n % 1000 ? numWords(n % 1000) : [])];
    }
    return [String(n)];
  }

  const LATIN = { claude: ['клод'], chatgpt: ['чат', 'джи', 'пи', 'ти'], gpt: ['джи', 'пи', 'ти'], vpn: ['ви', 'пи', 'эн'], ai: ['ай'], telegram: ['телеграм'], youtube: ['ютуб'], google: ['гугл'], excel: ['эксель'], instagram: ['инстаграм'], pdf: ['пи', 'ди', 'эф'] };

  // «25%» и «двадцать пять процентов» должны стать одинаковыми словами
  function tokens(s, yo) {
    s = s.toLowerCase().replace(/ё/g, yo ? 'ё' : 'е').replace(/(\d)[\s\u00a0](?=\d{3}(?!\d))/g, '$1')
      .replace(/%/g, ' процентов ').replace(/₽/g, ' рублей ');
    return (s.match(/\d+|[a-zа-яё]+/g) || []).flatMap(t => /^\d/.test(t) ? numWords(Number(t)) : LATIN[t] || [t]);
  }

  // Длинный абзац делим на листы только по концам предложений
  function splitSense(p, lim = 180) {
    if (p.length <= lim) return [p];
    const parts = p.split(/(?<=[.!?»])\s+(?=[«"]?[А-ЯЁA-Z])/);
    const goal = p.length / Math.ceil(p.length / lim), out = [];
    let cur = '';
    for (const x of parts) {
      if (cur && (cur.length + x.length + 1 > lim || cur.length >= goal)) { out.push(cur); cur = x; }
      else cur = (cur + ' ' + x).trim();
    }
    if (cur) { if (out.length && cur.length < 45) out[out.length - 1] += ' ' + cur; else out.push(cur); }
    return out;
  }

  // Слова внутри кавычек (промпты). depth живёт между листами: длинный промпт может занять несколько
  const quotes = () => {
    let depth = 0;
    return {
      next(w) {
        let inside = depth > 0;
        for (let i = 0; i < w.length; i++) {
          const c = w[i], open = '«„‹'.includes(c) || ('"“'.includes(c) && !/[a-zа-яё0-9.!?…,]/i.test(w[i - 1] || ''));
          if (open) { depth++; inside = true; }
          else if ('»”“"›'.includes(c)) depth = Math.max(0, depth - 1);
        }
        return inside;
      },
      // незакрытая кавычка не должна покрасить весь сценарий
      paragraph(rest) { if (depth && !/^[^«“„]*[»”"]/.test(rest)) depth = 0; }
    };
  };

  // sheets: листы; words: слова на экране; toks: слова для сравнения с речью
  function parse(text, join) {
    const sheets = [], words = [], toks = [];
    let title = '';
    const q = quotes();
    text = text.replace(/\r/g, '').replace(/[—–]/g, '-').replace(/…/g, '...');
    const paras = text.split(/\n\s*\n|\n(?====)|(?<====)\n/);
    for (const [k, para] of paras.entries()) {
      q.paragraph(paras.slice(k).join(' '));
      const p = para.replace(/\s+/g, ' ').trim();
      if (!p) continue;
      const h = p.match(/^===\s*(.*?)\s*===$/) || p.match(/^#+\s*(.*)$/);
      if (h) { title = h[1]; continue; }
      for (const piece of splitSense(p)) {
        const s = { i: sheets.length, title, from: toks.length, to: 0, w0: words.length, w1: 0 };
        title = '';
        for (const m of piece.match(/\[[^\]]*\]|[^\s\[]+/g) || []) {
          const hint = m[0] === '[', w = { t: m, hint, sheet: s.i, quote: !hint && q.next(m) };
          words.push(w);
          if (!hint) for (const g of tokens(m, true)) toks.push({ n: g.replace(/ё/g, 'е'), g, w: words.length - 1, sheet: s.i });
        }
        s.to = toks.length; s.w1 = words.length;
        if (s.to > s.from) sheets.push(s); else words.length = s.w0;
      }
    }
    return join ? joinShort({ sheets, words, toks }) : { sheets, words, toks };
  }

  // Короткие соседние фразы держим на одном листе, каждую с новой строки: иначе листы мелькают.
  // Реплика Алёнки, поворот и новая сцена всегда начинают новый лист
  function joinShort(s) {
    const len = x => s.words.slice(x.w0, x.w1).reduce((a, w) => a + (w.hint ? w.t.length * .4 : w.t.length + 1), 0);
    const out = [];
    for (const x of s.sheets) {
      const p = out[out.length - 1], hint = s.words.slice(x.w0, x.w1).filter(w => w.hint).map(w => w.t).join(' ');
      if (p && !x.title && !/АЛЁНКА|ПОВОРОТ|СТОП|дубль/i.test(hint) && Math.min(len(p), len(x)) < 50 && len(p) + len(x) <= 125) { p.br.push(x.w0); p.to = x.to; p.w1 = x.w1; }
      else out.push({ ...x, i: out.length, br: [] });
    }
    for (const x of out) { for (let i = x.w0; i < x.w1; i++) s.words[i].sheet = x.i; for (let i = x.from; i < x.to; i++) s.toks[i].sheet = x.i; }
    return { ...s, sheets: out };
  }

  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++)
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  function sim(a, b) {
    if (a === b) return 1;
    const lo = Math.min(a.length, b.length), hi = Math.max(a.length, b.length);
    if (lo < 4) return 0;
    let p = 0; while (p < lo && a[p] === b[p]) p++;
    if (p >= 4 && p >= hi * 0.6) return 0.85;
    return lev(a, b, hi >= 7 ? 2 : 1) <= (hi >= 7 ? 2 : 1) ? 0.8 : 0;
  }
  const weight = w => w.length <= 2 ? 0.5 : w.length === 3 ? 0.7 : 1;

  // Лучшее место для последних сказанных слов среди слов текста [lo, hi)
  function align(sp, toks, lo, hi, pos) {
    const K = sp.length, D = [];
    let best = { j: -1, rank: -1e9, score: 0, count: 0 };
    for (let i = 0; i < K; i++) {
      D[i] = {};
      for (let j = lo; j < hi; j++) {
        const s = sim(sp[i], toks[j].n);
        if (!s) continue;
        let base = 0, count = 0;
        for (let pi = Math.max(0, i - 4); pi < i; pi++)
          for (let pj = Math.max(lo, j - 5); pj < j; pj++) {
            const d = D[pi][pj];
            if (!d) continue;
            const v = d.score - 0.3 * (i - pi - 1) - 0.25 * (j - pj - 1);
            if (v > base) { base = v; count = d.count; }
          }
        const d = D[i][j] = { score: base + s * weight(sp[i]), count: count + 1 };
        const rank = d.score - 0.3 * (K - 1 - i) - 0.03 * Math.abs(j + 1 - pos);
        if (rank > best.rank) best = { j, rank, score: d.score, count: d.count };
      }
    }
    return best;
  }

  const TAIL = [
    ['next', /(^| )следующ[а-я]* (блок[а-я]*|лист[а-я]*|страниц[а-я]*|абзац[а-я]*)$/, 400],
    ['prev', /(^| )(предыдущ[а-я]*|прошл[а-я]*) (блок[а-я]*|лист[а-я]*|страниц[а-я]*|абзац[а-я]*)$/, 400],
    ['back', /(^| )(верни[а-я]*|вернемся|вернуться|отмотай|листай|давай) (назад|обратно)$/, 400],
    ['restart', /(^| )(лист|блок|давай|начн[а-я]*) (сначала|с начала|заново)$/, 400],
    ['back', /(^| )лист назад$/, 400],
    ['back', /(^| )назад$/, 700]
  ];

  class Tracker {
    constructor(script) { this.s = script; this.pos = 0; this.used = 0; this.words = []; this.lost = 0; this.seen = 0; this.lastCmd = ''; this.pages = false; }
    sheet(pos = this.pos) { const t = this.s.toks[Math.min(pos, this.s.toks.length - 1)]; return t ? t.sheet : 0; }
    get done() { return this.pos >= this.s.toks.length; }
    newSession() { this.used = 0; this.words = []; this.seen = 0; this.lastCmd = ''; }

    // Весь распознанный текст текущего сеанса. Возвращает true, если место сдвинулось
    hear(text) {
      this.words = tokens(text);
      if (this.used > this.words.length) this.used = this.words.length;
      const sp = this.words.slice(this.used).slice(-8), T = this.s.toks, pos = this.pos;
      // по листам: следующий лист ещё не виден, значит и прочитать его нельзя
      const end = this.pages && !this.done ? this.s.sheets[this.sheet()].to : T.length;
      if (!sp.length) return false;
      this.lost += Math.max(0, this.words.length - this.seen);
      this.seen = this.words.length;

      let b = align(sp, T, Math.max(0, pos - 10), Math.min(end, pos + 30), pos), to = -1;
      if (b.j >= pos) {
        const adv = b.j - pos + 1;
        const word = T[b.j].n.length;
        if (adv <= 3 ? b.count >= 2 || (adv === 1 && sp.length <= 2) || (adv <= 2 && word >= 5)
          : adv <= 10 ? b.count >= 2 && b.score >= 1.6 : b.count >= 3 && b.score >= 2.6) to = b.j + 1;
      }
      if (to < 0) {
        // Перечитывает кусок заново без команды или ушёл далеко: нужно уверенное совпадение
        const wide = this.lost >= 7, cur = this.sheet(), sh = this.s.sheets;
        const lo = wide ? Math.max(0, pos - 150) : sh[Math.max(0, cur - 1)].from;
        const hi = wide ? Math.min(end, pos + 150) : pos;
        b = align(sp, T, lo, hi, pos);
        if (b.count >= 4 && b.score >= 3.2 && (b.j <= pos - 6 || b.j >= pos)) to = b.j + 1;
      }
      if (to >= 0) this.lost = 0;
      if (to < 0 || to === pos) return false;
      this.pos = to;
      return true;
    }

    // Дочитал и замолчал, а последние слова не расслышаны: лист можно менять по тишине
    tail() {
      if (this.done) return false;
      const x = this.s.sheets[this.sheet()], left = x.to - this.pos, read = this.pos - x.from;
      return x.to - x.from <= 3 ? this.lost > 0 : read > 3 && left <= 2;
    }

    // Команда в самом конце речи. wait: сколько тишины нужно после неё
    command() {
      const tail = this.words.slice(this.used).slice(-5).join(' ');
      if (!tail || tail === this.lastCmd) return null;
      for (const [name, re, wait] of TAIL) {
        if (!re.test(tail)) continue;
        const last = tail.split(' ').pop(), near = this.s.toks.slice(Math.max(0, this.pos - 5), this.pos + 9);
        if (/лист назад$/.test(tail)) return near.some((t, i) => t.n === 'лист' && near[i + 1]?.n === 'назад') ? null : { name, wait, tail };
        // то же слово стоит в самом тексте рядом - это чтение, а не команда
        if (near.some(t => t.n === last)) return null;
        return { name, wait, tail };
      }
      return null;
    }
    run(name) {
      const sh = this.s.sheets; let k = this.sheet();
      const read = this.pos - sh[k].from, left = sh[k].to - this.pos;
      // «лист назад»: ошибся посреди листа - он же с начала; лист уже сменился - предыдущий
      if (name === 'back') {
        this.go(sh[Math.max(0, this.done || read >= 2 ? k : k - 1)].from);
        this.lastCmd = this.words.slice(-5).join(' '); return;
      }
      if (this.done) k = sh.length;                          // текст кончился: «текущий» лист уже прочитан
      else if (read > 3 && left <= 2 && name !== 'restart') k += 1; // последние слова не расслышаны
      if (name === 'next') k = this.done ? k : Math.min(sh.length - 1, k + (left <= 2 && read > 3 ? 0 : 1));
      else if (name === 'prev') k -= 1;
      else if (name === 'restart' && (this.done || read === 0)) k -= 1; // сразу после листа - про него
      this.go(sh[Math.max(0, Math.min(sh.length - 1, k))].from);
      this.lastCmd = this.words.slice(-5).join(' ');
    }
    go(pos) { this.pos = pos; this.used = this.words.length; this.lost = 0; }
  }
  return { parse, tokens, Tracker, align };
})();
if (typeof module !== 'undefined') module.exports = Follow;
