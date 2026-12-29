/**
 * Simulador de los servicios de Apps Script para ejecutar el servidor real en Node.
 * Reproduce lo que importa para las reglas: hojas en memoria, batchUpdate atómico, propiedades, caché y sesión.
 * NO reproduce cuotas, latencia ni permisos reales de Google.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const RAIZ = path.join(__dirname, '..', 'src');

class Hoja {
  constructor(nombre, id) { this.nombre = nombre; this.id = id; this.datos = []; this.maxCols = 26; }
  getName() { return this.nombre; }
  getSheetId() { return this.id; }
  getLastRow() { return this.datos.length; }
  getLastColumn() { return this.datos.reduce((a, f) => Math.max(a, f.length), 0); }
  getMaxColumns() { return this.maxCols; }
  insertColumnsAfter(_, n) { this.maxCols += n; }
  setFrozenRows() {}
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  getRange(f, c, nf = 1, nc = 1) {
    const hoja = this;
    return {
      getValues: () => Array.from({ length: nf }, (_, i) => Array.from({ length: nc }, (_, j) => {
        const v = (hoja.datos[f - 1 + i] || [])[c - 1 + j];
        return v === undefined ? '' : v;
      })),
      setValues(v) {
        v.forEach((fila, i) => fila.forEach((x, j) => {
          while (hoja.datos.length < f + i) hoja.datos.push([]);
          const d = hoja.datos[f - 1 + i];
          while (d.length < c + j) d.push('');
          d[c - 1 + j] = x;
        }));
        return this;
      },
      setFontWeight() { return this; }
    };
  }
}

function valorCelda(c) {
  const v = c && c.userEnteredValue;
  if (!v) return '';
  if ('stringValue' in v) return v.stringValue;
  if ('numberValue' in v) return v.numberValue;
  if ('boolValue' in v) return v.boolValue;
  throw new Error('Tipo de celda no admitido');
}

function crear() {
  const planillas = new Map();
  const props = new Map();
  let cache = new Map();
  let n = 0;
  const estado = { emailActivo: 'dueno@gmail.com', emailEfectivo: 'dueno@gmail.com', fetch: null, fallaAntes: null, fallaDespues: null, lotes: 0, cupo: 100, correos: [], fallaCorreo: null, errores: [] };

  class Planilla {
    constructor(nombre) { this.nombre = nombre; this.id = 'ss' + ++n; this.hojas = [new Hoja('Hoja 1', 0)]; this.sig = 1; }
    getId() { return this.id; }
    getSheets() { return this.hojas.slice(); }
    getSheetByName(x) { return this.hojas.find((h) => h.nombre === x) || null; }
    insertSheet(x) { const h = new Hoja(x, this.sig++); this.hojas.push(h); return h; }
    copy(nombre) {
      const s = new Planilla(nombre);
      s.hojas = this.hojas.map((h) => { const c = new Hoja(h.nombre, h.id); c.datos = h.datos.map((f) => f.slice()); return c; });
      s.sig = this.sig;
      planillas.set(s.id, s);
      return s;
    }
    deleteSheet(h) { this.hojas = this.hojas.filter((x) => x !== h); }
  }

  const firmados = (buf) => Array.from(new Int8Array(buf));
  const abrir = (id) => { const s = planillas.get(id); if (!s) throw new Error('Planilla inexistente'); return s; };

  const sandbox = {
    console: { log() {}, error: (m) => estado.errores.push(String(m)) },
    SpreadsheetApp: {
      openById: abrir, flush() {},
      create(nombre) { const s = new Planilla(nombre); planillas.set(s.id, s); return s; }
    },
    Sheets: {
      Spreadsheets: {
        batchUpdate({ requests }, id) {
          if (estado.fallaAntes) { const e = estado.fallaAntes; estado.fallaAntes = null; throw new Error(e); }
          const ss = abrir(id);
          const copia = new Map(ss.hojas.map((h) => [h.id, h.datos.map((f) => f.slice())]));
          requests.forEach((r) => {
            const op = r.appendCells || r.updateCells;
            if (op.fields !== 'userEnteredValue') throw new Error('fields');
            const datos = copia.get(r.appendCells ? op.sheetId : op.start.sheetId);
            if (!datos) throw new Error('No grid with id');
            op.rows.forEach((fila, i) => {
              const v = fila.values.map(valorCelda);
              if (r.appendCells) { datos.push(v); return; }
              const d = datos[op.start.rowIndex + i];
              v.forEach((x, j) => { while (d.length <= op.start.columnIndex + j) d.push(''); d[op.start.columnIndex + j] = x; });
            });
          });
          ss.hojas.forEach((h) => { h.datos = copia.get(h.id); });
          estado.lotes++;
          if (estado.fallaDespues) { const e = estado.fallaDespues; estado.fallaDespues = null; throw new Error(e); }
        },
        Values: { get: (id, rango) => ({ values: abrir(id).getSheetByName(rango.split('!')[0]).datos.map((f) => [f[0]]) }) }
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)),
        getProperties: () => Object.fromEntries(props)
      })
    },
    CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (estado.bloqueado) return false; estado.bloqueado = true; return true; }, releaseLock: () => { estado.bloqueado = false; } }) },
    Session: { getActiveUser: () => ({ getEmail: () => estado.emailActivo }), getEffectiveUser: () => ({ getEmail: () => estado.emailEfectivo }) },
    MailApp: {
      getRemainingDailyQuota: () => estado.cupo,
      sendEmail(m) { if (estado.fallaCorreo) { const e = estado.fallaCorreo; estado.fallaCorreo = null; throw new Error(e); } estado.cupo--; estado.correos.push(m); }
    },
    UrlFetchApp: { fetch: (url, o) => estado.fetch(url, o) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), sleep() {},
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (_, t) => firmados(crypto.createHash('sha256').update(t, 'utf8').digest()),
      computeHmacSha256Signature: (t, k) => firmados(crypto.createHmac('sha256', k).update(t, 'utf8').digest()),
      base64DecodeWebSafe: (s) => firmados(Buffer.from(s, 'base64url')),
      newBlob: (b) => ({ getDataAsString: () => Buffer.from(Int8Array.from(b)).toString('utf8') }),
      formatDate: (d, zona) => new Intl.DateTimeFormat('en-CA', { timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
    },
    HtmlService: {
      createHtmlOutputFromFile: (f) => ({ getContent: () => fs.readFileSync(path.join(RAIZ, f + '.html'), 'utf8') }),
      createTemplateFromFile(f) {
        const t = {
          evaluate() {
            let html = fs.readFileSync(path.join(RAIZ, f + '.html'), 'utf8')
              .replace(/<\?!= incluir_\('([^']+)'\); \?>/g, (_, x) => fs.readFileSync(path.join(RAIZ, x + '.html'), 'utf8'))
              .replace(/<\?!= inicio \?>/g, () => t.inicio).replace(/<\?!= calculo \?>/g, () => t.calculo);
            const salida = { setTitle: () => salida, addMetaTag: () => salida, setFaviconUrl: (u) => { estado.icono = u; return salida; }, getContent: () => html };
            return salida;
          }
        };
        return t;
      }
    }
  };
  vm.createContext(sandbox);
  const archivos = fs.readdirSync(path.join(RAIZ, 'server')).filter((f) => f.endsWith('.js')).sort();
  archivos.forEach((f) => vm.runInContext(fs.readFileSync(path.join(RAIZ, 'server', f), 'utf8'), sandbox, { filename: f }));

  const g = {
    sandbox, estado, planillas, props, archivos,
    limpiarCache: () => cache.clear(),
    central: () => planillas.get(props.get('CENTRAL_ID')),
    /** Filas de una hoja como objetos, leídas directamente del almacenamiento. */
    tabla(ssId, nombre) {
      const [cab, ...filas] = planillas.get(ssId).getSheetByName(nombre).datos;
      return filas.map((f) => Object.fromEntries(cab.map((c, i) => [c, f[i] === undefined || f[i] === '' ? null : f[i]])));
    },
    /** Llama a la entrada pública como lo haría google.script.run (solo datos serializables). */
    api: (p) => JSON.parse(JSON.stringify(sandbox.api(JSON.parse(JSON.stringify(p))))),
    /** Ingreso OIDC completo contra un Google simulado. */
    ingresar(email, extra = {}) {
      const verificador = crypto.randomBytes(32).toString('hex');
      const desafio = crypto.createHash('sha256').update(verificador).digest('hex');
      const r = g.api({ accion: 'ingreso.url', datos: { desafio } });
      if (!r.ok) return r;
      const u = new URL(r.datos.url).searchParams;
      const reclamos = Object.assign({
        iss: 'https://accounts.google.com', aud: 'cliente', sub: 'sub-' + email, email, email_verified: true,
        exp: Date.now() / 1000 + 3600, nonce: u.get('nonce')
      }, extra.reclamos);
      estado.fetch = () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ id_token: 'x.' + Buffer.from(JSON.stringify(reclamos)).toString('base64url') + '.y' }) });
      const html = sandbox.doGet({ parameter: { code: 'c', state: extra.state || u.get('state') } }).getContent();
      const inicio = JSON.parse(html.match(/const INICIO = (\{.*?\});/)[1]);
      if (!inicio.ticket) return { ok: false, error: { mensaje: inicio.errorIngreso } };
      const c = g.api({ accion: 'ingreso.canjear', datos: { ticket: inicio.ticket, verificador: extra.verificador || verificador } });
      return Object.assign(c, { ticket: inicio.ticket, verificador });
    }
  };
  return g;
}

/** Cliente de una empresa: cada escritura lleva su opId, igual que el navegador. */
function cliente(g, token, empresaId) {
  const f = (accion, datos = {}, opId = crypto.randomUUID()) => g.api({ accion, token, empresaId, opId, datos });
  f.ok = (accion, datos, opId) => {
    const r = f(accion, datos, opId);
    if (!r.ok) throw new Error(accion + ' → ' + JSON.stringify(r.error) + ' ' + g.estado.errores.slice(-1));
    return r.datos;
  };
  f.falla = (accion, datos, opId) => {
    const r = f(accion, datos, opId);
    if (r.ok) throw new Error(accion + ' debía fallar');
    return r.error;
  };
  return f;
}

/** Instalación con dos empresas, dos dueños y un empleado en la primera. */
function escenario() {
  const g = crear();
  g.sandbox.instalar();
  g.props.set('WEBAPP_URL', 'https://script.google.com/macros/s/X/exec');
  g.props.set('OAUTH_CLIENT_ID', 'cliente');
  g.props.set('OAUTH_CLIENT_SECRET', 'secreto');
  const plat = cliente(g, null, null);
  const A = plat.ok('plataforma.crearEmpresa', { nombre: "Los Miller's", slug: 'los-millers', adminEmail: 'ana@gmail.com', adminNombre: 'Ana' });
  const B = plat.ok('plataforma.crearEmpresa', { nombre: 'Otra', slug: 'otra', adminEmail: 'beto@gmail.com', adminNombre: 'Beto' });
  g.estado.emailActivo = ''; // desde acá, visitantes sin identidad provista por Apps Script
  const entrar = (email) => { const r = g.ingresar(email); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.datos.token; };
  const admin = cliente(g, entrar('ana@gmail.com'), A.empresaId);
  const adminB = cliente(g, entrar('beto@gmail.com'), B.empresaId);
  admin.ok('usuarios.guardar', { email: 'luis@gmail.com', nombre: 'Luis', rol: 'DUENO' });
  admin.ok('usuarios.guardar', { email: 'emp@gmail.com', nombre: 'Empleado', rol: 'OPERADOR' });
  const tokenOper = entrar('emp@gmail.com');
  const oper = cliente(g, tokenOper, A.empresaId);
  const ssDe = (id) => g.tabla(g.central().id, 'Empresas').find((e) => e.empresaId === id).spreadsheetId;
  return { g, plat, A: A.empresaId, B: B.empresaId, ssA: ssDe(A.empresaId), ssB: ssDe(B.empresaId), admin, adminB, oper, tokenOper, entrar };
}

module.exports = { crear, cliente, escenario };
