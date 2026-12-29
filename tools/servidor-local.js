/**
 * Ejecuta la aplicación en http://localhost:8080 con el simulador: sirve para probar pantallas sin Google.
 * Todos los datos son de DEMOSTRACIÓN, viven en memoria y se pierden al cerrar.
 * Usuario: ?como=admin (dueño), ?como=operador o ?como=plataforma (Super Admin).
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { escenario } = require('../test/simulador');

const e = escenario();
const tokens = { admin: e.entrar('ana@gmail.com'), operador: e.tokenOper, plataforma: e.entrar(e.g.props.get('PLATAFORMA_EMAIL')) };
let demora = 0, cortar = null;
const puente = (token) => `<script>
localStorage.setItem('erp_token', ${JSON.stringify(token)});
window.google = { script: { history: { replace() {} }, get run() { let ok, mal; const r = {
  withSuccessHandler(f) { ok = f; return r; }, withFailureHandler(f) { mal = f; return r; },
  api(p) { fetch('/api', { method: 'POST', body: JSON.stringify(p) }).then((x) => { if (!x.ok) throw new Error('corte'); return x.json(); }).then(ok, mal); } }; return r; } } };
</script>`;

const servidor = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api') {
    let cuerpo = '';
    req.on('data', (d) => { cuerpo += d; }).on('end', () => {
      const corte = cortar; cortar = null;
      if (corte === 'antes') { res.writeHead(502); return res.end(); }
      const r = e.g.api(JSON.parse(cuerpo));
      if (corte === 'despues') { res.writeHead(502); return res.end(); }
      setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(r)); }, demora);
    });
    return;
  }
  if (/^\/publico\/[\w.-]+$/.test(url.pathname)) {
    const archivo = path.join(__dirname, '..', url.pathname);
    if (fs.existsSync(archivo)) { res.setHeader('content-type', { html: 'text/html; charset=utf-8', png: 'image/png', js: 'text/javascript' }[archivo.split('.').pop()] || 'text/plain'); return res.end(fs.readFileSync(archivo)); }
  }
  if (url.pathname !== '/') { res.writeHead(404); return res.end(); }
  const html = e.g.sandbox.doGet({ parameter: {} }).getContent().replace('<script>const INICIO', puente(tokens[url.searchParams.get('como')] || tokens.admin) + '<script>const INICIO')
    .replace('"recursos":""', '"recursos":"http://' + req.headers.host + '/publico/"');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
});
module.exports = { e, servidor, cortarProxima: (c) => { cortar = c; }, conDemora: (ms) => { demora = ms; } };
if (require.main === module) servidor.listen(8080, '127.0.0.1', () => console.log('http://localhost:8080/?como=admin'));
