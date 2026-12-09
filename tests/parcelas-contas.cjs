const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('index.html','utf8');
const source=html.slice(html.indexOf('function obterParcelamentoConta('),html.indexOf('  function atualizarResumoContas('));
const rows=[];const document={getElementById:()=>({innerHTML:'',appendChild:e=>rows.push(e)}),createElement:()=>({style:{}})};
const contas=[{nome:'Sofá',valor:100,vencimento:'2026-12-20',parcelaAtual:2,totalParcelas:4},{nome:'Escola parcela 3 de 6',valor:80,vencimento:'2026-12-10'},{nome:'Energia',valor:50,vencimento:'2026-12-15'},{nome:'Teste 09/12/2026',valor:10,vencimento:'2026-12-09'}];
const ctx={document,contas,moedaUsuario:'€'};vm.createContext(ctx);vm.runInContext(source,ctx);
const before=JSON.stringify(contas);ctx.atualizarListaContas();assert.equal(JSON.stringify(contas),before);
assert.equal(rows.length,4);assert.match(rows[1].innerHTML,/Parcela 3\/6/);assert.match(rows[3].innerHTML,/Parcela 2\/4/);assert.match(rows[3].innerHTML,/pagarConta\(0\)/);
assert.doesNotMatch(rows[0].innerHTML,/Parcela /);assert.doesNotMatch(rows[2].innerHTML,/Parcela /);
for(const conta of [{parcelaAtual:0,totalParcelas:4},{parcelaAtual:5,totalParcelas:4},{parcelaAtual:1.5,totalParcelas:4},{totalParcelas:4},{nome:'2/4 e 3/7'}])assert.equal(ctx.obterParcelamentoConta(conta),null);
assert.equal(ctx.obterParcelamentoConta({nome:'Sofá (2/4)'}).atual,2);
assert.equal(ctx.obterParcelamentoConta({recorrencia:{parcela:2,total:8}}).total,8);
assert.equal(ctx.obterParcelamentoConta({parcelaAtual:'2',totalParcelas:'4'}).atual,2);
assert.equal(ctx.obterParcelamentoConta({nome:'Sofá 2/4',parcelaAtual:3,totalParcelas:5}).atual,3);
const create=html.slice(html.indexOf('for(let i = 0; i < repetirMeses; i++){'),html.indexOf('if(arquivoInput) arquivoInput.value',html.indexOf('for(let i = 0; i < repetirMeses; i++){')));
const created={contas:[],repetirMeses:4,vencimento:'2026-12-10',nome:'Teste',valor:100,nomeCategoria:'Casa',nomeSubcategoria:'Teste',tipoPagamento:'manual',anexo:null};vm.createContext(created);vm.runInContext(create,created);assert.equal(created.contas.length,4);assert.deepEqual(Array.from(created.contas,p=>p.parcelaAtual),[1,2,3,4]);assert.ok(created.contas.every(p=>p.totalParcelas===4));
for(const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)){const js=script[1].replace(/^import[\s\S]*?from\s*["'][^"']+["'];?\s*$/gm,'');if(!js.includes('await setPersistence'))new vm.Script(js);}
console.log('OK: cartões existentes, dados imutáveis, ordem e botões corretos, datas e ambiguidades rejeitadas, recorrência e novas parcelas para todos os usuários.');
