import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'
import policy from '../app/services/permissions/routePolicy.ts'
const root=fileURLToPath(new URL('..', import.meta.url))
const prefixes={
 'administracao/router':'/api/admin','administracao/usuarios/router':'/api/usuarios','administracao/whatsapp':'/api/admin/whatsapp','api':'','arena/router':'/api/arenas','assinaturas/router':'/api/assinaturas','bugs/router':'/api/bugs','clientes/router':'/api/clientes','comandas/router':'/api/comandas','combos/router':'/api/combos','contas/router':'/api/contas','default':'','emprestimos/router':'/api/emprestimos','gerencia/router':'/api/gerencia','ia/router':'/api/ia','impressao/router':'/api/printer','informativos/router':'/api/informativos','integracoes/tokens':'/api/integracao/tokens','lancamentos/planejamento':'/api/lancamentos','lancamentos/router':'/api/lancamentos','loja/router':'/api/loja','metas/router':'/api/metas','monitor/router':'/api/system','notasFiscais/router':'/api/v1/notas-fiscais','ourive/router':'/api/v1/ourive','produtos/router':'/api/produtos','reservas/router':'/api/reservas','restaurante/router':'/api/v1/restaurante','servicos/router':'/api/servicos','uploads/router':'/api/uploads','vendas/router':'/api/vendas','whatsapp/instanceWebhookLogs':'/api/whatsapp/instances/:instanceId/webhook-logs','whatsapp/router':'/api/whatsapp'
}
// Não deixa novos routers privados passarem despercebidos no inventário.
function walk(dir) { return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?walk(path.join(dir,entry.name)):[path.join(dir,entry.name)]) }
for (const filename of walk(path.join(root,'app/routers')).filter(file=>file.endsWith('.ts')&&!file.endsWith('.test.ts'))) {
 const key=path.relative(path.join(root,'app/routers'),filename).replace(/\\/g,'/').replace(/\.ts$/,'')
 if (!Object.hasOwn(prefixes,key) && /authenticateJWT/.test(fs.readFileSync(filename,'utf8'))) {
  // web.ts é a camada HTML antiga, sem montagem no servidor atual.
  if (key==='web' || key.endsWith('/web')) continue
  throw new Error('Router autenticado fora do inventário: '+key)
 }
}
const mounted=fs.readFileSync(path.join(root,'app/routers/api.ts'),'utf8')
for (const match of mounted.matchAll(/RouterMain\.use\(["']([^"']+)["']/g)) {
 if (![...Object.values(prefixes),'/api/integracao','/api/integracao/v1','/api/modofacil'].includes(match[1])) throw new Error('Montagem fora do inventário: '+match[1])
}
const inherited=new Set(['administracao/whatsapp','whatsapp/instanceWebhookLogs','monitor/router'])
const rows=[]
const dynamicRoutes=[]
function scan(file,prefix,assumeAuth=false){
 const source=fs.readFileSync(root+'/'+file,'utf8'),sf=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true),authNames=new Set(),authAt=new Map(),alias=new Set()
 for(const node of sf.statements)if(ts.isImportDeclaration(node)&&/middlewares\/auth$/.test(node.moduleSpecifier.text)){const bindings=node.importClause?.namedBindings;if(bindings&&ts.isNamedImports(bindings))for(const el of bindings.elements)if((el.propertyName?.text||el.name.text)==='authenticateJWT')authNames.add(el.name.text)}
 function pre(n){if(ts.isVariableDeclaration(n)&&n.initializer){const text=n.initializer.getText(sf);if([...authNames].some(auth=>new RegExp('\\b'+auth+'\\b').test(text)))alias.add(n.name.getText(sf))}
 if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='use'&&n.arguments.some(a=>authNames.has(a.getText(sf))))authAt.set(n.expression.expression.getText(sf),n.getStart(sf));ts.forEachChild(n,pre)}pre(sf)
 function visit(n){if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&['get','post','put','patch','delete','all'].includes(n.expression.name.text)&&n.arguments.length>1){
 const arg=n.arguments[0],receiver=n.expression.expression.getText(sf),args=n.arguments.slice(1).map(a=>a.getText(sf))
 if(!ts.isStringLiteral(arg)&&!ts.isArrayLiteralExpression(arg)&&/^router/.test(receiver))dynamicRoutes.push({file,method:n.expression.name.text,arg:arg.getText(sf)})
 const authenticated=assumeAuth||args.some(a=>authNames.has(a)||alias.has(a)||/^\.\.\./.test(a)&&alias.has(a.slice(3)))||(authAt.get(receiver)??Infinity)<n.getStart(sf)
 if(authenticated&&(ts.isStringLiteral(arg)||ts.isArrayLiteralExpression(arg))){
 let base=prefix
 if(file==='app/modofacil/router.ts')base=prefix+({produtos:'/produtos',estoque:'/estoque',vendas:'/vendas',financeiro:'/financeiro',servicos:'/servicos',pessoas:'/pessoas'}[receiver]||'')
 const paths=ts.isStringLiteral(arg)?[arg.text]:arg.elements.filter(ts.isStringLiteral).map(a=>a.text)
 for(const p of paths)rows.push({method:n.expression.name.text.toUpperCase(),path:(base+p).replace(/\/$/,'')||'/',file,handlers:args.join(', ')})
 }
 }ts.forEachChild(n,visit)}visit(sf)
 // Operações do modo fácil são uma tabela explícita de rotas, registrada por laço.
 if(file==='app/modofacil/operacoes/router.ts'){
  function registry(n){if(ts.isObjectLiteralExpression(n)){
   const values={};for(const prop of n.properties)if(ts.isPropertyAssignment(prop)){const k=prop.name.getText(sf).replace(/['"]/g,'');if(ts.isStringLiteral(prop.initializer))values[k]=prop.initializer.text}
   if(values.method&&values.path&&values.handler)rows.push({method:values.method.toUpperCase(),path:prefix+values.path,file,handlers:values.handler})
  }ts.forEachChild(n,registry)}registry(sf)
 }
}
for(const [file,prefix]of Object.entries(prefixes))scan('app/routers/'+file+'.ts',prefix,inherited.has(file))
for(const file of ['router','configuracao/router','operacoes/router'])scan('app/modofacil/'+file+'.ts','/api/modofacil',true)
scan('app/controllers/uploads/uploads.ts','/api/uploads/cloud',true)
// Seletores registrados por tabela no modo fácil.
for(const p of ['/financeiro/contas/opcoes','/financeiro/categorias/opcoes','/produtos/categorias/opcoes']) rows.push({method:'GET',path:'/api/modofacil'+p,file:'app/modofacil/operacoes/router.ts',handlers:'selectOptions'})
for(const p of ['/vendas/:id/edicao','/servicos/ordens/:id/edicao'])for(const method of ['GET','PATCH'])rows.push({method,path:'/api/modofacil'+p,file:'app/modofacil/operacoes/router.ts',handlers:'editarOperacao'})
for(const item of dynamicRoutes)if(!(item.file==='app/modofacil/operacoes/router.ts'&&item.arg==='path'))throw new Error('Rota dinâmica sem inventário: '+JSON.stringify(item))
const byKey=new Map()
for(const row of rows){const key=row.method+' '+row.path;if(byKey.has(key)&&byKey.get(key).handlers!==row.handlers)void 0;byKey.set(key,row)}
const result=[...byKey.values()].sort((a,b)=>(a.path+a.method).localeCompare(b.path+b.method))

const resolved=result.map(row=>({method:row.method,path:row.path,rule:policy.permissionRuleForRoute(row.method,row.path,row.handlers),source:row.file}))
const missing=resolved.filter(row=>!row.rule)
if(missing.length)throw new Error('Rotas privadas sem política: '+JSON.stringify(missing))
const filename=path.join(root,'app/services/permissions/routes.json')
const output=JSON.stringify(resolved,null,2)+'\n'
if(process.argv.includes('--write'))fs.writeFileSync(filename,output)
else if(fs.readFileSync(filename,'utf8')!==output)throw new Error('Manifesto de permissões desatualizado. Execute npm run permissions:sync e revise as mudanças.')
const front=path.join(root,'../vuejs/src/permissions/catalog.json')
const catalog=fs.readFileSync(path.join(root,'app/services/permissions/catalog.json'),'utf8')
if(fs.existsSync(path.dirname(front))){
 if(process.argv.includes('--write'))fs.writeFileSync(front,catalog)
 else if(fs.readFileSync(front,'utf8')!==catalog)throw new Error('O catálogo do frontend precisa ser sincronizado.')
}
console.log(resolved.length+' rotas privadas catalogadas; nenhuma sem política.')

const dependencies=fs.readFileSync(path.join(root,'app/services/permissions/dependencies.json'),'utf8')
const frontDependencies=path.join(root,'../vuejs/src/permissions/dependencies.json')
if(fs.existsSync(path.dirname(frontDependencies))){
 if(process.argv.includes('--write'))fs.writeFileSync(frontDependencies,dependencies)
 else if(fs.readFileSync(frontDependencies,'utf8')!==dependencies)throw new Error('As dependências de permissões do frontend precisam ser sincronizadas.')
}
