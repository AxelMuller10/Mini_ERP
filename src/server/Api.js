/**
 * Puntos de entrada. Las únicas funciones públicas del proyecto son doGet, api y las de Instalacion.js
 * (que exigen ser el dueño del script). Todo lo demás termina en "_" y Apps Script no lo expone al navegador.
 */
function doGet(e) {
  const p = (e && e.parameter) || {};
  const inicio = { version: VERSION_APP };
  if (p.code) {
    try { inicio.ticket = recibirCodigo_(p.code, p.state); } catch (err) { inicio.errorIngreso = errorPublico_(err).mensaje; }
  } else if (p.error) {
    inicio.errorIngreso = 'Se canceló el ingreso con Google.';
  }
  const plantilla = HtmlService.createTemplateFromFile('web/index');
  plantilla.inicio = JSON.stringify(inicio).replace(/</g, '\\u003c');
  // El navegador usa exactamente el mismo cálculo que el servidor, tomado de su código fuente.
  plantilla.calculo = [redondear_, cent_, pesos_, repartir_, calcularVenta_].map(String).join('\n');
  return plantilla.evaluate().setTitle('Gestión comercial')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function incluir_(archivo) { return HtmlService.createHtmlOutputFromFile(archivo).getContent(); }

/** Única entrada de datos: { accion, token, empresaId, opId, datos } */
function api(peticion) {
  try {
    return { ok: true, datos: ejecutar_(peticion) };
  } catch (err) {
    return { ok: false, error: errorPublico_(err) };
  }
}

function errorPublico_(err) {
  if (err instanceof ErrorApp) return { codigo: err.codigo, mensaje: err.message, detalle: err.detalle || null };
  const ref = Utilities.getUuid().slice(0, 8);
  console.error('[' + ref + '] ' + (err && err.stack || err));
  return { codigo: 'ERROR_INTERNO', mensaje: 'Ocurrió un error inesperado. Código para soporte: ' + ref, detalle: null };
}

/**
 * ambito: 'publico' (sin identidad) | 'usuario' (identidad) | 'plataforma' (dueño del software) | 'empresa' (membresía + permiso)
 * escribe: exige opId, toma el bloqueo, es idempotente y se confirma en un único lote.
 * base: 'central' si los datos viven en la planilla central.
 */
function acciones_() {
  return Object.assign({
    'ingreso.url': { ambito: 'publico', fn: (c, d) => urlIngreso_(d) },
    'ingreso.canjear': { ambito: 'publico', fn: (c, d) => canjearTicket_(d) },
    'ingreso.salir': { ambito: 'publico', fn: (c) => cerrarSesion_(c.token) },
    'contexto': { ambito: 'usuario', fn: contexto_ }
  }, accionesAdministracion_(), accionesProductos_(), accionesPromociones_(), accionesClientes_(), accionesVentas_(), accionesFinanzas_());
}

function ejecutar_(peticion) {
  const pet = objeto_(peticion, 'Solicitud');
  const todas = acciones_();
  if (typeof pet.accion !== 'string' || !Object.prototype.hasOwnProperty.call(todas, pet.accion)) {
    throw new ErrorApp('ACCION_DESCONOCIDA', 'Acción desconocida.');
  }
  const accion = todas[pet.accion];
  const datos = pet.datos ? objeto_(pet.datos, 'Datos') : {};
  const ctx = { token: pet.token, ahora: new Date().toISOString() };
  if (accion.ambito === 'publico') return accion.fn(ctx, datos);

  ctx.usuario = identificar_(pet.token);
  ctx.esPlataforma = esPlataforma_(ctx.usuario);
  if (accion.ambito === 'plataforma' && !ctx.esPlataforma) throw new ErrorApp('SIN_PERMISO', 'Acción reservada al administrador de la plataforma.');
  if (accion.ambito === 'empresa') autorizar_(ctx, pet.empresaId, pet.accion, accion);

  if (!accion.escribe) return accion.fn(ctx, datos);
  if (typeof pet.opId !== 'string' || !/^[0-9a-f-]{36}$/i.test(pet.opId)) fallo_('Falta el identificador de operación.');
  return conBloqueo_(() => {
    const db = accion.base === 'central' ? dbCentral_() : ctx.db;
    const huella = sha256_(JSON.stringify([ctx.empresaId || '', datos]));
    const previa = db.operacion(pet.opId);
    if (previa) {
      if (previa.usuarioId !== ctx.usuario.usuarioId || previa.accion !== pet.accion || previa.huella !== huella) {
        throw new ErrorApp('OPERACION_REUTILIZADA', 'Esa operación ya se registró con otros datos.');
      }
      return JSON.parse(previa.resultado);
    }
    ctx.tx = new Tx(db, { opId: pet.opId, accion: pet.accion, usuario: ctx.usuario, empresaId: ctx.empresaId, huella, ahora: ctx.ahora });
    if (ctx.db && accion.base !== 'central') cargarConfig_(ctx);
    const resultado = accion.fn(ctx, datos);
    ctx.tx.confirmar(resultado);
    if (accion.base === 'central') CacheService.getScriptCache().remove('directorio');
    return resultado;
  });
}

function esPlataforma_(usuario) {
  return usuario.email === String(props_().getProperty('PLATAFORMA_EMAIL') || '').toLowerCase();
}

/** Resuelve la empresa SOLO a partir de las membresías del usuario identificado. */
function autorizar_(ctx, empresaId, nombreAccion, accion) {
  const dir = directorio_();
  const m = dir.membresias.find((x) => x.usuarioId === ctx.usuario.usuarioId && x.empresaId === empresaId && x.estado === 'ACTIVO');
  const empresa = m && dir.empresas.find((x) => x.empresaId === empresaId && x.estado === 'ACTIVA');
  if (!empresa) throw new ErrorApp('SIN_ACCESO', 'No tenés acceso a esa empresa.');
  ctx.empresaId = empresa.empresaId;
  ctx.membresia = m;
  ctx.permisos = permisosDe_(m);
  ctx.puede = (p) => ctx.permisos.indexOf(p) >= 0;
  ctx.db = new Db(empresa.spreadsheetId, TABLAS_EMPRESA);
  if (accion.permiso && !ctx.puede(accion.permiso)) {
    registrarDenegado_(ctx, nombreAccion);
    throw new ErrorApp('SIN_PERMISO', 'No tenés permiso para: ' + PERMISOS[accion.permiso] + '.');
  }
  // Las escrituras leen los datos recién dentro del bloqueo, para no decidir con información vieja.
  if (!accion.escribe) cargarConfig_(ctx);
}

function cargarConfig_(ctx) {
  ctx.config = leerConfig_(ctx.db);
  ctx.hoy = Utilities.formatDate(new Date(ctx.ahora), ctx.config.regional.zonaHoraria, 'yyyy-MM-dd');
}

function exigir_(ctx, permiso) {
  if (!ctx.puede(permiso)) throw new ErrorApp('SIN_PERMISO', 'No tenés permiso para: ' + PERMISOS[permiso] + '.');
}

/** Deja constancia del intento; si falla el registro no cambia el rechazo. */
function registrarDenegado_(ctx, accion) {
  try {
    const cab = ctx.db.cabecera('Auditoria');
    const fila = {
      auditoriaId: nuevoId_('aud'), fechaHora: ctx.ahora, empresaId: ctx.empresaId, usuarioId: ctx.usuario.usuarioId,
      usuarioEmail: ctx.usuario.email, accion, entidad: 'Permiso', entidadId: '-', resultado: 'DENEGADO'
    };
    Sheets.Spreadsheets.batchUpdate({
      requests: [{ appendCells: { sheetId: ctx.db.hoja('Auditoria').getSheetId(), rows: [filaApi_(cab, fila)], fields: 'userEnteredValue' } }]
    }, ctx.db.spreadsheetId);
  } catch (e) { console.error('No se registró un acceso denegado: ' + e); }
}

function contexto_(ctx) {
  const dir = directorio_();
  const empresas = dir.membresias.filter((m) => m.usuarioId === ctx.usuario.usuarioId && m.estado === 'ACTIVO').map((m) => {
    const e = dir.empresas.find((x) => x.empresaId === m.empresaId && x.estado === 'ACTIVA');
    return e && { empresaId: e.empresaId, nombre: e.nombre, rol: m.rol, usuarioNombre: m.nombre, permisos: permisosDe_(m) };
  }).filter(Boolean);
  return { email: ctx.usuario.email, esPlataforma: ctx.esPlataforma, empresas };
}
