/* Simulador de segmentación RISC-V (cauce de 5 etapas)
   Motor: ensamblador mínimo + simulación ciclo a ciclo.
   Convenciones del Práctico 5:
   - Cada etapa dura 1 ciclo; se capta como máximo 1 instrucción por ciclo, en orden.
   - El banco de registros se escribe en la 1.ª mitad del ciclo (WB) y se lee en la 2.ª (ID).
   - Dos instrucciones no pueden estar en la misma etapa; si una se detiene, las de atrás también.
   - Burbuja: "(ID)" = sigue en ID sin avanzar. "--" = todavía no pudo ser captada.
   - Saltos: se predice "no tomado" (o se usa un BTB de 1 bit); se resuelven al final de EX (o en ID).
   - mul tarda 2 ciclos en EX; div y rem, 4. Hay una sola unidad para ellas.
   - jal y jalr (y sus formas cortas j, call y ret) saltan siempre y guardan la dirección de vuelta (PC + 4) en rd.
     Se resuelven donde se resuelven los saltos; el BTB recuerda también a dónde saltó cada uno.
   - Fuera de orden (opts.ooo): se decodifica 1 por ciclo, en orden, a una ventana de hasta 8 instrucciones;
     cada ciclo entra a EX la más vieja que esté lista en cada unidad (una ALU y una de multiplicar y dividir);
     los resultados se guardan (WB) en el orden del programa, hasta 2 por ciclo.
   - Superescalar (opts.ss): 2 vías, en orden; se captan, decodifican, ejecutan y guardan hasta 2 por ciclo.
     Vía A: ALU, memoria y saltos. Vía B: ALU y la unidad de multiplicar y dividir.
     Dos instrucciones que dependen entre sí no entran juntas a EX. */
(function (root) {
  'use strict';
  const STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'];
  const R3 = { add: 1, sub: 1, and: 1, or: 1, xor: 1, slt: 1, mul: 1, div: 1, rem: 1 };
  const LAT = { mul: 2, div: 4, rem: 4 }; // ciclos en EX (las demás, 1)
  const lat = I => LAT[I.op] || 1;
  const ROB = 8, WIDTH = 2; // fuera de orden: ventana y resultados guardados por ciclo
  const BR = { beq: 1, bne: 1, jal: 1, jalr: 1 };
  // nombres de los registros según la convención de llamadas de RISC-V
  const ABI = { zero: 0, ra: 1, sp: 2, gp: 3, tp: 4, t0: 5, t1: 6, t2: 7, s0: 8, fp: 8, s1: 9 };
  for (let i = 0; i < 8; i++) ABI['a' + i] = 10 + i;
  for (let i = 2; i < 12; i++) ABI['s' + i] = 16 + i;
  for (let i = 3; i < 7; i++) ABI['t' + i] = 25 + i;
  const ABINAME = {}; Object.entries(ABI).forEach(([k, v]) => { if (k !== 'fp' && ABINAME[v] === undefined) ABINAME[v] = k; });

  function parseReg(t, ln) {
    const s = t.trim().toLowerCase();
    if (ABI[s] !== undefined) return ABI[s];
    const m = /^x([0-9]|[12][0-9]|3[01])$/.exec(s);
    if (!m) throw new Error(`Línea ${ln}: registro inválido «${t.trim()}» (usá x0 a x31, o nombres como ra, sp y a0)`);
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
          if ((m = /^mem\[(\w+)\]=(-?\w+)$/i.exec(tok))) mem[parseImm(m[1], ln)] = parseImm(m[2], ln);
          else if ((m = /^(\w+)=(-?\w+)$/i.exec(tok))) init[parseReg(m[1], ln)] = parseImm(m[2], ln);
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
        const mm = /^(-?\w*)\s*\(\s*(\w+)\s*\)$/i.exec(a[1]);
        if (!mm) throw new Error(`Línea ${ln}: se espera ${op} x1, 0(x2)`);
        I.imm = mm[1] === '' ? 0 : parseImm(mm[1], ln); I.rs1 = parseReg(mm[2], ln);
        if (op === 'lw') { I.rd = parseReg(a[0], ln); I.uses = [I.rs1]; I.writes = true; }
        else { I.rs2 = parseReg(a[0], ln); I.uses = [I.rs1, I.rs2]; }
      } else if (op === 'beq' || op === 'bne') {
        need(3); I.rs1 = parseReg(a[0], ln); I.rs2 = parseReg(a[1], ln); I.uses = [I.rs1, I.rs2];
        pending.push([I, a[2]]);
      } else if (op === 'jal' || op === 'j' || op === 'call') {
        // jal rd, destino · jal destino (rd = ra) · call destino (rd = ra) · j destino (rd = x0)
        let lab;
        if (op === 'j') { need(1); I.rd = 0; lab = a[0]; }
        else if (op === 'call' || a.length === 1) { need(1); I.rd = 1; lab = a[0]; }
        else { need(2); I.rd = parseReg(a[0], ln); lab = a[1]; }
        I.op = 'jal'; I.writes = true;
        pending.push([I, lab]);
      } else if (op === 'jalr' || op === 'ret') {
        // jalr rd, imm(rs1) · jalr rd, rs1, imm · jalr rs1 (rd = ra) · ret = jalr x0, 0(ra)
        if (op === 'ret') { need(0); I.rd = 0; I.rs1 = 1; }
        else if (a.length === 1) { I.rd = 1; I.rs1 = parseReg(a[0], ln); }
        else if (a.length === 2) {
          const mm = /^(-?\w*)\s*\(\s*(\w+)\s*\)$/i.exec(a[1]);
          if (!mm) throw new Error(`Línea ${ln}: se espera jalr ra, 0(x5)`);
          I.rd = parseReg(a[0], ln); I.imm = mm[1] === '' ? 0 : parseImm(mm[1], ln); I.rs1 = parseReg(mm[2], ln);
        } else { need(3); I.rd = parseReg(a[0], ln); I.rs1 = parseReg(a[1], ln); I.imm = parseImm(a[2], ln); }
        I.op = 'jalr'; I.writes = true; I.uses = [I.rs1];
      } else if (op === 'nop') {
        need(0);
      } else {
        throw new Error(`Línea ${ln}: instrucción desconocida «${op}». Se admiten add, sub, and, or, xor, slt, mul, div, rem, addi, lw, sw, beq, bne, jal, jalr, j, call, ret y nop`);
      }
      if (I.writes && I.rd === 0) I.writes = false; // x0 no se escribe
      I.uses = I.uses.filter(r => r !== 0);
      I.text = op === 'nop' || op === 'ret' ? op : `${op} ${a.join(', ')}`;
      ins.push(I);
    });
    pending.forEach(([I, lab]) => {
      if (labels[lab] === undefined) throw new Error(`Línea ${I.ln}: no existe la etiqueta «${lab}»`);
      I.target = labels[lab] * 4; I.labelT = lab;
    });
    const labelAt = {};
    Object.keys(labels).forEach(l => { const k = labels[l]; if (ins[k]) ins[k].label = l; labelAt[k * 4] = l; });
    if (!ins.length) throw new Error('El programa no tiene instrucciones');
    return { ins, init, mem, labelAt };
  }

  // resultado de una operación de la ALU o de la unidad de multiplicar y dividir (como RISC-V: div por 0 da -1)
  function alu(op, a, b, imm) {
    switch (op) {
      case 'add': return a + b; case 'sub': return a - b;
      case 'and': return a & b; case 'or': return a | b; case 'xor': return a ^ b;
      case 'slt': return a < b ? 1 : 0; case 'addi': return a + imm;
      case 'mul': return Math.imul(a, b);
      case 'div': return b === 0 ? -1 : (a === -2147483648 && b === -1) ? a : (a / b) | 0;
      case 'rem': return b === 0 ? a : (a === -2147483648 && b === -1) ? 0 : a % b;
    }
    return 0;
  }
  const isMemOp = I => I.op === 'lw' || I.op === 'sw';
  const isBranch = I => !!BR[I.op];
  const isJump = I => I.op === 'jal' || I.op === 'jalr';
  const regLabel = r => (r && ABINAME[r] ? `x${r} (${ABINAME[r]})` : `x${r}`);
  const hex = n => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(2, '0');
  // a dónde va un salto: la etiqueta, o la instrucción que está en esa dirección
  const dest = (prog, a) => {
    if (prog.labelAt && prog.labelAt[a] !== undefined) return `«${prog.labelAt[a]}»`;
    const k = a / 4;
    return k >= 0 && k < prog.ins.length && a % 4 === 0 ? `«${prog.ins[k].text}» (${hex(a)})` : `${hex(a)}, fuera del programa`;
  };
  // taken y destino de un salto, con los valores de sus registros
  const jumpOf = (I, a, b) => ({
    taken: I.op === 'beq' ? a === b : I.op === 'bne' ? a !== b : true,
    tgt: I.op === 'jalr' ? ((a + I.imm) & ~1) : I.target,
  });
  const name = I => (I.label ? I.label + ': ' : '') + I.text;

  // aviso de un salto mal predicho
  const mkCtlTxt = (prog, nextTxt) => (I, where, tk, pT, tgt, pTgt, anula, o) => {
    const D = dest(prog, tgt), head = `${I.text} se resolvió en ${where}: `;
    if (tk && pT) return head + `salta a ${D}, pero el BTB predijo ${dest(prog, pTgt)}. ${anula}, y se capta ${D}`;
    if (tk && I.op === 'jalr') return head + `salta a la dirección que tiene ${regLabel(I.rs1)}: ${D}. ${anula}, y se capta ${D}`;
    if (tk && isJump(I)) return head + `salta siempre, a ${D}${I.writes ? ` (y guarda la vuelta, ${hex(I.pc + 4)}, en ${regLabel(I.rd)})` : ''}. ${anula}, y se capta ${D}`;
    if (tk && o.pred === 'NT') return head + `el salto se toma. ${anula}, y se capta el destino ${D}`;
    if (tk) return head + `el salto se toma, pero el BTB predijo que no. ${anula}, y se capta el destino ${D}`;
    return head + `el salto no se toma, pero el BTB predijo que sí. ${anula}, y se sigue con ${nextTxt(I)}`;
  };

  // opts: {mem:'VN'|'H', fwd:bool, br:'EX'|'ID', pred:'NT'|'BTB', maxCycles}
  function simulate(prog, opts) {
    const o = Object.assign({ mem: 'H', fwd: false, br: 'EX', pred: 'NT', ooo: false, ss: false, maxCycles: 120 }, opts);
    if (o.ss) return simulateSS(prog, Object.assign(o, { br: 'EX', ooo: false }));
    if (o.ooo) return simulateOOO(prog, Object.assign(o, { br: 'EX' }));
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
    const stats = { bubblesData: 0, struct: 0, flushed: 0, retired: 0, fwd: 0, branches: 0, mispred: 0, bpHit: 0, busy: 0, passed: 0 };

    const fetch = () => {
      const k = pc / 4;
      if (k < 0 || k >= prog.ins.length || pc % 4) return null;
      let r = pendingRow;
      if (r === null || rows[r].I !== prog.ins[k]) r = newRow(prog.ins[k]);
      pendingRow = null;
      const I = prog.ins[k];
      pc += 4;
      rows[r].predT = false;
      if (o.pred === 'BTB' && isBranch(I) && typeof btb[I.pc] === 'number') { rows[r].predT = true; rows[r].predTgt = btb[I.pc]; pc = btb[I.pc]; }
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
        default: v = alu(I.op, a, b, I.imm); break;
        case 'lw': { const ad = a + I.imm; row.addr = ad; v = M[ad] | 0; break; }
        case 'sw': { const ad = a + I.imm; row.addr = ad; M[ad] = b; row.store = b; break; }
        case 'beq': case 'bne': case 'jal': case 'jalr': {
          const j = jumpOf(I, a, b); row.taken = j.taken; row.tgt = j.tgt; v = I.pc + 4; break;
        }
      }
      if (I.writes) { v = v | 0; R[I.rd] = v; row.val = v; }
    }
    const branchJump = r => { const I = rows[r].I; return jumpOf(I, R[I.rs1] | 0, R[I.rs2] | 0); };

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
    const ctlTxt = mkCtlTxt(prog, nextTxt);
    // resolución de un salto: devuelve {flushed, redirect} y deja el aviso en tr
    function resolve(r, where, younger, tr) {
      const I = rows[r].I, tk = !!rows[r].taken, pT = !!rows[r].predT, tgt = rows[r].tgt, pTgt = rows[r].predTgt;
      const D = dest(prog, tgt);
      stats.branches++;
      if (o.pred === 'BTB') btb[I.pc] = tk ? tgt : false;
      if (tk === pT && (!tk || pTgt === tgt)) {
        if (tk) { stats.bpHit++; tr.push({ t: 'bp', txt: `${I.text} se resolvió en ${where}: ${isJump(I) ? 'salta a ' + D : 'el salto se toma'} y el BTB lo había predicho. Ya se estaba captando ${D}: no se pierde ningún ciclo` }); }
        else if (o.pred === 'BTB') tr.push({ t: 'bp', txt: `${I.text} se resolvió en ${where}: el salto no se toma, como se predijo. Se sigue sin perder ciclos` });
        return { flushed: [], redirect: null };
      }
      stats.mispred++;
      const flushed = younger.filter(live);
      const list = flushed.map(x => rows[x].I.text).join(' y ');
      const anula = flushed.length ? (flushed.length > 1 ? 'Se anulan ' : 'Se anula ') + list + (flushed.length > 1 ? ', que ya habían entrado al cauce' : ', que ya había entrado al cauce') : 'No hay nada que anular';
      tr.push({ t: 'ctl', txt: ctlTxt(I, where, tk, pT, tgt, pTgt, anula, o) });
      return { flushed, redirect: tk ? tgt : I.pc + 4 };
    }

    let c = 1;
    // ciclo 1: captar la primera
    s.IF = fetch();
    const prevStage = {};
    while (c <= o.maxCycles) {
      const ev = [];
      const tr = [];
      const rec = { occ: Object.assign({}, s), events: ev, tr, fwd: [], struct: false, flushed: [], stall: null, busy: null, fwdID: [], btb: Object.assign({}, btb) };
      // celdas (en EX, una operación larga sigue en EX: no es una burbuja)
      STAGES.forEach(st => {
        const x = s[st];
        if (!live(x)) return;
        if (st === 'EX') { const row = rows[x]; row.exN = (row.exN || 0) + 1; (row.exAt = row.exAt || {})[c] = row.exN; row.cells[c] = 'EX'; }
        else rows[x].cells[c] = prevStage[x] && prevStage[x].st === st ? `(${st})` : st;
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
      let fetchAllowed = false, redirect = null, flushed = [];
      const exr = live(s.EX) ? rows[s.EX] : null;
      const busy = !!(exr && exr.exN < lat(exr.I));
      if (busy) { // operación larga: sigue en EX y todo lo de atrás espera
        n.EX = s.EX; n.MEM = null;
        const id = live(s.ID) ? s.ID : null;
        if (id !== null) {
          n.ID = id; n.IF = live(s.IF) ? s.IF : null; fetchAllowed = !live(s.IF);
          stats.busy++;
          tr.push({ t: 'busy', txt: `${exr.I.text} sigue en EX (ciclo ${exr.exN + 1} de ${lat(exr.I)}): ${rows[id].I.text} espera en ID, porque EX está ocupada` });
          rec.busy = { r: id, P: s.EX };
        } else { n.ID = live(s.IF) ? s.IF : null; fetchAllowed = true; }
      } else {
      n.MEM = live(s.EX) ? s.EX : null;
      const ex = live(s.EX) ? s.EX : null;
      const resEX = ex !== null && isBranch(rows[ex].I) && o.br === 'EX' ? resolve(ex, 'EX', [s.ID, s.IF], tr) : null;
      const flushEX = !!(resEX && resEX.redirect !== null);
      const id = live(s.ID) ? s.ID : null;
      const hz = id !== null ? hazard(id) : { ok: true, waits: [], fwds: [] };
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
            Object.assign(rows[id], branchJump(id));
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
      }
      if (!busy && n.EX !== null && n.EX !== BUB) exec(n.EX);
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
    for (let k = cyc.length - 1; k >= 1; k--) { const nx = cyc[k + 1]; if (nx) nx.events = cyc[k].tr.concat(nx.events); if (cyc[k + 1]) { cyc[k + 1].structNow = !!cyc[k].structNext; cyc[k + 1].stallNow = cyc[k].stall; cyc[k + 1].busyNow = cyc[k].busy; cyc[k + 1].flushNow = cyc[k].flushed; } }
    // marcar anuladas
    rows.forEach(r => { if (r.fate === 'flushed') r.cells[r.flushAt] = '✗'; });
    // filas que nunca se captaron (solo "--") se descartan
    const keep = rows.map(r => Object.values(r.cells).some(v => v !== '--'));
    const remap = {}; const outRows = [];
    rows.forEach((r, i) => { if (keep[i]) { remap[i] = outRows.length; outRows.push(r); } });
    cyc.forEach(rec => { if (!rec) return; STAGES.forEach(st => { const x = rec.occ[st]; if (x !== null && x !== BUB) rec.occ[st] = remap[x] ?? null; }); rec.flushed = rec.flushed.map(x => remap[x]); rec.fwdID = rec.fwdID.map(f => Object.assign({}, f, { P: remap[f.P] })); if (rec.stall) { rec.stall.r = remap[rec.stall.r]; rec.stall.waits = rec.stall.waits.map(w => Object.assign({}, w, { P: remap[w.P] })); } if (rec.busy) rec.busy = { r: remap[rec.busy.r], P: remap[rec.busy.P] }; });
    outRows.forEach(r => { if (r.fwdFrom) r.fwdFrom.forEach(f => { f.P = remap[f.P]; }); });
    const total = cyc.length - 1;
    const ideal = stats.retired + 4;
    return { rows: outRows, cyc, total, stats, ideal, opts: o, regs: R, mem: M, truncated: c > o.maxCycles };
  }

  // ---- Fuera de orden: ventana + guardado en orden (un modelo simple de lo que hace un ROB) ----
  function simulateOOO(prog, o) {
    const btb = {};
    const R = new Array(32).fill(0), M = {};
    Object.entries(prog.init).forEach(([k, v]) => { R[k] = v | 0; });
    for (let a = 0; a < 64; a += 4) M[a] = 0;
    Object.entries(prog.mem).forEach(([k, v]) => { M[k] = v | 0; });
    const rows = [], cyc = [];
    const stats = { bubblesData: 0, struct: 0, flushed: 0, retired: 0, fwd: 0, branches: 0, mispred: 0, bpHit: 0, busy: 0, passed: 0 };
    let pc = 0, pend = null;
    const unitOf = I => (LAT[I.op] ? 'DIV' : 'ALU');
    const UN = { ALU: 'la ALU', DIV: 'la unidad de multiplicar y dividir' };
    const newRow = I => { const r = { I, cells: {}, fate: 'ok', st: null, why: {}, vals: {} }; rows.push(r); return r; };
    const fetch = () => {
      const k = pc / 4;
      if (k < 0 || k >= prog.ins.length || pc % 4) return null;
      const I = prog.ins[k];
      const r = pend && pend.I === I ? pend : newRow(I);
      pend = null; pc += 4; r.st = 'IF'; r.predT = false;
      if (o.pred === 'BTB' && isBranch(I) && typeof btb[I.pc] === 'number') { r.predT = true; r.predTgt = btb[I.pc]; pc = btb[I.pc]; }
      return r;
    };
    const inFlight = r => r.fate === 'ok' && r.st && r.st !== 'C';
    // el productor más reciente de reg anterior a r (o null)
    const producer = (r, reg) => {
      for (let i = rows.indexOf(r) - 1; i >= 0; i--) { const p = rows[i]; if (p.fate === 'ok' && p.st && p.I.writes && p.I.rd === reg) return p; }
      return null;
    };
    const nextTxt = I => { const k = I.pc / 4 + 1; return k < prog.ins.length ? prog.ins[k].text : 'el final del programa'; };
    const ctlTxt = mkCtlTxt(prog, nextTxt);
    fetch();
    let c = 1, ev = [];
    while (c <= o.maxCycles) {
      const rec = { events: ev, btb: Object.assign({}, btb), flushNow: [], ooo: { IF: [], ID: [], WIN: [], ALU: [], DIV: [], MEM: [], DONE: [], WB: [] } };
      ev = [];
      rows.forEach((r, i) => {
        if (r.fate === 'flushed') { if (r.flushAt === c) { r.cells[c] = '✗'; rec.flushNow.push(i); } return; }
        if (!r.st || r.st === 'C') return;
        let lab = r.st;
        if (r.st === 'IF' && r.prevSt === 'IF') lab = '(IF)';
        if (r.st === 'WIN' || r.st === 'DONE') lab = '···';
        if (r.st === 'EX') { r.exN = (r.exN || 0) + 1; (r.exAt = r.exAt || {})[c] = r.exN; }
        r.cells[c] = lab; r.prevSt = r.st;
        rec.ooo[r.st === 'EX' ? r.unit : r.st].push(i);
      });
      if (pend) pend.cells[c] = '--';
      // WB: se guarda en el banco de registros (y sw en la memoria), en orden
      rows.forEach(r => {
        if (r.fate !== 'ok' || r.st !== 'WB') return;
        if (r.I.writes) { R[r.I.rd] = r.val; rec.events.push({ t: 'wb', txt: `${r.I.text} escribe x${r.I.rd} = ${r.val}` }); }
        if (r.I.op === 'sw') { M[r.addr] = r.store; rec.events.push({ t: 'wb', txt: `${r.I.text} guarda mem[${r.addr}] = ${r.store}` }); }
        stats.retired++; r.done = c;
      });
      if (rec.ooo.WB.length > 1) rec.events.push({ t: 'wb', txt: `Se guardan ${rec.ooo.WB.length} resultados en el mismo ciclo, en el orden del programa` });
      rec.regs = R.slice(); rec.mem = Object.assign({}, M);
      const ifr = rows.findIndex(r => r.fate === 'ok' && r.st === 'IF'), idr = rows.findIndex(r => r.fate === 'ok' && r.st === 'ID');
      rec.occ = { IF: ifr < 0 ? null : ifr, ID: idr < 0 ? null : idr, EX: null, MEM: null, WB: null };
      cyc[c] = rec;

      // ---- transición al ciclo c+1
      const tr = ev;
      rows.forEach(r => { if (r.fate === 'ok' && r.st === 'WB') r.st = 'C'; });
      // 1) un salto que termina EX se resuelve
      let redirect = null;
      for (const r of rows) {
        if (!inFlight(r) || r.st !== 'EX' || r.exN < lat(r.I) || !isBranch(r.I) || r.resolved) continue;
        r.resolved = true; stats.branches++;
        const tk = !!r.taken, pT = !!r.predT, I = r.I, tgt = r.tgt, pTgt = r.predTgt;
        if (o.pred === 'BTB') btb[I.pc] = tk ? tgt : false;
        if (tk === pT && (!tk || pTgt === tgt)) {
          if (tk) { stats.bpHit++; tr.push({ t: 'bp', txt: `${I.text} se resolvió en EX: ${isJump(I) ? 'salta a ' + dest(prog, tgt) : 'el salto se toma'} y el BTB lo había predicho. No se pierde ningún ciclo` }); }
          else if (o.pred === 'BTB') tr.push({ t: 'bp', txt: `${I.text} se resolvió en EX: el salto no se toma, como se predijo` });
          continue;
        }
        stats.mispred++;
        const young = rows.slice(rows.indexOf(r) + 1).filter(inFlight);
        young.forEach(y => { y.fate = 'flushed'; y.flushAt = c + 1; });
        stats.flushed += young.length;
        const list = young.map(y => y.I.text).join(', ');
        const anula = young.length ? (young.length > 1 ? `Se anulan ${list}, que ya habían entrado` : `Se anula ${list}, que ya había entrado`) : 'No hay nada que anular';
        tr.push({ t: 'ctl', txt: ctlTxt(I, 'EX', tk, pT, tgt, pTgt, anula, o) });
        redirect = tk ? tgt : I.pc + 4; pend = null;
        break;
      }
      const live = rows.filter(inFlight);
      // 2) se guardan en orden, hasta WIDTH por ciclo, las que ya pasaron por MEM
      let nw = 0;
      for (const r of live) { if ((r.st === 'MEM' || r.st === 'DONE') && nw < WIDTH) { r.next = 'WB'; nw++; } else break; }
      live.forEach(r => {
        if (r.st === 'MEM' && !r.next) {
          r.next = 'DONE';
          const older = live.find(x => x !== r && rows.indexOf(x) < rows.indexOf(r) && x.next !== 'WB');
          if (older) tr.push({ t: 'ooo', txt: `${r.I.text} ya terminó, pero espera su turno: no se guarda antes que ${older.I.text}` });
        }
        if (r.st === 'EX') r.next = r.exN < lat(r.I) ? 'EX' : 'MEM';
      });
      // 3) entra a EX, en cada unidad, la más vieja que esté lista
      const taken = {};
      live.forEach(r => { if (r.st === 'EX' && r.next === 'EX') taken[r.unit] = r; });
      const busyDiv = taken.DIV || null;
      live.forEach(r => {
        if (r.st !== 'ID' && r.st !== 'WIN') return;
        const I = r.I, u = unitOf(I);
        let why = null, kind = 'data', from = [];
        for (const reg of I.uses) {
          const P = producer(r, reg);
          if (!P || P.st === 'C' || P.st === 'WB' && !P.next) { continue; }
          const done = P.st === 'MEM' || P.st === 'DONE' || P.st === 'WB' || P.st === 'C' || (P.st === 'EX' && P.exN >= lat(P.I) && P.I.op !== 'lw');
          const ok = o.fwd ? done : false;
          if (!ok) { why = `espera x${reg} de ${P.I.text}`; break; }
          from.push({ reg, P });
        }
        if (!why && I.op === 'lw') {
          const sw = live.find(x => x.I.op === 'sw' && rows.indexOf(x) < rows.indexOf(r));
          if (sw) why = `espera a que se guarde ${sw.I.text}, para no leer un dato viejo`;
        }
        if (!why && taken[u]) {
          kind = u === 'DIV' ? 'busy' : 'struct';
          why = taken[u] === busyDiv && u === 'DIV' ? `espera: ${UN.DIV} está ocupada con ${busyDiv.I.text}` : `espera: ${UN[u]} la usa ${taken[u].I.text}`;
        }
        if (why) {
          r.next = 'WIN'; r.why[c + 1] = why;
          if (r.lastWhy !== why) tr.push({ t: kind, txt: `${I.text} ${why}` });
          r.lastWhy = why;
          if (kind === 'busy') stats.busy++;
          return;
        }
        // entra a EX: lee sus operandos (del productor, si todavía no se guardó) y calcula
        taken[u] = r; r.next = 'EX'; r.unit = u; r.lastWhy = null;
        const val = reg => { const P = producer(r, reg); return P && P.st !== 'C' && !(P.st === 'WB' && !P.next) ? P.val | 0 : R[reg] | 0; };
        const a = val(I.rs1), b = val(I.rs2);
        r.a = a; r.b = b;
        if (I.op === 'lw') { r.addr = a + I.imm; r.val = M[r.addr] | 0; }
        else if (I.op === 'sw') { r.addr = a + I.imm; r.store = b; }
        else if (isBranch(I)) { Object.assign(r, jumpOf(I, a, b)); if (I.writes) r.val = I.pc + 4; }
        else if (I.writes) r.val = alu(I.op, a, b, I.imm) | 0;
        from.forEach(f => { stats.fwd++; tr.push({ t: 'fwd', txt: `Adelantamiento: x${f.reg} pasa de ${f.P.I.text} a ${UN[u]} para ${I.text}, sin esperar a que se guarde` }); });
        const older = live.find(x => rows.indexOf(x) < rows.indexOf(r) && (x.st === 'ID' || x.st === 'WIN') && x.next !== 'EX');
        if (older && !r.passed) { r.passed = true; stats.passed++; tr.push({ t: 'ooo', txt: `${I.text} se adelanta: entra en EX antes que ${older.I.text}, que todavía espera` }); }
      });
      // 4) IF → ID (si hay lugar en la ventana) y captación
      const ifRow = live.find(r => r.st === 'IF');
      const count = live.filter(r => r.st !== 'IF' && r.next !== 'C').length;
      let fetchAllowed = true;
      if (redirect !== null) { pc = redirect; }
      else if (ifRow) {
        if (count < ROB) ifRow.next = 'ID';
        else { ifRow.next = 'IF'; fetchAllowed = false; tr.push({ t: 'busy', txt: `La ventana está llena (${ROB} instrucciones): ${ifRow.I.text} espera en IF` }); }
      }
      live.forEach(r => { if (r.next) { r.st = r.next; delete r.next; } });
      if (fetchAllowed) {
        const memBusy = rows.some(r => inFlight(r) && r.st === 'MEM' && isMemOp(r.I));
        const k = pc / 4;
        if (o.mem === 'VN' && memBusy && k >= 0 && k < prog.ins.length) {
          stats.struct++;
          const m = rows.find(r => inFlight(r) && r.st === 'MEM' && isMemOp(r.I));
          tr.push({ t: 'struct', txt: `Riesgo estructural: ${m.I.text} usa la memoria en MEM, así que ${prog.ins[k].text} no puede captarse en IF (hay una sola memoria)` });
          if (!pend || pend.I !== prog.ins[k]) pend = newRow(prog.ins[k]);
          rec.structNext = true;
        } else fetch();
      }
      if (!rows.some(inFlight) && !pend) break;
      c++;
    }
    for (let k = 1; k < cyc.length - 1; k++) cyc[k + 1].structNow = !!cyc[k].structNext;
    // filas que solo tienen "--" se descartan
    const keep = rows.map(r => Object.values(r.cells).some(v => v !== '--'));
    const remap = {}, outRows = [];
    rows.forEach((r, i) => { if (keep[i]) { remap[i] = outRows.length; outRows.push(r); } });
    cyc.forEach(rec => {
      if (!rec) return;
      Object.keys(rec.ooo).forEach(k => { rec.ooo[k] = rec.ooo[k].map(x => remap[x]).filter(x => x !== undefined); });
      rec.flushNow = rec.flushNow.map(x => remap[x]).filter(x => x !== undefined);
      ['IF', 'ID'].forEach(k => { if (rec.occ[k] !== null) rec.occ[k] = remap[rec.occ[k]] ?? null; });
    });
    outRows.forEach(r => { if (r.fate === 'flushed') r.cells[r.flushAt] = '✗'; });
    const total = cyc.length - 1;
    return { rows: outRows, cyc, total, stats, ideal: stats.retired + 4, opts: o, regs: R, mem: M, truncated: c > o.maxCycles, ooo: true };
  }

  // superescalar de 2 vías, en orden: se captan, decodifican, ejecutan y guardan hasta 2 instrucciones por ciclo.
  // Vía A: ALU, memoria (lw, sw) y saltos. Vía B: ALU y la unidad de multiplicar y dividir.
  // Ninguna instrucción pasa a una etapa más adelantada que la de una instrucción anterior.
  function simulateSS(prog, o) {
    const btb = {};
    const R = new Array(32).fill(0), M = {};
    Object.entries(prog.init).forEach(([k, v]) => { R[k] = v | 0; });
    for (let a = 0; a < 64; a += 4) M[a] = 0;
    Object.entries(prog.mem).forEach(([k, v]) => { M[k] = v | 0; });
    const rows = [], cyc = [];
    const stats = { bubblesData: 0, struct: 0, flushed: 0, retired: 0, fwd: 0, branches: 0, mispred: 0, bpHit: 0, busy: 0, passed: 0, dual: 0 };
    const ORD = { IF: 0, ID: 1, EX: 2, MEM: 3, WB: 4, C: 5 };
    const SLOT = 2;
    const fitsA = I => !LAT[I.op], fitsB = I => !(isMemOp(I) || isBranch(I));
    const LANE = { A: 'la vía A', B: 'la vía B' };
    const needTxt = I => isMemOp(I) ? 'solo la vía A llega a la memoria' : isBranch(I) ? 'los saltos van por la vía A' : 'solo la vía B multiplica y divide';
    let pc = 0;
    const inFlight = r => r.fate === 'ok' && r.st && r.st !== 'C';
    const producer = (r, reg) => {
      for (let i = rows.indexOf(r) - 1; i >= 0; i--) { const p = rows[i]; if (p.fate === 'ok' && p.st && p.I.writes && p.I.rd === reg) return p; }
      return null;
    };
    const nextTxt = I => { const k = I.pc / 4 + 1; return k < prog.ins.length ? prog.ins[k].text : 'el final del programa'; };
    const ctlTxt = mkCtlTxt(prog, nextTxt);
    const inProg = () => pc % 4 === 0 && pc / 4 >= 0 && pc / 4 < prog.ins.length;
    // capta hasta llenar IF (2 lugares); un salto que el BTB predice tomado corta la captación de ese ciclo
    const fetch = n => {
      while (n-- > 0 && inProg()) {
        const I = prog.ins[pc / 4];
        const r = { I, cells: {}, fate: 'ok', st: 'IF', why: {}, exAt: {}, predT: false };
        rows.push(r); pc += 4;
        if (o.pred === 'BTB' && isBranch(I) && typeof btb[I.pc] === 'number') { r.predT = true; r.predTgt = btb[I.pc]; pc = btb[I.pc]; break; }
      }
    };
    fetch(SLOT);
    let c = 1, ev = [];
    while (c <= o.maxCycles) {
      const rec = { events: ev, btb: Object.assign({}, btb), flushNow: [], ooo: { IF: [], ID: [], WIN: [], ALU: [], DIV: [], MEM: [], DONE: [], WB: [] } };
      ev = [];
      rows.forEach((r, i) => {
        if (r.fate === 'flushed') { if (r.flushAt === c) { r.cells[c] = '✗'; rec.flushNow.push(i); } return; }
        if (!r.st || r.st === 'C') return;
        if (r.st === 'EX' && !r.stalled) { r.exN = (r.exN || 0) + 1; r.exAt[c] = r.exN; }
        r.cells[c] = r.stalled ? `(${r.st})` : r.st;
        rec.ooo[r.st === 'EX' ? (r.lane === 'A' ? 'ALU' : 'DIV') : r.st].push(i);
      });
      // MEM: lw lee y sw escribe la memoria de datos
      rows.forEach(r => {
        if (r.fate !== 'ok' || r.st !== 'MEM' || r.memDone) return;
        r.memDone = true;
        if (r.I.op === 'lw') r.val = M[r.addr] | 0;
        if (r.I.op === 'sw') M[r.addr] = r.store;
      });
      // WB: se escribe el banco de registros (en la primera mitad del ciclo)
      rows.forEach(r => {
        if (r.fate !== 'ok' || r.st !== 'WB') return;
        if (r.I.writes) { R[r.I.rd] = r.val; rec.events.push({ t: 'wb', txt: `${r.I.text} escribe x${r.I.rd} = ${r.val}` }); }
        stats.retired++; r.done = c;
      });
      if (rec.ooo.WB.length > 1) rec.events.push({ t: 'wb', txt: `Se guardan ${rec.ooo.WB.length} resultados en el mismo ciclo` });
      rec.regs = R.slice(); rec.mem = Object.assign({}, M);
      const firstAt = k => { const i = rows.findIndex(r => r.fate === 'ok' && r.st === k); return i < 0 ? null : i; };
      rec.occ = { IF: firstAt('IF'), ID: firstAt('ID'), EX: null, MEM: null, WB: null };
      cyc[c] = rec;

      // ---- transición al ciclo c+1
      const tr = ev;
      rows.forEach(r => { if (r.fate === 'ok' && r.st === 'WB') r.st = 'C'; });
      // 1) un salto que termina EX se resuelve
      let redirect = null;
      for (const r of rows) {
        if (!inFlight(r) || r.st !== 'EX' || r.exN < lat(r.I) || !isBranch(r.I) || r.resolved) continue;
        r.resolved = true; stats.branches++;
        const tk = !!r.taken, pT = !!r.predT, I = r.I, tgt = r.tgt, pTgt = r.predTgt;
        if (o.pred === 'BTB') btb[I.pc] = tk ? tgt : false;
        if (tk === pT && (!tk || pTgt === tgt)) {
          if (tk) { stats.bpHit++; tr.push({ t: 'bp', txt: `${I.text} se resolvió en EX: ${isJump(I) ? 'salta a ' + dest(prog, tgt) : 'el salto se toma'} y el BTB lo había predicho. No se pierde ningún ciclo` }); }
          else if (o.pred === 'BTB') tr.push({ t: 'bp', txt: `${I.text} se resolvió en EX: el salto no se toma, como se predijo` });
          continue;
        }
        stats.mispred++;
        const young = rows.slice(rows.indexOf(r) + 1).filter(inFlight);
        young.forEach(y => { y.fate = 'flushed'; y.flushAt = c + 1; });
        stats.flushed += young.length;
        const list = young.map(y => y.I.text).join(', ');
        const anula = young.length ? (young.length > 1 ? `Se anulan ${list}, que ya habían entrado` : `Se anula ${list}, que ya había entrado`) : 'No hay nada que anular';
        tr.push({ t: 'ctl', txt: ctlTxt(I, 'EX', tk, pT, tgt, pTgt, anula, o) });
        redirect = tk ? tgt : I.pc + 4;
        break;
      }
      // 2) cada instrucción avanza, de la más vieja a la más nueva
      const live = rows.filter(inFlight);
      const cnt = { IF: 0, ID: 0, EX: 0, MEM: 0, WB: 0 }, lane = { A: null, B: null };
      let minNext = ORD.C;
      const issued = [];
      for (const r of live) {
        const I = r.I, s = r.st;
        let t, why = null, kind = null;
        const from = [];
        if (s === 'MEM') t = 'WB';
        else if (s === 'EX') t = (r.exN || 0) < lat(I) ? 'EX' : 'MEM';
        else if (s === 'IF') t = 'ID';
        else {
          // ID → EX: en orden; ¿están sus datos?; ¿hay una vía libre que le sirva?
          t = 'EX';
          if (ORD.EX > minNext) { why = 'la instrucción de adelante no avanza'; kind = 'hold'; }
          if (!why) for (const reg of I.uses) {
            const P = producer(r, reg);
            if (!P || P.st === 'C') continue;
            const exDone = P.st === 'EX' && P.exN >= lat(P.I);
            const ok = o.fwd ? (P.st === 'MEM' || P.st === 'WB' || (exDone && P.I.op !== 'lw')) : P.st === 'WB';
            if (!ok) {
              kind = 'data';
              why = P.st === 'ID' ? `no puede entrar a EX junto con ${P.I.text}: necesita x${reg}, que esa todavía no calculó`
                : `espera x${reg} de ${P.I.text}`;
              break;
            }
            if (P.st !== 'WB') from.push({ reg, P });
          }
          let L = null;
          if (!why) {
            // si sirve para las dos, deja libre la vía que necesita la que viene detrás en ID
            const mate = live.find(x => x !== r && x.st === 'ID' && rows.indexOf(x) > rows.indexOf(r));
            const both = fitsA(I) && fitsB(I);
            const cand = both ? (mate && !fitsB(mate.I) ? ['B', 'A'] : ['A', 'B']) : fitsA(I) ? ['A'] : ['B'];
            L = cand.find(x => !lane[x]) || null;
            if (!L) {
              const x = lane[cand[0]];
              const long = x.st === 'EX' && (x.exN || 0) < lat(x.I);
              kind = long ? 'busy' : 'struct';
              why = long ? `espera: ${LANE[cand[0]]} está ocupada con ${x.I.text}`
                : `espera: ${LANE[cand[0]]} la usa ${x.I.text}${cand.length === 1 ? ' (' + needTxt(I) + ')' : ''}`;
            }
          }
          if (why) t = 'ID';
          else {
            r.lane = L; lane[L] = r; issued.push(r);
            const val = reg => { const P = producer(r, reg); return P && P.st !== 'C' ? P.val | 0 : R[reg] | 0; };
            const a = val(I.rs1), b = val(I.rs2);
            r.a = a; r.b = b;
            if (I.op === 'lw') r.addr = a + I.imm;
            else if (I.op === 'sw') { r.addr = a + I.imm; r.store = b; }
            else if (isBranch(I)) { Object.assign(r, jumpOf(I, a, b)); if (I.writes) r.val = I.pc + 4; }
            else if (I.writes) r.val = alu(I.op, a, b, I.imm) | 0;
            from.forEach(f => { stats.fwd++; tr.push({ t: 'fwd', txt: `Adelantamiento: x${f.reg} pasa de ${f.P.I.text} a ${LANE[L]} para ${I.text}, sin esperar a WB` }); });
          }
        }
        // en orden: ninguna queda más adelante que una anterior, y hay 2 lugares por etapa
        if (t !== s && t !== 'EX' && (ORD[t] > minNext || cnt[t] >= SLOT)) { t = s; why = 'la instrucción de adelante no avanza'; kind = 'hold'; }
        if (s === 'EX' && t === 'EX') lane[r.lane] = r;
        r.next = t; cnt[t]++;
        minNext = Math.min(minNext, ORD[t]);
        const computing = s === 'EX' && t === 'EX' && (r.exN || 0) < lat(I);
        r.nextStalled = t === s && !computing;
        if (r.nextStalled) {
          r.why[c + 1] = why;
          if (kind === 'data') stats.bubblesData++;
          if (kind === 'struct') stats.struct++;
          if (kind === 'busy') stats.busy++;
          if (kind !== 'hold' && r.lastWhy !== why) tr.push({ t: kind, txt: `${I.text} ${why}` });
          r.lastWhy = why;
        } else r.lastWhy = null;
      }
      if (issued.length === 2) { stats.dual++; tr.push({ t: 'ss', txt: `${issued[0].I.text} y ${issued[1].I.text} entran juntas a EX, una por cada vía` }); }
      live.forEach(r => { r.st = r.next; r.stalled = r.nextStalled; delete r.next; delete r.nextStalled; });
      // 3) captación
      if (redirect !== null) pc = redirect;
      const free = SLOT - rows.filter(r => inFlight(r) && r.st === 'IF').length;
      const memBusy = rows.find(r => inFlight(r) && r.st === 'MEM' && isMemOp(r.I));
      if (free > 0 && inProg()) {
        if (o.mem === 'VN' && memBusy) {
          stats.struct++; rec.structNext = true;
          tr.push({ t: 'struct', txt: `Riesgo estructural: ${memBusy.I.text} usa la memoria en MEM, así que no se puede captar en IF (hay una sola memoria)` });
        } else fetch(free);
      }
      if (!rows.some(inFlight) && !inProg()) break;
      c++;
    }
    for (let k = 1; k < cyc.length - 1; k++) cyc[k + 1].structNow = !!cyc[k].structNext;
    const total = cyc.length - 1;
    return { rows, cyc, total, stats, ideal: Math.ceil(stats.retired / 2) + 4, opts: o, regs: R, mem: M, truncated: c > o.maxCycles, ss: true };
  }

  const api = { assemble, simulate, SS_LANES: 2, STAGES, name, isMemOp, isBranch, isJump, dest, hex, regLabel, lat, LAT, WIDTH, ROB, ABI, ABINAME, BUB: -1 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RVPipe = api;
})(this);
