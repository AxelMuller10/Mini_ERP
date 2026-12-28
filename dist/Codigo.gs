// Generado por tools/empaquetar.js. No editar: modificar src/ y volver a generar.
// ===== Administracion.js =====
/** Empresas, usuarios, configuración y auditoría. */
function accionesAdministracion_() {
  return {
    'plataforma.empresas': { ambito: 'plataforma', fn: listarEmpresas_ },
    'plataforma.crearEmpresa': { ambito: 'plataforma', fn: crearEmpresa_ },
    'plataforma.repararEmpresa': { ambito: 'plataforma', fn: (c, d) => completarEmpresa_(c, String(d.empresaId)) },
    'plataforma.estadoEmpresa': { ambito: 'plataforma', escribe: true, base: 'central', fn: cambiarEstadoEmpresa_ },
    'usuarios.listar': { ambito: 'empresa', permiso: 'usuarios.administrar', fn: listarUsuarios_ },
    'usuarios.guardar': { ambito: 'empresa', permiso: 'usuarios.administrar', escribe: true, base: 'central', fn: guardarUsuario_ },
    'config.leer': { ambito: 'empresa', fn: (c) => c.config },
    'config.guardar': { ambito: 'empresa', permiso: 'config.administrar', escribe: true, fn: guardarConfig_ },
    'auditoria.listar': { ambito: 'empresa', permiso: 'auditoria.ver', fn: listarAuditoria_ }
  };
}

/* ---- Empresas ---- */

function listarEmpresas_() {
  const dir = directorio_();
  return dir.empresas.map((e) => ({
    empresaId: e.empresaId, nombre: e.nombre, slug: e.slug, estado: e.estado, creadoEn: e.creadoEn,
    usuarios: dir.membresias.filter((m) => m.empresaId === e.empresaId && m.estado === 'ACTIVO').length
  }));
}

/** Reserva el registro central primero; si algo falla, repetir la llamada (o "Reparar") completa lo que falte. */
function crearEmpresa_(ctx, datos) {
  const nombre = texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 80 });
  const slug = texto_(datos.slug, 'Identificador', { obligatorio: true, max: 40 });
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fallo_('Identificador: usá minúsculas, números y guiones.');
  const adminEmail = email_(datos.adminEmail);
  const adminNombre = texto_(datos.adminNombre, 'Nombre del administrador', { obligatorio: true, max: 80 });
  const empresaId = conBloqueo_(() => {
    const db = dbCentral_();
    const existe = db.filas('Empresas').find((e) => e.slug === slug);
    if (existe) {
      if (existe.estado !== 'CREANDO') throw new ErrorApp('DUPLICADO', 'Ya existe una empresa con ese identificador.');
      return existe.empresaId;
    }
    const tx = txSistema_(ctx, db, 'plataforma.crearEmpresa');
    const id = nuevoId_('emp');
    tx.insertar('Empresas', { empresaId: id, slug, nombre, estado: 'CREANDO', creadoEn: ctx.ahora, modificadoEn: ctx.ahora });
    const u = asegurarUsuario_(tx, adminEmail, ctx.ahora);
    tx.insertar('Membresias', {
      membresiaId: nuevoId_('mem'), usuarioId: u.usuarioId, empresaId: id, nombre: adminNombre, rol: 'ADMINISTRADOR',
      permisosExtra: '[]', permisosQuitados: '[]', estado: 'ACTIVO', creadoEn: ctx.ahora, modificadoEn: ctx.ahora
    });
    tx.meta.empresaId = id;
    tx.auditar('EMPRESA_CREADA', 'Empresa', id, null, { nombre, slug, adminEmail });
    tx.confirmar({});
    return id;
  });
  return completarEmpresa_(ctx, empresaId);
}

/** Idempotente: crea la planilla si falta, hojas, columnas y parámetros ausentes; nunca pisa datos. */
function completarEmpresa_(ctx, empresaId) {
  return conBloqueo_(() => {
    const db = dbCentral_();
    const e = db.porId('Empresas', empresaId);
    if (!e) throw new ErrorApp('NO_ENCONTRADO', 'La empresa no existe.');
    const cambios = [];
    let ss;
    if (e.spreadsheetId) {
      ss = SpreadsheetApp.openById(e.spreadsheetId);
    } else {
      ss = SpreadsheetApp.create('ERP · ' + e.nombre);
      const tx = txSistema_(ctx, db, 'plataforma.planilla');
      tx.actualizar('Empresas', empresaId, { spreadsheetId: ss.getId(), modificadoEn: ctx.ahora });
      tx.auditar('PLANILLA_CREADA', 'Empresa', empresaId);
      tx.confirmar({});
      cambios.push('planilla');
    }
    cambios.push.apply(cambios, asegurarEsquema_(ss, TABLAS_EMPRESA));
    SpreadsheetApp.flush();

    const dbe = new Db(ss.getId(), TABLAS_EMPRESA);
    const txe = txSistema_(ctx, dbe, 'plataforma.completar');
    txe.meta.empresaId = empresaId;
    const inicial = configInicial_(e.nombre);
    const sembradas = Object.keys(inicial).filter((k) => !dbe.porId('Config', k));
    sembradas.forEach((k) => txe.insertar('Config', { clave: k, valor: JSON.stringify(inicial[k]), modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId }));
    const v = dbe.porId('Esquema', 'version');
    if (!v) txe.insertar('Esquema', { clave: 'version', valor: VERSION_ESQUEMA, modificadoEn: ctx.ahora });
    else if (v.valor !== VERSION_ESQUEMA) txe.actualizar('Esquema', 'version', { valor: VERSION_ESQUEMA, modificadoEn: ctx.ahora });
    if (sembradas.length) cambios.push('parámetros: ' + sembradas.join(', '));
    if (cambios.length || !v || v.valor !== VERSION_ESQUEMA) {
      txe.auditar('ESTRUCTURA_COMPLETADA', 'Empresa', empresaId, null, cambios);
      txe.confirmar({});
    }
    const problemas = verificarEsquema_(ss, TABLAS_EMPRESA);
    if (e.estado === 'CREANDO' && !problemas.length) {
      const dbc = dbCentral_();
      const tx = txSistema_(ctx, dbc, 'plataforma.activar');
      tx.actualizar('Empresas', empresaId, { estado: 'ACTIVA', modificadoEn: ctx.ahora });
      tx.auditar('EMPRESA_ACTIVADA', 'Empresa', empresaId);
      tx.confirmar({});
    }
    CacheService.getScriptCache().remove('directorio');
    return { empresaId, cambios, problemas };
  });
}

function txSistema_(ctx, db, accion) {
  return new Tx(db, { opId: Utilities.getUuid(), accion, usuario: ctx.usuario, huella: '', ahora: ctx.ahora });
}

function cambiarEstadoEmpresa_(ctx, datos) {
  const estado = uno_(datos.estado, ['ACTIVA', 'INACTIVA'], 'Estado');
  const e = ctx.tx.db.porId('Empresas', datos.empresaId);
  if (!e || e.estado === 'CREANDO') throw new ErrorApp('NO_ENCONTRADO', 'La empresa no existe o no terminó de crearse.');
  const antes = e.estado;
  ctx.tx.meta.empresaId = e.empresaId;
  ctx.tx.actualizar('Empresas', e.empresaId, { estado, modificadoEn: ctx.ahora });
  ctx.tx.auditar('EMPRESA_ESTADO', 'Empresa', e.empresaId, { estado: antes }, { estado });
  return { empresaId: e.empresaId, estado };
}

/* ---- Usuarios ---- */

function asegurarUsuario_(tx, email, ahora) {
  const u = tx.db.filas('Usuarios').find((x) => x.email === email);
  return u || tx.insertar('Usuarios', { usuarioId: nuevoId_('usr'), email, estado: 'ACTIVO', creadoEn: ahora, modificadoEn: ahora });
}

function listarUsuarios_(ctx) {
  const dir = directorio_();
  return {
    permisos: PERMISOS, roles: ROLES,
    filas: dir.membresias.filter((m) => m.empresaId === ctx.empresaId).map((m) => ({
      membresiaId: m.membresiaId, nombre: m.nombre, rol: m.rol, estado: m.estado,
      email: dir.usuarios.find((u) => u.usuarioId === m.usuarioId).email, permisos: permisosDe_(m), soyYo: m.usuarioId === ctx.usuario.usuarioId
    }))
  };
}

function guardarUsuario_(ctx, datos) {
  const db = ctx.tx.db;
  const rol = uno_(datos.rol, Object.keys(ROLES), 'Rol');
  const estado = uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado');
  const nombre = texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 80 });
  let extra = [], quitados = [];
  if (rol === 'OPERADOR' && datos.permisos) {
    const pedidos = lista_(datos.permisos, 'Permisos', 100).map((p) => uno_(p, Object.keys(PERMISOS), 'Permisos'));
    extra = pedidos.filter((p) => ROLES.OPERADOR.indexOf(p) < 0);
    quitados = ROLES.OPERADOR.filter((p) => pedidos.indexOf(p) < 0);
  }
  const cambios = {
    nombre, rol, estado, permisosExtra: JSON.stringify(extra), permisosQuitados: JSON.stringify(quitados), modificadoEn: ctx.ahora
  };
  let m;
  if (datos.membresiaId) {
    m = db.porId('Membresias', datos.membresiaId);
    if (!m || m.empresaId !== ctx.empresaId) throw new ErrorApp('NO_ENCONTRADO', 'El usuario no existe.');
    const antes = resumenMembresia_(m);
    ctx.tx.actualizar('Membresias', m.membresiaId, cambios);
    ctx.tx.auditar('USUARIO_MODIFICADO', 'Membresia', m.membresiaId, antes, resumenMembresia_(m));
  } else {
    const u = asegurarUsuario_(ctx.tx, email_(datos.email), ctx.ahora);
    if (db.filas('Membresias').some((x) => x.usuarioId === u.usuarioId && x.empresaId === ctx.empresaId)) {
      throw new ErrorApp('DUPLICADO', 'Ese correo ya está registrado en la empresa.');
    }
    m = ctx.tx.insertar('Membresias', Object.assign({
      membresiaId: nuevoId_('mem'), usuarioId: u.usuarioId, empresaId: ctx.empresaId, creadoEn: ctx.ahora
    }, cambios));
    ctx.tx.auditar('USUARIO_AUTORIZADO', 'Membresia', m.membresiaId, null, Object.assign({ email: u.email }, resumenMembresia_(m)));
  }
  const admins = db.filas('Membresias').filter((x) => x.empresaId === ctx.empresaId && x.rol === 'ADMINISTRADOR' && x.estado === 'ACTIVO');
  if (!admins.length) throw new ErrorApp('ULTIMO_ADMIN', 'La empresa debe conservar al menos un administrador activo.');
  return { membresiaId: m.membresiaId };
}

function resumenMembresia_(m) {
  return { nombre: m.nombre, rol: m.rol, estado: m.estado, permisosExtra: m.permisosExtra, permisosQuitados: m.permisosQuitados };
}

/* ---- Configuración ---- */

function leerConfig_(db) {
  const c = {};
  db.filas('Config').forEach((f) => { c[f.clave] = JSON.parse(f.valor); });
  return c;
}

const CONFIG_LISTAS = ['canales', 'mediosPago', 'categoriasGasto', 'unidades', 'socios'];

function guardarConfig_(ctx, datos) {
  const claves = ['empresa', 'marca', 'ventas'].concat(CONFIG_LISTAS);
  const recibidas = Object.keys(datos);
  if (!recibidas.length) fallo_('No hay cambios.');
  recibidas.forEach((clave) => {
    uno_(clave, claves, 'Parámetro');
    const antes = leerConfig_(ctx.db)[clave];
    const valor = validarConfig_(clave, datos[clave], antes);
    if (JSON.stringify(antes) === JSON.stringify(valor)) return;
    ctx.tx.actualizar('Config', clave, { valor: JSON.stringify(valor), modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId });
    ctx.tx.auditar('CONFIG_MODIFICADA', 'Config', clave, sinLogo_(antes), sinLogo_(valor));
  });
  if (!ctx.tx.auditorias) fallo_('No hay cambios.');
  return leerConfig_(ctx.db);
}

function sinLogo_(v) { return v && v.logo ? Object.assign({}, v, { logo: '[imagen]' }) : v; }

function validarConfig_(clave, v, antes) {
  if (clave === 'empresa') {
    objeto_(v, 'Empresa');
    return {
      nombreComercial: texto_(v.nombreComercial, 'Nombre comercial', { obligatorio: true, max: 80 }),
      telefono: texto_(v.telefono, 'Teléfono', { max: 40 }) || '', email: v.email ? email_(v.email) : '',
      direccion: texto_(v.direccion, 'Dirección') || ''
    };
  }
  if (clave === 'marca') {
    objeto_(v, 'Marca');
    ['colorPrimario', 'colorSecundario'].forEach((k) => { if (!/^#[0-9a-f]{6}$/i.test(String(v[k]))) fallo_('Color inválido.'); });
    const logo = v.logo || '';
    if (logo && (typeof logo !== 'string' || logo.length > 40000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo))) {
      fallo_('Logo: usá una imagen PNG, JPG o WebP más liviana.');
    }
    return { colorPrimario: v.colorPrimario, colorSecundario: v.colorSecundario, logo };
  }
  if (clave === 'ventas') {
    objeto_(v, 'Ventas');
    return {
      descuentoMaxPorc: numero_(v.descuentoMaxPorc, 'Descuento máximo', { obligatorio: true, min: 0, max: 100 }),
      globalSobrePromociones: v.globalSobrePromociones === true
    };
  }
  // Listas: los elementos usados en el historial no se borran, se desactivan.
  const ids = {};
  const nuevos = lista_(v, clave, 60).map((x) => {
    objeto_(x, clave);
    const previo = antes.find((a) => a.id === x.id);
    const id = previo ? previo.id : nuevoId_(clave.slice(0, 3));
    if (ids[id]) fallo_('Elemento repetido en ' + clave + '.');
    ids[id] = true;
    return { id, nombre: texto_(x.nombre, 'Nombre', { obligatorio: true, max: 60 }), activo: x.activo !== false };
  });
  if (antes.some((a) => !ids[a.id])) fallo_('Los elementos existentes se desactivan, no se eliminan.');
  if (!nuevos.some((x) => x.activo)) fallo_('Debe quedar al menos un elemento activo.');
  return nuevos;
}

function elegir_(ctx, clave, id, nombre) {
  const x = ctx.config[clave].find((e) => e.id === id && e.activo);
  if (!x) fallo_(nombre + ': seleccioná una opción válida.');
  return x;
}

/* ---- Auditoría ---- */

function listarAuditoria_(ctx, datos) {
  const zona = ctx.config.regional.zonaHoraria;
  const central = dbCentral_().filas('Auditoria').filter((a) => a.empresaId === ctx.empresaId);
  const filas = ctx.db.filas('Auditoria').concat(central).map((a) => Object.assign({}, a, {
    fecha: Utilities.formatDate(new Date(a.fechaHora), zona, 'yyyy-MM-dd')
  })).sort((a, b) => (a.fechaHora < b.fechaHora ? 1 : -1));
  const q = normalizar_(datos.q);
  return paginar_(filtrarFechas_(filas, datos).filter((a) => !q || normalizar_([a.accion, a.entidad, a.usuarioEmail, a.entidadId].join(' ')).indexOf(q) >= 0), datos);
}

// ===== Api.js =====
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
  const plantilla = HtmlService.createTemplateFromFile('index');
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

// ===== Autenticacion.js =====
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

// ===== Clientes.js =====
/** Clientes, cuentas corrientes y cobros. El saldo solo cambia mediante movimientos. */
function accionesClientes_() {
  return {
    'clientes.listar': { ambito: 'empresa', permiso: 'clientes.ver', fn: listarClientes_ },
    'clientes.cuenta': { ambito: 'empresa', permiso: 'clientes.ver', fn: cuentaCliente_ },
    'clientes.guardar': { ambito: 'empresa', permiso: 'clientes.editar', escribe: true, fn: guardarCliente_ },
    'cobros.registrar': { ambito: 'empresa', permiso: 'cobros.crear', escribe: true, fn: registrarCobro_ },
    'cobros.anular': { ambito: 'empresa', permiso: 'cobros.anular', escribe: true, fn: anularCobro_ }
  };
}

function saldoCliente_(ctx, id) { return (ctx.db.porId('SaldosClientes', id) || { saldo: 0 }).saldo; }

function listarClientes_(ctx) {
  return ctx.db.filas('Clientes').map((c) => {
    const saldo = saldoCliente_(ctx, c.clienteId);
    return Object.assign({}, c, { saldo, excedido: c.limiteCredito !== null && saldo > c.limiteCredito });
  });
}

function guardarCliente_(ctx, datos) {
  const previo = datos.clienteId ? ctx.db.porId('Clientes', datos.clienteId) : null;
  if (datos.clienteId && !previo) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const c = {
    nombre: texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 120 }),
    telefono: texto_(datos.telefono, 'Teléfono', { max: 40 }),
    email: datos.email ? email_(datos.email) : null,
    direccion: texto_(datos.direccion, 'Dirección'),
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }),
    limiteCredito: numero_(datos.limiteCredito, 'Límite de crédito', { min: 0 }),
    estado: uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado')
  };
  if (c.limiteCredito !== (previo ? previo.limiteCredito : null)) exigir_(ctx, 'clientes.credito');
  if (previo) {
    if (datos.version !== previo.version) throw new ErrorApp('CONFLICTO', 'Otra persona modificó este cliente. Volvé a abrirlo antes de guardar.');
    const dif = diferencias_(previo, c) || fallo_('No hay cambios para guardar.');
    ctx.tx.actualizar('Clientes', previo.clienteId, Object.assign({ version: previo.version + 1, modificadoEn: ctx.ahora }, c));
    ctx.tx.auditar('CLIENTE_MODIFICADO', 'Cliente', previo.clienteId, dif.antes, dif.despues);
    return { clienteId: previo.clienteId };
  }
  const clienteId = nuevoId_('cli');
  ctx.tx.insertar('Clientes', Object.assign({ clienteId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, c));
  ctx.tx.auditar('CLIENTE_CREADO', 'Cliente', clienteId, null, c);
  return { clienteId };
}

/** importe con signo: positivo aumenta la deuda, negativo la reduce. */
function moverCuenta_(ctx, clienteId, tipo, importe, refTipo, refId) {
  const actual = ctx.db.porId('SaldosClientes', clienteId);
  const saldo = pesos_(cent_(actual ? actual.saldo : 0) + cent_(importe));
  if (actual) ctx.tx.actualizar('SaldosClientes', clienteId, { saldo, modificadoEn: ctx.ahora });
  else ctx.tx.insertar('SaldosClientes', { clienteId, saldo, modificadoEn: ctx.ahora });
  ctx.tx.insertar('MovCuentaCorriente', {
    movCcId: nuevoId_('mcc'), fecha: ctx.hoy, fechaHora: ctx.ahora, clienteId, tipo, importe, saldoPosterior: saldo, refTipo, refId,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
  return saldo;
}

function cuentaCliente_(ctx, datos) {
  const c = ctx.db.porId('Clientes', datos.clienteId);
  if (!c) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const medios = nombresLista_(ctx, 'mediosPago');
  const pagos = {};
  ctx.db.filas('Pagos').forEach((p) => { (pagos[p.refId] = pagos[p.refId] || []).push(medios[p.medioId]); });
  const filas = ctx.db.filas('MovCuentaCorriente').filter((m) => m.clienteId === c.clienteId).reverse();
  const r = paginar_(filas, datos);
  r.filas = r.filas.map((m) => {
    const ref = ctx.db.porId(m.refTipo === 'COBRO' ? 'Cobros' : 'Ventas', m.refId);
    return Object.assign({}, m, {
      numero: ref ? ref.numero : null, refEstado: ref ? ref.estado : null, medios: m.refTipo === 'COBRO' ? (pagos[m.refId] || []).join(', ') : ''
    });
  });
  r.cliente = Object.assign({}, c, { saldo: saldoCliente_(ctx, c.clienteId) });
  return r;
}

function registrarCobro_(ctx, datos) {
  const c = ctx.db.porId('Clientes', datos.clienteId);
  if (!c) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const pagos = validarPagos_(ctx, datos.pagos);
  const total = pesos_(pagos.reduce((a, p) => a + cent_(p.importe), 0));
  if (!total) fallo_('Ingresá el importe cobrado.');
  const saldo = saldoCliente_(ctx, c.clienteId);
  if (cent_(total) > cent_(saldo)) {
    pedirConfirmacion_(datos, [{ tipo: 'SALDO_A_FAVOR', mensaje: 'El cobro supera la deuda: quedará saldo a favor del cliente.' }]);
  }
  const cobroId = nuevoId_('cob');
  const numero = siguienteNumero_(ctx, 'cobro');
  ctx.tx.insertar('Cobros', {
    cobroId, numero, fecha: ctx.hoy, fechaHora: ctx.ahora, clienteId: c.clienteId, total,
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO',
    opId: ctx.tx.meta.opId
  });
  registrarPagos_(ctx, pagos, 'COBRO', cobroId, 'COBRO_CUENTA', c.nombre);
  const saldoPosterior = moverCuenta_(ctx, c.clienteId, 'PAGO', -total, 'COBRO', cobroId);
  ctx.tx.auditar('COBRO_REGISTRADO', 'Cobro', cobroId, { saldo }, { saldo: saldoPosterior, total, pagos });
  return { cobroId, numero, total, saldo: saldoPosterior };
}

function anularCobro_(ctx, datos) {
  const { fila } = marcarAnulado_(ctx, 'Cobros', datos, 'COBRO_ANULADO', 'Cobro');
  revertirDinero_(ctx, 'COBRO', fila.cobroId);
  return { saldo: moverCuenta_(ctx, fila.clienteId, 'ANULACION_PAGO', fila.total, 'COBRO', fila.cobroId) };
}

// ===== Datos.js =====
/**
 * Acceso a datos.
 *  - Lecturas: SpreadsheetApp, hoja completa en bloque, una vez por ejecución.
 *  - Escrituras: un único spreadsheets.batchUpdate por operación. La API lo aplica de forma atómica,
 *    así que la venta, sus pagos, el stock, la auditoría y la marca de idempotencia se graban todos o ninguno.
 *  - Los textos viajan como stringValue: Sheets nunca los interpreta como fórmula.
 */
class Db {
  constructor(spreadsheetId, tablas) {
    this.spreadsheetId = spreadsheetId;
    this.tablas = tablas;
    this.cache = {};
  }

  hoja(tabla) {
    if (!this.tablas[tabla]) throw new Error('Tabla desconocida: ' + tabla);
    if (!this.ss) this.ss = SpreadsheetApp.openById(this.spreadsheetId);
    const hoja = this.ss.getSheetByName(tabla);
    if (!hoja) throw new ErrorApp('ESQUEMA_INVALIDO', 'Falta la hoja ' + tabla + '. Un administrador de plataforma debe reparar la empresa.');
    return hoja;
  }

  /** Todas las filas como objetos. Celda vacía = null. */
  filas(tabla) {
    return this.cargar(tabla).filas;
  }

  cargar(tabla) {
    if (this.cache[tabla]) return this.cache[tabla];
    const valores = this.hoja(tabla).getDataRange().getValues();
    const cabecera = valores[0].map(String);
    const clave = this.tablas[tabla][0];
    this.tablas[tabla].forEach((c) => {
      if (cabecera.indexOf(c) < 0) throw new ErrorApp('ESQUEMA_INVALIDO', 'Falta la columna ' + c + ' en ' + tabla + '.');
    });
    const filas = [];
    const indice = new Map();
    for (let i = 1; i < valores.length; i++) {
      const obj = {};
      cabecera.forEach((c, j) => { if (c) obj[c] = valores[i][j] === '' ? null : valores[i][j]; });
      if (obj[clave] === null) continue;
      Object.defineProperty(obj, '_fila', { value: i + 1, enumerable: false });
      filas.push(obj);
      indice.set(String(obj[clave]), obj);
    }
    return (this.cache[tabla] = { filas, indice, cabecera });
  }

  porId(tabla, id) {
    return (id && this.cargar(tabla).indice.get(String(id))) || null;
  }

  /** Cabecera real de la hoja sin leer los datos. */
  cabecera(tabla) {
    if (this.cache[tabla]) return this.cache[tabla].cabecera;
    const hoja = this.hoja(tabla);
    return hoja.getRange(1, 1, 1, hoja.getLastColumn()).getValues()[0].map(String);
  }

  /** Busca una operación previa leyendo solo la columna de identificadores. */
  operacion(opId) {
    const hoja = this.hoja('Operaciones');
    const n = hoja.getLastRow() - 1;
    if (n < 1) return null;
    const ids = hoja.getRange(2, 1, n, 1).getValues();
    for (let i = n - 1; i >= 0; i--) {
      if (String(ids[i][0]) === opId) {
        const cab = this.cabecera('Operaciones');
        const fila = hoja.getRange(i + 2, 1, 1, cab.length).getValues()[0];
        const op = {};
        cab.forEach((c, j) => { op[c] = fila[j]; });
        return op;
      }
    }
    return null;
  }
}

/** Unidad de trabajo: acumula cambios en memoria y los graba juntos en confirmar(). */
class Tx {
  constructor(db, meta) {
    this.db = db;
    this.meta = meta; // { opId, accion, usuario, empresaId, huella, ahora }
    this.altas = [];
    this.cambios = new Map();
    this.auditorias = 0;
  }

  insertar(tabla, obj) {
    const permitidas = this.db.tablas[tabla];
    Object.keys(obj).forEach((c) => { if (permitidas.indexOf(c) < 0) throw new Error('Columna desconocida ' + tabla + '.' + c); });
    const fila = Object.assign({}, obj);
    this.altas.push({ tabla, fila });
    const cache = this.db.cache[tabla];
    if (cache) {
      cache.filas.push(fila);
      cache.indice.set(String(fila[permitidas[0]]), fila);
    }
    return fila;
  }

  actualizar(tabla, id, cambios) {
    const fila = this.db.porId(tabla, id);
    if (!fila) throw new ErrorApp('NO_ENCONTRADO', 'El registro no existe.');
    Object.keys(cambios).forEach((c) => {
      if (this.db.tablas[tabla].indexOf(c) < 0) throw new Error('Columna desconocida ' + tabla + '.' + c);
    });
    Object.assign(fila, cambios);
    if (fila._fila) this.cambios.set(tabla + '|' + id, { tabla, fila });
    return fila;
  }

  auditar(accion, entidad, entidadId, antes, despues, motivo) {
    this.auditorias++;
    this.insertar('Auditoria', {
      auditoriaId: nuevoId_('aud'), fechaHora: this.meta.ahora, empresaId: this.meta.empresaId || null,
      usuarioId: this.meta.usuario.usuarioId, usuarioEmail: this.meta.usuario.email, accion, entidad,
      entidadId: String(entidadId), antes: jsonCelda_(antes), despues: jsonCelda_(despues), motivo: motivo || null,
      resultado: 'OK', opId: this.meta.opId
    });
  }

  confirmar(resultado) {
    if (!this.auditorias) throw new Error('Operación de escritura sin auditoría: ' + this.meta.accion);
    const json = JSON.stringify(resultado === undefined ? null : resultado);
    if (json.length > 45000) throw new Error('Resultado demasiado grande para registrar: ' + this.meta.accion);
    this.insertar('Operaciones', {
      opId: this.meta.opId, accion: this.meta.accion, usuarioId: this.meta.usuario.usuarioId, huella: this.meta.huella,
      resultado: json, fechaHora: this.meta.ahora
    });
    grabarLote_(this.db, this.pedidos(), this.meta.opId);
  }

  pedidos() {
    const pedidos = [];
    this.cambios.forEach(({ tabla, fila }) => {
      pedidos.push({
        updateCells: {
          start: { sheetId: this.db.hoja(tabla).getSheetId(), rowIndex: fila._fila - 1, columnIndex: 0 },
          rows: [filaApi_(this.db.cabecera(tabla), fila)], fields: 'userEnteredValue'
        }
      });
    });
    const porTabla = {};
    this.altas.forEach(({ tabla, fila }) => { (porTabla[tabla] = porTabla[tabla] || []).push(fila); });
    Object.keys(porTabla).forEach((tabla) => {
      const cab = this.db.cabecera(tabla);
      pedidos.push({
        appendCells: {
          sheetId: this.db.hoja(tabla).getSheetId(), rows: porTabla[tabla].map((f) => filaApi_(cab, f)), fields: 'userEnteredValue'
        }
      });
    });
    return pedidos;
  }
}

function filaApi_(cabecera, obj) {
  return { values: cabecera.map((c) => celdaApi_(obj[c])) };
}

function celdaApi_(v) {
  if (v === null || v === undefined || v === '') return {};
  if (typeof v === 'number') {
    if (!isFinite(v)) throw new Error('Número inválido');
    return { userEnteredValue: { numberValue: v } };
  }
  if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } };
  return { userEnteredValue: { stringValue: String(v) } };
}

/** Graba con reintento por cuota. Ante un error ambiguo consulta si la operación llegó a registrarse. */
function grabarLote_(db, requests, opId) {
  for (let intento = 0; ; intento++) {
    try {
      Sheets.Spreadsheets.batchUpdate({ requests }, db.spreadsheetId);
      SpreadsheetApp.flush(); // descarta lecturas en caché anteriores a la escritura por API
      return;
    } catch (e) {
      const mensaje = String(e && e.message);
      if (/429|quota|rate limit/i.test(mensaje)) {
        if (intento < 3) { Utilities.sleep(Math.pow(2, intento) * 1000 + Math.floor(Math.random() * 500)); continue; }
        throw new ErrorApp('OCUPADO', 'Google limitó temporalmente las escrituras. No se guardó nada; reintentá en un minuto.');
      }
      console.error('Error de escritura ' + opId + ': ' + mensaje);
      let grabada;
      try {
        const col = Sheets.Spreadsheets.Values.get(db.spreadsheetId, 'Operaciones!A:A').values || [];
        grabada = col.some((f) => f[0] === opId);
      } catch (e2) {
        throw new ErrorApp('RESULTADO_DESCONOCIDO', 'No se pudo confirmar si la operación quedó guardada. Reintentá: no se duplicará.');
      }
      if (grabada) return;
      throw new ErrorApp('ERROR_ESCRITURA', 'No se guardó la operación. Reintentá: no se duplicará.');
    }
  }
}

function jsonCelda_(v) {
  if (v === null || v === undefined) return null;
  const s = JSON.stringify(v);
  return s.length > 20000 ? s.slice(0, 20000) + '…[recortado]' : s;
}

// ===== Esquema.js =====
/**
 * Modelo de datos. Cada tabla es una hoja; la primera columna es siempre el identificador.
 * Para evolucionar: agregar columnas AL FINAL (o tablas) y subir VERSION_ESQUEMA.
 * asegurarEsquema_ aplica los agregados sin tocar los datos existentes.
 */
const VERSION_APP = '0.3.0';
const VERSION_ESQUEMA = 2;

const TABLAS_COMUNES = {
  Operaciones: ['opId', 'accion', 'usuarioId', 'huella', 'resultado', 'fechaHora'],
  Auditoria: ['auditoriaId', 'fechaHora', 'empresaId', 'usuarioId', 'usuarioEmail', 'accion', 'entidad', 'entidadId',
    'antes', 'despues', 'motivo', 'resultado', 'opId'],
  Esquema: ['clave', 'valor', 'modificadoEn']
};

const TABLAS_CENTRAL = Object.assign({
  Empresas: ['empresaId', 'slug', 'nombre', 'spreadsheetId', 'estado', 'creadoEn', 'modificadoEn'],
  Usuarios: ['usuarioId', 'email', 'googleSub', 'estado', 'creadoEn', 'modificadoEn'],
  Membresias: ['membresiaId', 'usuarioId', 'empresaId', 'nombre', 'rol', 'permisosExtra', 'permisosQuitados', 'estado',
    'creadoEn', 'modificadoEn'],
  Sesiones: ['sesionId', 'usuarioId', 'creadoEn', 'venceEn', 'revocadaEn']
}, TABLAS_COMUNES);

const TABLAS_EMPRESA = Object.assign({
  Config: ['clave', 'valor', 'modificadoEn', 'modificadoPor'],
  Contadores: ['contadorId', 'valor'],
  Categorias: ['categoriaId', 'nombre', 'padreId', 'estado', 'creadoEn', 'modificadoEn'],
  Productos: ['productoId', 'sku', 'nombre', 'descripcion', 'marca', 'categoriaId', 'unidadBase', 'costo', 'precio',
    'stockMinimo', 'stockSeguridad', 'puntoReposicion', 'stockObjetivo', 'codigoBarras', 'ubicacion', 'estado',
    'version', 'creadoEn', 'modificadoEn'],
  Presentaciones: ['presentacionId', 'productoId', 'nombre', 'factor', 'precio', 'estado', 'creadoEn', 'modificadoEn'],
  Stock: ['productoId', 'cantidad', 'modificadoEn'],
  MovStock: ['movStockId', 'fecha', 'fechaHora', 'productoId', 'tipo', 'cantidad', 'unidad', 'factor', 'cantidadBase',
    'stockPosterior', 'costoUnitario', 'refTipo', 'refId', 'motivo', 'usuarioId', 'opId'],
  Clientes: ['clienteId', 'nombre', 'telefono', 'email', 'direccion', 'observaciones', 'limiteCredito', 'estado',
    'version', 'creadoEn', 'modificadoEn'],
  SaldosClientes: ['clienteId', 'saldo', 'modificadoEn'],
  MovCuentaCorriente: ['movCcId', 'fecha', 'fechaHora', 'clienteId', 'tipo', 'importe', 'saldoPosterior', 'refTipo',
    'refId', 'usuarioId', 'opId'],
  Ventas: ['ventaId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'canalId', 'entrega',
    'direccionEntrega', 'clienteId', 'clienteNombre', 'bruto', 'descuentoLineas', 'descuentoGlobalPorc',
    'descuentoGlobal', 'total', 'cobrado', 'pendiente', 'descuentoAutorizadoPor', 'observaciones', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'comprobanteExternoId', 'sistemaExterno', 'sincEstado', 'sincFecha',
    'sincError', 'opId'],
  VentasDetalle: ['detalleId', 'ventaId', 'linea', 'productoId', 'sku', 'productoNombre', 'presentacionId',
    'presentacionNombre', 'factor', 'cantidad', 'cantidadBase', 'precioBase', 'descuentoTipo', 'descuentoValor',
    'descuentoLinea', 'descuentoGlobal', 'neto', 'precioFinal', 'costoUnitario',
    'promocionId', 'descuentoNombre'],
  Promociones: ['promocionId', 'nombre', 'tipo', 'productoId', 'presentacionId', 'cantidadMinima', 'porcentaje', 'componentes',
    'precioCombo', 'desde', 'hasta', 'estado', 'version', 'creadoEn', 'modificadoEn'],
  PreciosCliente: ['precioClienteId', 'clienteId', 'productoId', 'presentacionId', 'precio', 'estado', 'creadoEn', 'modificadoEn'],
  Cobros: ['cobroId', 'numero', 'fecha', 'fechaHora', 'clienteId', 'total', 'observaciones', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Pagos: ['pagoId', 'refTipo', 'refId', 'medioId', 'importe', 'fecha', 'fechaHora'],
  MovDinero: ['movDineroId', 'fecha', 'fechaHora', 'medioId', 'tipo', 'importe', 'refTipo', 'refId', 'detalle',
    'usuarioId', 'opId'],
  Arqueos: ['arqueoId', 'fecha', 'fechaHora', 'medioId', 'esperado', 'contado', 'diferencia', 'ajustado', 'observaciones',
    'usuarioId', 'opId'],
  Gastos: ['gastoId', 'fecha', 'fechaHora', 'categoriaId', 'concepto', 'importe', 'medioId', 'observaciones',
    'usuarioId', 'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Retiros: ['retiroId', 'fecha', 'fechaHora', 'socioId', 'importe', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId']
}, TABLAS_COMUNES);

/** Parámetros iniciales editables. No contiene datos comerciales reales. */
function configInicial_(nombreEmpresa) {
  const lista = (pares) => pares.map(([id, nombre]) => ({ id, nombre, activo: true }));
  return {
    empresa: { nombreComercial: nombreEmpresa, telefono: '', email: '', direccion: '' },
    marca: { colorPrimario: '#17494d', colorSecundario: '#b4552d', logo: '' },
    regional: { moneda: 'ARS', zonaHoraria: 'America/Argentina/Buenos_Aires' },
    ventas: { descuentoMaxPorc: 0, globalSobrePromociones: false },
    canales: lista([['mostrador', 'Mostrador'], ['whatsapp', 'WhatsApp']]),
    mediosPago: lista([['efectivo', 'Efectivo'], ['transferencia', 'Transferencia bancaria'], ['debito', 'Tarjeta de débito'],
      ['credito', 'Tarjeta de crédito'], ['mercadopago', 'Mercado Pago']]),
    categoriasGasto: lista([['sueldos', 'Sueldos'], ['combustible', 'Combustible'], ['vehiculos', 'Cuotas de vehículos'],
      ['servicios', 'Servicios'], ['alquileres', 'Alquileres del negocio'], ['mantenimiento', 'Mantenimiento'],
      ['impuestos', 'Impuestos'], ['otros', 'Otros gastos operativos']]),
    unidades: lista([['unidad', 'Unidad'], ['kg', 'Kilogramo'], ['litro', 'Litro']]),
    socios: lista([['socio1', 'Socio 1'], ['socio2', 'Socio 2']])
  };
}

/**
 * Crea hojas y columnas faltantes. Idempotente: no borra ni reordena nada.
 * Devuelve la lista de cambios aplicados (vacía si ya estaba todo).
 */
function asegurarEsquema_(ss, tablas) {
  const cambios = [];
  Object.keys(tablas).forEach((nombre) => {
    const columnas = tablas[nombre];
    let hoja = ss.getSheetByName(nombre);
    if (!hoja) {
      hoja = ss.insertSheet(nombre);
      cambios.push('hoja ' + nombre);
    }
    const ancho = hoja.getLastColumn();
    const actuales = ancho ? hoja.getRange(1, 1, 1, ancho).getValues()[0].map(String) : [];
    if (actuales.length && actuales[0] !== columnas[0]) {
      throw new ErrorApp('ESQUEMA_INVALIDO', 'La hoja ' + nombre + ' no tiene la columna clave esperada (' + columnas[0] + ').');
    }
    const faltan = columnas.filter((c) => actuales.indexOf(c) < 0);
    if (faltan.length) {
      const necesarias = actuales.length + faltan.length;
      if (hoja.getMaxColumns() < necesarias) hoja.insertColumnsAfter(hoja.getMaxColumns(), necesarias - hoja.getMaxColumns());
      hoja.getRange(1, actuales.length + 1, 1, faltan.length).setValues([faltan]).setFontWeight('bold');
      hoja.setFrozenRows(1);
      cambios.push(nombre + ': ' + faltan.join(', '));
    }
  });
  const sobrante = ss.getSheets().filter((h) => !tablas[h.getName()] && h.getLastRow() === 0);
  sobrante.forEach((h) => ss.deleteSheet(h));
  return cambios;
}

/** Diagnóstico de consistencia de la estructura, sin modificar nada. */
function verificarEsquema_(ss, tablas) {
  const problemas = [];
  Object.keys(tablas).forEach((nombre) => {
    const hoja = ss.getSheetByName(nombre);
    if (!hoja) { problemas.push('Falta la hoja ' + nombre); return; }
    const valores = hoja.getDataRange().getValues();
    const cab = valores[0].map(String);
    tablas[nombre].forEach((c) => { if (cab.indexOf(c) < 0) problemas.push(nombre + ': falta la columna ' + c); });
    const vistos = {};
    valores.slice(1).forEach((f, i) => {
      const id = String(f[0]);
      if (!id) problemas.push(nombre + ': fila ' + (i + 2) + ' sin identificador');
      else if (vistos[id]) problemas.push(nombre + ': identificador duplicado ' + id);
      vistos[id] = true;
    });
  });
  return problemas;
}

// ===== Finanzas.js =====
/** Dinero, gastos, retiros de socios y resumen. Cada medio de pago lleva su propio saldo. */
function accionesFinanzas_() {
  const g = { ambito: 'empresa', permiso: 'gastos.gestionar' };
  const r = { ambito: 'empresa', permiso: 'retiros.gestionar' };
  const e = { escribe: true };
  return {
    'caja.movimientos': { ambito: 'empresa', permiso: 'caja.ver', fn: listarCaja_ },
    'caja.mover': { ambito: 'empresa', permiso: 'caja.operar', escribe: true, fn: moverCaja_ },
    'caja.arquear': { ambito: 'empresa', permiso: 'caja.operar', escribe: true, fn: arquearCaja_ },
    'caja.arqueos': { ambito: 'empresa', permiso: 'caja.ver', fn: listarArqueos_ },
    'gastos.listar': Object.assign({}, g, { fn: (c, d) => listarEgresos_(c, d, 'Gastos') }),
    'gastos.registrar': Object.assign({}, g, e, { fn: registrarGasto_ }),
    'gastos.anular': Object.assign({}, g, e, { fn: (c, d) => anularEgreso_(c, d, 'Gastos', 'GASTO') }),
    'retiros.listar': Object.assign({}, r, { fn: listarRetiros_ }),
    'retiros.registrar': Object.assign({}, r, e, { fn: registrarRetiro_ }),
    'retiros.anular': Object.assign({}, r, e, { fn: (c, d) => anularEgreso_(c, d, 'Retiros', 'RETIRO') }),
    'inicio.resumen': { ambito: 'empresa', fn: resumen_ }
  };
}

function nombresLista_(ctx, clave) {
  const r = {};
  ctx.config[clave].forEach((x) => { r[x.id] = x.nombre; });
  return r;
}

function validarPagos_(ctx, pagos) {
  return lista_(pagos, 'Pagos', 10).map((p) => ({
    medioId: elegir_(ctx, 'mediosPago', objeto_(p, 'Pago').medioId, 'Medio de pago').id, importe: importe_(p.importe, 'Importe del pago')
  }));
}

function moverDinero_(ctx, medioId, tipo, importe, refTipo, refId, detalle, fecha) {
  ctx.tx.insertar('MovDinero', {
    movDineroId: nuevoId_('mdi'), fecha: fecha || ctx.hoy, fechaHora: ctx.ahora, medioId, tipo, importe, refTipo, refId, detalle: detalle || null,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
}

function registrarPagos_(ctx, pagos, refTipo, refId, tipoMov, detalle) {
  pagos.forEach((p) => {
    ctx.tx.insertar('Pagos', { pagoId: nuevoId_('pag'), refTipo, refId, medioId: p.medioId, importe: p.importe, fecha: ctx.hoy, fechaHora: ctx.ahora });
    moverDinero_(ctx, p.medioId, tipoMov, p.importe, refTipo, refId, detalle);
  });
}

/** Movimiento compensatorio de cada movimiento original. La anulación lleva la fecha en que se anula. */
function revertirDinero_(ctx, refTipo, refId) {
  ctx.db.filas('MovDinero').filter((m) => m.refTipo === refTipo && m.refId === refId).forEach((m) => {
    moverDinero_(ctx, m.medioId, 'ANULACION_' + m.tipo, -m.importe, refTipo, refId, m.detalle);
  });
}

function listarCaja_(ctx, datos) {
  const medios = nombresLista_(ctx, 'mediosPago');
  const usuarios = mapaUsuarios_(ctx);
  const saldos = saldosCaja_(ctx);
  const filas = filtrarFechas_(ctx.db.filas('MovDinero'), datos).filter((m) => !datos.medioId || m.medioId === datos.medioId).reverse();
  const r = paginar_(filas, datos);
  // El detalle de un retiro solo lo ve quien gestiona retiros.
  const verRetiros = ctx.puede('retiros.gestionar');
  r.filas = r.filas.map((m) => Object.assign({}, m, {
    medio: medios[m.medioId], usuario: usuarios[m.usuarioId] || '', detalle: m.refTipo === 'RETIRO' && !verRetiros ? null : m.detalle
  }));
  r.saldos = ctx.config.mediosPago.filter((x) => x.activo || saldos[x.id]).map((x) => ({ medioId: x.id, medio: x.nombre, saldo: pesos_(saldos[x.id] || 0) }));
  return r;
}

/** Saldo por medio, en centavos. */
function saldosCaja_(ctx) {
  const saldos = {};
  ctx.db.filas('MovDinero').forEach((m) => { saldos[m.medioId] = (saldos[m.medioId] || 0) + cent_(m.importe); });
  return saldos;
}

/** Saldo inicial (una vez por medio), aporte de los socios o pase entre medios (depósito, acreditación de tarjeta). */
function moverCaja_(ctx, datos) {
  const tipo = uno_(datos.tipo, ['SALDO_INICIAL', 'APORTE', 'PASE'], 'Tipo');
  const medio = elegir_(ctx, 'mediosPago', datos.medioId, 'Medio');
  const importe = importe_(datos.importe, 'Importe');
  const detalle = texto_(datos.detalle, 'Detalle');
  const id = nuevoId_('mca');
  if (tipo === 'SALDO_INICIAL' && ctx.db.filas('MovDinero').some((m) => m.medioId === medio.id && m.tipo === 'SALDO_INICIAL')) {
    throw new ErrorApp('DUPLICADO', medio.nombre + ' ya tiene saldo inicial. Para corregirlo hacé un arqueo.');
  }
  if (tipo === 'PASE') {
    const destino = elegir_(ctx, 'mediosPago', datos.destinoId, 'Destino');
    if (destino.id === medio.id) fallo_('Elegí dos medios distintos.');
    moverDinero_(ctx, medio.id, 'PASE', -importe, 'CAJA', id, 'A ' + destino.nombre + (detalle ? ': ' + detalle : ''));
    moverDinero_(ctx, destino.id, 'PASE', importe, 'CAJA', id, 'Desde ' + medio.nombre + (detalle ? ': ' + detalle : ''));
  } else {
    moverDinero_(ctx, medio.id, tipo, importe, 'CAJA', id, detalle);
  }
  ctx.tx.auditar('CAJA_' + tipo, 'Caja', id, null, { medioId: medio.id, destinoId: tipo === 'PASE' ? datos.destinoId : null, importe, detalle });
  return { id };
}

/** Compara lo contado con lo esperado. Con "ajustar", un movimiento lleva el saldo a lo contado; si no, solo queda registrada la diferencia. */
function arquearCaja_(ctx, datos) {
  const saldos = saldosCaja_(ctx);
  const observaciones = texto_(datos.observaciones, 'Observaciones', { max: 500 });
  const vistos = {};
  const items = lista_(datos.items, 'Medios', 30).map((it) => {
    const medio = ctx.config.mediosPago.find((m) => m.id === objeto_(it, 'Medio').medioId) || fallo_('Medio inexistente.');
    if (vistos[medio.id]) fallo_('Medio repetido.');
    vistos[medio.id] = true;
    const contado = numero_(it.contado, 'Saldo real de ' + medio.nombre, { obligatorio: true, min: -1e11 });
    const esperado = pesos_(saldos[medio.id] || 0);
    if (it.esperadoVisto !== esperado) throw new ErrorApp('CONFLICTO', 'Hubo movimientos en ' + medio.nombre + ' mientras contabas. Volvé a abrir el arqueo.');
    return { medio, contado, esperado, diferencia: pesos_(cent_(contado) - cent_(esperado)) };
  });
  if (!items.length) fallo_('Ingresá al menos un saldo.');
  const ajustar = datos.ajustar === true;
  if (ajustar && !observaciones && items.some((x) => x.diferencia)) fallo_('Explicá el motivo del ajuste en Observaciones.');
  items.forEach((x) => {
    const arqueoId = nuevoId_('arq');
    ctx.tx.insertar('Arqueos', {
      arqueoId, fecha: ctx.hoy, fechaHora: ctx.ahora, medioId: x.medio.id, esperado: x.esperado, contado: x.contado, diferencia: x.diferencia,
      ajustado: ajustar && x.diferencia !== 0, observaciones, usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
    });
    if (ajustar && x.diferencia) moverDinero_(ctx, x.medio.id, 'AJUSTE_ARQUEO', x.diferencia, 'ARQUEO', arqueoId, observaciones);
    ctx.tx.auditar('ARQUEO_REGISTRADO', 'Arqueo', arqueoId, { saldo: x.esperado }, { contado: x.contado, diferencia: x.diferencia, ajustado: ajustar }, observaciones);
  });
  return { diferencias: items.map((x) => ({ medio: x.medio.nombre, diferencia: x.diferencia })) };
}

function listarArqueos_(ctx, datos) {
  const medios = nombresLista_(ctx, 'mediosPago');
  const usuarios = mapaUsuarios_(ctx);
  const r = paginar_(filtrarFechas_(ctx.db.filas('Arqueos'), datos).reverse(), datos);
  r.filas = r.filas.map((a) => Object.assign({}, a, { medio: medios[a.medioId], usuario: usuarios[a.usuarioId] || '' }));
  return r;
}

function fechaOperacion_(ctx, v) {
  const f = v ? fechaValida_(v, 'Fecha') : ctx.hoy;
  if (f > ctx.hoy) fallo_('La fecha no puede ser futura.');
  return f;
}

function registrarGasto_(ctx, datos) {
  const gastoId = nuevoId_('gas');
  const g = {
    fecha: fechaOperacion_(ctx, datos.fecha), categoriaId: elegir_(ctx, 'categoriasGasto', datos.categoriaId, 'Categoría').id,
    concepto: texto_(datos.concepto, 'Concepto', { obligatorio: true }), importe: importe_(datos.importe, 'Importe'),
    medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio de pago').id, observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 })
  };
  ctx.tx.insertar('Gastos', Object.assign({ gastoId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, g));
  moverDinero_(ctx, g.medioId, 'GASTO', -g.importe, 'GASTO', gastoId, g.concepto, g.fecha);
  ctx.tx.auditar('GASTO_REGISTRADO', 'Gasto', gastoId, null, g);
  return { gastoId };
}

function registrarRetiro_(ctx, datos) {
  const retiroId = nuevoId_('ret');
  const socio = elegir_(ctx, 'socios', datos.socioId, 'Socio');
  const r = {
    fecha: fechaOperacion_(ctx, datos.fecha), socioId: socio.id, importe: importe_(datos.importe, 'Importe'),
    medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio de pago').id, nota: texto_(datos.nota, 'Nota')
  };
  ctx.tx.insertar('Retiros', Object.assign({ retiroId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, r));
  moverDinero_(ctx, r.medioId, 'RETIRO', -r.importe, 'RETIRO', retiroId, socio.nombre, r.fecha);
  ctx.tx.auditar('RETIRO_REGISTRADO', 'Retiro', retiroId, null, r);
  return { retiroId };
}

function anularEgreso_(ctx, datos, tabla, refTipo) {
  marcarAnulado_(ctx, tabla, datos, refTipo + '_ANULADO', tabla === 'Gastos' ? 'Gasto' : 'Retiro');
  revertirDinero_(ctx, refTipo, datos.id);
  return {};
}

function listarEgresos_(ctx, datos, tabla) {
  const medios = nombresLista_(ctx, 'mediosPago');
  const categorias = nombresLista_(ctx, 'categoriasGasto');
  const socios = nombresLista_(ctx, 'socios');
  const usuarios = mapaUsuarios_(ctx);
  const filas = filtrarFechas_(ctx.db.filas(tabla), datos).sort((a, b) => (a.fecha + a.fechaHora < b.fecha + b.fechaHora ? 1 : -1));
  const r = paginar_(filas, datos);
  r.suma = sumarVigentes_(filas);
  r.filas = r.filas.map((f) => Object.assign({}, f, {
    medio: medios[f.medioId], categoria: categorias[f.categoriaId], socio: socios[f.socioId], usuario: usuarios[f.usuarioId] || ''
  }));
  return r;
}

function sumarVigentes_(filas) {
  return pesos_(filas.filter((f) => f.estado === 'CONFIRMADO').reduce((a, f) => a + cent_(f.importe), 0));
}

/** Acumulado, período filtrado y serie mensual por socio, con la diferencia entre el que más y el que menos retiró. */
function listarRetiros_(ctx, datos) {
  const r = listarEgresos_(ctx, datos, 'Retiros');
  const todos = ctx.db.filas('Retiros');
  const periodo = filtrarFechas_(todos, datos);
  const meses = [];
  for (let i = 0, f = ctx.hoy.slice(0, 7); i < 6; i++) { meses.unshift(f); f = sumarDias_(f + '-01', -1).slice(0, 7); }
  r.socios = ctx.config.socios.filter((s) => s.activo || todos.some((x) => x.socioId === s.id)).map((s) => {
    const suyos = (l) => l.filter((x) => x.socioId === s.id);
    return {
      socio: s.nombre, acumulado: sumarVigentes_(suyos(todos)), periodo: sumarVigentes_(suyos(periodo)),
      meses: meses.map((m) => sumarVigentes_(suyos(todos).filter((x) => x.fecha.slice(0, 7) === m)))
    };
  });
  const brecha = (k) => { const v = r.socios.map((s) => cent_(s[k])); return v.length > 1 ? pesos_(Math.max.apply(null, v) - Math.min.apply(null, v)) : 0; };
  r.diferencia = { acumulado: brecha('acumulado'), periodo: brecha('periodo') };
  r.meses = meses;
  return r;
}

/* ---- Inicio ---- */

/** Cada bloque se calcula solo si el usuario tiene permiso para verlo. */
function resumen_(ctx) {
  const hoy = ctx.hoy;
  const inicioMes = hoy.slice(0, 8) + '01';
  const lunes = sumarDias_(hoy, -((new Date(hoy + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const r = { hoy };
  if (ctx.puede('ventas.ver')) {
    const ventas = ctx.db.filas('Ventas').filter((v) => v.estado === 'CONFIRMADA');
    const sumar = (d, h) => pesos_(ventas.filter((v) => v.fecha >= d && v.fecha <= h).reduce((a, v) => a + cent_(v.total), 0));
    // Se compara contra el mismo tramo del período anterior, no contra el período completo.
    const mesAnt = sumarDias_(inicioMes, -1);
    const diaAnt = mesAnt.slice(0, 8) + (hoy.slice(8) > mesAnt.slice(8) ? mesAnt.slice(8) : hoy.slice(8));
    r.ventas = {
      dia: { actual: sumar(hoy, hoy), anterior: sumar(sumarDias_(hoy, -1), sumarDias_(hoy, -1)) },
      semana: { actual: sumar(lunes, hoy), anterior: sumar(sumarDias_(lunes, -7), sumarDias_(hoy, -7)) },
      mes: { actual: sumar(inicioMes, hoy), anterior: sumar(mesAnt.slice(0, 8) + '01', diaAnt) }
    };
    if (ctx.puede('costos.ver')) {
      const delMes = {};
      ventas.filter((v) => v.fecha >= inicioMes).forEach((v) => { delMes[v.ventaId] = true; });
      let conCosto = 0, sinCosto = 0, costo = 0;
      ctx.db.filas('VentasDetalle').filter((d) => delMes[d.ventaId]).forEach((d) => {
        if (d.costoUnitario === null) { sinCosto += cent_(d.neto); return; }
        conCosto += cent_(d.neto);
        costo += Math.round(cent_(d.costoUnitario * d.cantidadBase));
      });
      // El margen se informa solo sobre lo vendido con costo conocido; el resto se declara aparte.
      r.margenMes = {
        estado: conCosto === 0 ? 'NO_DISPONIBLE' : sinCosto ? 'PARCIAL' : 'COMPLETO',
        margen: conCosto ? pesos_(conCosto - costo) : null, ventasConCosto: pesos_(conCosto), ventasSinCosto: pesos_(sinCosto)
      };
    }
  }
  if (ctx.puede('productos.ver')) {
    const activos = ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO');
    const alertas = activos.map((p) => {
      const s = ctx.db.porId('Stock', p.productoId);
      const stock = s ? s.cantidad : 0;
      return { nombre: p.nombre, stock, situacion: situacionStock_(p, stock) };
    });
    const conPrecio = {};
    ctx.db.filas('Presentaciones').forEach((x) => { if (x.precio !== null && x.estado === 'ACTIVO') conPrecio[x.productoId] = true; });
    r.stock = {
      productos: activos.length, sinPrecio: activos.filter((p) => p.precio === null && !conPrecio[p.productoId]).length,
      sinContar: activos.filter((p) => !ctx.db.porId('Stock', p.productoId)).length,
      negativos: alertas.filter((a) => a.situacion === 'NEGATIVO'), criticos: alertas.filter((a) => a.situacion === 'CRITICO')
    };
    if (ctx.puede('costos.ver')) {
      const conStock = activos.map((p) => ({ costo: p.costo, stock: (ctx.db.porId('Stock', p.productoId) || { cantidad: 0 }).cantidad })).filter((x) => x.stock > 0);
      r.stock.valorCosto = pesos_(conStock.filter((x) => x.costo !== null).reduce((a, x) => a + cent_(x.costo * x.stock), 0));
      r.stock.sinCosto = conStock.filter((x) => x.costo === null).length;
    }
  }
  if (ctx.puede('clientes.ver')) {
    const deudores = ctx.db.filas('SaldosClientes').filter((s) => s.saldo > 0);
    r.deudas = { total: pesos_(deudores.reduce((a, s) => a + cent_(s.saldo), 0)), clientes: deudores.length };
  }
  if (ctx.puede('gastos.gestionar')) r.gastosMes = sumarVigentes_(ctx.db.filas('Gastos').filter((g) => g.fecha >= inicioMes));
  if (ctx.puede('retiros.gestionar')) {
    r.retirosMes = ctx.config.socios.filter((s) => s.activo).map((s) => ({
      socio: s.nombre, importe: sumarVigentes_(ctx.db.filas('Retiros').filter((x) => x.socioId === s.id && x.fecha >= inicioMes))
    }));
  }
  return r;
}

// ===== Instalacion.js =====
/**
 * Funciones para ejecutar desde el editor de Apps Script. Son globales sin "_" para que el editor las muestre,
 * por eso cada una verifica que quien la ejecuta sea el dueño del script.
 */
function exigirDueno_() {
  const activo = Session.getActiveUser().getEmail();
  if (!activo || activo !== Session.getEffectiveUser().getEmail()) throw new Error('Solo el dueño del script puede ejecutar esta función.');
  return activo.toLowerCase();
}

/** Paso 1. Crea la planilla central y registra al dueño. Se puede repetir sin duplicar nada. */
function instalar() {
  const email = exigirDueno_();
  return conBloqueo_(() => {
    const p = props_();
    let ss;
    if (p.getProperty('CENTRAL_ID')) {
      ss = SpreadsheetApp.openById(p.getProperty('CENTRAL_ID'));
    } else {
      ss = SpreadsheetApp.create('ERP · Registro central');
      p.setProperty('CENTRAL_ID', ss.getId());
    }
    if (!p.getProperty('CLAVE_FIRMA')) p.setProperty('CLAVE_FIRMA', secreto_());
    if (!p.getProperty('PLATAFORMA_EMAIL')) p.setProperty('PLATAFORMA_EMAIL', email);
    const cambios = asegurarEsquema_(ss, TABLAS_CENTRAL);
    SpreadsheetApp.flush();
    const db = dbCentral_();
    const ahora = new Date().toISOString();
    const existente = db.filas('Usuarios').find((u) => u.email === email);
    if (!existente || !db.porId('Esquema', 'version')) {
      const usuario = existente || { usuarioId: nuevoId_('usr'), email, estado: 'ACTIVO', creadoEn: ahora, modificadoEn: ahora };
      const tx = new Tx(db, { opId: Utilities.getUuid(), accion: 'instalar', usuario, huella: '', ahora });
      if (!existente) tx.insertar('Usuarios', usuario);
      if (!db.porId('Esquema', 'version')) tx.insertar('Esquema', { clave: 'version', valor: VERSION_ESQUEMA, modificadoEn: ahora });
      tx.auditar('INSTALACION', 'Plataforma', 'central', null, cambios);
      tx.confirmar({});
    }
    CacheService.getScriptCache().remove('directorio');
    const resumen = 'Instalación correcta. Cambios: ' + (cambios.join('; ') || 'ninguno') + '. Problemas: ' +
      (verificarEsquema_(ss, TABLAS_CENTRAL).join('; ') || 'ninguno');
    console.log(resumen);
    return resumen;
  });
}

/** Muestra en el registro qué falta configurar, sin revelar secretos. */
function estadoInstalacion() {
  exigirDueno_();
  const p = props_().getProperties();
  const estado = ['CENTRAL_ID', 'CLAVE_FIRMA', 'PLATAFORMA_EMAIL', 'WEBAPP_URL', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET']
    .map((k) => k + ': ' + (p[k] ? 'configurado' : 'FALTA')).join('\n');
  console.log(estado);
  return estado;
}

// ===== Permisos.js =====
/** Catálogo de permisos y valores por rol. El servidor es el único que decide. */
const PERMISOS = {
  'productos.ver': 'Ver productos, precios y stock',
  'productos.editar': 'Crear y editar productos y categorías',
  'precios.editar': 'Cambiar precios de venta',
  'promociones.editar': 'Crear y editar promociones y combos',
  'costos.ver': 'Ver costos y márgenes',
  'costos.editar': 'Cambiar costos',
  'stock.ajustar': 'Ajustar inventario',
  'clientes.ver': 'Ver clientes y cuentas corrientes',
  'clientes.editar': 'Crear y editar clientes',
  'clientes.credito': 'Definir límites de crédito',
  'ventas.ver': 'Ver ventas',
  'ventas.crear': 'Registrar ventas',
  'ventas.descuentoExtra': 'Superar el descuento máximo',
  'ventas.anular': 'Anular ventas',
  'cobros.crear': 'Registrar cobros',
  'cobros.anular': 'Anular cobros',
  'caja.ver': 'Ver movimientos de dinero',
  'caja.operar': 'Arquear y mover dinero entre medios',
  'gastos.gestionar': 'Registrar, ver y anular gastos',
  'retiros.gestionar': 'Registrar, ver y anular retiros de socios',
  'usuarios.administrar': 'Administrar usuarios y permisos',
  'config.administrar': 'Configurar la empresa',
  'auditoria.ver': 'Consultar la auditoría'
};

const ROLES = {
  ADMINISTRADOR: Object.keys(PERMISOS),
  OPERADOR: ['productos.ver', 'clientes.ver', 'clientes.editar', 'ventas.ver', 'ventas.crear', 'cobros.crear']
};

function permisosDe_(membresia) {
  const base = ROLES[membresia.rol];
  if (!base) return [];
  if (membresia.rol === 'ADMINISTRADOR') return base.slice();
  const extra = JSON.parse(membresia.permisosExtra || '[]');
  const quitados = JSON.parse(membresia.permisosQuitados || '[]');
  return Object.keys(PERMISOS).filter((p) => (base.indexOf(p) >= 0 || extra.indexOf(p) >= 0) && quitados.indexOf(p) < 0);
}

// ===== Productos.js =====
/** Productos, presentaciones, categorías, stock e importación. */
function accionesProductos_() {
  return {
    'productos.catalogo': { ambito: 'empresa', permiso: 'productos.ver', fn: catalogo_ },
    'productos.guardar': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarProducto_ },
    'productos.revisarImportacion': { ambito: 'empresa', permiso: 'productos.editar', fn: (c, d) => revisarImportacion_(c, d.filas) },
    'productos.importar': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: importarProductos_ },
    'categorias.guardar': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarCategoria_ },
    'stock.contar': { ambito: 'empresa', permiso: 'stock.ajustar', escribe: true, fn: contarStock_ },
    'stock.ajustar': { ambito: 'empresa', permiso: 'stock.ajustar', escribe: true, fn: ajustarStock_ },
    'stock.movimientos': { ambito: 'empresa', permiso: 'productos.ver', fn: listarMovStock_ },
    'stock.verificar': { ambito: 'empresa', permiso: 'stock.ajustar', fn: verificarStock_ }
  };
}

function catalogo_(ctx) {
  const presentaciones = {};
  ctx.db.filas('Presentaciones').forEach((p) => {
    (presentaciones[p.productoId] = presentaciones[p.productoId] || []).push({
      presentacionId: p.presentacionId, nombre: p.nombre, factor: p.factor, precio: p.precio, estado: p.estado
    });
  });
  const verCostos = ctx.puede('costos.ver');
  return {
    categorias: ctx.db.filas('Categorias'),
    promociones: ctx.db.filas('Promociones').filter((p) => promocionVigente_(ctx, p)).map(promocionPublica_),
    productos: ctx.db.filas('Productos').map((p) => {
      const s = ctx.db.porId('Stock', p.productoId);
      const r = Object.assign({}, p, {
        stock: s ? s.cantidad : 0, contado: !!s, situacion: situacionStock_(p, s ? s.cantidad : 0),
        presentaciones: presentaciones[p.productoId] || []
      });
      if (!verCostos) delete r.costo;
      return r;
    })
  };
}

/** Umbral de alerta: punto de reposición; si no está cargado, stock mínimo. */
function situacionStock_(p, cantidad) {
  const umbral = p.puntoReposicion !== null ? p.puntoReposicion : p.stockMinimo;
  if (cantidad < 0) return 'NEGATIVO';
  if (umbral !== null && cantidad <= umbral) return 'CRITICO';
  return cantidad === 0 ? 'SIN_STOCK' : 'NORMAL';
}

function validarProducto_(ctx, d) {
  const cant = { min: 0, decimales: 3 };
  return {
    sku: texto_(d.sku, 'SKU', { max: 40 }),
    nombre: texto_(d.nombre, 'Nombre', { obligatorio: true, max: 120 }),
    descripcion: texto_(d.descripcion, 'Descripción', { max: 500 }),
    marca: texto_(d.marca, 'Marca', { max: 60 }),
    categoriaId: d.categoriaId ? (ctx.db.porId('Categorias', d.categoriaId) || fallo_('Categoría inexistente.')).categoriaId : null,
    unidadBase: elegir_(ctx, 'unidades', d.unidadBase, 'Unidad base').id,
    costo: numero_(d.costo, 'Costo', { min: 0, decimales: 4 }),
    precio: numero_(d.precio, 'Precio', { mayorQue: 0 }),
    stockMinimo: numero_(d.stockMinimo, 'Stock mínimo', cant),
    stockSeguridad: numero_(d.stockSeguridad, 'Stock de seguridad', cant),
    puntoReposicion: numero_(d.puntoReposicion, 'Punto de reposición', cant),
    stockObjetivo: numero_(d.stockObjetivo, 'Stock objetivo', cant),
    codigoBarras: texto_(d.codigoBarras, 'Código de barras', { max: 40 }),
    ubicacion: texto_(d.ubicacion, 'Ubicación', { max: 60 }),
    estado: uno_(d.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado')
  };
}

function guardarProducto_(ctx, datos) {
  const db = ctx.db;
  const previo = datos.productoId ? db.porId('Productos', datos.productoId) : null;
  if (datos.productoId && !previo) throw new ErrorApp('NO_ENCONTRADO', 'El producto no existe.');
  // Quien no ve costos no los envía: se conserva el valor vigente.
  const entrada = Object.assign({}, datos);
  if (previo && !ctx.puede('costos.ver')) entrada.costo = previo.costo;
  const p = validarProducto_(ctx, entrada);
  if (p.costo !== (previo ? previo.costo : null)) exigir_(ctx, 'costos.editar');
  if (p.precio !== (previo ? previo.precio : null)) exigir_(ctx, 'precios.editar');
  if (p.sku && db.filas('Productos').some((x) => x.productoId !== datos.productoId && normalizar_(x.sku) === normalizar_(p.sku))) {
    throw new ErrorApp('DUPLICADO', 'Ya existe un producto con el SKU ' + p.sku + '.');
  }
  let productoId;
  if (previo) {
    productoId = previo.productoId;
    if (datos.version !== previo.version) throw new ErrorApp('CONFLICTO', 'Otra persona modificó este producto. Volvé a abrirlo antes de guardar.');
    if (p.unidadBase !== previo.unidadBase && db.porId('Stock', productoId)) fallo_('La unidad base no puede cambiar: el producto ya tiene movimientos.');
    const antes = Object.assign({}, previo);
    ctx.tx.actualizar('Productos', productoId, Object.assign({ version: previo.version + 1, modificadoEn: ctx.ahora }, p));
    const dif = diferencias_(antes, p);
    if (dif) ctx.tx.auditar('PRODUCTO_MODIFICADO', 'Producto', productoId, dif.antes, dif.despues);
  } else {
    productoId = nuevoId_('pro');
    ctx.tx.insertar('Productos', Object.assign({ productoId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, p));
    ctx.tx.auditar('PRODUCTO_CREADO', 'Producto', productoId, null, p);
  }
  guardarPresentaciones_(ctx, productoId, lista_(datos.presentaciones || [], 'Presentaciones', 30));
  if (!ctx.tx.auditorias) fallo_('No hay cambios para guardar.');
  return { productoId };
}

function guardarPresentaciones_(ctx, productoId, lista) {
  const nombres = {};
  lista.forEach((d) => {
    objeto_(d, 'Presentación');
    const fila = {
      nombre: texto_(d.nombre, 'Nombre de la presentación', { obligatorio: true, max: 60 }),
      factor: numero_(d.factor, 'Equivalencia', { obligatorio: true, mayorQue: 0, decimales: 3 }),
      precio: numero_(d.precio, 'Precio de la presentación', { mayorQue: 0 }),
      estado: uno_(d.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado')
    };
    if (nombres[normalizar_(fila.nombre)]) fallo_('Hay dos presentaciones llamadas ' + fila.nombre + '.');
    nombres[normalizar_(fila.nombre)] = true;
    if (d.presentacionId) {
      const previa = ctx.db.porId('Presentaciones', d.presentacionId);
      if (!previa || previa.productoId !== productoId) throw new ErrorApp('NO_ENCONTRADO', 'La presentación no existe.');
      const dif = diferencias_(previa, fila);
      if (!dif) return;
      if (fila.precio !== previa.precio) exigir_(ctx, 'precios.editar');
      ctx.tx.actualizar('Presentaciones', d.presentacionId, Object.assign({ modificadoEn: ctx.ahora }, fila));
      ctx.tx.auditar('PRESENTACION_MODIFICADA', 'Presentacion', d.presentacionId, dif.antes, dif.despues);
    } else {
      if (fila.precio !== null) exigir_(ctx, 'precios.editar');
      const presentacionId = nuevoId_('pre');
      ctx.tx.insertar('Presentaciones', Object.assign({ presentacionId, productoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, fila));
      ctx.tx.auditar('PRESENTACION_CREADA', 'Presentacion', presentacionId, null, fila);
    }
  });
}

/** Solo los campos que cambiaron, para una auditoría legible. */
function diferencias_(antes, despues) {
  const a = {}, d = {};
  Object.keys(despues).forEach((k) => { if (antes[k] !== despues[k]) { a[k] = antes[k]; d[k] = despues[k]; } });
  return Object.keys(d).length ? { antes: a, despues: d } : null;
}

function guardarCategoria_(ctx, datos) {
  const nombre = texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 60 });
  const estado = uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado');
  const padre = datos.padreId ? ctx.db.porId('Categorias', datos.padreId) : null;
  if (datos.padreId && (!padre || padre.padreId || padre.categoriaId === datos.categoriaId)) fallo_('Categoría superior inválida.');
  if (ctx.db.filas('Categorias').some((c) => c.categoriaId !== datos.categoriaId && normalizar_(c.nombre) === normalizar_(nombre) && c.padreId === (datos.padreId || null))) {
    throw new ErrorApp('DUPLICADO', 'Ya existe esa categoría.');
  }
  const fila = { nombre, estado, padreId: datos.padreId || null, modificadoEn: ctx.ahora };
  let id = datos.categoriaId;
  if (id) {
    const previa = ctx.db.porId('Categorias', id);
    if (!previa) throw new ErrorApp('NO_ENCONTRADO', 'La categoría no existe.');
    if (fila.padreId && ctx.db.filas('Categorias').some((c) => c.padreId === id)) fallo_('Tiene subcategorías: no puede depender de otra.');
    const antes = { nombre: previa.nombre, estado: previa.estado, padreId: previa.padreId };
    ctx.tx.actualizar('Categorias', id, fila);
    ctx.tx.auditar('CATEGORIA_MODIFICADA', 'Categoria', id, antes, fila);
  } else {
    id = nuevoId_('cat');
    ctx.tx.insertar('Categorias', Object.assign({ categoriaId: id, creadoEn: ctx.ahora }, fila));
    ctx.tx.auditar('CATEGORIA_CREADA', 'Categoria', id, null, fila);
  }
  return { categoriaId: id };
}

/* ---- Stock ---- */

/**
 * Único camino para cambiar existencias: actualiza el saldo y deja el movimiento en el mismo lote.
 * m: { producto, tipo, cantidad, unidad, factor, cantidadBase (con signo), refTipo, refId, motivo, costoUnitario }
 */
function moverStock_(ctx, m) {
  const id = m.producto.productoId;
  const actual = ctx.db.porId('Stock', id);
  const nuevo = redondear_((actual ? actual.cantidad : 0) + m.cantidadBase, 3);
  if (actual) ctx.tx.actualizar('Stock', id, { cantidad: nuevo, modificadoEn: ctx.ahora });
  else ctx.tx.insertar('Stock', { productoId: id, cantidad: nuevo, modificadoEn: ctx.ahora });
  ctx.tx.insertar('MovStock', {
    movStockId: nuevoId_('mst'), fecha: ctx.hoy, fechaHora: ctx.ahora, productoId: id, tipo: m.tipo, cantidad: m.cantidad,
    unidad: m.unidad, factor: m.factor, cantidadBase: m.cantidadBase, stockPosterior: nuevo,
    costoUnitario: m.costoUnitario === undefined ? m.producto.costo : m.costoUnitario,
    refTipo: m.refTipo, refId: m.refId, motivo: m.motivo || null, usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
  return nuevo;
}

/** Recuento físico. El primero de cada producto queda como inventario inicial; los siguientes, como recuento. */
function contarStock_(ctx, datos) {
  const motivo = texto_(datos.motivo, 'Motivo', { max: 200 });
  const vistos = {};
  const conteoId = nuevoId_('cnt');
  const items = lista_(datos.items, 'Productos', 300);
  if (!items.length) fallo_('Ingresá al menos una cantidad.');
  const resumen = [];
  items.forEach((it) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Producto').productoId) || fallo_('Producto inexistente.');
    if (vistos[p.productoId]) fallo_('Producto repetido: ' + p.nombre + '.');
    vistos[p.productoId] = true;
    const contado = numero_(it.contado, 'Cantidad contada de ' + p.nombre, { obligatorio: true, min: 0, decimales: 3 });
    const previo = ctx.db.porId('Stock', p.productoId);
    const antes = previo ? previo.cantidad : 0;
    const dif = redondear_(contado - antes, 3);
    if (previo && !dif) return;
    if (previo && !motivo) fallo_('Indicá el motivo: ' + p.nombre + ' ya tenía movimientos.');
    moverStock_(ctx, {
      producto: p, tipo: previo ? 'RECUENTO' : 'INVENTARIO_INICIAL', cantidad: dif, unidad: p.unidadBase, factor: 1,
      cantidadBase: dif, refTipo: 'CONTEO', refId: conteoId, motivo: motivo || 'Inventario inicial'
    });
    resumen.push([p.productoId, antes, contado]);
  });
  if (!resumen.length) fallo_('El recuento coincide con el stock registrado: no hay cambios.');
  for (let i = 0; i < resumen.length; i += 100) {
    ctx.tx.auditar('STOCK_CONTADO', 'Conteo', conteoId, null, { 'producto, antes, contado': resumen.slice(i, i + 100) }, motivo);
  }
  return { conteoId, productos: resumen.length };
}

const TIPOS_AJUSTE = { AJUSTE_ENTRADA: 1, AJUSTE_SALIDA: -1, MERMA: -1, VENCIMIENTO: -1 };

function ajustarStock_(ctx, datos) {
  const tipo = uno_(datos.tipo, Object.keys(TIPOS_AJUSTE), 'Tipo de ajuste');
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const p = ctx.db.porId('Productos', datos.productoId) || fallo_('Producto inexistente.');
  const cantidad = numero_(datos.cantidad, 'Cantidad', { obligatorio: true, mayorQue: 0, decimales: 3 });
  const pres = presentacionDe_(ctx, p, datos.presentacionId);
  const base = redondear_(cantidad * pres.factor, 3) * TIPOS_AJUSTE[tipo];
  const antes = (ctx.db.porId('Stock', p.productoId) || { cantidad: 0 }).cantidad;
  const ajusteId = nuevoId_('aju');
  const stock = moverStock_(ctx, {
    producto: p, tipo, cantidad: cantidad * TIPOS_AJUSTE[tipo], unidad: pres.nombre, factor: pres.factor, cantidadBase: base,
    refTipo: 'AJUSTE', refId: ajusteId, motivo
  });
  ctx.tx.auditar('STOCK_AJUSTADO', 'Producto', p.productoId, { stock: antes }, { stock, tipo }, motivo);
  return { stock };
}

/** Sin presentación = unidad base. */
function presentacionDe_(ctx, producto, presentacionId) {
  if (!presentacionId) {
    const u = ctx.config.unidades.find((x) => x.id === producto.unidadBase);
    return { presentacionId: null, nombre: u ? u.nombre : producto.unidadBase, factor: 1, precio: producto.precio };
  }
  const p = ctx.db.porId('Presentaciones', presentacionId);
  if (!p || p.productoId !== producto.productoId || p.estado !== 'ACTIVO') fallo_('Presentación inválida para ' + producto.nombre + '.');
  const derivado = producto.precio === null ? null : redondear_(producto.precio * p.factor, 2);
  return { presentacionId: p.presentacionId, nombre: p.nombre, factor: p.factor, precio: p.precio !== null ? p.precio : derivado };
}

function listarMovStock_(ctx, datos) {
  const nombres = mapaUsuarios_(ctx);
  const filas = filtrarFechas_(ctx.db.filas('MovStock'), datos)
    .filter((m) => (!datos.productoId || m.productoId === datos.productoId) && (!datos.tipo || m.tipo === datos.tipo)).reverse();
  const pag = paginar_(filas, datos);
  pag.filas = pag.filas.map((m) => {
    const p = ctx.db.porId('Productos', m.productoId);
    const r = Object.assign({}, m, { producto: p ? p.nombre : m.productoId, usuario: nombres[m.usuarioId] || '' });
    if (!ctx.puede('costos.ver')) delete r.costoUnitario;
    return r;
  });
  return pag;
}

function mapaUsuarios_(ctx) {
  const r = {};
  directorio_().membresias.filter((m) => m.empresaId === ctx.empresaId).forEach((m) => { r[m.usuarioId] = m.nombre; });
  return r;
}

/** Reconstruye el stock desde los movimientos y lo compara con el saldo guardado. */
function verificarStock_(ctx) {
  const suma = {};
  ctx.db.filas('MovStock').forEach((m) => { suma[m.productoId] = redondear_((suma[m.productoId] || 0) + m.cantidadBase, 3); });
  const ids = Object.keys(suma).concat(ctx.db.filas('Stock').map((s) => s.productoId).filter((id) => !(id in suma)));
  const diferencias = ids.map((id) => {
    const s = ctx.db.porId('Stock', id);
    const p = ctx.db.porId('Productos', id);
    return { productoId: id, producto: p ? p.nombre : id, guardado: s ? s.cantidad : 0, reconstruido: suma[id] || 0 };
  }).filter((x) => x.guardado !== x.reconstruido);
  return { revisados: ids.length, diferencias };
}

/* ---- Importación con revisión previa ---- */

function revisarImportacion_(ctx, filas) {
  const skus = {}, nombres = {};
  ctx.db.filas('Productos').forEach((p) => {
    if (p.sku) skus[normalizar_(p.sku)] = true;
    nombres[normalizar_(p.nombre + '|' + (p.marca || ''))] = true;
  });
  const cats = ctx.db.filas('Categorias');
  return lista_(filas, 'Filas', 300).map((f, i) => {
    const r = { linea: i + 1, errores: [], advertencias: [], producto: null, presentacion: null, categoriaNueva: null };
    try {
      objeto_(f, 'Fila');
      const cat = texto_(f.categoria, 'Categoría', { max: 60 });
      const existente = cat && cats.find((c) => !c.padreId && normalizar_(c.nombre) === normalizar_(cat));
      if (cat && !existente) r.categoriaNueva = cat;
      const unidad = normalizar_(f.unidad || 'unidad');
      const u = ctx.config.unidades.find((x) => x.activo && (normalizar_(x.nombre) === unidad || x.id === unidad));
      if (!u) fallo_('Unidad desconocida: ' + f.unidad + '.');
      r.producto = validarProducto_(ctx, {
        sku: f.sku, nombre: f.nombre, marca: f.marca, descripcion: f.descripcion, unidadBase: u.id, precio: f.precio, costo: f.costo,
        categoriaId: existente ? existente.categoriaId : null
      });
      if (f.presentacion || f.equivalencia) {
        r.presentacion = {
          nombre: texto_(f.presentacion, 'Presentación', { obligatorio: true, max: 60 }),
          factor: numero_(f.equivalencia, 'Equivalencia', { obligatorio: true, mayorQue: 0, decimales: 3 }),
          precio: numero_(f.precioPresentacion, 'Precio de la presentación', { mayorQue: 0 }), estado: 'ACTIVO'
        };
      } else if (f.precioPresentacion) fallo_('Precio de presentación sin presentación ni equivalencia.');
      const sku = normalizar_(r.producto.sku);
      const nom = normalizar_(r.producto.nombre + '|' + (r.producto.marca || ''));
      if (sku && skus[sku]) r.errores.push('SKU repetido.');
      if (nombres[nom]) r.errores.push('Producto repetido (mismo nombre y marca).');
      if (sku) skus[sku] = true;
      nombres[nom] = true;
      if (r.producto.precio === null && !(r.presentacion && r.presentacion.precio !== null)) r.advertencias.push('Sin precio: no podrá venderse hasta cargarlo.');
    } catch (e) {
      if (!(e instanceof ErrorApp)) throw e;
      r.errores.push(e.message);
    }
    return r;
  });
}

function importarProductos_(ctx, datos) {
  const revision = revisarImportacion_(ctx, datos.filas);
  const malas = revision.filter((r) => r.errores.length);
  if (!revision.length || malas.length) throw new ErrorApp('DATO_INVALIDO', 'La importación tiene filas con errores. No se importó nada.', malas);
  if (revision.some((r) => r.producto.precio !== null || (r.presentacion && r.presentacion.precio !== null))) exigir_(ctx, 'precios.editar');
  if (revision.some((r) => r.producto.costo !== null)) exigir_(ctx, 'costos.editar');
  const nuevas = {};
  revision.forEach((r) => {
    if (r.categoriaNueva) {
      const k = normalizar_(r.categoriaNueva);
      if (!nuevas[k]) {
        nuevas[k] = nuevoId_('cat');
        ctx.tx.insertar('Categorias', { categoriaId: nuevas[k], nombre: r.categoriaNueva, estado: 'ACTIVO', creadoEn: ctx.ahora, modificadoEn: ctx.ahora });
      }
      r.producto.categoriaId = nuevas[k];
    }
    const productoId = nuevoId_('pro');
    ctx.tx.insertar('Productos', Object.assign({ productoId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, r.producto));
    if (r.presentacion) {
      ctx.tx.insertar('Presentaciones', Object.assign({ presentacionId: nuevoId_('pre'), productoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, r.presentacion));
    }
    ctx.tx.auditar('PRODUCTO_IMPORTADO', 'Producto', productoId, null, Object.assign({}, r.producto, { presentacion: r.presentacion }));
  });
  return { importados: revision.length, categorias: Object.keys(nuevas).length };
}

// ===== Promociones.js =====
/** Promociones, combos y precios especiales por cliente. Las reglas de aplicación están en Ventas.js. */
function accionesPromociones_() {
  return {
    'promociones.listar': { ambito: 'empresa', permiso: 'promociones.editar', fn: (c) => c.db.filas('Promociones').map(promocionPublica_) },
    'promociones.guardar': { ambito: 'empresa', permiso: 'promociones.editar', escribe: true, fn: guardarPromocion_ },
    'precios.cliente': { ambito: 'empresa', permiso: 'clientes.ver', fn: (c, d) => preciosCliente_(c, d.clienteId) },
    'precios.guardar': { ambito: 'empresa', permiso: 'precios.editar', escribe: true, fn: guardarPrecioCliente_ }
  };
}

function promocionVigente_(ctx, p) {
  return p.estado === 'ACTIVO' && (!p.desde || p.desde <= ctx.hoy) && (!p.hasta || p.hasta >= ctx.hoy);
}

function promocionPublica_(p) {
  return Object.assign({}, p, { componentes: p.componentes ? JSON.parse(p.componentes) : [] });
}

/** Producto y presentación existentes; devuelve los identificadores normalizados. */
function articulo_(ctx, d) {
  const p = ctx.db.porId('Productos', objeto_(d, 'Producto').productoId) || fallo_('Producto inexistente.');
  return { producto: p, pres: presentacionDe_(ctx, p, d.presentacionId) };
}

function guardarPromocion_(ctx, datos) {
  const previa = datos.promocionId ? ctx.db.porId('Promociones', datos.promocionId) : null;
  if (datos.promocionId && !previa) throw new ErrorApp('NO_ENCONTRADO', 'La promoción no existe.');
  const tipo = uno_(previa ? previa.tipo : datos.tipo, ['CANTIDAD', 'SEGUNDA_UNIDAD', 'COMBO'], 'Tipo');
  const p = {
    nombre: texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 80 }), productoId: null, presentacionId: null, cantidadMinima: null,
    porcentaje: null, componentes: null, precioCombo: null,
    desde: datos.desde ? fechaValida_(datos.desde, 'Desde') : null, hasta: datos.hasta ? fechaValida_(datos.hasta, 'Hasta') : null,
    estado: uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado')
  };
  if (p.desde && p.hasta && p.desde > p.hasta) fallo_('La fecha Hasta es anterior a Desde.');
  if (tipo === 'COMBO') {
    const vistos = {};
    const comp = lista_(datos.componentes, 'Productos del combo', 20).map((c) => {
      const a = articulo_(ctx, c);
      const clave = a.producto.productoId + '|' + a.pres.presentacionId;
      if (vistos[clave]) fallo_('Producto repetido en el combo: ' + a.producto.nombre + '.');
      vistos[clave] = true;
      if (a.pres.precio === null) fallo_(a.producto.nombre + ' no tiene precio cargado.');
      return {
        fila: { productoId: a.producto.productoId, presentacionId: a.pres.presentacionId, cantidad: numero_(c.cantidad, 'Cantidad de ' + a.producto.nombre, { obligatorio: true, mayorQue: 0, decimales: 3 }) },
        importe: Math.round(redondear_(cent_(a.pres.precio) * c.cantidad, 4))
      };
    });
    if (!comp.length) fallo_('Agregá los productos del combo.');
    p.precioCombo = importe_(datos.precioCombo, 'Precio del combo');
    const suelto = pesos_(comp.reduce((a, c) => a + c.importe, 0));
    if (p.estado === 'ACTIVO' && p.precioCombo >= suelto) fallo_('El combo debe costar menos que los productos sueltos (' + moneda_(suelto) + ').');
    p.componentes = JSON.stringify(comp.map((c) => c.fila));
  } else {
    const a = articulo_(ctx, datos);
    p.productoId = a.producto.productoId;
    p.presentacionId = a.pres.presentacionId;
    p.porcentaje = numero_(datos.porcentaje, 'Descuento', { obligatorio: true, mayorQue: 0, max: 100 });
    if (tipo === 'CANTIDAD') p.cantidadMinima = numero_(datos.cantidadMinima, 'Cantidad mínima', { obligatorio: true, mayorQue: 0, decimales: 3 });
  }
  if (previa) {
    if (datos.version !== previa.version) throw new ErrorApp('CONFLICTO', 'Otra persona modificó esta promoción. Volvé a abrirla.');
    const dif = diferencias_(previa, p) || fallo_('No hay cambios para guardar.');
    ctx.tx.actualizar('Promociones', previa.promocionId, Object.assign({ version: previa.version + 1, modificadoEn: ctx.ahora }, p));
    ctx.tx.auditar('PROMOCION_MODIFICADA', 'Promocion', previa.promocionId, dif.antes, dif.despues);
    return { promocionId: previa.promocionId };
  }
  const promocionId = nuevoId_('prm');
  ctx.tx.insertar('Promociones', Object.assign({ promocionId, tipo, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, p));
  ctx.tx.auditar('PROMOCION_CREADA', 'Promocion', promocionId, null, Object.assign({ tipo }, p));
  return { promocionId };
}

function preciosCliente_(ctx, clienteId) {
  if (!ctx.db.porId('Clientes', clienteId)) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  return ctx.db.filas('PreciosCliente').filter((x) => x.clienteId === clienteId && x.estado === 'ACTIVO')
    .map((x) => ({ productoId: x.productoId, presentacionId: x.presentacionId, precio: x.precio }));
}

/** precio vacío = quitar el precio especial. */
function guardarPrecioCliente_(ctx, datos) {
  if (!ctx.db.porId('Clientes', datos.clienteId)) throw new ErrorApp('NO_ENCONTRADO', 'El cliente no existe.');
  const a = articulo_(ctx, datos);
  const precio = numero_(datos.precio, 'Precio especial', { mayorQue: 0 });
  const previo = ctx.db.filas('PreciosCliente').find((x) => x.clienteId === datos.clienteId && x.productoId === a.producto.productoId && x.presentacionId === a.pres.presentacionId);
  const vigente = previo && previo.estado === 'ACTIVO' ? previo.precio : null;
  if (precio === vigente) fallo_('No hay cambios para guardar.');
  if (precio !== null && a.pres.precio !== null && precio >= a.pres.precio) fallo_('El precio especial debe ser menor que el de lista (' + moneda_(a.pres.precio) + ').');
  const cambios = { precio: precio === null ? previo.precio : precio, estado: precio === null ? 'INACTIVO' : 'ACTIVO', modificadoEn: ctx.ahora };
  const id = previo ? previo.precioClienteId : nuevoId_('pcl');
  if (previo) ctx.tx.actualizar('PreciosCliente', id, cambios);
  else {
    ctx.tx.insertar('PreciosCliente', Object.assign({
      precioClienteId: id, clienteId: datos.clienteId, productoId: a.producto.productoId, presentacionId: a.pres.presentacionId, creadoEn: ctx.ahora
    }, cambios));
  }
  ctx.tx.auditar('PRECIO_CLIENTE', 'Cliente', datos.clienteId, { precio: vigente }, { producto: a.producto.nombre, presentacion: a.pres.nombre, precio });
  return {};
}

// ===== Util.js =====
/** Error esperado: su mensaje puede mostrarse al usuario. */
class ErrorApp extends Error {
  constructor(codigo, mensaje, detalle) {
    super(mensaje);
    this.codigo = codigo;
    this.detalle = detalle;
  }
}

function nuevoId_(prefijo) { return prefijo + '_' + Utilities.getUuid().replace(/-/g, ''); }

function secreto_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

function hex_(bytes) { return bytes.map((b) => ('0' + (b & 255).toString(16)).slice(-2)).join(''); }

function sha256_(texto) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8));
}

/* ---- Validación ---- */

function fallo_(mensaje) { throw new ErrorApp('DATO_INVALIDO', mensaje); }

function objeto_(v, nombre) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fallo_(nombre + ': formato inválido.');
  return v;
}

function lista_(v, nombre, max) {
  if (!Array.isArray(v)) fallo_(nombre + ': se esperaba una lista.');
  if (v.length > max) fallo_(nombre + ': máximo ' + max + ' elementos.');
  return v;
}

function texto_(v, nombre, opc) {
  const o = opc || {};
  if (v === null || v === undefined || v === '') {
    if (o.obligatorio) fallo_(nombre + ' es obligatorio.');
    return null;
  }
  if (typeof v !== 'string') fallo_(nombre + ': se esperaba texto.');
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!s && o.obligatorio) fallo_(nombre + ' es obligatorio.');
  if (s.length > (o.max || 200)) fallo_(nombre + ': máximo ' + (o.max || 200) + ' caracteres.');
  return s || null;
}

function numero_(v, nombre, opc) {
  const o = opc || {};
  if (v === null || v === undefined || v === '') {
    if (o.obligatorio) fallo_(nombre + ' es obligatorio.');
    return null;
  }
  if (typeof v !== 'number' || !isFinite(v)) fallo_(nombre + ': se esperaba un número.');
  const dec = o.decimales === undefined ? 2 : o.decimales;
  const r = redondear_(v, dec);
  if (Math.abs(r - v) > 1e-9 * Math.max(1, Math.abs(v))) fallo_(nombre + ': máximo ' + dec + ' decimales.');
  if (o.mayorQue !== undefined && !(r > o.mayorQue)) fallo_(nombre + ' debe ser mayor que ' + o.mayorQue + '.');
  if (o.min !== undefined && r < o.min) fallo_(nombre + ' no puede ser menor que ' + o.min + '.');
  if (r > (o.max === undefined ? 1e11 : o.max)) fallo_(nombre + ' supera el máximo permitido.');
  return r;
}

function importe_(v, nombre) { return numero_(v, nombre, { obligatorio: true, mayorQue: 0 }); }

function uno_(v, opciones, nombre) {
  if (opciones.indexOf(v) < 0) fallo_(nombre + ': valor no permitido.');
  return v;
}

function fechaValida_(v, nombre) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fallo_(nombre + ': fecha inválida.');
  const d = new Date(v + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== v) fallo_(nombre + ': fecha inválida.');
  return v;
}

function email_(v) {
  const s = texto_(v, 'Correo', { obligatorio: true, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fallo_('Correo: formato inválido.');
  return s;
}

/* ---- Números: el dinero se calcula en centavos enteros ---- */

function redondear_(n, dec) {
  const f = Math.pow(10, dec);
  return (Math.sign(n) * Math.round(Math.abs(n) * f + 1e-7)) / f || 0;
}
function cent_(pesos) { return Math.round(pesos * 100); }
function pesos_(cent) { return cent / 100; }
function moneda_(n) {
  const [e, d] = Math.abs(n).toFixed(2).split('.');
  return (n < 0 ? '-' : '') + '$ ' + e.replace(/\B(?=(\d{3})+$)/g, '.') + ',' + d;
}

/** Reparte totalCent en proporción a los pesos dados; la suma de las partes es exactamente totalCent. */
function repartir_(totalCent, bases) {
  const suma = bases.reduce((a, b) => a + b, 0);
  if (!suma || !totalCent) return bases.map(() => 0);
  const partes = bases.map((b, i) => {
    const exacto = (totalCent * b) / suma;
    return { i, piso: Math.floor(exacto), resto: exacto - Math.floor(exacto) };
  });
  let falta = totalCent - partes.reduce((a, p) => a + p.piso, 0);
  partes.slice().sort((a, b) => b.resto - a.resto || a.i - b.i).forEach((p) => { if (falta > 0) { p.piso++; falta--; } });
  return partes.map((p) => p.piso);
}

/* ---- Fechas comerciales (AAAA-MM-DD en la zona de la empresa) ---- */

function sumarDias_(fecha, dias) {
  const d = new Date(fecha + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function normalizar_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

function paginar_(filas, datos) {
  const pagina = numero_(datos.pagina, 'Página', { min: 1, decimales: 0 }) || 1;
  const tam = 50;
  return { total: filas.length, pagina, paginas: Math.max(1, Math.ceil(filas.length / tam)), filas: filas.slice((pagina - 1) * tam, pagina * tam) };
}

function filtrarFechas_(filas, datos) {
  const desde = datos.desde ? fechaValida_(datos.desde, 'Desde') : null;
  const hasta = datos.hasta ? fechaValida_(datos.hasta, 'Hasta') : null;
  return filas.filter((f) => (!desde || f.fecha >= desde) && (!hasta || f.fecha <= hasta));
}

// ===== Ventas.js =====
/**
 * Ventas. Reglas de precio:
 *  1. El precio base sale siempre del maestro en el servidor (presentación con precio propio, o precio base × equivalencia).
 *  2. Cada línea lleva UN solo beneficio. Si el vendedor carga un descuento manual, ese reemplaza al automático. Si no, se aplica
 *     el más conveniente para el cliente entre su precio especial y las promociones vigentes. Nunca se suman.
 *  3. Un combo es una línea propia: sus componentes no reciben otros beneficios.
 *  4. El descuento global porcentual se aplica al final. Por defecto alcanza solo a las líneas sin beneficio automático ni combo.
 *  5. El máximo sin permiso especial se controla sobre lo que decide el vendedor: descuento manual más parte del global.
 */
function accionesVentas_() {
  return {
    'ventas.confirmar': { ambito: 'empresa', permiso: 'ventas.crear', escribe: true, fn: confirmarVenta_ },
    'ventas.listar': { ambito: 'empresa', permiso: 'ventas.ver', fn: listarVentas_ },
    'ventas.detalle': { ambito: 'empresa', permiso: 'ventas.ver', fn: detalleVenta_ },
    'ventas.anular': { ambito: 'empresa', permiso: 'ventas.anular', escribe: true, fn: anularVenta_ }
  };
}

/** Avisos que no bloquean: el usuario debe aceptarlos y reenviar la misma operación. */
function pedirConfirmacion_(datos, avisos) {
  const aceptados = Array.isArray(datos.avisosAceptados) ? datos.avisosAceptados : [];
  const faltan = avisos.filter((a) => aceptados.indexOf(a.tipo) < 0);
  if (faltan.length) throw new ErrorApp('REQUIERE_CONFIRMACION', faltan.map((a) => a.mensaje).join('\n'), faltan);
}

/**
 * Cálculo puro, en centavos, compartido con el navegador (ver doGet): no debe usar nada de Apps Script ni del contexto.
 * v.lineas: { precio, cantidad, manual: {tipo, valor}|null, especial: precio|null, promos: [], combo: índice|null }
 * v.combos: [precio total del combo por la cantidad vendida]
 */
function calcularVenta_(v) {
  const importe = (precio, cantidad) => Math.round(redondear_(cent_(precio) * cantidad, 4));
  const lineas = v.lineas.map((l) => {
    const r = { bruto: importe(l.precio, l.cantidad), dto: 0, tipo: null, valor: null, promocionId: null, nombre: null, global: 0 };
    if (l.combo !== null) return Object.assign(r, { tipo: 'COMBO' });
    if (l.manual) {
      r.tipo = l.manual.tipo;
      r.valor = l.manual.valor;
      r.dto = r.tipo === 'PORCENTAJE' ? Math.round((r.bruto * r.valor) / 100) : cent_(r.valor);
      return r;
    }
    const opciones = l.promos.map((p) => {
      let d = 0;
      if (p.tipo === 'CANTIDAD' && l.cantidad >= p.cantidadMinima) d = Math.round((r.bruto * p.porcentaje) / 100);
      if (p.tipo === 'SEGUNDA_UNIDAD') d = Math.round((importe(l.precio, Math.floor(l.cantidad / 2)) * p.porcentaje) / 100);
      return { tipo: 'PROMOCION', dto: d, valor: p.porcentaje, promocionId: p.promocionId, nombre: p.nombre };
    });
    if (l.especial !== null) opciones.unshift({ tipo: 'PRECIO_CLIENTE', dto: r.bruto - importe(l.especial, l.cantidad), valor: l.especial, promocionId: null, nombre: 'Precio especial' });
    const mejor = opciones.reduce((a, b) => (b.dto > a.dto ? b : a), { dto: 0 });
    return Object.assign(r, mejor);
  });
  v.combos.forEach((total, c) => {
    const suyas = lineas.filter((_, i) => v.lineas[i].combo === c);
    const suma = suyas.reduce((a, l) => a + l.bruto, 0);
    // Si los productos bajaron y sueltos cuestan menos que el combo, se cobra lo menor.
    repartir_(Math.max(0, suma - cent_(total)), suyas.map((l) => l.bruto)).forEach((d, i) => { suyas[i].dto = d; });
  });
  const automatico = (l) => ['COMBO', 'PROMOCION', 'PRECIO_CLIENTE'].indexOf(l.tipo) >= 0;
  const alcance = lineas.map((l) => (automatico(l) && !v.globalSobrePromociones ? 0 : l.bruto - l.dto));
  const global = Math.round((alcance.reduce((a, b) => a + b, 0) * v.globalPorc) / 100);
  repartir_(global, alcance).forEach((g, i) => { lineas[i].global = g; });
  lineas.forEach((l) => { l.neto = l.bruto - l.dto - l.global; l.manual = (automatico(l) ? 0 : l.dto) + l.global; });
  const suma = (k) => lineas.reduce((a, l) => a + l[k], 0);
  return { lineas, bruto: suma('bruto'), dto: suma('dto'), global: suma('global'), total: suma('neto') };
}

/** Convierte lo pedido en líneas con datos del maestro; expande los combos en sus componentes. */
function prepararLineas_(ctx, items, clienteId) {
  const lineas = [];
  const combos = [];
  const promos = ctx.db.filas('Promociones').filter((p) => promocionVigente_(ctx, p));
  const especiales = clienteId ? ctx.db.filas('PreciosCliente').filter((x) => x.clienteId === clienteId && x.estado === 'ACTIVO') : [];
  const agregar = (it, combo) => {
    const p = ctx.db.porId('Productos', it.productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId);
    if (pres.precio === null) fallo_(p.nombre + ' no tiene precio cargado.');
    const mismo = (x) => x.productoId === p.productoId && x.presentacionId === pres.presentacionId;
    const especial = especiales.find(mismo);
    lineas.push({
      producto: p, pres, precio: pres.precio, cantidad: it.cantidad, cantidadBase: redondear_(it.cantidad * pres.factor, 3), combo, manual: it.manual || null,
      especial: especial ? especial.precio : null, promos: promos.filter((x) => x.tipo !== 'COMBO' && mismo(x))
    });
  };
  lista_(items, 'Productos', 100).forEach((it) => {
    objeto_(it, 'Línea');
    if (it.comboId) {
      const c = promos.find((x) => x.promocionId === it.comboId && x.tipo === 'COMBO');
      if (!c) fallo_('Un combo ya no está vigente.');
      const veces = numero_(it.cantidad, 'Cantidad de ' + c.nombre, { obligatorio: true, mayorQue: 0, decimales: 0, max: 1e5 });
      combos.push({ promocion: c, total: redondear_(c.precioCombo * veces, 2) });
      JSON.parse(c.componentes).forEach((x) => agregar(Object.assign({}, x, { cantidad: redondear_(x.cantidad * veces, 3) }), combos.length - 1));
      return;
    }
    const nombre = (ctx.db.porId('Productos', it.productoId) || {}).nombre || 'producto';
    const cantidad = numero_(it.cantidad, 'Cantidad de ' + nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 });
    let manual = null;
    if (it.descuentoTipo) {
      const tipo = uno_(it.descuentoTipo, ['PORCENTAJE', 'IMPORTE'], 'Tipo de descuento');
      const valor = numero_(it.descuentoValor, 'Descuento de ' + nombre, { obligatorio: true, min: 0, max: tipo === 'PORCENTAJE' ? 100 : undefined });
      if (valor) manual = { tipo, valor };
    }
    agregar({ productoId: it.productoId, presentacionId: it.presentacionId, cantidad, manual }, null);
  });
  if (!lineas.length) fallo_('Agregá al menos un producto.');
  return { lineas, combos };
}

function calcularLineas_(ctx, items, globalPorc, clienteId) {
  const { lineas, combos } = prepararLineas_(ctx, items, clienteId);
  const r = calcularVenta_({ lineas, combos: combos.map((c) => c.total), globalPorc, globalSobrePromociones: ctx.config.ventas.globalSobrePromociones === true });
  return lineas.map((l, i) => {
    const c = r.lineas[i];
    if (!c.bruto) fallo_('El importe de ' + l.producto.nombre + ' es cero.');
    if (c.dto > c.bruto) fallo_('El descuento de ' + l.producto.nombre + ' supera su importe.');
    if (l.combo !== null) { c.promocionId = combos[l.combo].promocion.promocionId; c.nombre = combos[l.combo].promocion.nombre; }
    return Object.assign({ producto: l.producto, pres: l.pres, cantidad: l.cantidad, cantidadBase: l.cantidadBase }, c);
  });
}

function confirmarVenta_(ctx, datos) {
  const canal = elegir_(ctx, 'canales', datos.canalId, 'Canal de venta');
  const entrega = uno_(datos.entrega, ['RETIRO', 'REPARTO'], 'Modalidad de entrega');
  const cliente = datos.clienteId ? ctx.db.porId('Clientes', datos.clienteId) : null;
  if (datos.clienteId && (!cliente || cliente.estado !== 'ACTIVO')) fallo_('El cliente no existe o está inactivo.');
  const direccion = texto_(datos.direccionEntrega, 'Dirección de entrega') || (entrega === 'REPARTO' && cliente ? cliente.direccion : null);
  if (entrega === 'REPARTO' && !direccion) fallo_('Indicá la dirección de entrega.');

  const globalPorc = numero_(datos.descuentoGlobalPorc, 'Descuento global', { min: 0, max: 100 }) || 0;
  const lineas = calcularLineas_(ctx, datos.items, globalPorc, cliente && cliente.clienteId);
  const suma = (k) => lineas.reduce((a, l) => a + l[k], 0);
  const total = suma('neto');

  // Se compara en centavos con un centavo de tolerancia por línea, por el redondeo del reparto.
  const max = ctx.config.ventas.descuentoMaxPorc;
  const excede = lineas.some((l) => l.manual > Math.ceil((l.bruto * max) / 100) + (max ? 1 : 0));
  if (excede && !ctx.puede('ventas.descuentoExtra')) {
    throw new ErrorApp('DESCUENTO_NO_AUTORIZADO', 'El descuento supera el máximo permitido (' + max + ' %).');
  }
  if (datos.totalEsperado !== pesos_(total)) {
    throw new ErrorApp('PRECIO_CAMBIADO', 'El total cambió a ' + moneda_(pesos_(total)) + ' porque se actualizaron precios o promociones. Revisá la venta.', { total: pesos_(total) });
  }

  const pagos = validarPagos_(ctx, datos.pagos || []);
  const cobrado = pagos.reduce((a, p) => a + cent_(p.importe), 0);
  if (cobrado > total) fallo_('Los pagos superan el total de la venta.');
  const pendiente = total - cobrado;
  if (pendiente && !cliente) fallo_('Para dejar saldo pendiente seleccioná un cliente registrado.');

  // Avisos no bloqueantes, calculados con datos leídos dentro del bloqueo.
  const avisos = [];
  const salida = {};
  lineas.forEach((l) => { salida[l.producto.productoId] = redondear_((salida[l.producto.productoId] || 0) + l.cantidadBase, 3); });
  const cortos = Object.keys(salida).filter((id) => salida[id] > (ctx.db.porId('Stock', id) || { cantidad: 0 }).cantidad);
  if (cortos.length) {
    avisos.push({
      tipo: 'STOCK_INSUFICIENTE', mensaje: 'Stock insuficiente: ' + cortos.map((id) => ctx.db.porId('Productos', id).nombre + ' (hay ' +
        (ctx.db.porId('Stock', id) || { cantidad: 0 }).cantidad + ', se venden ' + salida[id] + ')').join('; ') + '. El stock quedará negativo.'
    });
  }
  if (pendiente && cliente.limiteCredito !== null) {
    const futuro = cent_(saldoCliente_(ctx, cliente.clienteId)) + pendiente;
    if (futuro > cent_(cliente.limiteCredito)) {
      avisos.push({ tipo: 'LIMITE_CREDITO', mensaje: cliente.nombre + ' superará su límite de crédito: deberá ' + moneda_(pesos_(futuro)) + ' (límite ' + moneda_(cliente.limiteCredito) + ').' });
    }
  }
  pedirConfirmacion_(datos, avisos);

  const ventaId = nuevoId_('ven');
  const numero = siguienteNumero_(ctx, 'venta');
  const nombre = ctx.membresia.nombre;
  const hayDescuento = suma('dto') + suma('global') > 0;
  const hayManual = suma('manual') > 0;
  ctx.tx.insertar('Ventas', {
    ventaId, numero, fecha: ctx.hoy, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: nombre, canalId: canal.id,
    entrega, direccionEntrega: entrega === 'REPARTO' ? direccion : null, clienteId: cliente ? cliente.clienteId : null,
    clienteNombre: cliente ? cliente.nombre : texto_(datos.clienteNombre, 'Nombre del cliente', { max: 120 }) || 'Consumidor ocasional',
    bruto: pesos_(suma('bruto')), descuentoLineas: pesos_(suma('dto')), descuentoGlobalPorc: globalPorc, descuentoGlobal: pesos_(suma('global')),
    total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente), descuentoAutorizadoPor: hayManual ? ctx.usuario.usuarioId : null,
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: 'CONFIRMADA', sincEstado: 'NO_APLICA', opId: ctx.tx.meta.opId
  });
  lineas.forEach((l, i) => {
    ctx.tx.insertar('VentasDetalle', {
      detalleId: nuevoId_('vde'), ventaId, linea: i + 1, productoId: l.producto.productoId, sku: l.producto.sku, productoNombre: l.producto.nombre,
      presentacionId: l.pres.presentacionId, presentacionNombre: l.pres.nombre, factor: l.pres.factor, cantidad: l.cantidad,
      cantidadBase: l.cantidadBase, precioBase: l.pres.precio, descuentoTipo: l.tipo, descuentoValor: l.valor, descuentoLinea: pesos_(l.dto),
      descuentoGlobal: pesos_(l.global), neto: pesos_(l.neto), precioFinal: redondear_(pesos_(l.neto) / l.cantidad, 4), costoUnitario: l.producto.costo,
      promocionId: l.promocionId, descuentoNombre: l.nombre
    });
    moverStock_(ctx, {
      producto: l.producto, tipo: 'VENTA', cantidad: -l.cantidad, unidad: l.pres.nombre, factor: l.pres.factor, cantidadBase: -l.cantidadBase,
      refTipo: 'VENTA', refId: ventaId
    });
  });
  registrarPagos_(ctx, pagos, 'VENTA', ventaId, 'COBRO_VENTA', 'Venta ' + numero);
  if (pendiente) moverCuenta_(ctx, cliente.clienteId, 'CARGO', pesos_(pendiente), 'VENTA', ventaId);
  ctx.tx.auditar('VENTA_CONFIRMADA', 'Venta', ventaId, null, {
    numero, total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente), avisosAceptados: avisos.map((a) => a.tipo)
  });
  if (hayDescuento) {
    ctx.tx.auditar('DESCUENTO_APLICADO', 'Venta', ventaId, { bruto: pesos_(suma('bruto')) }, {
      lineas: pesos_(suma('dto')), manual: pesos_(suma('manual')), beneficios: lineas.map((l) => l.nombre).filter((n, i, t) => n && t.indexOf(n) === i), global: pesos_(suma('global')), porcentajeGlobal: globalPorc, fueraDeLimite: excede
    });
  }
  return { ventaId, numero, total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente) };
}

function siguienteNumero_(ctx, contador) {
  const c = ctx.db.porId('Contadores', contador);
  if (c) return ctx.tx.actualizar('Contadores', contador, { valor: c.valor + 1 }).valor;
  ctx.tx.insertar('Contadores', { contadorId: contador, valor: 1 });
  return 1;
}

function listarVentas_(ctx, datos) {
  const q = normalizar_(datos.q);
  const filas = filtrarFechas_(ctx.db.filas('Ventas'), datos).filter((v) => (!datos.estado || v.estado === datos.estado) &&
    (!q || normalizar_(v.numero + ' ' + v.clienteNombre).indexOf(q) >= 0)).reverse();
  const r = paginar_(filas, datos);
  const vigentes = filas.filter((v) => v.estado === 'CONFIRMADA');
  r.totales = {
    ventas: vigentes.length, total: pesos_(vigentes.reduce((a, v) => a + cent_(v.total), 0)),
    pendiente: pesos_(vigentes.reduce((a, v) => a + cent_(v.pendiente), 0))
  };
  return r;
}

function detalleVenta_(ctx, datos) {
  const v = ctx.db.porId('Ventas', datos.ventaId);
  if (!v) throw new ErrorApp('NO_ENCONTRADO', 'La venta no existe.');
  const medios = nombresLista_(ctx, 'mediosPago');
  const verCostos = ctx.puede('costos.ver');
  return {
    venta: Object.assign({}, v, { canal: nombresLista_(ctx, 'canales')[v.canalId], anuladaPorNombre: mapaUsuarios_(ctx)[v.anuladaPor] || null }),
    lineas: ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).map((d) => {
      const r = Object.assign({}, d);
      if (!verCostos) delete r.costoUnitario;
      return r;
    }),
    pagos: ctx.db.filas('Pagos').filter((p) => p.refId === v.ventaId).map((p) => ({ medio: medios[p.medioId], importe: p.importe }))
  };
}

/** Cambia el estado una sola vez y guarda responsable y motivo. */
function marcarAnulado_(ctx, tabla, datos, accion, entidad) {
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const fila = ctx.db.porId(tabla, datos.id);
  if (!fila) throw new ErrorApp('NO_ENCONTRADO', 'El registro no existe.');
  if (fila.estado !== (tabla === 'Ventas' ? 'CONFIRMADA' : 'CONFIRMADO')) throw new ErrorApp('YA_ANULADO', 'El registro ya estaba anulado.');
  const antes = { estado: fila.estado };
  const estado = tabla === 'Ventas' ? 'ANULADA' : 'ANULADO';
  ctx.tx.actualizar(tabla, datos.id, { estado, anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo });
  ctx.tx.auditar(accion, entidad, datos.id, antes, { estado }, motivo);
  return { fila, motivo };
}

function anularVenta_(ctx, datos) {
  const { fila: v, motivo } = marcarAnulado_(ctx, 'Ventas', datos, 'VENTA_ANULADA', 'Venta');
  ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).forEach((d) => {
    moverStock_(ctx, {
      producto: ctx.db.porId('Productos', d.productoId), tipo: 'ANULACION_VENTA', cantidad: d.cantidad, unidad: d.presentacionNombre,
      factor: d.factor, cantidadBase: d.cantidadBase, refTipo: 'VENTA', refId: v.ventaId, motivo, costoUnitario: d.costoUnitario
    });
  });
  revertirDinero_(ctx, 'VENTA', v.ventaId);
  if (v.pendiente) moverCuenta_(ctx, v.clienteId, 'ANULACION_CARGO', -v.pendiente, 'VENTA', v.ventaId);
  return { ventaId: v.ventaId };
}
