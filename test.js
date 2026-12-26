const P=require('./core.js');
function show(src,opts){const r=P.simulate(P.assemble(src),opts);const N=r.total;
 console.log('--',JSON.stringify(opts),'ciclos',N,'ideal',r.ideal);
 r.rows.forEach(w=>{let l=w.I.text.padEnd(18);for(let c=1;c<=N;c++)l+=(w.cells[c]||'').padEnd(6);console.log(l)});
 r.cyc.forEach((x,c)=>x&&x.events.filter(e=>e.t!=='wb').forEach(e=>console.log('  c'+c,e.txt)));}
const ex1='lw x1, 0(x2)\nadd x3, x4, x5\nsub x6, x7, x8\nor x9, x10, x11';
show(ex1,{mem:'VN'}); show(ex1,{mem:'H'});
const ex2='add x1, x2, x3\nsub x4, x1, x5\nand x6, x7, x8';
show(ex2,{fwd:false}); show(ex2,{fwd:true});
show('lw x1, 0(x2)\nsub x4, x1, x5\nand x6, x7, x8',{fwd:true});
show('lw x1, 0(x2)\nand x6, x7, x8\nsub x4, x1, x5',{fwd:true});
const ex3='add x1, x2, x3\nbeq x4, x5, fin\naddi x6, x6, 1\naddi x7, x7, 2\nsub x8, x9, x10\nfin: or x11, x12, x13';
show(ex3,{br:'EX',fwd:true}); show(ex3,{br:'ID',fwd:true});
show('lw x5, 0(x10)\nadd x6, x5, x11\nsub x7, x6, x12\nor x8, x13, x14\nand x9, x8, x7',{fwd:true});
