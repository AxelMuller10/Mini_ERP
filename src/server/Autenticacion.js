/**
 * Identidad. Dos fuentes, ambas certificadas por Google:
 *  1. Sesión propia emitida tras OpenID Connect (cuentas @gmail.com o de Google Workspace).
 *  2. Session.getActiveUser(): Google solo lo informa al dueño del script o a usuarios de su mismo dominio Workspace.
 * Nunca se acepta un correo enviado por el navegador.
 */
const SESION_HORAS = 12;

function props_() { return PropertiesService.getScriptProperties(); }

function dbCentral_() {
  const id = props_().getProperty('CENTRAL_ID');
  if (!id) throw new ErrorApp('SIN_INSTALAR', 'La aplicación todavía no fue instalada. Ejecutá instalar() desde el editor.');
  return new Db(id, TABLAS_CENTRAL);
}

/** Usuarios, empresas y membresías con caché corta; toda escritura central la invalida. */
function directorio_() {
  const cache = CacheService.getScriptCache();
  const guardado = cache.get('directorio');
  if (guardado) return JSON.parse(guardado);
  const db = dbCentral_();
  const dir = { empresas: db.filas('Empresas'), usuarios: db.filas('Usuarios'), membresias: db.filas('Membresias') };
  const json = JSON.stringify(dir);
  if (json.length < 90000) cache.put('directorio', json, 60);
  return dir;
}

function identificar_(token) {
  if (token) {
    const usuarioId = usuarioDeSesion_(token);
    const u = usuarioId && directorio_().usuarios.find((x) => x.usuarioId === usuarioId);
    if (u && u.estado === 'ACTIVO') return u;
    throw new ErrorApp('SESION_VENCIDA', 'La sesión venció. Ingresá nuevamente.');
  }
  const email = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  const u = email && directorio_().usuarios.find((x) => x.email === email);
  if (u && u.estado === 'ACTIVO') return u;
  throw new ErrorApp('SIN_SESION', 'Ingresá con tu cuenta de Google.');
}

function usuarioDeSesion_(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const id = sha256_(token);
  const cache = CacheService.getScriptCache();
  let s = JSON.parse(cache.get('ses_' + id) || 'null');
  if (!s) {
    const fila = dbCentral_().porId('Sesiones', id);
    if (!fila || fila.revocadaEn) return null;
    s = { usuarioId: fila.usuarioId, venceEn: fila.venceEn };
    cache.put('ses_' + id, JSON.stringify(s), 600);
  }
  return s.venceEn > new Date().toISOString() ? s.usuarioId : null;
}

/* ---- OpenID Connect (código de autorización, intercambio servidor a servidor) ---- */

function firmar_(texto) {
  return hex_(Utilities.computeHmacSha256Signature(texto, props_().getProperty('CLAVE_FIRMA'), Utilities.Charset.UTF_8));
}

/** URL de ingreso. "desafio" es el SHA-256 de un secreto que queda en el navegador que inició el ingreso. */
function urlIngreso_(datos) {
  const p = props_().getProperties();
  if (!p.OAUTH_CLIENT_ID || !p.OAUTH_CLIENT_SECRET || !p.WEBAPP_URL) return { disponible: false };
  if (!/^[0-9a-f]{64}$/.test(String(datos.desafio))) fallo_('Solicitud de ingreso inválida.');
  const cuerpo = [datos.desafio, secreto_(), Date.now() + 15 * 60000].join('.');
  const params = {
    client_id: p.OAUTH_CLIENT_ID, redirect_uri: p.WEBAPP_URL, response_type: 'code', scope: 'openid email',
    state: cuerpo + '.' + firmar_(cuerpo), nonce: cuerpo.split('.')[1], prompt: 'select_account'
  };
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' +
    Object.keys(params).map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
  return { disponible: true, url };
}

/** Vuelta de Google: valida, intercambia el código y deja un ticket de un solo uso. */
function recibirCodigo_(codigo, state) {
  const partes = String(state || '').split('.');
  const cuerpo = partes.slice(0, 3).join('.');
  if (partes.length !== 4 || firmar_(cuerpo) !== partes[3] || Number(partes[2]) < Date.now()) {
    throw new ErrorApp('INGRESO_INVALIDO', 'El ingreso venció. Probá de nuevo.');
  }
  const p = props_().getProperties();
  const resp = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post', muteHttpExceptions: true,
    payload: {
      code: String(codigo), client_id: p.OAUTH_CLIENT_ID, client_secret: p.OAUTH_CLIENT_SECRET,
      redirect_uri: p.WEBAPP_URL, grant_type: 'authorization_code'
    }
  });
  if (resp.getResponseCode() !== 200) throw new ErrorApp('INGRESO_INVALIDO', 'Google no confirmó el ingreso. Probá de nuevo.');
  // El token llega directo de Google por HTTPS; igual se comprueban emisor, destinatario, vencimiento y nonce.
  const idToken = String(JSON.parse(resp.getContentText()).id_token || '');
  const c = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(idToken.split('.')[1] || '')).getDataAsString() || '{}');
  const valido = (c.iss === 'https://accounts.google.com' || c.iss === 'accounts.google.com') && c.aud === p.OAUTH_CLIENT_ID &&
    c.exp * 1000 > Date.now() && c.nonce === partes[1] && c.sub;
  if (!valido) throw new ErrorApp('INGRESO_INVALIDO', 'No se pudo validar la identidad.');
  const email = String(c.email || '').toLowerCase();
  // Google solo es autoridad sobre el correo en estos casos.
  if (!(c.email_verified === true && (/@(gmail|googlemail)\.com$/.test(email) || c.hd))) {
    throw new ErrorApp('CUENTA_NO_ADMITIDA', 'Usá una cuenta @gmail.com o de Google Workspace.');
  }
  const ticket = secreto_();
  CacheService.getScriptCache().put('tic_' + ticket, JSON.stringify({ sub: String(c.sub), email, desafio: partes[0] }), 120);
  return ticket;
}

/** Cambia el ticket por una sesión, solo en el navegador que inició el ingreso. */
function canjearTicket_(datos) {
  return conBloqueo_(() => {
    const cache = CacheService.getScriptCache();
    const clave = 'tic_' + String(datos.ticket).slice(0, 64);
    const t = JSON.parse(cache.get(clave) || 'null');
    cache.remove(clave);
    if (!t || sha256_(String(datos.verificador)) !== t.desafio) throw new ErrorApp('INGRESO_INVALIDO', 'El ingreso venció. Probá de nuevo.');
    const db = dbCentral_();
    const u = db.filas('Usuarios').find((x) => String(x.googleSub) === t.sub) ||
      db.filas('Usuarios').find((x) => x.email === t.email && !x.googleSub);
    if (!u || u.estado !== 'ACTIVO') {
      throw new ErrorApp('SIN_ACCESO', 'La cuenta ' + t.email + ' no está autorizada. Pedile acceso a un administrador.');
    }
    const token = secreto_();
    const ahora = new Date();
    const tx = new Tx(db, { opId: Utilities.getUuid(), accion: 'sesion.iniciar', usuario: u, huella: '', ahora: ahora.toISOString() });
    if (!u.googleSub) tx.actualizar('Usuarios', u.usuarioId, { googleSub: t.sub, modificadoEn: ahora.toISOString() });
    tx.insertar('Sesiones', {
      sesionId: sha256_(token), usuarioId: u.usuarioId, creadoEn: ahora.toISOString(),
      venceEn: new Date(ahora.getTime() + SESION_HORAS * 3600000).toISOString()
    });
    tx.auditar('INGRESO', 'Sesion', u.usuarioId);
    tx.confirmar({});
    cache.remove('directorio');
    return { token };
  });
}

function cerrarSesion_(token) {
  return conBloqueo_(() => {
    const usuarioId = usuarioDeSesion_(token);
    if (!usuarioId) return {};
    const db = dbCentral_();
    const id = sha256_(token);
    const ahora = new Date().toISOString();
    const tx = new Tx(db, { opId: Utilities.getUuid(), accion: 'sesion.cerrar', usuario: db.porId('Usuarios', usuarioId), huella: '', ahora });
    tx.actualizar('Sesiones', id, { revocadaEn: ahora });
    tx.auditar('SALIDA', 'Sesion', usuarioId);
    tx.confirmar({});
    CacheService.getScriptCache().remove('ses_' + id);
    return {};
  });
}

function conBloqueo_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new ErrorApp('OCUPADO', 'Hay otra operación en curso. Reintentá en unos segundos.');
  try {
    SpreadsheetApp.flush();
    return fn();
  } finally { lock.releaseLock(); }
}
