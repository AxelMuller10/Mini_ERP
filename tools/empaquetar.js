/** Genera dist/ con solo 3 archivos para pegar en el editor de Apps Script sin usar clasp. */
const fs = require('fs');
const path = require('path');
const raiz = path.join(__dirname, '..');
const src = (...p) => path.join(raiz, 'src', ...p);
const dist = path.join(raiz, 'dist');
fs.mkdirSync(dist, { recursive: true });
const aviso = 'Generado por tools/empaquetar.js. No editar: modificar src/ y volver a generar.';

const servidor = fs.readdirSync(src('server')).filter((f) => f.endsWith('.js')).sort()
  .map((f) => '// ===== ' + f + ' =====\n' + fs.readFileSync(src('server', f), 'utf8')).join('\n')
  .replace("createTemplateFromFile('web/index')", "createTemplateFromFile('index')");
fs.writeFileSync(path.join(dist, 'Codigo.gs'), '// ' + aviso + '\n' + servidor);

const html = fs.readFileSync(src('web', 'index.html'), 'utf8')
  .replace(/<\?!= incluir_\('([^']+)'\); \?>/g, (_, f) => fs.readFileSync(src(f + '.html'), 'utf8').trim())
  .replace('<!DOCTYPE html>', '<!DOCTYPE html>\n<!-- ' + aviso + ' -->');
fs.writeFileSync(path.join(dist, 'index.html'), html);
fs.copyFileSync(src('appsscript.json'), path.join(dist, 'appsscript.json'));
console.log('dist/ generado');
