/* Simulador de segmentación RISC-V (cauce de 5 etapas)
   Motor: ensamblador mínimo + simulación ciclo a ciclo.
   Convenciones del Práctico 5:
   - Cada etapa dura 1 ciclo; se capta como máximo 1 instrucción por ciclo, en orden.
   - El banco de registros se escribe en la 1.ª mitad del ciclo (WB) y se lee en la 2.ª (ID).
   - Dos instrucciones no pueden estar en la misma etapa; si una se detiene, las de atrás también.
   - Burbuja: "(ID)" = sigue en ID sin avanzar. "--" = todavía no pudo ser captada.
   - Saltos: se predice "no tomado" (o se usa un BTB de 1 bit); se resuelven al final de EX (o en ID). */
(function (root) {
  'use strict';
  const STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'];
  const R3 = { add: 1, sub: 1, and: 1, or: 1, xor: 1, slt: 1 };
  const BR = { beq: 1, bne: 1 };

  function parseReg(t, ln) {
    const m = /^x([0-9]|[12][0-9]|3[01])$/i.exec(t.trim());
    if (!m) throw new Error(`Línea ${ln}: registro inválido «${t.trim()}» (usá x0 a x31)`);
    return +m[1];
  }
  function parseImm(t, ln) {
    const s = t.trim();
    if (!/^-?(0x[0-9a-f]+|\d+)$/i.test(s)) throw new Error(`Línea ${ln}: número inválido «${s}»`);
    return parseInt(s, s.toLowerCase().includes('0x') ? 16 : 10);
  }

  // Ensambla el texto. Devuelve {ins, init, mem}
  function assemble(src) {
    const lines = src.replace(/\r/g, '').split('\n');
    const ins = [], labels = {}, init = {}, mem = {};
    const pending = [];
    lines.forEach((raw, i) => {
      const ln = i + 1;
      let line = raw.replace(/(#|\/\/).*$/, '').trim();
      if (!line) return;
      if (/^\.init\b/i.test(line)) {
        line.slice(5).split(/[\s,]+/).filter(Boolean).forEach(tok => {
          let m;
          if ((m = /^x(\d+)=(-?\w+)$/i.exec(tok))) init[parseReg('x' + m[1], ln)] = parseImm(m[2], ln);
          else if ((m = /^mem\[(\w+)\]=(-?\w+)$/i.exec(tok))) mem[parseImm(m[1], ln)] = parseImm(m[2], ln);
          else throw new Error(`Línea ${ln}: en .init se espera x5=10 o mem[8]=3`);
        });
        return;
      }
      let m;
      while ((m = /^([A-Za-z_]\w*)\s*:\s*(.*)$/.exec(line))) {
        if (labels[m[1]] !== undefined) throw new Error(`Línea ${ln}: la etiqueta «${m[1]}» está repetida`);
        labels[m[1]] = ins.length;
        line = m[2].trim();
      }
      if (!line) return;
      const sp = line.search(/\s/);
      const op = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
      const rest = sp < 0 ? '' : line.slice(sp + 1);
      const a = rest.split(',').map(s => s.trim()).filter(s => s.length);
      const I = { op, ln, pc: ins.length * 4, rd: 0, rs1: 0, rs2: 0, imm: 0, uses: [], writes: false };
      const need = n => { if (a.length !== n) throw new Error(`Línea ${ln}: «${op}» lleva ${n} operandos`); };
      if (R3[op]) {
        need(3); I.rd = parseReg(a[0], ln); I.rs1 = parseReg(a[1], ln); I.rs2 = parseReg(a[2], ln);
        I.uses = [I.rs1, I.rs2]; I.writes = true;
      } else if (op === 'addi') {
        need(3); I.rd = parseReg(a[0], ln); I.rs1 = parseReg(a[1], ln); I.imm = parseImm(a[2], ln);
        I.uses = [I.rs1]; I.writes = true;
      } else if (op === 'lw' || op === 'sw') {
        need(2);
        const mm = /^(-?\w*)\s*\(\s*(x\d+)\s*\)$/i.exec(a[1]);
        if (!mm) throw new Error(`Línea ${ln}: se espera ${op} x1, 0(x2)`);
        I.imm = mm[1] === '' ? 0 : parseImm(mm[1], ln); I.rs1 = parseReg(mm[2], ln);
        if (op === 'lw') { I.rd = parseReg(a[0], ln); I.uses = [I.rs1]; I.writes = true; }
        else { I.rs2 = parseReg(a[0], ln); I.uses = [I.rs1, I.rs2]; }
      } else if (BR[op]) {
        need(3); I.rs1 = parseReg(a[0], ln); I.rs2 = parseReg(a[1], ln); I.uses = [I.rs1, I.rs2];
        pending.push([I, a[2]]);
      } else if (op === 'nop') {
        need(0);
      } else {
        throw new Error(`Línea ${ln}: instrucción desconocida «${op}». Se admiten add, sub, and, or, xor, slt, addi, lw, sw, beq, bne y nop`);
      }
      if (I.writes && I.rd === 0) I.writes = false; // x0 no se escribe
      I.uses = I.uses.filter(r => r !== 0);
      I.text = op === 'nop' ? 'nop' : `${op} ${a.join(', ')}`;
      ins.push(I);
    });
    pending.forEach(([I, lab]) => {
      if (labels[lab] === undefined) throw new Error(`Línea ${I.ln}: no existe la etiqueta «${lab}»`);
      I.target = labels[lab] * 4; I.labelT = lab;
    });
    Object.keys(labels).forEach(l => { const k = labels[l]; if (ins[k]) ins[k].label = l; });
    if (!ins.length) throw new Error('El programa no tiene instrucciones');
    return { ins, init, mem };
  }

  const isMemOp = I => I.op === 'lw' || I.op === 'sw';
  const isBranch = I => !!BR[I.op];
  const name = I => (I.label ? I.label + ': ' : '') + I.text;

  // opts: {mem:'VN'|'H', fwd:bool, br:'EX'|'ID', pred:'NT'|'BTB', maxCycles}
  function simulate(prog, opts) {
    const o = Object.assign({ mem: 'H', fwd: false, br: 'EX', pred: 'NT', maxCycles: 120 }, opts);
    const btb = {}; // BTB de 1 bit: pc del salto -> se tomó la última vez
    const R = new Array(32).fill(0), M = {};
    Object.entries(prog.init).forEach(([k, v]) => { R[k] = v | 0; });
    for (let a = 0; a < 64; a += 4) M[a] = 0;
    Object.entries(prog.mem).forEach(([k, v]) => { M[k] = v | 0; });
    const vis = R.slice(), visM = Object.assign({}, M);
    const rows = []; // instancias dinámicas: {I, cells:{c:label}, fate}
    const cyc = [];  // cyc[c] = {occ, events, regs, mem, fwd:[], struct, flushed:[]}
    let pc = 0, pendingRow = null;
    const BUB = -1;
    let s = { IF: null, ID: null, EX: null, MEM: null, WB: null };
    const stats = { bubblesData: 0, struct: 0, flushed: 0, retired: 0, fwd: 0, branches: 0, mispred: 0, bpHit: 0 };

    const fetch = () => {
      const k = pc / 4;
      if (k < 0 || k >= prog.ins.length || pc % 4) return null;
      let r = pendingRow;
      if (r === null || rows[r].I !== prog.ins[k]) r = newRow(prog.ins[k]);
      pendingRow = null;
      const I = prog.ins[k];
      pc += 4;
      rows[r].predT = false;
      if (o.pred === 'BTB' && isBranch(I) && btb[I.pc]) { rows[r].predT = true; pc = I.target; }
      return r;
    };
    const newRow = I => { rows.push({ I, cells: {}, fate: 'ok', vals: {} }); return rows.length - 1; };
    const live = x => x !== null && x !== BUB;

    function exec(r) { // ejecución funcional al entrar en EX (en orden)
      const row = rows[r], I = row.I;
      const a = R[I.rs1] | 0, b = R[I.rs2] | 0;
      let v;
      row.a = a; row.b = b;
      switch (I.op) {
        case 'add': v = a + b; break; case 'sub': v = a - b; break;
        case 'and': v = a & b; break; case 'or': v = a | b; break; case 'xor': v = a ^ b; break;
        case 'slt': v = a < b ? 1 : 0; break; case 'addi': v = a + I.imm; break;
        case 'lw': { const ad = a + I.imm; row.addr = ad; v = M[ad] | 0; break; }
        case 'sw': { const ad = a + I.imm; row.addr = ad; M[ad] = b; row.store = b; break; }
        case 'beq': row.taken = a === b; break; case 'bne': row.taken = a !== b; break;
      }
      if (I.writes) { v = v | 0; R[I.rd] = v; row.val = v; }
    }
    const branchTaken = r => { const I = rows[r].I, a = R[I.rs1] | 0, b = R[I.rs2] | 0; return I.op === 'beq' ? a === b : a !== b; };

    // ¿la instrucción en ID puede pasar a EX al final del ciclo? (s = ocupación en el ciclo actual)
    function hazard(r) {
      const I = rows[r].I;
      const needID = isBranch(I) && o.br === 'ID';
      const out = { ok: true, waits: [], fwds: [] };
      I.uses.forEach(reg => {
        let P = null, st = null;
        for (const k of ['EX', 'MEM', 'WB']) { const x = s[k]; if (live(x) && rows[x].I.writes && rows[x].I.rd === reg) { P = x; st = k; break; } }
        if (P === null) return;
        const load = rows[P].I.op === 'lw';
        let ok;
        if (!o.fwd) ok = st === 'WB';
        else if (!needID) ok = load ? st !== 'EX' : true;
        else ok = load ? st === 'WB' : st !== 'EX';
        if (!ok) { out.ok = false; out.waits.push({ reg, P, st, load }); }
        else if (st !== 'WB') out.fwds.push({ reg, P, st });
      });
      return out;
    }

    const nextTxt = I => { const k = I.pc / 4 + 1; return k < prog.ins.length ? prog.ins[k].text : 'el final del programa'; };
    // resolución de un salto: devuelve {flushed, redirect} y deja el aviso en tr
    function resolve(r, where, younger, tr) {
      const I = rows[r].I, tk = !!rows[r].taken, pT = !!rows[r].predT;
      stats.branches++;
      if (o.pred === 'BTB') btb[I.pc] = tk;
      if (tk === pT) {
        if (tk) { stats.bpHit++; tr.push({ t: 'bp', txt: `${I.text} se resolvió en ${where}: el salto se toma y el BTB lo había predicho. Ya se estaba captando «${I.labelT}»: no se pierde ningún ciclo` }); }
        else if (o.pred === 'BTB') tr.push({ t: 'bp', txt: `${I.text} se resolvió en ${where}: el salto no se toma, como se predijo. Se sigue sin perder ciclos` });
        return { flushed: [], redirect: null };
      }
      stats.mispred++;
      const flushed = younger.filter(live);
      const list = flushed.map(x => rows[x].I.text).join(' y ');
      const anula = flushed.length ? (flushed.length > 1 ? 'Se anulan ' : 'Se anula ') + list + (flushed.length > 1 ? ', que ya habían entrado al cauce' : ', que ya había entrado al cauce') : 'No hay nada que anular';
      let txt;
      if (tk && o.pred === 'NT') txt = `${I.text} se resolvió en ${where}: el salto se toma. ${anula}, y se capta el destino «${I.labelT}»`;
      else if (tk) txt = `${I.text} se resolvió en ${where}: el salto se toma, pero el BTB predijo que no. ${anula}, y se capta el destino «${I.labelT}»`;
      else txt = `${I.text} se resolvió en ${where}: el salto no se toma, pero el BTB predijo que sí. ${anula}, y se sigue con ${nextTxt(I)}`;
      tr.push({ t: 'ctl', txt });
      return { flushed, redirect: tk ? I.target : I.pc + 4 };
    }

    let c = 1;
    // ciclo 1: captar la primera
    s.IF = fetch();
    const prevStage = {};
    while (c <= o.maxCycles) {
      const ev = [];
      const tr = [];
      const rec = { occ: Object.assign({}, s), events: ev, tr, fwd: [], struct: false, flushed: [], stall: null, fwdID: [], btb: Object.assign({}, btb) };
      // celdas
      STAGES.forEach(st => {
        const x = s[st];
        if (!live(x)) return;
        const stalled = prevStage[x] && prevStage[x].st === st;
        rows[x].cells[c] = stalled ? `(${st})` : st;
        prevStage[x] = { st, c };
      });
      if (pendingRow !== null) rows[pendingRow].cells[c] = '--';
      // WB: escribe el banco de registros (1.ª mitad)
      if (live(s.WB)) {
        const row = rows[s.WB];
        if (row.I.writes) { vis[row.I.rd] = row.val; ev.push({ t: 'wb', txt: `${row.I.text} escribe x${row.I.rd} = ${row.val}` }); }
        stats.retired++; row.done = c;
      }
      if (live(s.MEM) && rows[s.MEM].I.op === 'sw') { const row = rows[s.MEM]; visM[row.addr] = row.store; }
      rec.regs = vis.slice(); rec.mem = Object.assign({}, visM);
      cyc[c] = rec;

      // --- transición al ciclo c+1
      const n = { IF: null, ID: null, EX: null, MEM: null, WB: null };
      n.WB = live(s.MEM) ? s.MEM : null;
      n.MEM = live(s.EX) ? s.EX : null;
      const ex = live(s.EX) ? s.EX : null;
      const resEX = ex !== null && isBranch(rows[ex].I) && o.br === 'EX' ? resolve(ex, 'EX', [s.ID, s.IF], tr) : null;
      const flushEX = !!(resEX && resEX.redirect !== null);
      const id = live(s.ID) ? s.ID : null;
      const hz = id !== null ? hazard(id) : { ok: true, waits: [], fwds: [] };
      let fetchAllowed = false, redirect = null, flushed = [];
      if (flushEX) {
        flushed = resEX.flushed;
        redirect = resEX.redirect;
        n.EX = null; n.ID = null; n.IF = null; fetchAllowed = true;
      } else if (id === null || hz.ok) {
        n.EX = id;
        if (id !== null) {
          const toID = isBranch(rows[id].I) && o.br === 'ID';
          if (hz.fwds.length && o.fwd) hz.fwds.forEach(f => {
            if (toID) { // el salto compara en ID: el dato llega desde EX/MEM en este mismo ciclo
              ev.push({ t: 'fwd', txt: `Adelantamiento a ID: x${f.reg} pasa de ${rows[f.P].I.text} (ya guardado en EX/MEM) al comparador del salto ${rows[id].I.text}` });
              stats.fwd++; rec.fwdID.push({ reg: f.reg, P: f.P }); return;
            }
            tr.push({ t: 'fwd', txt: `Adelantamiento: x${f.reg} pasa de ${rows[f.P].I.text} a la ALU de ${rows[id].I.text}, sin esperar a WB` });
            stats.fwd++;
            rows[id].fwdFrom = rows[id].fwdFrom || []; rows[id].fwdFrom.push({ reg: f.reg, P: f.P });
          });
          if (isBranch(rows[id].I) && o.br === 'ID') {
            rows[id].taken = branchTaken(id);
            const rs = resolve(id, 'ID', [s.IF], tr);
            flushed = rs.flushed; redirect = rs.redirect;
          }
        }
        if (redirect !== null) { n.ID = null; n.IF = null; }
        else { n.ID = live(s.IF) ? s.IF : null; n.IF = null; }
        fetchAllowed = true;
      } else {
        // detención por riesgo de datos
        n.EX = BUB; n.ID = id; n.IF = live(s.IF) ? s.IF : null;
        fetchAllowed = !live(s.IF);
        stats.bubblesData++;
        hz.waits.forEach(w => {
          const P = rows[w.P].I.text, C = rows[id].I.text;
          const why = !o.fwd ? `${P} recién lo escribe en WB` : w.load ? `${P} recién trae el dato de memoria al final de MEM` : `${P} todavía no lo calculó`;
          tr.push({ t: 'data', txt: `${w.load && o.fwd ? 'Riesgo de carga-uso' : 'Riesgo de datos'}: ${C} necesita x${w.reg} y ${why}. ${C} se queda en ID y entra una burbuja` });
        });
        rec.stall = { r: id, waits: hz.waits };
      }
      if (n.EX !== null && n.EX !== BUB) exec(n.EX);
      if (flushed.length) {
        flushed.forEach(x => { rows[x].fate = 'flushed'; rows[x].flushAt = c + 1; });
        stats.flushed += flushed.length;
        rec.flushed = flushed;
        pendingRow = null;
      }
      if (redirect !== null) pc = redirect;
      // riesgo estructural: memoria única (Von Neumann) usada por MEM
      let blocked = false;
      if (fetchAllowed && o.mem === 'VN' && live(n.MEM) && isMemOp(rows[n.MEM].I)) {
        blocked = true; stats.struct++;
        const k = pc / 4;
        if (k >= 0 && k < prog.ins.length) {
          tr.push({ t: 'struct', txt: `Riesgo estructural: ${rows[n.MEM].I.text} usa la memoria en MEM, así que ${prog.ins[k].text} no puede captarse en IF (hay una sola memoria)` });
          rec.structNext = true;
        }
      }
      if (fetchAllowed && !blocked) n.IF = fetch();
      else {
        const k = pc / 4;
        if (k >= 0 && k < prog.ins.length && (pc % 4) === 0) {
          if (pendingRow === null || rows[pendingRow].I !== prog.ins[k]) pendingRow = newRow(prog.ins[k]);
        } else pendingRow = null;
      }
      const empty = STAGES.every(st => !live(n[st]));
      if (empty && pendingRow === null) break;
      s = n; c++;
    }
    // los avisos de cada transición se muestran en el ciclo siguiente, donde se ve el efecto
    for (let k = cyc.length - 1; k >= 1; k--) { const nx = cyc[k + 1]; if (nx) nx.events = cyc[k].tr.concat(nx.events); if (cyc[k + 1]) { cyc[k + 1].structNow = !!cyc[k].structNext; cyc[k + 1].stallNow = cyc[k].stall; cyc[k + 1].flushNow = cyc[k].flushed; } }
    // marcar anuladas
    rows.forEach(r => { if (r.fate === 'flushed') r.cells[r.flushAt] = '✗'; });
    // filas que nunca se captaron (solo "--") se descartan
    const keep = rows.map(r => Object.values(r.cells).some(v => v !== '--'));
    const remap = {}; const outRows = [];
    rows.forEach((r, i) => { if (keep[i]) { remap[i] = outRows.length; outRows.push(r); } });
    cyc.forEach(rec => { if (!rec) return; STAGES.forEach(st => { const x = rec.occ[st]; if (x !== null && x !== BUB) rec.occ[st] = remap[x] ?? null; }); rec.flushed = rec.flushed.map(x => remap[x]); rec.fwdID = rec.fwdID.map(f => Object.assign({}, f, { P: remap[f.P] })); if (rec.stall) { rec.stall.r = remap[rec.stall.r]; rec.stall.waits = rec.stall.waits.map(w => Object.assign({}, w, { P: remap[w.P] })); } });
    outRows.forEach(r => { if (r.fwdFrom) r.fwdFrom.forEach(f => { f.P = remap[f.P]; }); });
    const total = cyc.length - 1;
    const ideal = stats.retired + 4;
    return { rows: outRows, cyc, total, stats, ideal, opts: o, regs: R, mem: M, truncated: c > o.maxCycles };
  }

  const api = { assemble, simulate, STAGES, name, isMemOp, isBranch, BUB: -1 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RVPipe = api;
})(this);
