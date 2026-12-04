import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Static inventory, not a claim that every rendered control was clicked.
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(file) : [file.replaceAll('\\', '/')];
});
const moduleCode = ts.transpileModule(readFileSync('src/lib/rdash/modules.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const context = { exports: {} };
vm.runInNewContext(moduleCode, context);
const modules = context.exports.ALL_MODULES;
const ids = new Set(context.exports.REGISTERED_MODULE_IDS);
const controls = [], navigation = [];
const files = walk('src');
for (const file of files.filter((name) => /\.tsx?$/.test(name))) {
  const source = readFileSync(file, 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isCallExpression(node) && /(?:^|\.)setActiveModule$/.test(node.expression.getText(ast)) && ts.isStringLiteral(node.arguments[0])) {
      const target = node.arguments[0].text;
      navigation.push({ file, line: ast.getLineAndCharacterOfPosition(node.getStart()).line + 1, target, registered: ids.has(target) });
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(ast);
      if (/^(button|Button|a|Link|DropdownMenuItem|ContextMenuItem|input|select|textarea)$/.test(tag)) {
        const attr = (name) => node.attributes.properties.find((property) => ts.isJsxAttribute(property) && property.name.getText(ast) === name)?.initializer?.getText(ast);
        const parentText = ts.isJsxElement(node.parent) ? node.parent.children.map((child) => ts.isJsxText(child) ? child.text.trim() : '').filter(Boolean).join(' ') : '';
        const handler = ['onClick', 'onSelect', 'onChange', 'onSubmit', 'href', 'formAction'].map((name) => attr(name) ? `${name}: ${attr(name)}` : '').filter(Boolean).join(' | ');
        controls.push({ file, line: ast.getLineAndCharacterOfPosition(node.getStart()).line + 1, tag,
          label: attr('aria-label') || attr('title') || parentText || attr('placeholder') || '(dynamic / inherited label)',
          handler: handler || '(form, wrapper or inherited behaviour — inspect caller)',
          emptyHandler: /=>\s*\{\s*\}/.test(handler), verification: 'Source inventoried; not individually exercised' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
}
const report = { generatedAt: new Date().toISOString(), scope: 'All src TS/TSX control declarations and static module jumps. Dynamic instances, external services and public/Task runtime require separate browser testing.',
  modules: modules.map(({ id, label, description, submodules }) => ({ id, label, description, submodules })),
  totals: { sourceFiles: files.length, modules: modules.length, destinations: ids.size, controls: controls.length, staticModuleJumps: navigation.length },
  invalidModuleJumps: navigation.filter((entry) => !entry.registered), emptyHandlers: controls.filter((entry) => entry.emptyHandler), controls };
mkdirSync('reports/app-architecture', { recursive: true });
writeFileSync('reports/app-architecture/control-inventory.json', JSON.stringify(report, null, 2));
const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const inventory = controls.map((entry) => `<tr><td>${escape(entry.label)}</td><td><code>${escape(entry.file)}:${entry.line}</code></td><td>${escape(entry.handler)}</td></tr>`).join('');
const branches = modules.map((module) => `<details><summary>${escape(module.label)} <small>${module.submodules.length} views</small></summary><p>${escape(module.description)}</p><ul>${module.submodules.map((sub) => `<li><strong>${escape(sub.label)}</strong> — ${escape(sub.hint || sub.id)}</li>`).join('')}</ul></details>`).join('');
writeFileSync('reports/app-architecture/index.html', `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Urban Castle — architecture and action audit</title>
<style>body{font:16px/1.5 system-ui;margin:0;color:#172235;background:#f5f7fb}main{max-width:1200px;margin:auto;padding:24px}h1{font-size:28px}h2{margin-top:36px}small{color:#58677c}details{margin:8px 0;border-left:2px solid #b3c8e5;padding:8px 16px;background:white}summary{cursor:pointer;font-weight:600}li{margin:8px 0}.flow{display:flex;flex-wrap:wrap;gap:12px;align-items:center}.flow span{border:1px solid #c1ccdb;padding:12px;border-radius:6px;background:white}.tree{padding-left:20px;border-left:2px solid #b3c8e5}.table-wrap{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #c1ccdb;padding:10px;overflow-wrap:anywhere}td:nth-child(3){max-width:500px}input{padding:10px;width:min(100%,600px);box-sizing:border-box}code{font-size:12px}a{color:#174d99}.note{padding:12px;border-left:3px solid #a86b0a;background:#fff6e5}@media(max-width:600px){main{padding:16px}h1{font-size:23px}}</style>
<main><h1>Urban Castle: one connected business flow</h1><p>What this repo does: manages customer enquiries, site measurements, quotations, contractor work, materials and money. Review assumes a small multi-user business sharing one workspace.</p>
<p class="note">This is an evidence-backed source inventory, not a certificate that every button works. Live financial records were read, not modified. Destructive actions, payments, messages and purchases must only be exercised with test records.</p>
<h2>Business mind map</h2><div class="flow"><span>Customer</span>→<span>Site → Areas</span>→<span>Work Required</span>→<span>Quotation</span>→<span>Accepted scope</span>→<span>Work order</span></div>
<div class="tree"><details open><summary>Customer — relationship and portfolio</summary><ul><li>Overview — quoted, accepted, collected, invoiced and due</li><li>Sales & quotations — enquiry progress and price proposals</li><li>Sites — select one location, then operate its work</li><li>Finance — collections, invoices, advances and liabilities</li><li>Activity — tasks, visits, history and notes</li><li>Files — customer and linked workflow documents</li></ul>
<div class="tree"><details open><summary>Site — all work at one location</summary><ul><li>Scope & measurements → areas, requested work and verified dimensions</li><li>Commercial → quotations, accepted scope and contractor bidding</li><li>Delivery → work orders, material plans (BOQ), buying and receipts</li><li>Finance → site totals and this customer's collections</li></ul><div class="tree"><details open><summary>Work order — one execution assignment</summary><ul><li>Contractor → award, schedule, progress, changes and settlement</li><li>BOQ → vendor RFQ → bid → purchase order → receipt → stock issue</li><li>Costs → bills → payments → profitability</li><li>Customer commitment remains separate from contractor cost</li></ul></details></div></details></div></details></div>
<h2>Cross-cutting tools</h2><p>Tasks, visits, files and conversations link to these records. Directories are cross-customer queues, not separate copies of the business. Work Register is a separate quick-note list and is not the contractual Work Required/Work Order workflow.</p>
<h2>Must fix / addressed in this change</h2><ol>
<li><strong>₹85,000 quoted versus ₹60,000 accepted.</strong> The ₹25,000 Baas paith line has no work scope. Added separate totals and an explicit review warning; acceptance now rejects unassigned priced rows. Existing approvals and contractor awards are unchanged.</li>
<li><strong>Context-losing buttons.</strong> Site measurement, execution, material-plan and purchase-order links now open the relevant record. Work Required opens linked execution records; customer Finance remains customer-scoped.</li>
<li><strong>Customer/site navigation overload.</strong> Customer's 12 views are grouped under six sections; site's nine views under five. One selected site workspace avoids repeated tab bars and duplicate form registrations. Old customer tab URLs remain valid.</li>
<li><strong>Nested clickable quotation controls.</strong> Quotation row links and acceptance actions are separate controls, avoiding nested buttons.</li>
<li><strong>Cancelled invoices inflated customer totals.</strong> They are excluded from Invoiced and Receivable.</li>
</ol><h2>Should fix / continuing review</h2><ol start="6"><li>Work Register and contractual Work Required are distinct stores. Do not merge or discard notes without an explicit migration and conflict policy.</li><li>Global directory handoffs elsewhere still need per-workflow browser verification; source inventory below identifies all controls for that work.</li><li>Role-specific screens and third-party actions need a dedicated full matrix. A broad rewrite without that verification would risk operational data.</li></ol>
<h2>Complete registered navigation</h2><p>${report.totals.modules} top-level modules · ${report.totals.destinations} registered destinations</p>${branches}
<h2>Button and field inventory</h2><p>${controls.length} declarations across ${files.length} source files; ${navigation.length} static module jumps. ${report.invalidModuleJumps.length} unregistered targets; ${report.emptyHandlers.length} empty inline handlers. Wrapper-dependent controls are listed for review, not automatically labelled broken.</p>
<label>Find a control, page or handler <input id="search" type="search" placeholder="e.g. quotation, work order, onClick"></label><p id="count" aria-live="polite"></p><div class="table-wrap"><table><thead><tr><th>Control</th><th>Source evidence</th><th>Action / destination</th></tr></thead><tbody>${inventory}</tbody></table></div>
<h2>Verification boundary</h2><p>Read the accompanying verification.json for exact check results. Production business mutations and all third-party services are not exhaustively tested by this inventory. No database migration or data rewrite is part of this release.</p>
</main><script>const search=document.getElementById('search'),rows=[...document.querySelectorAll('tbody tr')];function filter(){let count=0;for(const row of rows){row.hidden=!row.textContent.toLowerCase().includes(search.value.toLowerCase());if(!row.hidden)count++}document.getElementById('count').textContent=count+' controls shown'}search.addEventListener('input',filter);filter();</script></html>`);
console.log(JSON.stringify({ ...report.totals, invalidModuleJumps: report.invalidModuleJumps, emptyHandlers: report.emptyHandlers }, null, 2));
