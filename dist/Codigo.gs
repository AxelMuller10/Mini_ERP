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
    'plataforma.auditoria': { ambito: 'plataforma', fn: listarAuditoria_ }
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
  const adminNombre = texto_(datos.adminNombre, 'Nombre del dueño', { obligatorio: true, max: 80 });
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
      membresiaId: nuevoId_('mem'), usuarioId: u.usuarioId, empresaId: id, nombre: adminNombre, rol: 'DUENO',
      permisosExtra: '[]', permisosQuitados: '[]', estado: 'ACTIVO', creadoEn: ctx.ahora, modificadoEn: ctx.ahora
    });
    tx.meta.empresaId = id;
    tx.auditar('EMPRESA_CREADA', 'Empresa', id, null, { nombre, slug, adminEmail });
    tx.confirmar({});
    return id;
  });
  return completarEmpresa_(ctx, empresaId);
}

/**
 * Idempotente: crea la planilla si falta, hojas, columnas y parámetros ausentes; nunca pisa ni borra datos.
 * Si la planilla ya existía y le falta algo, primero la respalda en Drive. Sin respaldo verificado no se toca.
 */
function completarEmpresa_(ctx, empresaId, soloSiFalta) {
  return conBloqueo_(() => {
    if (soloSiFalta && estructuraAlDia_(empresaId)) return null; // otra ejecución la completó mientras se esperaba
    const db = dbCentral_();
    const e = db.porId('Empresas', empresaId);
    if (!e) throw new ErrorApp('NO_ENCONTRADO', 'La empresa no existe.');
    const cambios = [];
    let ss;
    const nueva = !e.spreadsheetId;
    if (!nueva) {
      ss = SpreadsheetApp.openById(e.spreadsheetId);
    } else {
      ss = SpreadsheetApp.create('RUNO · ' + e.nombre);
      const tx = txSistema_(ctx, db, 'plataforma.planilla');
      tx.actualizar('Empresas', empresaId, { spreadsheetId: ss.getId(), modificadoEn: ctx.ahora });
      tx.auditar('PLANILLA_CREADA', 'Empresa', empresaId);
      tx.confirmar({});
      cambios.push('planilla');
    }
    if (!nueva && e.estado !== 'CREANDO' && migracionPendiente_(ss)) cambios.push('respaldo previo: ' + respaldarAntesDeMigrar_(ctx, empresaId));
    cambios.push.apply(cambios, asegurarEsquema_(ss, TABLAS_EMPRESA, nueva));
    SpreadsheetApp.flush();

    const dbe = new Db(ss.getId(), TABLAS_EMPRESA);
    const txe = txSistema_(ctx, dbe, 'plataforma.completar');
    txe.meta.empresaId = empresaId;
    const inicial = configInicial_(e.nombre);
    const sembradas = Object.keys(inicial).filter((k) => !dbe.porId('Config', k));
    sembradas.forEach((k) => txe.insertar('Config', { clave: k, valor: JSON.stringify(inicial[k]), modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId }));
    const v = dbe.porId('Esquema', 'version');
    const versionPrevia = v ? v.valor : VERSION_ESQUEMA;
    if (!v) txe.insertar('Esquema', { clave: 'version', valor: VERSION_ESQUEMA, modificadoEn: ctx.ahora });
    else if (v.valor !== VERSION_ESQUEMA) txe.actualizar('Esquema', 'version', { valor: VERSION_ESQUEMA, modificadoEn: ctx.ahora });
    if (sembradas.length) cambios.push('parámetros: ' + sembradas.join(', '));
    if (versionPrevia < 3) cambios.push.apply(cambios, migrarA3_(ctx, txe));
    if (versionPrevia < 4) cambios.push.apply(cambios, migrarEsquemaVentasFiscal_(ctx, txe));
    if (versionPrevia < 6) cambios.push.apply(cambios, migrarStockMinimo_(txe));
    if (!dbe.porId('Config_Fiscal_Futura', empresaId)) {
      txe.insertar('Config_Fiscal_Futura', { empresa_id: empresaId, modo_actual: 'SOLO_INTERNO', actualizado_en: ctx.ahora });
      cambios.push('configuración fiscal: solo interno');
    }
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
    marcarEstructura_(empresaId);
    CacheService.getScriptCache().remove('directorio');
    return { empresaId, cambios, problemas };
  });
}

function migracionPendiente_(ss) {
  if (faltantesEsquema_(ss, TABLAS_EMPRESA).length) return true;
  const v = new Db(ss.getId(), TABLAS_EMPRESA).porId('Esquema', 'version');
  return !!v && v.valor < VERSION_ESQUEMA;
}

/** Tras una falla espera unos minutos antes de reintentar, para no llenar Drive de copias con cada solicitud. */
function respaldarAntesDeMigrar_(ctx, empresaId) {
  const cache = CacheService.getScriptCache();
  const clave = 'RESPALDO_FALLO_' + empresaId;
  const mensaje = 'La actualización quedó en espera: no se pudo hacer el respaldo previo de la planilla, y sin respaldo no se modifica nada. Los datos están intactos. Revisá el espacio en Google Drive; se reintenta en unos minutos.';
  if (cache.get(clave)) throw new ErrorApp('RESPALDO_FALLIDO', mensaje);
  try { return copiarPlanilla_(ctx, empresaId, 'RUNO antes de la ' + VERSION_APP).nombre; } catch (err) {
    console.error('Respaldo previo a la migración: ' + err);
    cache.put(clave, '1', 300);
    throw new ErrorApp('RESPALDO_FALLIDO', mensaje);
  }
}

/**
 * Datos de la 2.1.0: valores por defecto en las ventas anteriores y categoría para los fletes. Escribe solo celdas vacías de las
 * columnas nuevas; importes, estados y fechas quedan como estaban. Repetirla no cambia nada.
 */
function migrarEsquemaVentasFiscal_(ctx, tx) {
  const hechos = [];
  const ventas = tx.db.filas('Ventas').filter((v) => v.origen === null || v.estado_fiscal === null || v.reintentos_fiscales === null).length;
  tx.completarVacias('Ventas', { origen: 'RUNO', estado_fiscal: 'NO_FISCAL', reintentos_fiscales: 0 });
  if (ventas) hechos.push('ventas anteriores marcadas RUNO y NO_FISCAL: ' + ventas);
  const fila = tx.db.porId('Config', 'categoriasGasto');
  const lista = JSON.parse(fila.valor);
  if (!lista.some((c) => c.id === CATEGORIA_FLETES.id)) {
    const valor = JSON.stringify(lista.concat(Object.assign({ activo: true }, CATEGORIA_FLETES)));
    tx.actualizar('Config', 'categoriasGasto', { valor, modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId });
    hechos.push('categoría ' + CATEGORIA_FLETES.nombre);
  }
  return hechos;
}

/**
 * Datos de la 2.4.0: el punto de reposición pasa a calcularse. El que se había cargado a mano queda como stock mínimo si este estaba vacío,
 * para no perder el aviso. Las columnas puntoReposicion, stockSeguridad y stockObjetivo siguen en la planilla con sus valores, sin uso.
 */
function migrarStockMinimo_(tx) {
  const n = tx.db.filas('Productos').filter((p) => p.stockMinimo === null && typeof p.puntoReposicion === 'number').length;
  tx.completarVacias('Productos', { stockMinimo: (p) => (typeof p.puntoReposicion === 'number' ? p.puntoReposicion : null) });
  return n ? ['stock mínimo tomado del punto de reposición: ' + n] : [];
}

/** Datos de la 0.3.0: código de barras único por producto y colores provisorios. No pisa lo que el comercio haya personalizado. */
function migrarA3_(ctx, tx) {
  const hechos = [];
  const usados = {};
  tx.db.filas('CodigosBarras').forEach((c) => { usados[c.codigo] = true; });
  const conCodigo = tx.db.filas('Productos').filter((p) => p.codigoBarras !== null && !usados[codigoNormal_(p.codigoBarras)]);
  conCodigo.forEach((p) => {
    const codigo = codigoNormal_(p.codigoBarras);
    if (usados[codigo]) return;
    usados[codigo] = true;
    tx.insertar('CodigosBarras', {
      codigoId: nuevoId_('cod'), codigo, productoId: p.productoId, cantidad: 1, origen: 'FABRICANTE', estado: 'ACTIVO', creadoEn: ctx.ahora, modificadoEn: ctx.ahora
    });
  });
  if (conCodigo.length) hechos.push('códigos de barras: ' + conCodigo.length);
  const fila = tx.db.porId('Config', 'marca');
  const marca = JSON.parse(fila.valor);
  if (marca.colorPrimario === '#17494d' && marca.colorSecundario === '#b4552d') {
    Object.assign(marca, { colorPrimario: '#141b2d', colorSecundario: '#14968a' });
    tx.actualizar('Config', 'marca', { valor: JSON.stringify(marca), modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId });
    hechos.push('colores de RUNO');
  }
  return hechos;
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
    permisos: Object.keys(PERMISOS).filter((p) => SOLO_DUENO.indexOf(p) < 0).reduce((r, p) => { r[p] = PERMISOS[p]; return r; }, {}), roles: ROLES,
    filas: dir.membresias.filter((m) => m.empresaId === ctx.empresaId).map((m) => ({
      membresiaId: m.membresiaId, nombre: m.nombre, rol: rolDe_(m), estado: m.estado,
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
    const pedidos = lista_(datos.permisos, 'Permisos', 100).map((p) => uno_(p, Object.keys(PERMISOS).filter((x) => SOLO_DUENO.indexOf(x) < 0), 'Permisos'));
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
  const admins = db.filas('Membresias').filter((x) => x.empresaId === ctx.empresaId && rolDe_(x) === 'DUENO' && x.estado === 'ACTIVO');
  if (!admins.length) throw new ErrorApp('ULTIMO_ADMIN', 'La empresa debe conservar al menos un dueño activo.');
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
  const claves = ['empresa', 'marca', 'ventas', 'inventario', 'reposicion', 'compras'].concat(CONFIG_LISTAS);
  const recibidas = Object.keys(datos);
  if (!recibidas.length) fallo_('No hay cambios.');
  recibidas.forEach((clave) => {
    uno_(clave, claves, 'Parámetro');
    const antes = ctx.config[clave];
    const valor = validarConfig_(clave, datos[clave], antes);
    if (JSON.stringify(antes) === JSON.stringify(valor)) return;
    ctx.tx.actualizar('Config', clave, { valor: JSON.stringify(valor), modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId });
    ctx.tx.auditar('CONFIG_MODIFICADA', 'Config', clave, sinLogo_(antes), sinLogo_(valor));
  });
  if (!ctx.tx.auditorias) fallo_('No hay cambios.');
  return Object.assign(configInicial_(''), leerConfig_(ctx.db));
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
  if (clave === 'inventario') {
    objeto_(v, 'Inventario');
    return {
      umbralGeneral: numero_(v.umbralGeneral, 'Umbral general', { min: 0, decimales: 3 }),
      diasVencimiento: numero_(v.diasVencimiento, 'Días de aviso de vencimiento', { obligatorio: true, min: 1, max: 365, decimales: 0 })
    };
  }
  if (clave === 'reposicion') {
    objeto_(v, 'Reposición');
    if (!FACTOR_CONFIANZA[v.confianza]) fallo_('Cobertura ante imprevistos: valor no permitido.');
    return {
      diasEntrega: numero_(v.diasEntrega, 'Demora de entrega', Object.assign({ obligatorio: true }, DIAS_ENTREGA)),
      diasCobertura: numero_(v.diasCobertura, 'Días que alcanza cada pedido', Object.assign({ obligatorio: true }, DIAS_COBERTURA)), confianza: Number(v.confianza)
    };
  }
  if (clave === 'compras') {
    objeto_(v, 'Ingresos');
    const base = configInicial_('').compras;
    return {
      actualizarCosto: uno_(v.actualizarCosto, ['ULTIMO', 'PROMEDIO', 'NO'], 'Costo del producto'),
      pedidoIntroduccion: texto_(v.pedidoIntroduccion, 'Introducción de los pedidos', { max: 1000 }) || base.pedidoIntroduccion,
      pedidoCierre: texto_(v.pedidoCierre, 'Cierre de los pedidos', { max: 1000 }) || base.pedidoCierre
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

/** Solo Super Admin. Une el registro central con el de cada empresa (o el de una sola). */
function listarAuditoria_(ctx, datos) {
  const dir = directorio_();
  const nombres = {};
  dir.empresas.forEach((e) => { nombres[e.empresaId] = e.nombre; });
  let filas = dbCentral_().filas('Auditoria').filter((a) => !datos.empresaId || a.empresaId === datos.empresaId);
  dir.empresas.filter((e) => e.spreadsheetId && (!datos.empresaId || e.empresaId === datos.empresaId)).forEach((e) => {
    filas = filas.concat(new Db(e.spreadsheetId, TABLAS_EMPRESA).filas('Auditoria'));
  });
  const zona = 'America/Argentina/Buenos_Aires';
  filas = filas.map((a) => Object.assign({}, a, {
    fecha: Utilities.formatDate(new Date(a.fechaHora), zona, 'yyyy-MM-dd'), empresa: nombres[a.empresaId] || 'Plataforma'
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
  const recursos = String(props_().getProperty('RECURSOS_URL') || '');
  const inicio = { version: VERSION_APP, recursos: /^https:\/\/[\w.-]+\/([\w.-]+\/)*$/.test(recursos) ? recursos : '' };
  if (p.code) {
    try { inicio.ticket = recibirCodigo_(p.code, p.state); } catch (err) { inicio.errorIngreso = errorPublico_(err).mensaje; }
  } else if (p.error) {
    inicio.errorIngreso = 'Se canceló el ingreso con Google.';
  }
  const plantilla = HtmlService.createTemplateFromFile('index');
  plantilla.inicio = JSON.stringify(inicio).replace(/</g, '\\u003c');
  // El navegador usa exactamente el mismo cálculo que el servidor, tomado de su código fuente.
  plantilla.calculo = [redondear_, cent_, pesos_, repartir_, calcularVenta_, codigoNormal_, equivalencia_, reposicionDe_, seFracciona_].map(String).join('\n');
  const pagina = plantilla.evaluate().setTitle('RUNO ERP').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  // Google exige que el ícono de la pestaña sea una dirección pública; sin RECURSOS_URL queda el suyo.
  if (inicio.recursos) { try { pagina.setFaviconUrl(inicio.recursos + 'icono.png'); } catch (err) { console.error('Ícono: ' + err); } }
  return pagina;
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
  }, accionesAdministracion_(), accionesProductos_(), accionesPromociones_(), accionesClientes_(), accionesVentas_(), accionesFinanzas_(),
    accionesCodigos_(), accionesInventario_(), accionesIngresos_(), accionesPedidos_(), accionesSocios_(), accionesKpis_(), accionesRespaldos_(), accionesImportador_(), accionesFiscal_());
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

  actualizarCentral_();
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
    if (ctx.db && accion.base !== 'central') revisarDemanda_(ctx);
    if (accion.base === 'central') CacheService.getScriptCache().remove('directorio');
    return resultado;
  });
}

function esPlataforma_(usuario) {
  return usuario.email === String(props_().getProperty('PLATAFORMA_EMAIL') || '').toLowerCase();
}

const NOMBRE_SUPER = 'Super Admin';

/** Resuelve la empresa a partir de la identidad verificada: sus membresías o, si es el Super Admin, cualquier empresa activa. */
function autorizar_(ctx, empresaId, nombreAccion, accion) {
  const dir = directorio_();
  // El Super Admin entra a cualquier empresa activa; sus acciones quedan auditadas con su cuenta.
  const m = ctx.esPlataforma ? { nombre: NOMBRE_SUPER, rol: 'SUPER_ADMIN' }
    : dir.membresias.find((x) => x.usuarioId === ctx.usuario.usuarioId && x.empresaId === empresaId && x.estado === 'ACTIVO');
  const empresa = m && dir.empresas.find((x) => x.empresaId === empresaId && x.estado === 'ACTIVA');
  if (!empresa) throw new ErrorApp('SIN_ACCESO', 'No tenés acceso a esa empresa.');
  ctx.empresaId = empresa.empresaId;
  ctx.membresia = m;
  ctx.permisos = ctx.esPlataforma ? Object.keys(PERMISOS) : permisosDe_(m);
  ctx.puede = (p) => ctx.permisos.indexOf(p) >= 0;
  if (!estructuraAlDia_(empresa.empresaId)) completarEmpresa_(ctx, empresa.empresaId, true);
  ctx.db = new Db(empresa.spreadsheetId, TABLAS_EMPRESA);
  if (accion.permiso && !ctx.puede(accion.permiso)) {
    registrarDenegado_(ctx, nombreAccion);
    throw new ErrorApp('SIN_PERMISO', 'No tenés permiso para: ' + PERMISOS[accion.permiso] + '.');
  }
  // Las escrituras leen los datos recién dentro del bloqueo, para no decidir con información vieja.
  if (!accion.escribe) cargarConfig_(ctx);
}

function cargarConfig_(ctx) {
  // Los parámetros agregados en una versión nueva valen por defecto hasta que se completen en la planilla.
  ctx.config = Object.assign(configInicial_(''), leerConfig_(ctx.db));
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
  if (ctx.esPlataforma) {
    return {
      email: ctx.usuario.email, esPlataforma: true, empresas: dir.empresas.filter((e) => e.estado === 'ACTIVA').map((e) => ({
        empresaId: e.empresaId, nombre: e.nombre, rol: 'SUPER_ADMIN', usuarioNombre: NOMBRE_SUPER, permisos: Object.keys(PERMISOS)
      }))
    };
  }
  const empresas = dir.membresias.filter((m) => m.usuarioId === ctx.usuario.usuarioId && m.estado === 'ACTIVO').map((m) => {
    const e = dir.empresas.find((x) => x.empresaId === m.empresaId && x.estado === 'ACTIVA');
    return e && { empresaId: e.empresaId, nombre: e.nombre, rol: rolDe_(m), usuarioNombre: m.nombre, permisos: permisosDe_(m) };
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

// ===== Codigos.js =====
/**
 * Códigos de barras. Un producto puede tener varios; cada código dice a qué presentación corresponde y cuántas representa.
 * Factor de conversión de una lectura = cantidad × equivalencia de la presentación.
 */
function accionesCodigos_() {
  return {
    'codigos.vincular': { ambito: 'empresa', permiso: 'codigos.vincular', escribe: true, fn: vincular_ },
    'codigos.generar': { ambito: 'empresa', permiso: 'codigos.vincular', escribe: true, fn: generarCodigos_ },
    'codigos.quitar': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: quitarCodigo_ }
  };
}

/** Caracteres imprimibles en Code 128. */
function codigoValido_(v) {
  const c = codigoNormal_(texto_(typeof v === 'number' ? String(v) : v, 'Código de barras', { obligatorio: true, max: 40 }));
  if (!/^[\x21-\x7e]{3,40}$/.test(c)) fallo_('Código de barras inválido: usá de 3 a 40 letras, números o signos, sin espacios.');
  return c;
}

function vincular_(ctx, datos) {
  const codigo = codigoValido_(datos.codigo);
  const p = ctx.db.porId('Productos', datos.productoId) || fallo_('Producto inexistente.');
  if (datos.presentacionId === ALTERNATIVA) fallo_('Vinculá el código a la unidad base o a una presentación.');
  const pres = presentacionDe_(ctx, p, datos.presentacionId);
  const cantidad = numero_(datos.cantidad, 'Cantidad por lectura', { mayorQue: 0, decimales: 3 }) || 1;
  const usado = ctx.db.filas('CodigosBarras').find((c) => String(c.codigo) === codigo && c.estado === 'ACTIVO');
  if (usado) {
    const otro = ctx.db.porId('Productos', usado.productoId);
    throw new ErrorApp('DUPLICADO', 'El código ' + codigo + ' ya pertenece a ' + (otro ? otro.nombre : 'otro producto') + '.');
  }
  const fila = { codigo, productoId: p.productoId, presentacionId: pres.presentacionId, cantidad, origen: datos.interno === true ? 'INTERNO' : 'FABRICANTE', estado: 'ACTIVO' };
  const codigoId = nuevoId_('cod');
  ctx.tx.insertar('CodigosBarras', Object.assign({ codigoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, fila));
  ctx.tx.auditar('CODIGO_VINCULADO', 'Producto', p.productoId, null, fila);
  return { codigoId, codigo };
}

function quitarCodigo_(ctx, datos) {
  const c = ctx.db.porId('CodigosBarras', datos.codigoId);
  if (!c || c.estado !== 'ACTIVO') throw new ErrorApp('NO_ENCONTRADO', 'El código no existe.');
  ctx.tx.actualizar('CodigosBarras', c.codigoId, { estado: 'INACTIVO', modificadoEn: ctx.ahora });
  ctx.tx.auditar('CODIGO_QUITADO', 'Producto', c.productoId, { codigo: c.codigo }, null);
  return {};
}

/** EAN-13 con prefijo 20: rango que GS1 reserva para uso interno de cada comercio, así no choca con códigos de fabricantes. */
function eanInterno_(numero) {
  const doce = '20' + ('0000000000' + numero).slice(-10);
  const suma = doce.split('').reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  return doce + ((10 - (suma % 10)) % 10);
}

/** Genera códigos para los productos indicados que todavía no tengan ninguno. */
function generarCodigos_(ctx, datos) {
  const con = {};
  ctx.db.filas('CodigosBarras').forEach((c) => { if (c.estado === 'ACTIVO') con[c.productoId] = true; });
  const generados = [];
  lista_(datos.productoIds, 'Productos', 200).forEach((id) => {
    if (con[id]) return;
    con[id] = true;
    const { codigo } = vincular_(ctx, { codigo: eanInterno_(siguienteNumero_(ctx, 'codigoInterno')), productoId: id, interno: true });
    generados.push([id, codigo]);
  });
  if (!generados.length) fallo_('Todos los productos elegidos ya tienen código.');
  return { generados };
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
    // Altas de la operación en curso anteriores a esta lectura.
    (this.tx ? this.tx.altas : []).filter((a) => a.tabla === tabla).forEach((a) => { filas.push(a.fila); indice.set(String(a.fila[clave]), a.fila); });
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
    db.tx = this;
    this.meta = meta; // { opId, accion, usuario, empresaId, huella, ahora }
    this.altas = [];
    this.cambios = new Map();
    this.auditorias = 0;
    this.directos = [];
  }

  /** Migraciones: completa celdas vacías, columna por columna, sin reescribir el resto de la fila. Cada valor es fijo o una función de la fila. */
  completarVacias(tabla, valores) {
    const cab = this.db.cabecera(tabla);
    Object.keys(valores).forEach((columna) => {
      let tramo = null;
      this.db.filas(tabla).filter((f) => f._fila && f[columna] === null).forEach((f) => {
        const valor = typeof valores[columna] === 'function' ? valores[columna](f) : valores[columna];
        if (valor === null || valor === undefined) return;
        f[columna] = valor;
        const celda = { values: [celdaApi_(valor)] };
        if (tramo && tramo.start.rowIndex + tramo.rows.length === f._fila - 1) { tramo.rows.push(celda); return; }
        tramo = { start: { sheetId: this.db.hoja(tabla).getSheetId(), rowIndex: f._fila - 1, columnIndex: cab.indexOf(columna) }, rows: [celda], fields: 'userEnteredValue' };
        this.directos.push({ updateCells: tramo });
      });
    });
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
    const pedidos = this.directos.slice();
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
 * asegurarEsquema_ aplica los agregados sin tocar los datos existentes. Una columna que se deja de usar se saca de acá, pero
 * sigue en las planillas que ya la tienen: el sistema nunca borra hojas, filas ni columnas.
 */
const VERSION_APP = '2.4.0';
const VERSION_ESQUEMA = 6;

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
  Sesiones: ['sesionId', 'usuarioId', 'creadoEn', 'venceEn', 'revocadaEn'],
  Respaldos: ['respaldoId', 'empresaId', 'nombre', 'spreadsheetId', 'fechaHora', 'resultado', 'detalle', 'filas']
}, TABLAS_COMUNES);

const TABLAS_EMPRESA = Object.assign({
  Config: ['clave', 'valor', 'modificadoEn', 'modificadoPor'],
  Contadores: ['contadorId', 'valor'],
  Categorias: ['categoriaId', 'nombre', 'padreId', 'estado', 'creadoEn', 'modificadoEn'],
  Productos: ['productoId', 'sku', 'nombre', 'descripcion', 'marca', 'categoriaId', 'unidadBase', 'costo', 'precio',
    'stockMinimo', 'codigoBarras', 'ubicacion', 'estado',
    'version', 'creadoEn', 'modificadoEn', 'kgPorUnidad', 'controlaVencimiento', 'revisar', 'proveedorId'],
  CodigosBarras: ['codigoId', 'codigo', 'productoId', 'presentacionId', 'cantidad', 'origen', 'estado', 'creadoEn', 'modificadoEn'],
  Presentaciones: ['presentacionId', 'productoId', 'nombre', 'factor', 'precio', 'estado', 'creadoEn', 'modificadoEn'],
  Stock: ['productoId', 'cantidad', 'modificadoEn'],
  MovStock: ['movStockId', 'fecha', 'fechaHora', 'productoId', 'tipo', 'cantidad', 'unidad', 'factor', 'cantidadBase',
    'stockPosterior', 'costoUnitario', 'refTipo', 'refId', 'motivo', 'usuarioId', 'opId'],
  Lotes: ['loteId', 'productoId', 'codigo', 'vencimiento', 'cantidadInicial', 'saldo', 'ingresoId', 'creadoEn', 'modificadoEn'],
  MovLotes: ['movLoteId', 'loteId', 'productoId', 'cantidad', 'refTipo', 'refId', 'fechaHora', 'opId'],
  Proveedores: ['proveedorId', 'nombre', 'cuit', 'telefono', 'email', 'direccion', 'observaciones', 'estado', 'version', 'creadoEn',
    'modificadoEn', 'diasEntrega'],
  MovProveedores: ['movProveedorId', 'fecha', 'fechaHora', 'proveedorId', 'tipo', 'importe', 'refTipo', 'refId', 'detalle', 'usuarioId', 'opId'],
  Ingresos: ['ingresoId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'proveedorId', 'proveedorNombre', 'comprobante',
    'subtotal', 'descuento', 'adicionales', 'adicionalesDetalle', 'total', 'pagado', 'pendiente', 'recepcion', 'observaciones',
    'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  IngresosDetalle: ['detalleId', 'ingresoId', 'linea', 'productoId', 'productoNombre', 'presentacionId', 'presentacionNombre', 'factor',
    'cantidad', 'cantidadBase', 'recibidaBase', 'canceladaBase', 'costoUnitario', 'importe', 'descuento', 'costoFinalBase'],
  Pedidos: ['pedidoId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'proveedorId', 'proveedorNombre', 'canal', 'introduccion',
    'retiro', 'cierre', 'estado', 'error', 'destino', 'asunto', 'mensaje', 'confirmadoPor', 'confirmadoPorNombre', 'confirmadoEn', 'enviadoEn',
    'version', 'modificadoEn', 'opId'],
  PedidosDetalle: ['detalleId', 'pedidoId', 'linea', 'productoId', 'productoNombre', 'marca', 'presentacionId', 'presentacionNombre', 'factor',
    'cantidad', 'estado'],
  Recepciones: ['recepcionId', 'ingresoId', 'detalleId', 'productoId', 'cantidadBase', 'loteId', 'fecha', 'fechaHora', 'usuarioId', 'opId'],
  Clientes: ['clienteId', 'nombre', 'telefono', 'email', 'direccion', 'observaciones', 'limiteCredito', 'estado',
    'version', 'creadoEn', 'modificadoEn'],
  SaldosClientes: ['clienteId', 'saldo', 'modificadoEn'],
  MovCuentaCorriente: ['movCcId', 'fecha', 'fechaHora', 'clienteId', 'tipo', 'importe', 'saldoPosterior', 'refTipo',
    'refId', 'usuarioId', 'opId'],
  Ventas: ['ventaId', 'numero', 'fecha', 'fechaHora', 'usuarioId', 'usuarioNombre', 'canalId', 'entrega',
    'direccionEntrega', 'clienteId', 'clienteNombre', 'bruto', 'descuentoLineas', 'descuentoGlobalPorc',
    'descuentoGlobal', 'total', 'cobrado', 'pendiente', 'descuentoAutorizadoPor', 'observaciones', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId',
    'origen', 'comprobante_externo', 'sistema_origen', 'hash_importacion', 'lote_importacion_id', 'estado_fiscal',
    'cae_o_comprobante_fiscal', 'fecha_sync_fiscal', 'error_fiscal', 'reintentos_fiscales', 'solo_registro'],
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
    'usuarioId', 'estado', 'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId', 'refTipo', 'refId'],
  Retiros: ['retiroId', 'fecha', 'fechaHora', 'socioId', 'importe', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  Aportes: ['aporteId', 'grupoId', 'fecha', 'fechaHora', 'socioId', 'importe', 'porcentaje', 'medioId', 'nota', 'usuarioId', 'estado',
    'anuladaEn', 'anuladaPor', 'anulacionMotivo', 'opId'],
  // Las tablas y columnas de importación y preparación fiscal llevan los nombres pedidos en su especificación.
  Importaciones_Ventas: ['lote_id', 'empresa_id', 'fecha_hora', 'usuario', 'nombre_archivo', 'hash_archivo', 'total_filas', 'importadas',
    'omitidas_duplicadas', 'con_error', 'estado', 'observaciones', 'sistema_origen', 'solo_registro', 'importe_total', 'detalle_filas',
    'anulada_en', 'anulada_por', 'anulacion_motivo'],
  Alias_Productos_Externos: ['alias_id', 'empresa_id', 'sistema_origen', 'codigo_o_nombre_externo', 'producto_id', 'factor_conversion',
    'unidad_objetivo', 'actualizado_en', 'unidad_externa'],
  Config_Fiscal_Futura: ['empresa_id', 'modo_actual', 'cuit_empresa', 'punto_venta_previsto', 'condicion_iva_prevista',
    'proveedor_api_fiscal', 'notas_migracion', 'actualizado_en']
}, TABLAS_COMUNES);

const CATEGORIA_FLETES = { id: 'fletes', nombre: 'Fletes y gastos de compra' };

/** Parámetros iniciales editables. No contiene datos comerciales reales. */
function configInicial_(nombreEmpresa) {
  const lista = (pares) => pares.map(([id, nombre]) => ({ id, nombre, activo: true }));
  return {
    empresa: { nombreComercial: nombreEmpresa, telefono: '', email: '', direccion: '' },
    marca: { colorPrimario: '#141b2d', colorSecundario: '#14968a', logo: '' },
    regional: { moneda: 'ARS', zonaHoraria: 'America/Argentina/Buenos_Aires' },
    ventas: { descuentoMaxPorc: 0, globalSobrePromociones: false },
    inventario: { umbralGeneral: null, diasVencimiento: 30 },
    reposicion: { diasEntrega: 5, diasCobertura: 15, confianza: 95 },
    compras: {
      actualizarCosto: 'ULTIMO', pedidoIntroduccion: 'Hola, {proveedor}. Les escribimos de {empresa} para hacerles este pedido:',
      pedidoCierre: 'Muchas gracias.\n{empresa}'
    },
    canales: lista([['mostrador', 'Mostrador'], ['whatsapp', 'WhatsApp']]),
    mediosPago: lista([['efectivo', 'Efectivo'], ['transferencia', 'Transferencia bancaria'], ['debito', 'Tarjeta de débito'],
      ['credito', 'Tarjeta de crédito'], ['mercadopago', 'Mercado Pago']]),
    categoriasGasto: lista([['sueldos', 'Sueldos'], ['combustible', 'Combustible'], ['vehiculos', 'Cuotas de vehículos'],
      ['servicios', 'Servicios'], ['alquileres', 'Alquileres del negocio'], ['mantenimiento', 'Mantenimiento'],
      ['impuestos', 'Impuestos'], [CATEGORIA_FLETES.id, CATEGORIA_FLETES.nombre], ['otros', 'Otros gastos operativos']]),
    unidades: lista([['unidad', 'Unidad'], ['kg', 'Kilogramo'], ['litro', 'Litro']]),
    socios: lista([['socio1', 'Socio 1'], ['socio2', 'Socio 2']]),
    importacion: { plantillas: [] }
  };
}

/**
 * Hojas y columnas que faltan, sin modificar nada. Sirve para respaldar antes de completar la estructura.
 */
function faltantesEsquema_(ss, tablas) {
  return Object.keys(tablas).filter((nombre) => {
    const hoja = ss.getSheetByName(nombre);
    const ancho = hoja ? hoja.getLastColumn() : 0;
    const actuales = ancho ? hoja.getRange(1, 1, 1, ancho).getValues()[0].map(String) : [];
    return tablas[nombre].some((c) => actuales.indexOf(c) < 0);
  });
}

/**
 * Crea hojas y columnas faltantes. Idempotente: no borra ni reordena nada.
 * Devuelve la lista de cambios aplicados (vacía si ya estaba todo).
 * nueva: la planilla se acaba de crear; solo en ese caso se quita la hoja vacía que Google agrega.
 */
function asegurarEsquema_(ss, tablas, nueva) {
  const cambios = [];
  Object.keys(tablas).forEach((nombre) => {
    const columnas = tablas[nombre];
    let hoja = ss.getSheetByName(nombre);
    const falta = !hoja;
    if (falta) {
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
      if (!falta) cambios.push(nombre + ': ' + faltan.join(', '));
    }
  });
  if (nueva) ss.getSheets().filter((h) => !tablas[h.getName()] && h.getLastRow() === 0).forEach((h) => ss.deleteSheet(h));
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
/** Dinero, gastos y resumen. Cada medio de pago lleva su propio saldo. */
function accionesFinanzas_() {
  const g = { ambito: 'empresa', permiso: 'gastos.gestionar' };
  const e = { escribe: true };
  return {
    'caja.movimientos': { ambito: 'empresa', permiso: 'caja.ver', fn: listarCaja_ },
    'caja.mover': { ambito: 'empresa', permiso: 'caja.operar', escribe: true, fn: moverCaja_ },
    'caja.arquear': { ambito: 'empresa', permiso: 'caja.operar', escribe: true, fn: arquearCaja_ },
    'caja.arqueos': { ambito: 'empresa', permiso: 'caja.ver', fn: listarArqueos_ },
    'gastos.listar': Object.assign({}, g, { fn: (c, d) => listarEgresos_(c, d, 'Gastos') }),
    'gastos.registrar': Object.assign({}, g, e, { fn: registrarGasto_ }),
    'gastos.anular': Object.assign({}, g, e, { fn: (c, d) => anularEgreso_(c, d, 'Gastos', 'GASTO') }),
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

/** Saldo inicial (una vez por medio) o pase entre medios (depósito, acreditación de tarjeta). */
function moverCaja_(ctx, datos) {
  const tipo = uno_(datos.tipo, ['SALDO_INICIAL', 'PASE'], 'Tipo');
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
    controlarSaldo_(ctx, datos, [{ medioId: medio.id, importe }]);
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

/**
 * Egresos sin saldo: no se bloquean, pero exigen permiso y confirmación explícita, y quedan en la auditoría.
 * egresos: [{ medioId, importe }]
 */
function controlarSaldo_(ctx, datos, egresos) {
  const saldos = saldosCaja_(ctx);
  const nombres = nombresLista_(ctx, 'mediosPago');
  const porMedio = {};
  egresos.forEach((e) => { porMedio[e.medioId] = (porMedio[e.medioId] || 0) + cent_(e.importe); });
  const cortos = Object.keys(porMedio).filter((m) => porMedio[m] > (saldos[m] || 0));
  if (!cortos.length) return;
  if (!ctx.puede('caja.sobregirar')) {
    throw new ErrorApp('SALDO_INSUFICIENTE', 'No hay saldo suficiente en ' + cortos.map((m) => nombres[m]).join(' ni en ') + '. Pedile a un dueño que lo registre.');
  }
  pedirConfirmacion_(datos, [{
    tipo: 'SALDO_INSUFICIENTE', mensaje: cortos.map((m) => 'Saldo insuficiente en ' + nombres[m] + ': disponible ' + moneda_(pesos_(saldos[m] || 0)) +
      ', egreso ' + moneda_(pesos_(porMedio[m])) + '. Quedará en ' + moneda_(pesos_((saldos[m] || 0) - porMedio[m])) + '.').join('\n')
  }]);
  cortos.forEach((m) => ctx.tx.auditar('EGRESO_SIN_SALDO', 'Caja', m, { disponible: pesos_(saldos[m] || 0) },
    { egreso: pesos_(porMedio[m]), saldo: pesos_((saldos[m] || 0) - porMedio[m]), operacion: ctx.tx.meta.accion }));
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
  controlarSaldo_(ctx, datos, [g]);
  ctx.tx.insertar('Gastos', Object.assign({ gastoId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, g));
  moverDinero_(ctx, g.medioId, 'GASTO', -g.importe, 'GASTO', gastoId, g.concepto, g.fecha);
  ctx.tx.auditar('GASTO_REGISTRADO', 'Gasto', gastoId, null, g);
  return { gastoId };
}

function anularEgreso_(ctx, datos, tabla, refTipo) {
  const fila = ctx.db.porId(tabla, datos.id);
  if (tabla === 'Gastos' && fila && fila.refTipo === 'INGRESO') fallo_('Este gasto es parte de un ingreso de mercadería: se anula junto con el ingreso.');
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

/* ---- Inicio ---- */

/** Cada bloque se calcula solo si el usuario tiene permiso para verlo. */
function resumen_(ctx) {
  const hoy = ctx.hoy;
  const inicioMes = hoy.slice(0, 8) + '01';
  const lunes = sumarDias_(hoy, -((new Date(hoy + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const r = { hoy };
  if (ctx.puede('pedidos.confirmar')) r.pedidosAbiertos = ctx.db.filas('Pedidos').filter((p) => p.estado !== 'ENVIADO' && p.estado !== 'DESCARTADO').length;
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
      return { nombre: p.nombre, stock, situacion: situacionStock_(stock, reposicion_(ctx, p).punto) };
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

// ===== Importador.js =====
/**
 * Importación de ventas de otros sistemas por CSV. No depende de ningún sistema en particular: las columnas, el formato de números
 * y fechas y los medios de pago se definen en un mapeo que se guarda por empresa y por sistema de origen.
 *  1. Filas con el mismo comprobante forman una sola venta. Sin número de comprobante, cada fila es una venta.
 *  2. Una venta ya importada no se repite: se reconoce por sistema + comprobante o, si no hay número, por su contenido. Nunca se pisa.
 *  3. Cada venta entra completa o no entra. Todo el lote se graba en una sola escritura atómica, con el bloqueo tomado.
 *  4. Los importes son los del archivo: no se recalculan con los precios ni las promociones de RUNO.
 *  5. Anular un lote compensa stock, caja y cuentas corrientes, conserva las ventas como anuladas y permite volver a importarlas.
 */
function accionesImportador_() {
  const e = { ambito: 'empresa', permiso: 'ventas.importar' };
  const w = { escribe: true };
  return {
    'importacion.leer': Object.assign({}, e, { fn: leerArchivo_ }),
    'importacion.previsualizar': Object.assign({}, e, { fn: previsualizarImportacion_ }),
    'importacion.guardarMapeo': Object.assign({}, e, w, { fn: guardarMapeo_ }),
    'importacion.vincular': Object.assign({}, e, w, { fn: vincularExterno_ }),
    'importacion.aplicar': Object.assign({}, e, w, { fn: aplicarImportacion_ }),
    'importacion.lotes': Object.assign({}, e, { fn: listarImportaciones_ }),
    'importacion.reporte': Object.assign({}, e, { fn: reporteImportacion_ }),
    'importacion.anular': Object.assign({}, e, w, { fn: anularImportacion_ })
  };
}

const MAX_FILAS_IMPORTACION = 1000;
const A_CUENTA = 'CUENTA_CORRIENTE';

/** Datos que se pueden tomar del archivo, con los títulos que suelen usar los sistemas de facturación. */
const CAMPOS_IMPORTACION = [
  { k: 'fecha', t: 'Fecha', obligatorio: true, s: ['fecha', 'fecha emision', 'fecha de emision', 'fecha comprobante', 'fecha venta', 'fecha factura', 'fecha y hora', 'emision', 'dia', 'date', 'created at'] },
  { k: 'tipo_comprobante', t: 'Tipo de comprobante', s: ['tipo', 'tipo comprobante', 'tipo de comprobante', 'tipo cbte', 'tipo comp', 'letra'] },
  { k: 'punto_venta', t: 'Punto de venta', s: ['punto de venta', 'pto vta', 'pto venta', 'pv', 'sucursal'] },
  { k: 'comprobante_externo', t: 'Número de comprobante', s: ['comprobante', 'numero', 'nro', 'n', 'numero comprobante', 'numero de comprobante', 'nro comprobante', 'nro de comprobante', 'n comprobante', 'numero desde', 'factura', 'nro factura', 'n factura', 'numero de factura', 'ticket', 'nro ticket', 'numero de pedido', 'pedido', 'orden', 'order', 'invoice number', 'id venta'] },
  { k: 'sku_o_codigo_barra', t: 'Código del producto (SKU o barras)', s: ['sku', 'codigo', 'cod', 'codigo producto', 'codigo de producto', 'cod producto', 'codigo articulo', 'cod articulo', 'cod art', 'codigo de barras', 'codigo barras', 'ean', 'articulo codigo', 'lineitem sku'] },
  { k: 'descripcion', t: 'Descripción del producto', s: ['descripcion', 'producto', 'articulo', 'detalle', 'item', 'concepto', 'nombre del producto', 'nombre producto', 'descripcion producto', 'descripcion articulo', 'lineitem name'] },
  { k: 'cantidad', t: 'Cantidad', obligatorio: true, s: ['cantidad', 'cant', 'unidades', 'qty', 'quantity', 'cantidad vendida', 'lineitem quantity'] },
  { k: 'unidad', t: 'Unidad de medida', s: ['unidad', 'unidad de medida', 'unidad medida', 'um', 'u medida', 'u m', 'medida', 'presentacion'] },
  { k: 'precio_unitario', t: 'Precio unitario', s: ['precio', 'precio unitario', 'precio unit', 'p unitario', 'p unit', 'pu', 'unitario', 'precio final', 'precio venta', 'price', 'lineitem price'] },
  { k: 'importe_linea', t: 'Importe del renglón', s: ['importe', 'importe linea', 'importe renglon', 'total linea', 'total renglon', 'total item', 'subtotal', 'neto linea'] },
  { k: 'descuento', t: 'Descuento', s: ['descuento', 'dto', 'desc', 'bonificacion', 'bonif', 'descuento linea', 'discount'] },
  { k: 'medio_pago', t: 'Medio de pago', s: ['medio de pago', 'medio pago', 'forma de pago', 'forma pago', 'condicion de venta', 'condicion venta', 'cond venta', 'pago', 'payment method'] },
  { k: 'cliente_opcional', t: 'Cliente', s: ['cliente', 'razon social', 'nombre cliente', 'nombre del cliente', 'receptor', 'denominacion receptor', 'comprador', 'customer'] },
  { k: 'cae', t: 'CAE (si ya fue facturada)', s: ['cae', 'nro cae', 'numero cae', 'cod autorizacion', 'codigo de autorizacion'] }
];

/* ---- Lectura del archivo ---- */

/** Para comparar títulos, unidades y nombres: sin tildes, signos ni espacios de más. */
function clave_(s) { return normalizar_(s).replace(/[^a-z0-9]+/g, ' ').trim(); }

/** Separa registros respetando comillas. n es el número de fila tal como se ve en una planilla. */
function leerCsv_(texto) {
  let t = texto.replace(/^\uFEFF/, '');
  let sep = null;
  const directiva = /^sep=(.)\r?\n/i.exec(t);
  const lineas = t.split('\n').filter((l) => l.trim()).slice(0, 20).map((l) => l.replace(/"[^"]*"/g, ''));
  if (directiva) sep = directiva[1];
  else {
    // El separador es el que aparece la misma cantidad de veces en más filas.
    let mejor = 0;
    [';', '\t', ','].forEach((s) => {
      const veces = {};
      lineas.forEach((l) => { const n = l.split(s).length - 1; if (n) veces[n] = (veces[n] || 0) + 1; });
      Object.keys(veces).forEach((n) => { if (veces[n] * Math.sqrt(n) > mejor) { mejor = veces[n] * Math.sqrt(n); sep = s; } });
    });
  }
  if (!sep) fallo_('No se reconocen columnas: el archivo tiene que ser un CSV separado por coma, punto y coma o tabulación.');
  const registros = [[]];
  let campo = '', comillas = false;
  const cerrar = () => { registros[registros.length - 1].push(campo); campo = ''; };
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (comillas) {
      if (c !== '"') campo += c;
      else if (t[i + 1] === '"') { campo += '"'; i++; } else comillas = false;
    } else if (c === '"' && !campo.trim()) { comillas = true; campo = ''; } else if (c === sep) cerrar();
    else if (c === '\n') { cerrar(); registros.push([]); } else if (c !== '\r') campo += c;
  }
  cerrar();
  if (comillas) fallo_('El archivo tiene una comilla sin cerrar.');
  return { separador: sep, filas: registros.map((celdas, i) => ({ n: i + 1, celdas: celdas.map((x) => x.trim()) })).filter((f) => f.celdas.some((x) => x) && !(directiva && f.n === 1)) };
}

/** Los títulos no siempre están en la primera fila: algunos sistemas anteponen el nombre del reporte. */
function detectarEncabezado_(filas) {
  let mejor = filas[0], puntos = 0;
  filas.slice(0, 15).forEach((f) => {
    const p = f.celdas.filter((c) => CAMPOS_IMPORTACION.some((x) => x.s.indexOf(clave_(c)) >= 0)).length;
    if (p > puntos) { mejor = f; puntos = p; }
  });
  return mejor.n;
}

function tabular_(texto, filaEncabezado) {
  if (typeof texto !== 'string' || !texto.trim()) fallo_('El archivo está vacío.');
  if (texto.length > 2e6) fallo_('El archivo es demasiado grande. Exportá un período más corto.');
  const csv = leerCsv_(texto);
  if (!csv.filas.length) fallo_('El archivo está vacío.');
  const n = filaEncabezado || detectarEncabezado_(csv.filas);
  const cab = csv.filas.find((f) => f.n === n) || fallo_('La fila de títulos ' + n + ' está vacía o no existe.');
  const vistos = {};
  const columnas = cab.celdas.map((c, i) => {
    const base = c.slice(0, 100) || 'Columna ' + (i + 1);
    vistos['c' + base] = (vistos['c' + base] || 0) + 1;
    return vistos['c' + base] > 1 ? base + ' (' + vistos['c' + base] + ')' : base;
  });
  const filas = csv.filas.filter((f) => f.n > n);
  if (!filas.length) fallo_('El archivo tiene títulos pero ninguna venta.');
  if (filas.length > MAX_FILAS_IMPORTACION) {
    fallo_('El archivo tiene ' + filas.length + ' filas y el máximo es ' + MAX_FILAS_IMPORTACION + '. Exportalo por períodos más cortos: si se superponen, lo ya importado se omite solo.');
  }
  return { separador: csv.separador, filaEncabezado: n, columnas, filas };
}

function sugerirMapeo_(t) {
  const columnas = {};
  const libres = t.columnas.slice();
  const titulos = t.columnas.map(clave_);
  const tomar = (campo, i) => { if (i >= 0 && libres[i] !== null && !columnas[campo.k]) { columnas[campo.k] = t.columnas[i]; libres[i] = null; } };
  // Primero coincidencia exacta, respetando el orden de preferencia; después, títulos que contienen el nombre buscado.
  CAMPOS_IMPORTACION.forEach((c) => c.s.forEach((s) => tomar(c, titulos.findIndex((x, i) => x === s && libres[i] !== null))));
  CAMPOS_IMPORTACION.filter((c) => c.obligatorio || ['descripcion', 'sku_o_codigo_barra', 'precio_unitario', 'medio_pago', 'cliente_opcional'].indexOf(c.k) >= 0)
    .forEach((c) => c.s.filter((s) => s.length >= 5).forEach((s) => tomar(c, titulos.findIndex((x, i) => libres[i] !== null && (' ' + x + ' ').indexOf(' ' + s + ' ') >= 0))));
  const valores = (k) => { const i = t.columnas.indexOf(columnas[k]); return i < 0 ? [] : t.filas.map((f) => f.celdas[i] || '').filter(Boolean); };
  const numeros = ['precio_unitario', 'importe_linea', 'cantidad', 'descuento'].reduce((a, k) => a.concat(valores(k)), []).map((x) => x.replace(/[^\d.,]/g, ''));
  const coma = numeros.filter((x) => /,\d{1,2}$|,\d{4,}$|\.\d{3},/.test(x)).length;
  const punto = numeros.filter((x) => /\.\d{1,2}$|\.\d{4,}$|,\d{3}\./.test(x)).length;
  const partes = valores('fecha').map((x) => /^(\d{1,2})[/.-](\d{1,2})[/.-]/.exec(x)).filter(Boolean);
  return {
    columnas, filaEncabezado: t.filaEncabezado, decimal: punto > coma ? '.' : ',',
    ordenFecha: partes.some((p) => Number(p[2]) > 12) && !partes.some((p) => Number(p[1]) > 12) ? 'MDA' : 'DMA',
    descuentoTipo: 'IMPORTE', continuar: valores('comprobante_externo').length > 0 && valores('comprobante_externo').length < t.filas.length && valores('fecha').length < t.filas.length,
    compararSku: true, canalId: null, medioDefecto: null, medios: [], clientes: []
  };
}

/** Títulos, muestra y mapeo propuesto: el guardado para ese sistema si sirve, o el que se deduce del archivo. */
function leerArchivo_(ctx, datos) {
  const sistema = datos.sistema ? texto_(datos.sistema, 'Sistema de origen', { max: 60 }) : null;
  const guardada = sistema && ctx.config.importacion.plantillas.find((p) => clave_(p.sistema) === clave_(sistema));
  const pedida = numero_(datos.filaEncabezado, 'Fila de títulos', { min: 1, max: 50, decimales: 0 });
  const t = tabular_(datos.texto, pedida);
  const mapeo = sugerirMapeo_(t);
  let deGuardada = false;
  if (guardada) {
    const usadas = Object.keys(guardada.mapeo.columnas).map((k) => guardada.mapeo.columnas[k]);
    if (usadas.every((c) => t.columnas.indexOf(c) >= 0)) { Object.assign(mapeo, guardada.mapeo, { filaEncabezado: t.filaEncabezado }); deGuardada = true; }
  }
  return {
    campos: CAMPOS_IMPORTACION.map((c) => ({ k: c.k, t: c.t, obligatorio: !!c.obligatorio })), columnas: t.columnas, filaEncabezado: t.filaEncabezado, totalFilas: t.filas.length,
    separador: t.separador, muestra: t.filas.slice(0, 5).map((f) => t.columnas.map((_, i) => (f.celdas[i] || '').slice(0, 80))), mapeo, deGuardada
  };
}

/* ---- Mapeo ---- */

function validarMapeo_(ctx, m) {
  objeto_(m, 'Mapeo');
  const columnas = {};
  const usadas = {};
  const recibidas = objeto_(m.columnas, 'Columnas');
  CAMPOS_IMPORTACION.forEach((c) => {
    const v = texto_(recibidas[c.k], c.t, { max: 120 });
    if (!v) { if (c.obligatorio) fallo_('Indicá qué columna tiene: ' + c.t + '.'); return; }
    if (usadas['c' + v]) fallo_('La columna "' + v + '" está asignada a dos datos: ' + usadas['c' + v] + ' y ' + c.t + '.');
    usadas['c' + v] = c.t;
    columnas[c.k] = v;
  });
  if (!columnas.sku_o_codigo_barra && !columnas.descripcion) fallo_('Indicá qué columna tiene el código o la descripción del producto.');
  if (!columnas.precio_unitario && !columnas.importe_linea) fallo_('Indicá qué columna tiene el precio unitario o el importe del renglón.');
  const medio = (id, nombre) => (id === A_CUENTA ? id : elegir_(ctx, 'mediosPago', id, nombre).id);
  return {
    columnas, filaEncabezado: numero_(m.filaEncabezado, 'Fila de títulos', { min: 1, max: 50, decimales: 0 }),
    decimal: uno_(m.decimal, [',', '.'], 'Separador decimal'), ordenFecha: uno_(m.ordenFecha, ['DMA', 'MDA'], 'Formato de fecha'),
    descuentoTipo: uno_(m.descuentoTipo, ['IMPORTE', 'PORCENTAJE'], 'Tipo de descuento'), continuar: m.continuar === true, compararSku: m.compararSku !== false,
    canalId: m.canalId ? elegir_(ctx, 'canales', m.canalId, 'Canal de venta').id : null,
    medioDefecto: m.medioDefecto ? medio(m.medioDefecto, 'Medio de pago') : null,
    medios: lista_(m.medios || [], 'Medios de pago', 60).map((x) => ({ texto: clave_(texto_(objeto_(x, 'Medio').texto, 'Medio de pago', { obligatorio: true })), medioId: medio(x.medioId, 'Medio de pago') })),
    clientes: lista_(m.clientes || [], 'Clientes', 300).map((x) => ({
      texto: clave_(texto_(objeto_(x, 'Cliente').texto, 'Cliente', { obligatorio: true })),
      clienteId: x.clienteId === 'CREAR' ? 'CREAR' : (ctx.db.porId('Clientes', x.clienteId) || fallo_('Cliente inexistente.')).clienteId
    }))
  };
}

function sistemaDe_(datos) { return texto_(datos.sistema, 'Sistema de origen', { obligatorio: true, max: 60 }); }

function guardarMapeo_(ctx, datos) {
  const sistema = sistemaDe_(datos);
  const mapeo = validarMapeo_(ctx, datos.mapeo);
  mapeo.clientes = mapeo.clientes.filter((c) => c.clienteId !== 'CREAR'); // una vez creado se reconoce por su nombre
  const otras = ctx.config.importacion.plantillas.filter((p) => clave_(p.sistema) !== clave_(sistema));
  if (otras.length >= 20) fallo_('Hay demasiados sistemas guardados.');
  const antes = ctx.config.importacion.plantillas.find((p) => clave_(p.sistema) === clave_(sistema)) || null;
  const valor = JSON.stringify({ plantillas: otras.concat({ sistema, mapeo }) });
  if (valor.length > 45000) fallo_('El mapeo es demasiado grande para guardarlo.');
  ctx.tx.actualizar('Config', 'importacion', { valor, modificadoEn: ctx.ahora, modificadoPor: ctx.usuario.usuarioId });
  ctx.tx.auditar('MAPEO_IMPORTACION_GUARDADO', 'Config', 'importacion', antes, { sistema, mapeo });
  return { sistema };
}

/** Vincula un código o nombre externo con un producto. factor = unidades base que representa cada unidad del archivo. */
function vincularExterno_(ctx, datos) {
  const sistema = sistemaDe_(datos);
  const externo = texto_(datos.codigo, 'Código o nombre externo', { obligatorio: true, max: 200 });
  const unidad = clave_(texto_(datos.unidad, 'Unidad', { max: 60 })) || null;
  const p = ctx.db.porId('Productos', datos.productoId);
  if (!p || p.estado !== 'ACTIVO') fallo_('Elegí un producto activo.');
  const factor = numero_(datos.factor, 'Equivalencia', { obligatorio: true, mayorQue: 0, decimales: 6, max: 1e6 });
  const fila = { sistema_origen: sistema, codigo_o_nombre_externo: externo, producto_id: p.productoId, factor_conversion: factor, unidad_objetivo: p.unidadBase, unidad_externa: unidad, actualizado_en: ctx.ahora };
  const previo = ctx.db.filas('Alias_Productos_Externos').find((a) => claveAlias_(a.sistema_origen, a.codigo_o_nombre_externo, a.unidad_externa) === claveAlias_(sistema, externo, unidad));
  const antes = previo ? { producto_id: previo.producto_id, factor_conversion: previo.factor_conversion } : null;
  const id = previo ? previo.alias_id : nuevoId_('ali');
  if (previo) ctx.tx.actualizar('Alias_Productos_Externos', id, fila);
  else ctx.tx.insertar('Alias_Productos_Externos', Object.assign({ alias_id: id, empresa_id: ctx.empresaId }, fila));
  ctx.tx.auditar('ALIAS_VINCULADO', 'Producto', p.productoId, antes, fila);
  return { aliasId: id };
}

function claveAlias_(sistema, externo, unidad) { return clave_(sistema) + '|' + normalizar_(externo).replace(/\s+/g, ' ') + '|' + (unidad || ''); }

/* ---- Interpretación de valores: ante la duda se informa un error, nunca se adivina ---- */

function numeroCsv_(v, decimal) {
  let s = String(v).replace(/ars|\$|\s|\u00a0|%/gi, '').replace(/−/g, '-');
  if (/^\(.*\)$/.test(s)) s = '-' + s.slice(1, -1);
  if (/-$/.test(s)) s = '-' + s.slice(0, -1);
  const miles = decimal === ',' ? '\\.' : ',';
  const dec = decimal === ',' ? ',' : '\\.';
  if (!new RegExp('^[+-]?(\\d+|\\d{1,3}(' + miles + '\\d{3})+)?(' + dec + '\\d+)?$').test(s) || !/\d/.test(s)) return NaN;
  return Number(s.replace(new RegExp(miles, 'g'), '').replace(',', '.'));
}

/** Acepta día/mes/año o mes/día/año, año de dos dígitos, AAAA-MM-DD y AAAAMMDD, con o sin hora. Devuelve null si no es una fecha real. */
function fechaCsv_(v, orden) {
  const s = String(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s) || /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  let a, me, d;
  if (m) [, a, me, d] = m;
  else {
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[,\s].*)?$/.exec(s);
    if (!m) return null;
    a = m[3].length === 2 ? '20' + m[3] : m[3];
    [d, me] = orden === 'MDA' ? [m[2], m[1]] : [m[1], m[2]];
  }
  const r = a + '-' + ('0' + me).slice(-2) + '-' + ('0' + d).slice(-2);
  const f = new Date(r + 'T00:00:00Z');
  return isNaN(f) || f.toISOString().slice(0, 10) !== r ? null : r;
}

const UNIDADES_EXTERNAS = {
  unidad: ['u', 'un', 'uni', 'unid', 'unidad', 'unidades', 'ud', 'uds', 'c u', 'pza', 'pieza', 'piezas'], kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogramo', 'kilogramos'],
  litro: ['l', 'lt', 'lts', 'litro', 'litros'], g: ['g', 'gr', 'grs', 'gramo', 'gramos'], ml: ['ml', 'cc', 'mililitro', 'mililitros']
};

/** Unidades base que representa la unidad del archivo, o null si no se puede saber. */
function factorUnidad_(ctx, p, unidad, presentaciones) {
  const base = ctx.config.unidades.find((u) => u.id === p.unidadBase);
  const u = clave_(unidad);
  if (!u || u === clave_(p.unidadBase) || (base && u === clave_(base.nombre))) return { factor: 1, pres: null };
  const pres = (presentaciones[p.productoId] || []).find((x) => clave_(x.nombre) === u);
  if (pres) return { factor: pres.factor, pres };
  const tipo = Object.keys(UNIDADES_EXTERNAS).find((k) => UNIDADES_EXTERNAS[k].indexOf(u) >= 0);
  if (tipo && tipo === p.unidadBase) return { factor: 1, pres: null };
  if ((tipo === 'g' && p.unidadBase === 'kg') || (tipo === 'ml' && p.unidadBase === 'litro')) return { factor: 0.001, pres: null };
  if ((tipo === 'kg' && p.unidadBase === 'unidad') || (tipo === 'unidad' && p.unidadBase === 'kg')) {
    const factor = equivalencia_(p.unidadBase, p.kgPorUnidad);
    if (factor) return { factor, pres: null };
  }
  return null;
}

/** Orden: SKU, código de barras o equivalencia, alias guardado. Lo que no se resuelve queda pendiente para vincular o crear. */
function resolutor_(ctx, sistema, mapeo) {
  const skus = new Map(), codigos = new Map(), alias = new Map(), presentaciones = {}, nombres = new Map();
  const activos = ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO');
  activos.forEach((p) => {
    if (p.sku !== null) skus.set(normalizar_(p.sku), p);
    nombres.set(clave_(p.nombre), p); nombres.set(clave_(p.nombre + ' ' + (p.marca || '')), p);
  });
  ctx.db.filas('CodigosBarras').forEach((c) => { if (c.estado === 'ACTIVO') codigos.set(String(c.codigo), c); });
  ctx.db.filas('Presentaciones').forEach((x) => { if (x.estado === 'ACTIVO') (presentaciones[x.productoId] = presentaciones[x.productoId] || []).push(x); });
  ctx.db.filas('Alias_Productos_Externos').forEach((a) => { alias.set(claveAlias_(a.sistema_origen, a.codigo_o_nombre_externo, a.unidad_externa), a); });
  const activo = (id) => { const p = ctx.db.porId('Productos', id); return p && p.estado === 'ACTIVO' ? p : null; };
  return (codigo, descripcion, unidad) => {
    const externo = codigo || descripcion;
    let p = null, factor = null, pres = null, via = null;
    if (codigo && mapeo.compararSku) {
      p = skus.get(normalizar_(codigo)) || null;
      if (p) via = 'SKU';
    }
    if (!p && codigo) {
      const c = codigos.get(codigoNormal_(codigo));
      p = c ? activo(c.productoId) : null;
      if (p) {
        via = 'CODIGO';
        pres = (presentaciones[p.productoId] || []).find((x) => x.presentacionId === c.presentacionId) || null;
        // El código ya dice cuánto representa: la unidad del archivo solo decide si es la unidad base.
        const f = redondear_((pres ? pres.factor : 1) * (c.cantidad || 1), 6);
        if (f !== 1) factor = f;
      }
    }
    if (p && factor === null) {
      const u = factorUnidad_(ctx, p, unidad, presentaciones);
      if (u) { factor = u.factor; pres = u.pres; }
    }
    if (!p || factor === null) {
      const a = alias.get(claveAlias_(sistema, externo, clave_(unidad)));
      const q = a ? activo(a.producto_id) : null;
      if (q && q.unidadBase === a.unidad_objetivo) return { p: q, factor: a.factor_conversion, pres: null, via: 'ALIAS' };
    }
    if (p && factor !== null) return { p, factor, pres, via };
    const sugerido = p || nombres.get(clave_(descripcion)) || null;
    const parecida = sugerido && unidad && (presentaciones[sugerido.productoId] || []).filter((x) => clave_(x.nombre).indexOf(clave_(unidad)) === 0);
    return {
      motivo: p ? 'No se sabe cuántas unidades de ' + p.nombre + ' trae "' + unidad + '".' : /^\d[.,]\d+e\+?\d+$/i.test(codigo) ? 'Excel convirtió el código a notación científica: exportá esa columna como texto.' : 'El producto no está vinculado.',
      sugerido: sugerido ? sugerido.productoId : null, factorSugerido: parecida && parecida.length === 1 ? parecida[0].factor : sugerido && factorUnidad_(ctx, sugerido, unidad, presentaciones) ? factorUnidad_(ctx, sugerido, unidad, presentaciones).factor : null
    };
  };
}

/* ---- Plan: lo que se importaría. No escribe nada; lo usan la vista previa y la aplicación ---- */

function planImportacion_(ctx, datos) {
  const sistema = sistemaDe_(datos);
  const mapeo = validarMapeo_(ctx, datos.mapeo);
  const solo = datos.soloRegistro === true;
  const t = tabular_(datos.texto, mapeo.filaEncabezado);
  const col = {};
  Object.keys(mapeo.columnas).forEach((k) => {
    col[k] = t.columnas.indexOf(mapeo.columnas[k]);
    if (col[k] < 0) fallo_('El archivo no tiene la columna "' + mapeo.columnas[k] + '".');
  });
  const resolver = resolutor_(ctx, sistema, mapeo);
  const pend = { productos: new Map(), medios: new Map(), clientes: new Map() };
  const grupos = new Map();
  const repetidas = new Map();
  let previa = null;

  // 1. Filas a comprobantes
  t.filas.forEach((f) => {
    const x = {};
    Object.keys(col).forEach((k) => { x[k] = (f.celdas[col[k]] || '').replace(/^'/, '').slice(0, 200); });
    if (Object.keys(x).every((k) => !x[k])) return;
    if (mapeo.continuar && previa && !x.fecha && !x.comprobante_externo) {
      ['fecha', 'tipo_comprobante', 'punto_venta', 'comprobante_externo', 'cliente_opcional', 'medio_pago', 'cae'].forEach((k) => { if (k in x && !x[k]) x[k] = previa[k]; });
    }
    previa = x;
    const numero = [x.tipo_comprobante, [x.punto_venta, x.comprobante_externo].filter(Boolean).join('-')].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    const conNumero = !!x.comprobante_externo;
    const clave = conNumero ? 'C' + normalizar_(numero) : 'F' + f.n;
    const c = grupos.get(clave) || { numero: conNumero ? numero : null, filas: [], lineas: [], motivos: [], fechaTexto: x.fecha, cliente: x.cliente_opcional || null, cae: /^\d{14}$/.test(x.cae || '') ? x.cae : null };
    if (!grupos.has(clave)) {
      grupos.set(clave, c);
      c.fecha = fechaCsv_(x.fecha, mapeo.ordenFecha);
      if (!c.fecha) c.motivos.push('Fila ' + f.n + ': fecha inválida "' + x.fecha + '".');
      else if (c.fecha > ctx.hoy) c.motivos.push('Fila ' + f.n + ': la fecha ' + x.fecha + ' es futura.');
      if (/nota de cred|^n ?c\b/.test(clave_(x.tipo_comprobante)) || /nota de cred|^nc\b/.test(clave_(x.comprobante_externo))) c.motivos.push('Es una nota de crédito: no se importa como venta.');
    } else if (x.fecha !== c.fechaTexto || (x.cliente_opcional && c.cliente && clave_(x.cliente_opcional) !== clave_(c.cliente))) {
      c.motivos.push('Fila ' + f.n + ': el mismo número aparece con otra fecha o cliente. Asigná también el tipo de comprobante o el punto de venta.');
    }
    c.filas.push(f.n);
    c.lineas.push(lineaImportada_(f.n, x, mapeo, c.motivos));
  });
  if (!grupos.size) fallo_('El archivo no tiene ventas.');

  // 2. Ya importadas. Las de un lote anulado se pueden volver a importar; una venta anulada suelta, no.
  const lotes = {};
  ctx.db.filas('Importaciones_Ventas').forEach((l) => { lotes[l.lote_id] = l; });
  const previas = new Map();
  const parecidas = new Map();
  const huellaVisible = (sistemaV, fecha, cent) => clave_(sistemaV) + '|' + fecha + '|' + cent;
  ctx.db.filas('Ventas').forEach((v) => {
    if (v.hash_importacion && !(v.estado === 'ANULADA' && lotes[v.lote_importacion_id] && lotes[v.lote_importacion_id].estado === 'ANULADA')) {
      previas.set(v.hash_importacion, v);
      if (v.comprobante_externo) { const k = huellaVisible(v.sistema_origen, v.fecha, cent_(v.total)); parecidas.set(k, (parecidas.get(k) || []).concat(v)); }
    }
  });

  const comprobantes = Array.from(grupos.values());
  comprobantes.forEach((c) => {
    const suma = (k) => c.lineas.reduce((a, l) => a + l[k], 0);
    c.bruto = suma('bruto'); c.dto = suma('dto'); c.total = suma('neto');
    let huella = c.numero ? 'C|' + normalizar_(c.numero) : 'F|' + JSON.stringify([c.fecha || c.fechaTexto, clave_(c.cliente)].concat(c.lineas.map((l) => [normalizar_(l.codigo), clave_(l.descripcion), l.cantidad, clave_(l.unidad), l.neto, clave_(l.medio)])));
    if (!c.numero) {
      // Dos filas idénticas en el mismo archivo son dos ventas; al reimportarlo vuelven a dar las mismas huellas.
      const veces = (repetidas.get(huella) || 0) + 1;
      repetidas.set(huella, veces);
      huella += '|' + veces;
    }
    c.hash = sha256_(clave_(sistema) + '|' + huella);
    // Si cambió el mapeo (se sumó el tipo o el punto de venta), el número se escribe distinto pero es el mismo comprobante.
    const termina = (a, b) => a === b || a.slice(-b.length - 1) === '-' + b || a.slice(-b.length - 1) === ' ' + b;
    const ya = previas.get(c.hash) || (c.numero && (parecidas.get(huellaVisible(sistema, c.fecha, c.total)) || []).find((v) => {
      const a = normalizar_(v.comprobante_externo), b = normalizar_(c.numero);
      return termina(a, b) || termina(b, a);
    }));
    if (ya) {
      c.estado = 'DUPLICADA';
      c.motivos = [(ya.estado === 'ANULADA' ? 'Ya importada y anulada' : 'Ya importada') + ' como venta N.º ' + ya.numero + (cent_(ya.total) !== c.total ? ', con otro total: ' + moneda_(ya.total) : '') + '.'];
      return;
    }
    const falta = completarComprobante_(ctx, c, mapeo, solo, resolver, pend);
    c.estado = c.motivos.length ? 'ERROR' : falta ? 'PENDIENTE' : 'NUEVA';
  });

  const de = (estado) => comprobantes.filter((c) => c.estado === estado);
  const nuevas = de('NUEVA').sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.filas[0] - b.filas[0]));
  const hash = sha256_(datos.texto);
  const plan = {
    sistema, mapeo, solo, hash, nombre: texto_(datos.nombreArchivo, 'Nombre del archivo', { max: 200 }) || 'Texto pegado', filas: t.filas.length, comprobantes, nuevas,
    duplicadas: de('DUPLICADA').length, conError: de('ERROR').length + de('PENDIENTE').length, total: nuevas.reduce((a, c) => a + c.total, 0), pend
  };
  plan.avisos = avisosImportacion_(ctx, plan, lotes);
  return plan;
}

function lineaImportada_(n, x, mapeo, motivos) {
  const num = (k) => (x[k] ? numeroCsv_(x[k], mapeo.decimal) : null);
  const l = { fila: n, codigo: x.sku_o_codigo_barra || '', descripcion: x.descripcion || '', unidad: x.unidad || '', medio: x.medio_pago || '', cantidad: num('cantidad'), precio: num('precio_unitario'), bruto: 0, dto: 0, neto: 0 };
  const mal = (m) => { motivos.push('Fila ' + n + ': ' + m); return l; };
  if (!l.codigo && !l.descripcion) return mal('falta el producto.');
  const importe = num('importe_linea');
  const dto = num('descuento') || 0;
  const ilegible = [['cantidad', l.cantidad], ['precio_unitario', l.precio], ['importe_linea', importe], ['descuento', dto]].find((p) => Number.isNaN(p[1]));
  if (Number.isNaN(num('descuento')) || ilegible) { const k = ilegible ? ilegible[0] : 'descuento'; return mal(CAMPOS_IMPORTACION.find((c) => c.k === k).t.toLowerCase() + ' ilegible "' + x[k] + '". Revisá el separador decimal.'); }
  if (l.cantidad === null) return mal('falta la cantidad.');
  if (l.cantidad < 0 || l.precio < 0 || importe < 0) return mal('tiene valores negativos. Las devoluciones no se importan como ventas.');
  if (!l.cantidad || l.cantidad > 1e6) return mal('la cantidad debe ser mayor que cero.');
  if (redondear_(l.cantidad, 3) !== l.cantidad) return mal('la cantidad tiene más de tres decimales.');
  if (l.precio === null && importe === null) return mal('falta el precio.');
  if (Math.max(l.precio || 0, importe || 0) > 1e10) return mal('el importe supera el máximo permitido.');
  const porc = mapeo.descuentoTipo === 'PORCENTAJE' || /%/.test(x.descuento || '');
  const d = Math.abs(dto); // algunos sistemas informan el descuento en negativo
  if (porc && d > 100) return mal('el descuento supera el 100 %.');
  const porPrecio = l.precio === null ? null : Math.round(redondear_(cent_(1) * l.precio * l.cantidad, 4));
  if (importe !== null) {
    // Manda el importe del renglón; el descuento explica la diferencia con el precio.
    l.neto = cent_(importe);
    l.bruto = porc && d < 100 ? Math.round(l.neto / (1 - d / 100)) : l.neto + (porc ? 0 : cent_(d));
    if (!d && porPrecio !== null && porPrecio > l.neto) l.bruto = porPrecio;
  } else {
    l.bruto = porPrecio;
    l.neto = l.bruto - (porc ? Math.round((l.bruto * d) / 100) : cent_(d));
    if (l.neto < 0) return mal('el descuento supera el importe.');
  }
  l.dto = l.bruto - l.neto;
  l.precio = redondear_(pesos_(l.bruto) / l.cantidad, 4);
  return l;
}

/** Producto, medio de pago y cliente. Devuelve true si falta alguna definición de la persona que importa. */
function completarComprobante_(ctx, c, mapeo, solo, resolver, pend) {
  let falta = false;
  const anotar = (mapa, clave, valor) => { const x = mapa.get(clave) || Object.assign({ veces: 0 }, valor); x.veces++; mapa.set(clave, x); falta = true; };
  c.lineas.forEach((l) => {
    if (!l.codigo && !l.descripcion) return;
    const r = resolver(l.codigo, l.descripcion, l.unidad);
    if (!r.p) {
      const externo = l.codigo || l.descripcion;
      if (!l.motivo) l.motivo = r.motivo;
      anotar(pend.productos, claveAlias_('', externo, clave_(l.unidad)), { codigo: externo, descripcion: l.descripcion, unidad: l.unidad || null, motivo: r.motivo, sugerido: r.sugerido, factorSugerido: r.factorSugerido });
      return;
    }
    Object.assign(l, r);
    l.cantidadBase = redondear_(l.cantidad * r.factor, 3);
    if (!l.cantidadBase) c.motivos.push('Fila ' + l.fila + ': la cantidad es demasiado chica.');
  });

  const buscado = clave_(c.cliente);
  const elegido = mapeo.clientes.find((x) => x.texto === buscado);
  const mismos = buscado ? ctx.db.filas('Clientes').filter((x) => x.estado === 'ACTIVO' && clave_(x.nombre) === buscado) : [];
  if (elegido && elegido.clienteId !== 'CREAR') c.clienteId = elegido.clienteId;
  else if (mismos.length === 1) c.clienteId = mismos[0].clienteId;
  else c.clienteId = null;

  c.pagos = {}; c.pendiente = 0;
  if (solo) return falta;
  c.lineas.forEach((l) => {
    const texto = clave_(l.medio);
    const de = mapeo.medios.find((m) => m.texto === texto);
    const propio = ctx.config.mediosPago.find((m) => m.activo && (clave_(m.nombre) === texto || clave_(m.id) === texto));
    const medio = !texto ? mapeo.medioDefecto : de ? de.medioId : propio ? propio.id : ['cuenta corriente', 'cta cte', 'cta corriente', 'a cuenta'].indexOf(texto) >= 0 ? A_CUENTA : null;
    if (!medio) { anotar(pend.medios, texto, { texto: l.medio }); return; }
    if (medio === A_CUENTA) c.pendiente += l.neto; else c.pagos[medio] = (c.pagos[medio] || 0) + l.neto;
  });
  if (c.pendiente && !c.clienteId) {
    if (!buscado) c.motivos.push('Es a cuenta corriente y no dice el cliente.');
    else if (elegido) c.crearCliente = c.cliente;
    else anotar(pend.clientes, buscado, { texto: c.cliente });
  }
  return falta;
}

function avisosImportacion_(ctx, plan, lotes) {
  const avisos = [];
  const otro = Object.keys(lotes).map((k) => lotes[k]).find((l) => l.hash_archivo === plan.hash && (l.estado === 'APLICADA' || l.estado === 'PARCIAL') && l.importadas && (clave_(l.sistema_origen) !== clave_(plan.sistema) || plan.nuevas.length > l.con_error));
  if (otro && plan.nuevas.length) avisos.push({ tipo: 'ARCHIVO_REPETIDO', mensaje: 'Este mismo archivo ya se importó como "' + otro.sistema_origen + '" y ahora figuran ' + plan.nuevas.length + ' ventas nuevas. Si cambiaste el nombre del sistema o las columnas, entrarían dos veces.' });
  if (plan.conError) avisos.push({ tipo: 'IMPORTACION_PARCIAL', mensaje: plan.conError === 1 ? 'Hay 1 comprobante con errores o sin resolver que no se importará.' : 'Hay ' + plan.conError + ' comprobantes con errores o sin resolver que no se importarán.' });
  if (plan.solo) return avisos;
  const salida = new Map(), deudas = new Map();
  plan.nuevas.forEach((c) => {
    c.lineas.forEach((l) => salida.set(l.p.productoId, redondear_((salida.get(l.p.productoId) || 0) + l.cantidadBase, 3)));
    if (c.pendiente && c.clienteId) deudas.set(c.clienteId, (deudas.get(c.clienteId) || 0) + c.pendiente);
  });
  const cortos = [];
  salida.forEach((n, id) => { const s = (ctx.db.porId('Stock', id) || { cantidad: 0 }).cantidad; if (n > s) cortos.push(ctx.db.porId('Productos', id).nombre + ' (hay ' + s + ', salen ' + n + ')'); });
  if (cortos.length) avisos.push({ tipo: 'STOCK_INSUFICIENTE', mensaje: 'Stock insuficiente: ' + cortos.slice(0, 8).join('; ') + (cortos.length > 8 ? '; y ' + (cortos.length - 8) + ' más' : '') + '. El stock quedará negativo.' });
  const pasados = [];
  deudas.forEach((importe, id) => {
    const cl = ctx.db.porId('Clientes', id);
    const futuro = cent_(saldoCliente_(ctx, id)) + importe;
    if (cl.limiteCredito !== null && futuro > cent_(cl.limiteCredito)) pasados.push(cl.nombre + ' (deberá ' + moneda_(pesos_(futuro)) + ', límite ' + moneda_(cl.limiteCredito) + ')');
  });
  if (pasados.length) avisos.push({ tipo: 'LIMITE_CREDITO', mensaje: 'Superan su límite de crédito: ' + pasados.slice(0, 8).join('; ') + (pasados.length > 8 ? '; y ' + (pasados.length - 8) + ' más' : '') + '.' });
  return avisos;
}

/** [filas, comprobante, estado, motivo] de lo que no se importó, para el reporte. Se recorta para entrar en una celda. */
function detalleOmitidas_(plan) {
  const l = plan.comprobantes.filter((c) => c.estado !== 'NUEVA').map((c) => [c.filas[0] + (c.filas.length > 1 ? ' a ' + c.filas[c.filas.length - 1] : ''), c.numero || '', c.estado === 'DUPLICADA' ? 'DUPLICADA' : 'ERROR', motivoDe_(c).slice(0, 300)]);
  let n = l.length;
  while (JSON.stringify(l.slice(0, n)).length > 40000) n = Math.floor(n * 0.9);
  return JSON.stringify(n < l.length ? l.slice(0, n).concat([['', '', 'ERROR', 'Y ' + (l.length - n) + ' comprobantes más.']]) : l);
}

function motivoDe_(c) {
  if (c.motivos.length) return c.motivos.join(' ');
  if (c.estado !== 'PENDIENTE') return '';
  const p = c.lineas.filter((l) => l.motivo).map((l) => 'Fila ' + l.fila + ': ' + (l.codigo || l.descripcion) + '. ' + l.motivo);
  return p.length ? p.join(' ') : 'Falta definir el medio de pago o el cliente.';
}

/** Reutiliza la vista previa del mismo archivo y sistema, para no dejar una fila por cada revisión. */
function anotarImportacion_(ctx, tx, plan, estado) {
  const previo = tx.db.filas('Importaciones_Ventas').find((l) => l.estado === 'PREVISUALIZADA' && l.hash_archivo === plan.hash && clave_(l.sistema_origen) === clave_(plan.sistema));
  const fila = {
    fecha_hora: ctx.ahora, usuario: ctx.membresia.nombre, nombre_archivo: plan.nombre, hash_archivo: plan.hash, total_filas: plan.filas, importadas: estado === 'PREVISUALIZADA' ? 0 : plan.nuevas.length,
    omitidas_duplicadas: plan.duplicadas, con_error: plan.conError, estado, sistema_origen: plan.sistema, solo_registro: plan.solo, importe_total: estado === 'PREVISUALIZADA' ? 0 : pesos_(plan.total), detalle_filas: detalleOmitidas_(plan),
    observaciones: estado === 'PREVISUALIZADA' ? 'Vista previa: ' + plan.nuevas.length + ' ventas listas. No se importó nada.' : plan.solo ? 'Solo registro: no movió stock, caja ni cuentas corrientes.' : null
  };
  if (previo) { tx.actualizar('Importaciones_Ventas', previo.lote_id, fila); return previo.lote_id; }
  const loteId = nuevoId_('imp');
  tx.insertar('Importaciones_Ventas', Object.assign({ lote_id: loteId, empresa_id: ctx.empresaId }, fila));
  return loteId;
}

function previsualizarImportacion_(ctx, datos) {
  const plan = planImportacion_(ctx, datos);
  // Lo único que escribe es la constancia de la revisión: ni ventas, ni stock, ni dinero.
  const loteId = conBloqueo_(() => {
    const tx = txSistema_(ctx, new Db(ctx.db.spreadsheetId, TABLAS_EMPRESA), 'importacion.previsualizar');
    tx.meta.empresaId = ctx.empresaId;
    const id = anotarImportacion_(ctx, tx, plan, 'PREVISUALIZADA');
    tx.auditar('IMPORTACION_PREVISUALIZADA', 'Importacion', id, null, { archivo: plan.nombre, sistema: plan.sistema, nuevas: plan.nuevas.length, duplicadas: plan.duplicadas, conError: plan.conError });
    tx.confirmar({});
    return id;
  });
  const lista = (m) => Array.from(m.values()).sort((a, b) => b.veces - a.veces);
  return {
    loteId, sistema: plan.sistema, soloRegistro: plan.solo, avisos: plan.avisos,
    resumen: { filas: plan.filas, nuevas: plan.nuevas.length, duplicadas: plan.duplicadas, conError: plan.conError, total: pesos_(plan.total), sinNumero: plan.comprobantes.filter((c) => !c.numero).length },
    pendientes: { productos: lista(plan.pend.productos), medios: lista(plan.pend.medios), clientes: lista(plan.pend.clientes) },
    comprobantes: plan.comprobantes.map((c) => ({
      filas: c.filas, numero: c.numero, fecha: c.fecha, fechaTexto: c.fechaTexto, cliente: c.cliente, total: pesos_(c.total), estado: c.estado, motivo: motivoDe_(c),
      lineas: c.lineas.map((l) => ({
        fila: l.fila, codigo: l.codigo, descripcion: l.descripcion, medio: l.medio, unidad: l.unidad, cantidad: l.cantidad, neto: pesos_(l.neto), via: l.via || null, motivo: l.motivo || null,
        productoId: l.p ? l.p.productoId : null, producto: l.p ? l.p.nombre : null, cantidadBase: l.cantidadBase || null, unidadBase: l.p ? l.p.unidadBase : null, factor: l.factor || null
      }))
    }))
  };
}

/* ---- Aplicación y anulación del lote ---- */

function aplicarImportacion_(ctx, datos) {
  const plan = planImportacion_(ctx, datos);
  if (!plan.nuevas.length && !plan.duplicadas) fallo_('No hay ventas listas para importar.');
  if (plan.nuevas.length) pedirConfirmacion_(datos, plan.avisos);
  const loteId = anotarImportacion_(ctx, ctx.tx, plan, plan.conError ? 'PARCIAL' : 'APLICADA');
  const canal = plan.mapeo.canalId || ctx.config.canales.find((c) => c.activo).id;
  const creados = {};
  const numeros = plan.nuevas.map((c) => {
    // Los movimientos llevan la fecha del comprobante; fechaHora conserva el momento real de la importación.
    const cx = Object.create(ctx);
    cx.hoy = c.fecha;
    if (c.crearCliente) {
      const k = clave_(c.crearCliente);
      if (!creados[k]) { exigir_(ctx, 'clientes.editar'); creados[k] = guardarCliente_(ctx, { nombre: c.crearCliente.slice(0, 120) }).clienteId; }
      c.clienteId = creados[k];
    }
    return grabarVentaImportada_(cx, c, plan, loteId, canal);
  });
  const r = {
    loteId, importadas: numeros.length, omitidas: plan.duplicadas, conError: plan.conError, total: pesos_(plan.total),
    desde: numeros.length ? numeros[0] : null, hasta: numeros.length ? numeros[numeros.length - 1] : null
  };
  ctx.tx.auditar('VENTAS_IMPORTADAS', 'Importacion', loteId, null, Object.assign({ lote_importacion_id: loteId, archivo: plan.nombre, hash_archivo: plan.hash, sistema: plan.sistema, soloRegistro: plan.solo, avisosAceptados: plan.avisos.map((a) => a.tipo) }, r));
  return r;
}

function grabarVentaImportada_(ctx, c, plan, loteId, canalId) {
  const ventaId = nuevoId_('ven');
  const numero = siguienteNumero_(ctx, 'venta');
  const cliente = c.clienteId ? ctx.db.porId('Clientes', c.clienteId) : null;
  const pagos = Object.keys(c.pagos).filter((m) => c.pagos[m]).map((m) => ({ medioId: m, importe: pesos_(c.pagos[m]) }));
  ctx.tx.insertar('Ventas', {
    ventaId, numero, fecha: c.fecha, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: ctx.membresia.nombre, canalId, entrega: 'RETIRO',
    clienteId: c.clienteId, clienteNombre: cliente ? cliente.nombre : (c.cliente || 'Consumidor ocasional').slice(0, 120), bruto: pesos_(c.bruto), descuentoLineas: pesos_(c.dto), descuentoGlobalPorc: 0,
    descuentoGlobal: 0, total: pesos_(c.total), cobrado: pesos_(pagos.reduce((a, p) => a + cent_(p.importe), 0)), pendiente: pesos_(c.pendiente), estado: 'CONFIRMADA', opId: ctx.tx.meta.opId,
    origen: 'EXTERNO_CSV', comprobante_externo: c.numero, sistema_origen: plan.sistema, hash_importacion: c.hash, lote_importacion_id: loteId,
    estado_fiscal: c.cae ? 'FACTURADO' : 'NO_FISCAL', cae_o_comprobante_fiscal: c.cae, reintentos_fiscales: 0, solo_registro: plan.solo
  });
  c.lineas.forEach((l, i) => {
    const base = ctx.config.unidades.find((u) => u.id === l.p.unidadBase);
    const nombre = l.pres ? l.pres.nombre : l.unidad || (base ? base.nombre : l.p.unidadBase);
    ctx.tx.insertar('VentasDetalle', {
      detalleId: nuevoId_('vde'), ventaId, linea: i + 1, productoId: l.p.productoId, sku: l.p.sku, productoNombre: l.p.nombre, presentacionId: l.pres ? l.pres.presentacionId : null, presentacionNombre: nombre,
      factor: l.factor, cantidad: l.cantidad, cantidadBase: l.cantidadBase, precioBase: l.precio, descuentoTipo: l.dto ? 'IMPORTE' : null, descuentoValor: l.dto ? pesos_(l.dto) : null,
      descuentoLinea: pesos_(l.dto), descuentoGlobal: 0, neto: pesos_(l.neto), precioFinal: redondear_(pesos_(l.neto) / l.cantidad, 4), costoUnitario: l.p.costo
    });
    if (!plan.solo) moverStock_(ctx, { producto: l.p, tipo: 'VENTA', cantidad: -l.cantidad, unidad: nombre, factor: l.factor, cantidadBase: -l.cantidadBase, refTipo: 'VENTA', refId: ventaId });
  });
  if (!plan.solo) {
    registrarPagos_(ctx, pagos, 'VENTA', ventaId, 'COBRO_VENTA', 'Venta ' + numero + (c.numero ? ' · ' + c.numero : ''));
    if (c.pendiente) moverCuenta_(ctx, c.clienteId, 'CARGO', pesos_(c.pendiente), 'VENTA', ventaId);
  }
  return numero;
}

/** Deshace el lote completo con movimientos compensatorios. Ninguna fila se borra. */
function anularImportacion_(ctx, datos) {
  exigir_(ctx, 'ventas.anular');
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const lote = ctx.db.porId('Importaciones_Ventas', datos.id);
  if (!lote || lote.estado === 'PREVISUALIZADA') throw new ErrorApp('NO_ENCONTRADO', 'La importación no existe o nunca se aplicó.');
  if (lote.estado === 'ANULADA') throw new ErrorApp('YA_ANULADO', 'La importación ya estaba anulada.');
  const ventas = ctx.db.filas('Ventas').filter((v) => v.lote_importacion_id === lote.lote_id && v.estado === 'CONFIRMADA');
  const ids = {};
  ventas.forEach((v) => { ids[v.ventaId] = true; });
  const saldos = saldosCaja_(ctx);
  const salen = {};
  ctx.db.filas('MovDinero').forEach((m) => { if (m.refTipo === 'VENTA' && ids[m.refId]) salen[m.medioId] = (salen[m.medioId] || 0) + cent_(m.importe); });
  const nombres = nombresLista_(ctx, 'mediosPago');
  const cortos = Object.keys(salen).filter((m) => salen[m] > (saldos[m] || 0));
  if (cortos.length) {
    pedirConfirmacion_(datos, [{ tipo: 'SALDO_INSUFICIENTE', mensaje: cortos.map((m) => 'Al anular, ' + nombres[m] + ' quedará en ' + moneda_(pesos_((saldos[m] || 0) - salen[m])) + '.').join('\n') }]);
  }
  ventas.forEach((v) => {
    ctx.tx.actualizar('Ventas', v.ventaId, { estado: 'ANULADA', anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo });
    revertirVenta_(ctx, v, motivo);
  });
  const antes = lote.estado;
  ctx.tx.actualizar('Importaciones_Ventas', lote.lote_id, { estado: 'ANULADA', anulada_en: ctx.ahora, anulada_por: ctx.membresia.nombre, anulacion_motivo: motivo });
  ctx.tx.auditar('IMPORTACION_ANULADA', 'Importacion', lote.lote_id, { estado: antes }, { lote_importacion_id: lote.lote_id, estado: 'ANULADA', ventas: ventas.length, numeros: ventas.map((v) => v.numero) }, motivo);
  return { ventas: ventas.length };
}

/* ---- Historial y reporte ---- */

function listarImportaciones_(ctx, datos) {
  const r = paginar_(ctx.db.filas('Importaciones_Ventas').slice().sort((a, b) => (a.fecha_hora < b.fecha_hora ? 1 : -1)), datos);
  r.filas = r.filas.map((l) => { const x = Object.assign({}, l); delete x.detalle_filas; return x; });
  r.sistemas = ctx.config.importacion.plantillas.map((p) => p.sistema);
  return r;
}

function reporteImportacion_(ctx, datos) {
  const lote = ctx.db.porId('Importaciones_Ventas', datos.loteId);
  if (!lote) throw new ErrorApp('NO_ENCONTRADO', 'La importación no existe.');
  return {
    lote: Object.assign({}, lote, { detalle_filas: null }), omitidas: JSON.parse(lote.detalle_filas || '[]'),
    ventas: ctx.db.filas('Ventas').filter((v) => v.lote_importacion_id === lote.lote_id).map((v) => ({
      ventaId: v.ventaId, numero: v.numero, fecha: v.fecha, comprobante: v.comprobante_externo, cliente: v.clienteNombre, total: v.total, estado: v.estado
    }))
  };
}

// ===== Ingresos.js =====
/**
 * Ingresos de mercadería y proveedores. Reglas:
 *  1. El stock sube solo por lo efectivamente recibido, en unidad base. La recepción puede ser parcial y completarse después.
 *  2. Total = productos − descuento + gastos adicionales (flete, combustible). El pago sale de los medios elegidos; el resto queda como deuda.
 *  3. El flete y demás adicionales se pagan y quedan registrados, pero NO forman parte del costo de ningún producto: los cubre el margen.
 *     Cada uno figura además en Gastos como gasto operativo vinculado al ingreso. Ese gasto no mueve dinero: ya salió con el pago del ingreso.
 *     El descuento sí se reparte entre las líneas por valor, con suma exacta al centavo.
 *  4. Costo final por unidad base = (importe − descuento) ÷ cantidad en unidad base. Sin costo cargado, queda sin calcular.
 *  5. Al recibir, el costo del producto pasa a ser el último o el promedio ponderado (Configuración). No es un gasto operativo.
 */
function accionesIngresos_() {
  const e = { ambito: 'empresa', escribe: true };
  return {
    'ingresos.listar': { ambito: 'empresa', permiso: 'ingresos.ver', fn: listarIngresos_ },
    'ingresos.detalle': { ambito: 'empresa', permiso: 'ingresos.ver', fn: detalleIngreso_ },
    'ingresos.confirmar': Object.assign({ permiso: 'ingresos.crear', fn: confirmarIngreso_ }, e),
    'ingresos.recibir': Object.assign({ permiso: 'ingresos.crear', fn: recibirPendiente_ }, e),
    'ingresos.anular': Object.assign({ permiso: 'ingresos.anular', fn: anularIngreso_ }, e),
    'proveedores.listar': { ambito: 'empresa', permiso: 'ingresos.ver', fn: listarProveedores_ },
    'proveedores.guardar': Object.assign({ permiso: 'ingresos.crear', fn: guardarProveedor_ }, e),
    'proveedores.cuenta': { ambito: 'empresa', permiso: 'ingresos.ver', fn: cuentaProveedor_ },
    'proveedores.pagar': Object.assign({ permiso: 'proveedores.pagar', fn: pagarProveedor_ }, e),
    'proveedores.anularPago': Object.assign({ permiso: 'ingresos.anular', fn: anularPagoProveedor_ }, e)
  };
}

/* ---- Proveedores ---- */

/** Deuda con cada proveedor, en centavos, reconstruida desde sus movimientos. */
function deudasProveedores_(ctx) {
  const r = {};
  ctx.db.filas('MovProveedores').forEach((m) => { r[m.proveedorId] = (r[m.proveedorId] || 0) + cent_(m.importe); });
  return r;
}

function listarProveedores_(ctx) {
  const deudas = deudasProveedores_(ctx);
  return ctx.db.filas('Proveedores').map((p) => Object.assign({}, p, { saldo: pesos_(deudas[p.proveedorId] || 0) }));
}

function guardarProveedor_(ctx, datos) {
  const previo = datos.proveedorId ? ctx.db.porId('Proveedores', datos.proveedorId) : null;
  if (datos.proveedorId && !previo) throw new ErrorApp('NO_ENCONTRADO', 'El proveedor no existe.');
  const p = {
    nombre: texto_(datos.nombre, 'Nombre', { obligatorio: true, max: 120 }), cuit: texto_(datos.cuit, 'CUIT', { max: 20 }),
    telefono: texto_(datos.telefono, 'Teléfono', { max: 40 }), email: datos.email ? email_(datos.email) : null, direccion: texto_(datos.direccion, 'Dirección'),
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: uno_(datos.estado || 'ACTIVO', ['ACTIVO', 'INACTIVO'], 'Estado'),
    diasEntrega: numero_(datos.diasEntrega, 'Demora de entrega', DIAS_ENTREGA)
  };
  if (ctx.db.filas('Proveedores').some((x) => x !== previo && normalizar_(x.nombre) === normalizar_(p.nombre))) throw new ErrorApp('DUPLICADO', 'Ya existe un proveedor con ese nombre.');
  if (previo) {
    if (datos.version !== previo.version) throw new ErrorApp('CONFLICTO', 'Otra persona modificó este proveedor. Volvé a abrirlo antes de guardar.');
    const dif = diferencias_(previo, p) || fallo_('No hay cambios para guardar.');
    ctx.tx.actualizar('Proveedores', previo.proveedorId, Object.assign({ version: previo.version + 1, modificadoEn: ctx.ahora }, p));
    ctx.tx.auditar('PROVEEDOR_MODIFICADO', 'Proveedor', previo.proveedorId, dif.antes, dif.despues);
    return { proveedorId: previo.proveedorId };
  }
  const proveedorId = nuevoId_('prv');
  ctx.tx.insertar('Proveedores', Object.assign({ proveedorId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, p));
  ctx.tx.auditar('PROVEEDOR_CREADO', 'Proveedor', proveedorId, null, p);
  return { proveedorId };
}

/** importe con signo: positivo aumenta lo que se le debe. */
function moverProveedor_(ctx, proveedorId, tipo, importe, refTipo, refId, detalle, fecha) {
  ctx.tx.insertar('MovProveedores', {
    movProveedorId: nuevoId_('mpr'), fecha: fecha || ctx.hoy, fechaHora: ctx.ahora, proveedorId, tipo, importe, refTipo, refId, detalle: detalle || null,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
}

function cuentaProveedor_(ctx, datos) {
  const p = ctx.db.porId('Proveedores', datos.proveedorId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El proveedor no existe.');
  const movs = ctx.db.filas('MovProveedores').filter((m) => m.proveedorId === p.proveedorId);
  const anulados = {};
  movs.forEach((m) => { if (m.tipo === 'ANULACION_PAGO') anulados[m.refId] = true; });
  let saldo = 0;
  const filas = movs.map((m) => { saldo += cent_(m.importe); return Object.assign({}, m, { saldoPosterior: pesos_(saldo), anulado: !!anulados[m.refId] }); });
  const r = paginar_(filas.reverse(), datos);
  r.proveedor = Object.assign({}, p, { saldo: pesos_(saldo) });
  return r;
}

function pagarProveedor_(ctx, datos) {
  const p = ctx.db.porId('Proveedores', datos.proveedorId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El proveedor no existe.');
  const pagos = validarPagos_(ctx, datos.pagos);
  const total = pesos_(pagos.reduce((a, x) => a + cent_(x.importe), 0));
  if (!total) fallo_('Ingresá el importe pagado.');
  const deuda = deudasProveedores_(ctx)[p.proveedorId] || 0;
  if (cent_(total) > deuda) pedirConfirmacion_(datos, [{ tipo: 'PAGO_MAYOR', mensaje: 'El pago supera la deuda con ' + p.nombre + ' (' + moneda_(pesos_(deuda)) + '): quedará saldo a tu favor.' }]);
  controlarSaldo_(ctx, datos, pagos);
  const id = nuevoId_('ppr');
  pagarConMedios_(ctx, pagos, 'PAGO_PROVEEDOR', id, 'PAGO_PROVEEDOR', p.nombre);
  moverProveedor_(ctx, p.proveedorId, 'PAGO', -total, 'PAGO_PROVEEDOR', id, texto_(datos.observaciones, 'Observaciones'));
  ctx.tx.auditar('PROVEEDOR_PAGADO', 'Proveedor', p.proveedorId, { deuda: pesos_(deuda) }, { total, pagos, pagoId: id });
  return { pagoId: id, saldo: pesos_(deuda - cent_(total)) };
}

function anularPagoProveedor_(ctx, datos) {
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const movs = ctx.db.filas('MovProveedores').filter((m) => m.refTipo === 'PAGO_PROVEEDOR' && m.refId === datos.id);
  if (!movs.length) throw new ErrorApp('NO_ENCONTRADO', 'El pago no existe.');
  if (movs.length > 1) throw new ErrorApp('YA_ANULADO', 'El pago ya estaba anulado.');
  revertirDinero_(ctx, 'PAGO_PROVEEDOR', datos.id);
  moverProveedor_(ctx, movs[0].proveedorId, 'ANULACION_PAGO', -movs[0].importe, 'PAGO_PROVEEDOR', datos.id, motivo);
  ctx.tx.auditar('PAGO_PROVEEDOR_ANULADO', 'Proveedor', movs[0].proveedorId, { importe: -movs[0].importe }, null, motivo);
  return {};
}

function pagarConMedios_(ctx, pagos, refTipo, refId, tipoMov, detalle, fecha) {
  pagos.forEach((p) => {
    ctx.tx.insertar('Pagos', { pagoId: nuevoId_('pag'), refTipo, refId, medioId: p.medioId, importe: p.importe, fecha: fecha || ctx.hoy, fechaHora: ctx.ahora });
    moverDinero_(ctx, p.medioId, tipoMov, -p.importe, refTipo, refId, detalle, fecha);
  });
}

/* ---- Ingresos ---- */

function confirmarIngreso_(ctx, datos) {
  const proveedor = datos.proveedorId ? ctx.db.porId('Proveedores', datos.proveedorId) : null;
  if (datos.proveedorId && (!proveedor || proveedor.estado !== 'ACTIVO')) fallo_('El proveedor no existe o está inactivo.');
  const fecha = fechaOperacion_(ctx, datos.fecha);
  const lineas = lista_(datos.items, 'Productos', 100).map((it) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Línea').productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId, it.pesoUnidad);
    const cantidad = numero_(it.cantidad, 'Cantidad de ' + p.nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 });
    const recibida = it.recibida === undefined || it.recibida === null ? cantidad : numero_(it.recibida, 'Cantidad recibida de ' + p.nombre, { min: 0, decimales: 3 });
    if (recibida > cantidad) fallo_('De ' + p.nombre + ' se recibe más de lo comprado.');
    const costo = numero_(it.costoUnitario, 'Costo de ' + p.nombre, { min: 0, decimales: 4 });
    const cantidadBase = redondear_(cantidad * pres.factor, 3);
    if (!cantidadBase) fallo_('La cantidad de ' + p.nombre + ' es demasiado chica.');
    return {
      producto: p, pres, cantidad, cantidadBase, recibidaBase: recibida === cantidad ? cantidadBase : redondear_(recibida * pres.factor, 3), costo,
      importe: costo === null ? 0 : Math.round(redondear_(cent_(1) * costo * cantidad, 4)), lote: it.lote, vencimiento: it.vencimiento
    };
  });
  if (!lineas.length) fallo_('Agregá al menos un producto.');
  const adicionales = lista_(datos.adicionales || [], 'Gastos adicionales', 10).map((a) => ({
    concepto: texto_(objeto_(a, 'Gasto adicional').concepto, 'Concepto del gasto adicional', { obligatorio: true, max: 60 }), importe: importe_(a.importe, 'Gasto adicional')
  }));
  const subtotal = lineas.reduce((a, l) => a + l.importe, 0);
  const descuento = cent_(numero_(datos.descuento, 'Descuento', { min: 0 }) || 0);
  if (descuento > subtotal) fallo_('El descuento supera el valor de los productos.');
  const extra = adicionales.reduce((a, x) => a + cent_(x.importe), 0);
  const total = subtotal - descuento + extra;
  const desc = repartir_(descuento, lineas.map((l) => l.importe));

  const pagos = validarPagos_(ctx, datos.pagos || []);
  const pagado = pagos.reduce((a, p) => a + cent_(p.importe), 0);
  if (pagado > total) fallo_('Los pagos superan el total del ingreso.');
  const pendiente = total - pagado;
  if (pendiente && !proveedor) fallo_('Para dejar deuda pendiente seleccioná un proveedor registrado.');
  controlarSaldo_(ctx, datos, pagos);

  const ingresoId = nuevoId_('ing');
  const numero = siguienteNumero_(ctx, 'ingreso');
  const nombre = proveedor ? proveedor.nombre : texto_(datos.proveedorNombre, 'Proveedor', { max: 120 }) || 'Proveedor ocasional';
  const completa = lineas.every((l) => l.recibidaBase === l.cantidadBase);
  ctx.tx.insertar('Ingresos', {
    ingresoId, numero, fecha, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: ctx.membresia.nombre,
    proveedorId: proveedor ? proveedor.proveedorId : null, proveedorNombre: nombre, comprobante: texto_(datos.comprobante, 'Remito o factura', { max: 60 }),
    subtotal: pesos_(subtotal), descuento: pesos_(descuento), adicionales: pesos_(extra), adicionalesDetalle: adicionales.length ? JSON.stringify(adicionales) : null,
    total: pesos_(total), pagado: pesos_(pagado), pendiente: pesos_(pendiente),
    recepcion: completa ? 'COMPLETA' : lineas.some((l) => l.recibidaBase) ? 'PARCIAL' : 'PENDIENTE',
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: 'CONFIRMADO', opId: ctx.tx.meta.opId
  });
  lineas.forEach((l, i) => {
    const d = ctx.tx.insertar('IngresosDetalle', {
      detalleId: nuevoId_('ide'), ingresoId, linea: i + 1, productoId: l.producto.productoId, productoNombre: l.producto.nombre,
      presentacionId: l.pres.presentacionId, presentacionNombre: l.pres.nombre, factor: l.pres.factor, cantidad: l.cantidad, cantidadBase: l.cantidadBase,
      recibidaBase: 0, canceladaBase: 0, costoUnitario: l.costo, importe: pesos_(l.importe), descuento: pesos_(desc[i]),
      costoFinalBase: l.costo === null ? null : redondear_(pesos_(l.importe - desc[i]) / l.cantidadBase, 4)
    });
    if (l.recibidaBase) recibirLinea_(ctx, d, l.recibidaBase, l.lote, l.vencimiento);
  });
  adicionales.forEach((a) => ctx.tx.insertar('Gastos', {
    gastoId: nuevoId_('gas'), fecha, fechaHora: ctx.ahora, categoriaId: CATEGORIA_FLETES.id, concepto: a.concepto + ' · Ingreso ' + numero, importe: a.importe,
    observaciones: nombre, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId, refTipo: 'INGRESO', refId: ingresoId
  }));
  pagarConMedios_(ctx, pagos, 'INGRESO', ingresoId, 'PAGO_INGRESO', 'Ingreso ' + numero + ' · ' + nombre, fecha);
  if (pendiente) moverProveedor_(ctx, proveedor.proveedorId, 'CARGO', pesos_(pendiente), 'INGRESO', ingresoId, 'Ingreso ' + numero, fecha);
  ctx.tx.auditar('INGRESO_CONFIRMADO', 'Ingreso', ingresoId, null, { numero, proveedor: nombre, total: pesos_(total), pagado: pesos_(pagado), pendiente: pesos_(pendiente), recepcionCompleta: completa });
  return { ingresoId, numero, total: pesos_(total), pagado: pesos_(pagado), pendiente: pesos_(pendiente), recepcionCompleta: completa };
}

/** Suma stock, crea el lote si corresponde y actualiza el costo del producto. d puede ser una fila recién insertada. */
function recibirLinea_(ctx, d, cantidadBase, lote, vencimiento) {
  const p = ctx.db.porId('Productos', d.productoId);
  const vence = vencimiento ? fechaValida_(vencimiento, 'Vencimiento de ' + p.nombre) : null;
  const codigo = texto_(lote, 'Lote', { max: 40 });
  if (p.controlaVencimiento && !vence) fallo_('Indicá el vencimiento de ' + p.nombre + '.');
  const loteId = p.controlaVencimiento ? crearLote_(ctx, p, cantidadBase, codigo, vence, d.ingresoId) : null;
  actualizarCosto_(ctx, p, cantidadBase, d.costoFinalBase);
  moverStock_(ctx, {
    producto: p, tipo: 'INGRESO', cantidad: redondear_(cantidadBase / d.factor, 3), unidad: d.presentacionNombre, factor: d.factor, cantidadBase,
    refTipo: 'INGRESO', refId: d.ingresoId, costoUnitario: d.costoFinalBase
  });
  ctx.tx.insertar('Recepciones', {
    recepcionId: nuevoId_('rec'), ingresoId: d.ingresoId, detalleId: d.detalleId, productoId: p.productoId, cantidadBase, loteId, fecha: ctx.hoy, fechaHora: ctx.ahora,
    usuarioId: ctx.usuario.usuarioId, opId: ctx.tx.meta.opId
  });
  d.recibidaBase = redondear_(d.recibidaBase + cantidadBase, 3);
  if (d._fila) ctx.tx.actualizar('IngresosDetalle', d.detalleId, { recibidaBase: d.recibidaBase });
}

function actualizarCosto_(ctx, p, cantidad, costo) {
  const metodo = ctx.config.compras.actualizarCosto;
  if (costo === null || metodo === 'NO') return;
  let nuevo = costo;
  const stock = Math.max(0, (ctx.db.porId('Stock', p.productoId) || { cantidad: 0 }).cantidad);
  if (metodo === 'PROMEDIO' && p.costo !== null && stock) nuevo = redondear_((stock * p.costo + cantidad * costo) / (stock + cantidad), 4);
  if (nuevo === p.costo) return;
  const antes = p.costo;
  ctx.tx.actualizar('Productos', p.productoId, { costo: nuevo, version: p.version + 1, modificadoEn: ctx.ahora });
  ctx.tx.auditar('COSTO_ACTUALIZADO', 'Producto', p.productoId, { costo: antes }, { costo: nuevo, metodo }, 'Ingreso de mercadería');
}

/** items: [{ detalleId, cantidadBase, lote, vencimiento }]. cancelarResto cierra lo que no va a llegar. */
function recibirPendiente_(ctx, datos) {
  const ing = ctx.db.porId('Ingresos', datos.ingresoId);
  if (!ing || ing.estado !== 'CONFIRMADO') throw new ErrorApp('NO_ENCONTRADO', 'El ingreso no existe o está anulado.');
  const suyas = ctx.db.filas('IngresosDetalle').filter((d) => d.ingresoId === ing.ingresoId);
  const falta = (d) => redondear_(d.cantidadBase - d.recibidaBase - (d.canceladaBase || 0), 3);
  const recibidos = lista_(datos.items || [], 'Productos', 100).map((it) => {
    const d = suyas.find((x) => x.detalleId === objeto_(it, 'Línea').detalleId) || fallo_('La línea no pertenece al ingreso.');
    const cantidad = numero_(it.cantidadBase, 'Cantidad recibida de ' + d.productoNombre, { obligatorio: true, mayorQue: 0, decimales: 3 });
    if (cantidad > falta(d)) fallo_('De ' + d.productoNombre + ' faltan recibir ' + falta(d) + '.');
    recibirLinea_(ctx, d, cantidad, it.lote, it.vencimiento);
    return [d.productoId, cantidad];
  });
  const cancelados = [];
  if (datos.cancelarResto === true) {
    suyas.filter((d) => falta(d) > 0).forEach((d) => {
      cancelados.push([d.productoId, falta(d)]);
      ctx.tx.actualizar('IngresosDetalle', d.detalleId, { canceladaBase: redondear_((d.canceladaBase || 0) + falta(d), 3) });
    });
  }
  if (!recibidos.length && !cancelados.length) fallo_('Indicá qué se recibió.');
  const recepcion = suyas.some((d) => falta(d) > 0) ? 'PARCIAL' : suyas.some((d) => d.canceladaBase) ? 'CERRADA' : 'COMPLETA';
  const antes = ing.recepcion;
  ctx.tx.actualizar('Ingresos', ing.ingresoId, { recepcion });
  ctx.tx.auditar('INGRESO_RECIBIDO', 'Ingreso', ing.ingresoId, { recepcion: antes }, { recepcion, 'recibido: producto, cantidad': recibidos, 'cancelado: producto, cantidad': cancelados });
  return { recepcion };
}

function anularIngreso_(ctx, datos) {
  const ing = ctx.db.porId('Ingresos', datos.id);
  const { motivo } = marcarAnulado_(ctx, 'Ingresos', datos, 'INGRESO_ANULADO', 'Ingreso');
  ctx.db.filas('IngresosDetalle').filter((d) => d.ingresoId === ing.ingresoId && d.recibidaBase).forEach((d) => {
    moverStock_(ctx, {
      producto: ctx.db.porId('Productos', d.productoId), tipo: 'ANULACION_INGRESO', cantidad: -redondear_(d.recibidaBase / d.factor, 3), unidad: d.presentacionNombre,
      factor: d.factor, cantidadBase: -d.recibidaBase, refTipo: 'INGRESO', refId: ing.ingresoId, motivo, costoUnitario: d.costoFinalBase, sinLotes: true
    });
  });
  revertirLotes_(ctx, 'INGRESO', ing.ingresoId);
  ctx.db.filas('Gastos').filter((g) => g.refTipo === 'INGRESO' && g.refId === ing.ingresoId && g.estado === 'CONFIRMADO').forEach((g) => {
    ctx.tx.actualizar('Gastos', g.gastoId, { estado: 'ANULADO', anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo });
  });
  revertirDinero_(ctx, 'INGRESO', ing.ingresoId);
  if (ing.pendiente) moverProveedor_(ctx, ing.proveedorId, 'ANULACION_CARGO', -ing.pendiente, 'INGRESO', ing.ingresoId, 'Ingreso ' + ing.numero);
  return { ingresoId: ing.ingresoId };
}

function listarIngresos_(ctx, datos) {
  const q = normalizar_(datos.q);
  const filas = filtrarFechas_(ctx.db.filas('Ingresos'), datos).filter((i) => (!datos.estado || i.estado === datos.estado) &&
    (!datos.recepcion || (i.estado === 'CONFIRMADO' && (datos.recepcion === 'PENDIENTE' ? i.recepcion === 'PENDIENTE' || i.recepcion === 'PARCIAL' : i.recepcion === datos.recepcion))) &&
    (!q || normalizar_([i.numero, i.proveedorNombre, i.comprobante].join(' ')).indexOf(q) >= 0)).reverse();
  const r = paginar_(filas, datos);
  const vigentes = filas.filter((i) => i.estado === 'CONFIRMADO');
  r.totales = { ingresos: vigentes.length, adicionales: pesos_(vigentes.reduce((a, i) => a + cent_(i.adicionales), 0)), total: pesos_(vigentes.reduce((a, i) => a + cent_(i.total), 0)), pendiente: pesos_(vigentes.reduce((a, i) => a + cent_(i.pendiente), 0)) };
  return r;
}

function detalleIngreso_(ctx, datos) {
  const i = ctx.db.porId('Ingresos', datos.ingresoId);
  if (!i) throw new ErrorApp('NO_ENCONTRADO', 'El ingreso no existe.');
  const medios = nombresLista_(ctx, 'mediosPago');
  const usuarios = mapaUsuarios_(ctx);
  const nombres = {};
  const lineas = ctx.db.filas('IngresosDetalle').filter((d) => d.ingresoId === i.ingresoId).map((d) => {
    const p = ctx.db.porId('Productos', d.productoId);
    nombres[d.detalleId] = d.productoNombre;
    return Object.assign({}, d, { faltaBase: redondear_(d.cantidadBase - d.recibidaBase - (d.canceladaBase || 0), 3), controlaVencimiento: !!p.controlaVencimiento, unidadBase: p.unidadBase });
  });
  return {
    ingreso: Object.assign({}, i, { adicionalesDetalle: JSON.parse(i.adicionalesDetalle || '[]'), anuladaPorNombre: usuarios[i.anuladaPor] || null }), lineas,
    pagos: ctx.db.filas('Pagos').filter((p) => p.refId === i.ingresoId).map((p) => ({ medio: medios[p.medioId], importe: p.importe })),
    recepciones: ctx.db.filas('Recepciones').filter((r) => r.ingresoId === i.ingresoId).map((r) => {
      const l = r.loteId ? ctx.db.porId('Lotes', r.loteId) : null;
      return { producto: nombres[r.detalleId], cantidadBase: r.cantidadBase, fecha: r.fecha, usuario: usuarios[r.usuarioId] || '', lote: l && l.codigo, vencimiento: l && l.vencimiento };
    })
  };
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

/** Crea la planilla central y registra al dueño; en una instalación existente, actualiza la estructura. Se puede repetir sin duplicar nada. */
function instalar() {
  const email = exigirDueno_();
  const central = instalarCentral_(email);
  // Al actualizar de versión, completa también la estructura de cada empresa. No toca los datos cargados.
  const ctx = { ahora: new Date().toISOString(), usuario: dbCentral_().filas('Usuarios').find((u) => u.email === email) };
  const empresas = dbCentral_().filas('Empresas').map((e) => {
    let r;
    // Una empresa con problemas no impide actualizar las demás.
    try { r = completarEmpresa_(ctx, e.empresaId); } catch (err) { console.error(String((err && err.stack) || err)); return e.nombre + ': NO SE ACTUALIZÓ. ' + (err && err.message); }
    return e.nombre + ': ' + (r.cambios.join('; ') || 'sin cambios') + (r.problemas.length ? '. PROBLEMAS: ' + r.problemas.join('; ') : '');
  });
  const resumen = [central].concat(empresas).join('\n');
  console.log(resumen);
  return resumen;
}

/**
 * Al publicar código nuevo, la planilla puede tener todavía la estructura anterior. La primera solicitud la completa sola,
 * así la aplicación no depende de que alguien se acuerde de ejecutar instalar(). id: una empresa o 'central'.
 */
function estructuraAlDia_(id) {
  const clave = 'ESQUEMA_' + id;
  const cache = CacheService.getScriptCache();
  if (cache.get(clave) === String(VERSION_ESQUEMA)) return true;
  if (props_().getProperty(clave) !== String(VERSION_ESQUEMA)) return false;
  cache.put(clave, String(VERSION_ESQUEMA), 21600);
  return true;
}

function marcarEstructura_(id) {
  if (props_().getProperty('ESQUEMA_' + id) !== String(VERSION_ESQUEMA)) props_().setProperty('ESQUEMA_' + id, String(VERSION_ESQUEMA));
}

/** La próxima solicitud vuelve a revisar la estructura: por ejemplo, después de restaurar un respaldo de una versión anterior. */
function revisarEstructura_(id) {
  props_().setProperty('ESQUEMA_' + id, '0');
  CacheService.getScriptCache().remove('ESQUEMA_' + id);
  CacheService.getScriptCache().remove(claveDemanda_(id));
}

function actualizarCentral_() {
  if (estructuraAlDia_('central')) return;
  conBloqueo_(() => {
    if (estructuraAlDia_('central')) return;
    asegurarEsquema_(SpreadsheetApp.openById(dbCentral_().spreadsheetId), TABLAS_CENTRAL);
    SpreadsheetApp.flush();
    marcarEstructura_('central');
  });
}

function instalarCentral_(email) {
  return conBloqueo_(() => {
    const p = props_();
    let ss;
    const nueva = !p.getProperty('CENTRAL_ID');
    if (!nueva) {
      ss = SpreadsheetApp.openById(p.getProperty('CENTRAL_ID'));
    } else {
      ss = SpreadsheetApp.create('RUNO · Registro central');
      p.setProperty('CENTRAL_ID', ss.getId());
    }
    if (!p.getProperty('CLAVE_FIRMA')) p.setProperty('CLAVE_FIRMA', secreto_());
    if (!p.getProperty('PLATAFORMA_EMAIL')) p.setProperty('PLATAFORMA_EMAIL', email);
    const cambios = asegurarEsquema_(ss, TABLAS_CENTRAL, nueva);
    SpreadsheetApp.flush();
    const db = dbCentral_();
    const ahora = new Date().toISOString();
    const existente = db.filas('Usuarios').find((u) => u.email === email);
    const version = db.porId('Esquema', 'version');
    if (!existente || !version || version.valor !== VERSION_ESQUEMA) {
      const usuario = existente || { usuarioId: nuevoId_('usr'), email, estado: 'ACTIVO', creadoEn: ahora, modificadoEn: ahora };
      const tx = new Tx(db, { opId: Utilities.getUuid(), accion: 'instalar', usuario, huella: '', ahora });
      if (!existente) tx.insertar('Usuarios', usuario);
      if (!version) tx.insertar('Esquema', { clave: 'version', valor: VERSION_ESQUEMA, modificadoEn: ahora });
      else if (version.valor !== VERSION_ESQUEMA) tx.actualizar('Esquema', 'version', { valor: VERSION_ESQUEMA, modificadoEn: ahora });
      tx.auditar('INSTALACION', 'Plataforma', 'central', null, cambios);
      tx.confirmar({});
    }
    marcarEstructura_('central');
    CacheService.getScriptCache().remove('directorio');
    return 'RUNO ' + VERSION_APP + '. Registro central, cambios: ' + (cambios.join('; ') || 'ninguno') + '. Problemas: ' +
      (verificarEsquema_(ss, TABLAS_CENTRAL).join('; ') || 'ninguno');
  });
}

/** Muestra en el registro qué falta configurar, sin revelar secretos. */
function estadoInstalacion() {
  exigirDueno_();
  const p = props_().getProperties();
  const estado = ['CENTRAL_ID', 'CLAVE_FIRMA', 'PLATAFORMA_EMAIL', 'WEBAPP_URL', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'RECURSOS_URL']
    .map((k) => k + ': ' + (p[k] ? 'configurado' : 'FALTA')).join('\n');
  console.log(estado);
  return estado;
}

// ===== Inventario.js =====
/** Alertas, lotes y vencimientos. Los movimientos de stock están en Productos.js (moverStock_). */
function accionesInventario_() {
  return {
    'inventario.umbrales': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarUmbrales_ },
    'inventario.alertas': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarAlertas_ },
    'inventario.lotes': { ambito: 'empresa', permiso: 'productos.ver', fn: listarLotes_ }
  };
}

/** Stock mínimo de varios productos a la vez. */
function guardarUmbrales_(ctx, datos) {
  const items = lista_(datos.items, 'Productos', 300);
  const vistos = {};
  items.forEach((it) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Producto').productoId) || fallo_('Producto inexistente.');
    if (vistos[p.productoId]) fallo_('Producto repetido: ' + p.nombre + '.');
    vistos[p.productoId] = true;
    const nuevo = numero_(it.stockMinimo, 'Stock mínimo de ' + p.nombre, { min: 0, decimales: 3 });
    if (nuevo === p.stockMinimo) return;
    const antes = p.stockMinimo;
    ctx.tx.actualizar('Productos', p.productoId, { stockMinimo: nuevo, version: p.version + 1, modificadoEn: ctx.ahora });
    ctx.tx.auditar('UMBRAL_MODIFICADO', 'Producto', p.productoId, { stockMinimo: antes }, { stockMinimo: nuevo });
  });
  if (!ctx.tx.auditorias) fallo_('No hay cambios para guardar.');
  return { cambiados: ctx.tx.auditorias };
}

/** Umbral general y días de aviso de vencimiento, sin necesitar permiso para toda la configuración. */
function guardarAlertas_(ctx, datos) {
  return guardarConfig_(ctx, { inventario: { umbralGeneral: datos.umbralGeneral, diasVencimiento: datos.diasVencimiento } }).inventario;
}

function listarLotes_(ctx) {
  const limite = sumarDias_(ctx.hoy, ctx.config.inventario.diasVencimiento);
  return ctx.db.filas('Lotes').filter((l) => l.saldo > 0).map((l) => {
    const p = ctx.db.porId('Productos', l.productoId);
    return {
      loteId: l.loteId, productoId: l.productoId, producto: p.nombre, marca: p.marca, codigo: l.codigo, vencimiento: l.vencimiento, saldo: l.saldo,
      situacion: !l.vencimiento ? 'SIN_FECHA' : l.vencimiento < ctx.hoy ? 'VENCIDO' : l.vencimiento <= limite ? 'POR_VENCER' : 'VIGENTE'
    };
  }).sort((a, b) => ((a.vencimiento || '9999') < (b.vencimiento || '9999') ? -1 : 1));
}

/* ---- Lotes ---- */

function crearLote_(ctx, producto, cantidad, codigo, vencimiento, ingresoId) {
  const loteId = nuevoId_('lot');
  ctx.tx.insertar('Lotes', {
    loteId, productoId: producto.productoId, codigo, vencimiento, cantidadInicial: cantidad, saldo: cantidad, ingresoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora
  });
  anotarLote_(ctx, { loteId, productoId: producto.productoId }, cantidad, 'INGRESO', ingresoId);
  return loteId;
}

function anotarLote_(ctx, lote, cantidad, refTipo, refId) {
  ctx.tx.insertar('MovLotes', {
    movLoteId: nuevoId_('mlo'), loteId: lote.loteId, productoId: lote.productoId, cantidad, refTipo, refId, fechaHora: ctx.ahora, opId: ctx.tx.meta.opId
  });
}

/**
 * Salida FEFO: primero lo que vence antes. Si los lotes no alcanzan (inventario inicial sin lote, stock negativo),
 * el resto sale igual sin lote: el control de vencimientos nunca impide vender.
 */
function consumirLotes_(ctx, producto, cantidad, refTipo, refId) {
  let falta = cantidad;
  ctx.db.filas('Lotes').filter((l) => l.productoId === producto.productoId && l.saldo > 0)
    .sort((a, b) => ((a.vencimiento || '9999') < (b.vencimiento || '9999') ? -1 : 1)).forEach((l) => {
      const toma = Math.min(falta, l.saldo);
      if (!(toma > 0)) return;
      ctx.tx.actualizar('Lotes', l.loteId, { saldo: redondear_(l.saldo - toma, 3), modificadoEn: ctx.ahora });
      anotarLote_(ctx, l, -toma, refTipo, refId);
      falta = redondear_(falta - toma, 3);
    });
}

/** Deshace en los lotes lo que hizo una operación. Un lote ya vendido no queda por debajo de cero. */
function revertirLotes_(ctx, refTipo, refId) {
  ctx.db.filas('MovLotes').filter((m) => m.refTipo === refTipo && m.refId === refId).forEach((m) => {
    const l = ctx.db.porId('Lotes', m.loteId);
    const cambio = Math.max(-m.cantidad, -l.saldo);
    if (!cambio) return;
    ctx.tx.actualizar('Lotes', l.loteId, { saldo: redondear_(l.saldo + cambio, 3), modificadoEn: ctx.ahora });
    anotarLote_(ctx, l, cambio, 'ANULACION_' + refTipo, refId);
  });
}

// ===== Kpis.js =====
/** Indicadores filtrables por período, categoría y canal. Todo sale de operaciones registradas; lo que falta se informa como faltante. */
function accionesKpis_() {
  return { 'kpis.resumen': { ambito: 'empresa', permiso: 'kpis.ver', fn: kpis_ } };
}

function diasEntre_(desde, hasta) { return Math.round((new Date(hasta + 'T00:00:00Z') - new Date(desde + 'T00:00:00Z')) / 86400000); }

/** Tramos del gráfico: por día hasta 31 días, por semana hasta 182, después por mes. Incluye los tramos sin ventas. */
function tramos_(desde, hasta) {
  const dias = diasEntre_(desde, hasta) + 1;
  const paso = dias <= 31 ? 'DIA' : dias <= 182 ? 'SEMANA' : 'MES';
  const r = [];
  for (let f = desde; f <= hasta;) {
    let fin = f;
    if (paso === 'SEMANA') fin = sumarDias_(f, 6);
    if (paso === 'MES') fin = sumarDias_(sumarDias_(f.slice(0, 8) + '01', 32).slice(0, 8) + '01', -1);
    r.push({ desde: f, hasta: fin < hasta ? fin : hasta });
    f = sumarDias_(fin, 1);
  }
  return { paso, tramos: r };
}

function kpis_(ctx, datos) {
  const hasta = datos.hasta ? fechaValida_(datos.hasta, 'Hasta') : ctx.hoy;
  const desde = datos.desde ? fechaValida_(datos.desde, 'Desde') : hasta.slice(0, 8) + '01';
  if (desde > hasta) fallo_('La fecha Hasta es anterior a Desde.');
  const dias = diasEntre_(desde, hasta) + 1;
  if (dias > 731) fallo_('Elegí un período de hasta dos años.');
  const canal = datos.canalId || null;
  const categorias = {};
  ctx.db.filas('Categorias').forEach((c) => { categorias[c.categoriaId] = c; });
  if (datos.categoriaId && !categorias[datos.categoriaId]) fallo_('Categoría inexistente.');
  const raiz = (id) => { const c = categorias[id]; return c ? c.padreId || c.categoriaId : null; };
  const enCategoria = (p) => !datos.categoriaId || (p && (p.categoriaId === datos.categoriaId || raiz(p.categoriaId) === datos.categoriaId));
  const verCostos = ctx.puede('costos.ver');

  // Período anterior: la misma cantidad de días, inmediatamente antes.
  const antHasta = sumarDias_(desde, -1);
  const antDesde = sumarDias_(desde, -dias);
  const ventas = {};
  ctx.db.filas('Ventas').forEach((v) => {
    if (v.estado === 'CONFIRMADA' && v.fecha >= antDesde && v.fecha <= hasta && (!canal || v.canalId === canal)) ventas[v.ventaId] = v;
  });
  const { paso, tramos } = tramos_(desde, hasta);
  const serie = tramos.map((t) => ({ desde: t.desde, hasta: t.hasta, actual: 0, anterior: 0, descuentos: 0, margen: 0 }));
  const indice = (fecha) => { for (let i = 0; i < tramos.length; i++) if (fecha <= tramos[i].hasta) return i; return -1; };

  const t = { actual: 0, anterior: 0, bruto: 0, descuentos: 0, conCosto: 0, sinCosto: 0, costo: 0 };
  const conVenta = {}, porProducto = {}, porCategoria = {};
  ctx.db.filas('VentasDetalle').forEach((d) => {
    const v = ventas[d.ventaId];
    if (!v) return;
    const p = ctx.db.porId('Productos', d.productoId);
    if (!enCategoria(p)) return;
    const neto = cent_(d.neto);
    if (v.fecha < desde) {
      t.anterior += neto;
      serie[indice(sumarDias_(v.fecha, dias))].anterior += neto;
      return;
    }
    const s = serie[indice(v.fecha)];
    const dto = cent_(d.descuentoLinea) + cent_(d.descuentoGlobal);
    conVenta[d.ventaId] = true;
    t.actual += neto; s.actual += neto;
    t.bruto += neto + dto; t.descuentos += dto; s.descuentos += dto;
    const x = porProducto[d.productoId] = porProducto[d.productoId] || { neto: 0, cantidad: 0, margen: 0, sinCosto: false };
    x.neto += neto;
    x.cantidad += d.cantidadBase;
    if (d.costoUnitario === null) { t.sinCosto += neto; x.sinCosto = true; } else {
      const costo = Math.round(cent_(1) * d.costoUnitario * d.cantidadBase);
      t.conCosto += neto; t.costo += costo; x.margen += neto - costo; s.margen += neto - costo;
    }
    const c = raiz(p && p.categoriaId) || '';
    porCategoria[c] = (porCategoria[c] || 0) + neto;
  });

  const activos = ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO' && enCategoria(p));
  const stockDe = (p) => ctx.db.porId('Stock', p.productoId);
  const nombre = (p) => p.nombre + (p.marca ? ' · ' + p.marca : '');
  const vendidos = Object.keys(porProducto).map((id) => {
    const p = ctx.db.porId('Productos', id);
    const x = porProducto[id];
    const st = stockDe(p);
    const r = { producto: nombre(p), unidad: p.unidadBase, neto: pesos_(x.neto), cantidad: redondear_(x.cantidad, 3), stock: st ? st.cantidad : null };
    if (verCostos) r.margen = x.sinCosto ? null : pesos_(x.margen);
    return r;
  });
  const conStock = activos.filter((p) => stockDe(p) && stockDe(p).cantidad > 0);
  const inmovil = (p) => (verCostos && p.costo !== null ? pesos_(cent_(p.costo * stockDe(p).cantidad)) : null);

  const medios = {};
  if (!datos.categoriaId) {
    const nombres = nombresLista_(ctx, 'mediosPago');
    ctx.db.filas('Pagos').forEach((p) => {
      if (p.refTipo === 'VENTA' && conVenta[p.refId]) medios[nombres[p.medioId]] = (medios[nombres[p.medioId]] || 0) + cent_(p.importe);
    });
    const cuenta = Object.keys(conVenta).reduce((a, id) => a + cent_(ventas[id].pendiente), 0);
    if (cuenta) medios['Cuenta corriente'] = cuenta;
  }
  const lista = (o, clave) => Object.keys(o).map((k) => ({ nombre: clave ? clave(k) : k, importe: pesos_(o[k]) })).sort((a, b) => b.importe - a.importe);

  const alertas = activos.map((p) => { const s = stockDe(p); return { producto: nombre(p), stock: s ? s.cantidad : 0, situacion: situacionStock_(s ? s.cantidad : 0, reposicion_(ctx, p).punto) }; })
    .filter((a) => a.situacion === 'NEGATIVO' || a.situacion === 'CRITICO').sort((a, b) => a.stock - b.stock);

  const cantidadVentas = Object.keys(conVenta).length;
  const r = {
    desde, hasta, anterior: { desde: antDesde, hasta: antHasta }, paso,
    ventas: { total: pesos_(t.actual), anterior: pesos_(t.anterior), cantidad: cantidadVentas, promedio: cantidadVentas ? pesos_(Math.round(t.actual / cantidadVentas)) : null },
    serie: serie.map((s) => {
      const x = { desde: s.desde, hasta: s.hasta, actual: pesos_(s.actual), anterior: pesos_(s.anterior), descuentos: pesos_(s.descuentos) };
      if (verCostos) x.margen = pesos_(s.margen);
      return x;
    }),
    top: vendidos.slice().sort((a, b) => b.neto - a.neto).slice(0, 10),
    // Rotación del período: lo vendido sobre lo que queda en stock. Baja = menos de la mitad del stock.
    bajaRotacion: vendidos.filter((x) => x.stock > 0 && x.cantidad / x.stock < 0.5).sort((a, b) => a.cantidad / a.stock - b.cantidad / b.stock).slice(0, 10),
    sinMovimiento: conStock.filter((p) => !porProducto[p.productoId]).map((p) => ({ producto: nombre(p), unidad: p.unidadBase, stock: stockDe(p).cantidad, valor: inmovil(p) }))
      .sort((a, b) => (b.valor || 0) - (a.valor || 0) || b.stock - a.stock),
    categorias: lista(porCategoria, (k) => (categorias[k] ? categorias[k].nombre : 'Sin categoría')),
    medios: datos.categoriaId ? null : lista(medios),
    descuentos: { bruto: pesos_(t.bruto), total: pesos_(t.descuentos) },
    alertas: { negativos: alertas.filter((a) => a.situacion === 'NEGATIVO').length, criticos: alertas.filter((a) => a.situacion === 'CRITICO').length, lista: alertas.slice(0, 10) }
  };
  r.sinMovimientoTotal = r.sinMovimiento.length;
  r.sinMovimiento = r.sinMovimiento.slice(0, 10);
  if (verCostos) {
    r.margen = {
      estado: !t.conCosto ? 'NO_DISPONIBLE' : t.sinCosto ? 'PARCIAL' : 'COMPLETO', margen: t.conCosto ? pesos_(t.conCosto - t.costo) : null,
      ventasConCosto: pesos_(t.conCosto), ventasSinCosto: pesos_(t.sinCosto), productosSinCosto: activos.filter((p) => p.costo === null).length
    };
  }
  // Gastos y socios: por mes, los seis meses que terminan en "hasta". No dependen de categoría ni canal.
  const verGastos = ctx.puede('gastos.gestionar'), verSocios = ctx.puede('retiros.gestionar');
  if (verGastos || verSocios) {
    const meses = [];
    for (let i = 0, f = hasta.slice(0, 7); i < 6; i++) { meses.unshift(f); f = sumarDias_(f + '-01', -1).slice(0, 7); }
    const suma = (tabla, m) => sumarVigentes_(ctx.db.filas(tabla).filter((x) => x.fecha.slice(0, 7) === m));
    r.egresos = meses.map((mes) => Object.assign({ mes }, verGastos ? { gastos: suma('Gastos', mes) } : {}, verSocios ? { retiros: suma('Retiros', mes), aportes: suma('Aportes', mes) } : {}));
  }
  return r;
}

// ===== Pedidos.js =====
/**
 * Pedidos a proveedores por correo o WhatsApp. Reglas:
 *  1. Nada sale sin que un dueño confirme ese pedido puntual ('pedidos.confirmar' no se puede otorgar a un operador).
 *  2. Se confirma exactamente lo que se vio: destino y mensaje viajan en la confirmación y tienen que coincidir con los vigentes.
 *  3. Correo: sale de la cuenta de Google que publicó RUNO, con el nombre de la empresa y las respuestas dirigidas a ella.
 *     Antes de enviar queda anotado ENVIANDO: si se corta en el medio, no se reenvía solo y el dueño decide.
 *  4. WhatsApp: sin la API de Meta no hay envío automático. RUNO abre el chat con el texto cargado y la persona toca enviar;
 *     por eso el pedido pasa a ENVIADO recién cuando ella lo marca.
 *  5. Un pedido no mueve stock, dinero ni deuda: eso ocurre al registrar el ingreso de mercadería.
 */
function accionesPedidos_() {
  const e = { ambito: 'empresa', escribe: true };
  return {
    'pedidos.preparar': { ambito: 'empresa', permiso: 'pedidos.crear', fn: prepararPedido_ },
    'pedidos.sugerir': { ambito: 'empresa', permiso: 'pedidos.crear', fn: sugerirPedidos_ },
    'pedidos.listar': { ambito: 'empresa', permiso: 'pedidos.crear', fn: listarPedidos_ },
    'pedidos.detalle': { ambito: 'empresa', permiso: 'pedidos.crear', fn: detallePedido_ },
    'pedidos.guardar': Object.assign({ permiso: 'pedidos.crear', fn: guardarPedidos_ }, e),
    'pedidos.descartar': Object.assign({ permiso: 'pedidos.crear', fn: descartarPedido_ }, e),
    'pedidos.confirmar': Object.assign({ permiso: 'pedidos.confirmar', fn: confirmarPedido_ }, e),
    'pedidos.marcarEnviado': Object.assign({ permiso: 'pedidos.confirmar', fn: marcarPedidoEnviado_ }, e)
  };
}

const CANALES_PEDIDO = ['EMAIL', 'WHATSAPP'];
const PEDIDO_ABIERTO = ['PENDIENTE', 'ERROR'];

/**
 * Número para wa.me: solo dígitos, con código de país. Un número argentino lleva 9 después del 54 y no lleva 0 ni 15.
 * Devuelve null si no se puede resolver sin adivinar (por ejemplo, si falta la característica).
 */
function telefonoWhatsapp_(telefono) {
  const t = String(telefono || '').trim();
  let n = t.replace(/\D/g, '');
  const internacional = /^\+|^00/.test(t);
  if (/^00/.test(t)) n = n.slice(2);
  if (internacional && n.slice(0, 2) !== '54') return n.length >= 8 && n.length <= 15 ? n : null;
  if (n.slice(0, 2) === '54' && n.length > 10) n = n.slice(2);
  if (n.length > 10) n = n.replace(/^9/, '');
  n = n.replace(/^0/, '');
  if (n.length === 12) {
    const area = n.slice(0, 2) === '11' ? 2 : n.slice(3, 5) === '15' ? 3 : n.slice(4, 6) === '15' ? 4 : 0;
    if (area && n.slice(area, area + 2) === '15') n = n.slice(0, area) + n.slice(area + 2);
  }
  return /^[1-9]\d{9}$/.test(n) ? '549' + n : null;
}

/** Destino vigente según la ficha del proveedor. Nunca se toma un destinatario escrito en el pedido. */
function destinoPedido_(proveedor, canal) {
  return canal === 'EMAIL' ? proveedor.email : telefonoWhatsapp_(proveedor.telefono);
}

function textosPedido_(ctx) {
  const base = configInicial_('').compras;
  const c = ctx.config.compras;
  return { introduccion: c.pedidoIntroduccion || base.pedidoIntroduccion, cierre: c.pedidoCierre || base.pedidoCierre };
}

function prepararPedido_(ctx) {
  return {
    textos: textosPedido_(ctx),
    proveedores: ctx.db.filas('Proveedores').filter((p) => p.estado === 'ACTIVO').map((p) => ({
      proveedorId: p.proveedorId, nombre: p.nombre, conCorreo: !!p.email, conWhatsapp: !!telefonoWhatsapp_(p.telefono), telefonoIlegible: !!p.telefono && !telefonoWhatsapp_(p.telefono)
    }))
  };
}

function cantidadPedido_(l) {
  const n = String(l.cantidad).replace('.', ',');
  if (l.presentacionId && l.presentacionId !== ALTERNATIVA) return n + ' × ' + l.presentacionNombre;
  const nombre = normalizar_(l.presentacionNombre);
  if (nombre === 'kilogramo' || nombre === 'kg') return n + ' kg';
  const plural = { unidad: 'unidades', litro: 'litros' }[nombre];
  return n + ' ' + (l.cantidad !== 1 && plural ? plural : l.presentacionNombre.toLowerCase());
}

/** Introducción, productos, retiro (si se cargó) y cierre. */
function mensajePedido_(ctx, pedido, lineas) {
  const completar = (t) => String(t || '').replace(/\{proveedor\}/g, () => pedido.proveedorNombre).replace(/\{empresa\}/g, () => ctx.config.empresa.nombreComercial);
  const productos = lineas.map((l) => '- ' + l.productoNombre + (l.marca ? ' (' + l.marca + ')' : '') + ': ' + cantidadPedido_(l)).join('\n');
  return [completar(pedido.introduccion), productos, completar(pedido.retiro), completar(pedido.cierre)].filter(Boolean).join('\n\n');
}

function lineasPedido_(ctx, pedidoId) {
  return ctx.db.filas('PedidosDetalle').filter((d) => d.pedidoId === pedidoId && d.estado === 'ACTIVO').sort((a, b) => a.linea - b.linea);
}

/** Crea un pedido por proveedor elegido, con sus propios productos (destino.items) o los mismos para todos (items), o corrige uno que todavía no se confirmó. */
function guardarPedidos_(ctx, datos) {
  const previo = datos.pedidoId ? pedidoPara_(ctx, datos.pedidoId, datos.version) : null;
  if (previo && PEDIDO_ABIERTO.indexOf(previo.estado) < 0) fallo_('El pedido ya se confirmó: no se puede modificar.');
  const destinos = lista_(datos.destinos, 'Proveedores', 30);
  if (!destinos.length) fallo_('Elegí al menos un proveedor.');
  if (previo && destinos.length !== 1) fallo_('Un pedido corresponde a un solo proveedor.');
  const base = textosPedido_(ctx);
  const textos = {
    introduccion: texto_(datos.introduccion, 'Introducción', { max: 1000 }) || base.introduccion,
    retiro: texto_(datos.retiro, 'Retiro', { max: 500 }), cierre: texto_(datos.cierre, 'Cierre', { max: 1000 }) || base.cierre
  };
  const vistos = {};
  const pedidos = destinos.map((d) => {
    const lineas = armarLineasPedido_(ctx, objeto_(d, 'Proveedor').items || datos.items);
    const p = ctx.db.porId('Proveedores', d.proveedorId);
    if (!p || p.estado !== 'ACTIVO') fallo_('El proveedor no existe o está inactivo.');
    const canal = uno_(d.canal, CANALES_PEDIDO, 'Canal');
    if (vistos[p.proveedorId + canal]) fallo_('Proveedor repetido: ' + p.nombre + '.');
    vistos[p.proveedorId + canal] = true;
    if (!destinoPedido_(p, canal)) fallo_(p.nombre + (canal === 'EMAIL' ? ' no tiene correo cargado.' : ' no tiene un teléfono válido para WhatsApp. Cargalo con característica, sin 0 ni 15.'));
    const fila = Object.assign({ proveedorId: p.proveedorId, proveedorNombre: p.nombre, canal, estado: 'PENDIENTE', error: null, modificadoEn: ctx.ahora }, textos);
    let pedido;
    if (previo) {
      const antes = lineasPedido_(ctx, previo.pedidoId);
      const resumen = (l) => l.map((x) => [x.productoNombre, x.presentacionNombre, x.cantidad]);
      const viejas = resumen(antes);
      antes.forEach((x) => ctx.tx.actualizar('PedidosDetalle', x.detalleId, { estado: 'REEMPLAZADO' }));
      const textoAntes = { proveedor: previo.proveedorNombre, canal: previo.canal, productos: viejas };
      pedido = ctx.tx.actualizar('Pedidos', previo.pedidoId, Object.assign({ version: previo.version + 1 }, fila));
      ctx.tx.auditar('PEDIDO_MODIFICADO', 'Pedido', pedido.pedidoId, textoAntes, { proveedor: p.nombre, canal, productos: resumen(lineas) });
    } else {
      pedido = ctx.tx.insertar('Pedidos', Object.assign({
        pedidoId: nuevoId_('ped'), numero: siguienteNumero_(ctx, 'pedido'), fecha: ctx.hoy, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId,
        usuarioNombre: ctx.membresia.nombre, version: 1, opId: ctx.tx.meta.opId
      }, fila));
      ctx.tx.auditar('PEDIDO_CREADO', 'Pedido', pedido.pedidoId, null, { numero: pedido.numero, proveedor: p.nombre, canal, productos: lineas.length });
    }
    lineas.forEach((l) => ctx.tx.insertar('PedidosDetalle', Object.assign({ detalleId: nuevoId_('pdd'), pedidoId: pedido.pedidoId, estado: 'ACTIVO' }, l)));
    return { pedidoId: pedido.pedidoId, numero: pedido.numero };
  });
  return { pedidos };
}

function armarLineasPedido_(ctx, lista) {
  const items = lista_(lista, 'Productos', 300);
  if (!items.length) fallo_('Agregá al menos un producto.');
  const usados = {};
  return items.map((it, i) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Línea').productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId, it.pesoUnidad);
    const k = p.productoId + '|' + (pres.presentacionId || '');
    if (usados[k]) fallo_('Producto repetido: ' + p.nombre + '.');
    usados[k] = true;
    return {
      linea: i + 1, productoId: p.productoId, productoNombre: p.nombre, marca: p.marca, presentacionId: pres.presentacionId, presentacionNombre: pres.nombre, factor: pres.factor,
      cantidad: numero_(it.cantidad, 'Cantidad de ' + p.nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 })
    };
  });
}

function pedidoPara_(ctx, pedidoId, version) {
  const p = ctx.db.porId('Pedidos', pedidoId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El pedido no existe.');
  if (version !== p.version) throw new ErrorApp('CONFLICTO', 'El pedido cambió desde que lo abriste. Volvé a revisarlo.');
  return p;
}

function listarPedidos_(ctx, datos) {
  const q = normalizar_(datos.q);
  const filas = filtrarFechas_(ctx.db.filas('Pedidos'), datos).filter((p) => (!datos.estado || (datos.estado === 'ABIERTOS' ? ['ENVIADO', 'DESCARTADO'].indexOf(p.estado) < 0 : p.estado === datos.estado)) &&
    (!q || normalizar_(p.numero + ' ' + p.proveedorNombre).indexOf(q) >= 0)).reverse();
  const r = paginar_(filas, datos);
  r.filas = r.filas.map((p) => ({
    pedidoId: p.pedidoId, numero: p.numero, fecha: p.fecha, proveedorNombre: p.proveedorNombre, canal: p.canal, estado: p.estado, usuarioNombre: p.usuarioNombre, confirmadoPorNombre: p.confirmadoPorNombre
  }));
  return r;
}

/** Cómo quedaría hoy el envío: destino, asunto y texto. */
function envioPedido_(ctx, p) {
  const proveedor = ctx.db.porId('Proveedores', p.proveedorId);
  return {
    destino: (proveedor && proveedor.estado === 'ACTIVO' && destinoPedido_(proveedor, p.canal)) || null,
    asunto: 'Pedido N.º ' + p.numero + ' de ' + ctx.config.empresa.nombreComercial, mensaje: mensajePedido_(ctx, p, lineasPedido_(ctx, p.pedidoId))
  };
}

function enlaceWhatsapp_(destino, mensaje) { return 'https://wa.me/' + destino + '?text=' + encodeURIComponent(mensaje); }

function detallePedido_(ctx, datos) {
  const p = ctx.db.porId('Pedidos', datos.pedidoId);
  if (!p) throw new ErrorApp('NO_ENCONTRADO', 'El pedido no existe.');
  // Una vez confirmado se muestra lo que realmente se envió, aunque después cambie la ficha del proveedor.
  const envio = p.mensaje && PEDIDO_ABIERTO.indexOf(p.estado) < 0 ? { destino: p.destino, asunto: p.asunto, mensaje: p.mensaje } : envioPedido_(ctx, p);
  const r = { pedido: Object.assign({}, p), lineas: lineasPedido_(ctx, p.pedidoId), envio };
  if (p.canal === 'EMAIL') r.respuestasA = ctx.config.empresa.email || null;
  if (p.canal === 'WHATSAPP' && p.estado === 'CONFIRMADO' && ctx.puede('pedidos.confirmar')) r.enlace = enlaceWhatsapp_(p.destino, p.mensaje);
  return r;
}

/** Graba en el momento, sin esperar al final de la operación. Se usa para dejar constancia antes de enviar un correo. */
function anotarYa_(ctx, fn) {
  const principal = ctx.tx;
  const tx = new Tx(ctx.db, { opId: Utilities.getUuid(), accion: principal.meta.accion, usuario: ctx.usuario, empresaId: ctx.empresaId, huella: '', ahora: ctx.ahora });
  try { fn(tx); tx.confirmar({}); } finally { ctx.db.tx = principal; }
}

function confirmarPedido_(ctx, datos) {
  const p = pedidoPara_(ctx, datos.pedidoId, datos.version);
  const reenvio = p.estado === 'ENVIANDO' && datos.reintentar === true;
  if (p.estado === 'ENVIANDO' && !reenvio) throw new ErrorApp('ENVIO_INCIERTO', 'No se sabe si el correo del pedido N.º ' + p.numero + ' llegó a salir. Revisá los enviados antes de repetirlo.');
  if (!reenvio && PEDIDO_ABIERTO.indexOf(p.estado) < 0) fallo_('El pedido ya no está pendiente de confirmación.');
  const envio = reenvio ? { destino: p.destino, asunto: p.asunto, mensaje: p.mensaje } : envioPedido_(ctx, p);
  if (!envio.destino) fallo_('El proveedor está inactivo o le falta el ' + (p.canal === 'EMAIL' ? 'correo' : 'teléfono') + '. Corregilo en Proveedores.');
  if (datos.destino !== envio.destino || datos.mensaje !== envio.mensaje) throw new ErrorApp('CONFLICTO', 'El destino o el texto cambiaron desde que lo abriste. Volvé a revisarlo.');
  const confirmado = Object.assign({ confirmadoPor: ctx.usuario.usuarioId, confirmadoPorNombre: ctx.membresia.nombre, confirmadoEn: ctx.ahora, modificadoEn: ctx.ahora, error: null }, envio);
  const constancia = { numero: p.numero, canal: p.canal, destino: envio.destino };

  if (p.canal === 'WHATSAPP') {
    ctx.tx.actualizar('Pedidos', p.pedidoId, Object.assign({ estado: 'CONFIRMADO', version: p.version + 1 }, confirmado));
    ctx.tx.auditar('PEDIDO_CONFIRMADO', 'Pedido', p.pedidoId, null, constancia);
    return { estado: 'CONFIRMADO', enlace: enlaceWhatsapp_(envio.destino, envio.mensaje) };
  }

  // El cupo es el de la cuenta que publicó RUNO y lo comparten todas las empresas.
  if (MailApp.getRemainingDailyQuota() < 1) fallo_('Se agotó el cupo diario de correos de Google. No se envió nada; probá mañana o usá WhatsApp.');
  const pedidoId = p.pedidoId;
  anotarYa_(ctx, (tx) => {
    tx.actualizar('Pedidos', pedidoId, Object.assign({ estado: 'ENVIANDO', version: p.version + 1 }, confirmado));
    tx.auditar('PEDIDO_CONFIRMADO', 'Pedido', pedidoId, null, constancia);
  });
  const correo = { to: envio.destino, subject: envio.asunto, body: envio.mensaje, name: ctx.config.empresa.nombreComercial };
  if (ctx.config.empresa.email) correo.replyTo = ctx.config.empresa.email;
  let error = null;
  try { MailApp.sendEmail(correo); } catch (err) {
    console.error('Correo del pedido ' + pedidoId + ': ' + err);
    error = 'Google rechazó el envío. Revisá la dirección del proveedor y volvé a confirmarlo.';
  }
  ctx.tx.actualizar('Pedidos', pedidoId, Object.assign({ version: p.version + 1, modificadoEn: ctx.ahora }, error ? { estado: 'ERROR', error } : { estado: 'ENVIADO', enviadoEn: ctx.ahora }));
  ctx.tx.auditar(error ? 'PEDIDO_NO_ENVIADO' : 'PEDIDO_ENVIADO', 'Pedido', pedidoId, null, Object.assign({}, constancia, error ? { error } : null));
  return { estado: error ? 'ERROR' : 'ENVIADO', error };
}

/** Lo declara la persona: en WhatsApp siempre, y en un correo solo si quedó la duda. */
function marcarPedidoEnviado_(ctx, datos) {
  const p = pedidoPara_(ctx, datos.pedidoId, datos.version);
  if (['CONFIRMADO', 'ENVIANDO'].indexOf(p.estado) < 0) fallo_('El pedido no está esperando que se marque como enviado.');
  ctx.tx.actualizar('Pedidos', p.pedidoId, { estado: 'ENVIADO', enviadoEn: ctx.ahora, version: p.version + 1, modificadoEn: ctx.ahora });
  ctx.tx.auditar('PEDIDO_ENVIADO', 'Pedido', p.pedidoId, null, { numero: p.numero, canal: p.canal, destino: p.destino, marcadoAMano: true });
  return { estado: 'ENVIADO' };
}

function descartarPedido_(ctx, datos) {
  const p = pedidoPara_(ctx, datos.pedidoId, datos.version);
  if (['ENVIADO', 'DESCARTADO'].indexOf(p.estado) >= 0) fallo_('El pedido ya está cerrado.');
  if (p.estado !== 'PENDIENTE') exigir_(ctx, 'pedidos.confirmar');
  const antes = p.estado;
  ctx.tx.actualizar('Pedidos', p.pedidoId, { estado: 'DESCARTADO', version: p.version + 1, modificadoEn: ctx.ahora });
  ctx.tx.auditar('PEDIDO_DESCARTADO', 'Pedido', p.pedidoId, { estado: antes }, { numero: p.numero });
  return {};
}

// ===== Permisos.js =====
/**
 * Tres roles. El servidor es el único que decide; la interfaz solo oculta.
 *  - SUPER_ADMIN: no es una membresía. Es la cuenta de la propiedad PLATAFORMA_EMAIL. Todo, en todas las empresas, más la plataforma.
 *  - DUENO: gestión completa de su empresa. Sin auditoría, sin lista de empresas, sin alta de empresas (acciones de ámbito 'plataforma').
 *  - OPERADOR: tareas diarias. El dueño puede sumarle o quitarle permisos, salvo los SOLO_DUENO.
 */
const PERMISOS = {
  'productos.ver': 'Ver productos, precios y stock',
  'productos.editar': 'Crear y editar productos y categorías',
  'codigos.vincular': 'Vincular e imprimir códigos de barras',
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
  'ventas.importar': 'Importar ventas de otros sistemas (CSV)',
  'cobros.crear': 'Registrar cobros',
  'cobros.anular': 'Anular cobros',
  'ingresos.ver': 'Ver ingresos de mercadería, proveedores y sus costos',
  'ingresos.crear': 'Registrar ingresos, recepciones y proveedores',
  'ingresos.anular': 'Anular ingresos y pagos a proveedores',
  'pedidos.crear': 'Armar pedidos a proveedores (los confirma el dueño)',
  'pedidos.confirmar': 'Confirmar y enviar pedidos a proveedores',
  'proveedores.pagar': 'Registrar pagos a proveedores',
  'caja.ver': 'Ver movimientos de dinero',
  'caja.operar': 'Arquear y mover dinero entre medios',
  'caja.sobregirar': 'Registrar egresos sin saldo suficiente',
  'gastos.gestionar': 'Registrar, ver y anular gastos',
  'retiros.gestionar': 'Registrar, ver y anular aportes y retiros de socios',
  'kpis.ver': 'Ver indicadores y gráficos',
  'usuarios.administrar': 'Administrar usuarios y permisos',
  'config.administrar': 'Configurar la empresa'
};

/** No se pueden otorgar a un operador, aunque la planilla diga lo contrario. */
const SOLO_DUENO = ['stock.ajustar', 'pedidos.confirmar', 'usuarios.administrar', 'config.administrar'];

const ROLES = {
  DUENO: Object.keys(PERMISOS),
  OPERADOR: ['productos.ver', 'codigos.vincular', 'clientes.ver', 'clientes.editar', 'ventas.ver', 'ventas.crear', 'cobros.crear']
};

/** Hasta la 0.3.0 el dueño se guardaba como ADMINISTRADOR. */
function rolDe_(membresia) { return membresia.rol === 'ADMINISTRADOR' ? 'DUENO' : membresia.rol; }

function permisosDe_(membresia) {
  const rol = rolDe_(membresia);
  if (rol === 'DUENO') return ROLES.DUENO.slice();
  if (rol !== 'OPERADOR') return [];
  const extra = JSON.parse(membresia.permisosExtra || '[]');
  const quitados = JSON.parse(membresia.permisosQuitados || '[]');
  return Object.keys(PERMISOS).filter((p) => (ROLES.OPERADOR.indexOf(p) >= 0 || extra.indexOf(p) >= 0) && quitados.indexOf(p) < 0 && SOLO_DUENO.indexOf(p) < 0);
}

// ===== Productos.js =====
/** Productos, presentaciones, categorías, stock e importación. */
function accionesProductos_() {
  return {
    'productos.catalogo': { ambito: 'empresa', permiso: 'productos.ver', fn: catalogo_ },
    'productos.guardar': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: guardarProducto_ },
    'productos.revisarImportacion': { ambito: 'empresa', permiso: 'productos.editar', fn: (c, d) => sinCostos_(c, revisarImportacion_(c, d)) },
    'productos.importar': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: importarProductos_ },
    'productos.asignarProveedor': { ambito: 'empresa', permiso: 'productos.editar', escribe: true, fn: asignarProveedor_ },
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
  const codigos = {};
  ctx.db.filas('CodigosBarras').filter((c) => c.estado === 'ACTIVO').forEach((c) => {
    (codigos[c.productoId] = codigos[c.productoId] || []).push({ codigoId: c.codigoId, codigo: String(c.codigo), presentacionId: c.presentacionId, cantidad: c.cantidad, origen: c.origen });
  });
  const verCostos = ctx.puede('costos.ver');
  const verProveedores = ['productos.editar', 'pedidos.crear', 'ingresos.ver'].some(ctx.puede);
  return {
    proveedores: verProveedores ? ctx.db.filas('Proveedores').map((p) => ({ proveedorId: p.proveedorId, nombre: p.nombre, estado: p.estado })) : [],
    categorias: ctx.db.filas('Categorias'),
    promociones: ctx.db.filas('Promociones').filter((p) => promocionVigente_(ctx, p)).map(promocionPublica_),
    productos: ctx.db.filas('Productos').map((p) => {
      const s = ctx.db.porId('Stock', p.productoId);
      const repo = reposicion_(ctx, p);
      const r = Object.assign({}, p, {
        stock: s ? s.cantidad : 0, contado: !!s, repo, situacion: situacionStock_(s ? s.cantidad : 0, repo.punto), codigos: codigos[p.productoId] || [],
        presentaciones: presentaciones[p.productoId] || []
      });
      if (!verCostos) delete r.costo;
      if (!verProveedores) delete r.proveedorId;
      // Columnas en desuso de planillas anteriores a la 2.4.0.
      ['stockSeguridad', 'puntoReposicion', 'stockObjetivo'].forEach((k) => delete r[k]);
      return r;
    })
  };
}

/** punto: el de reposicion_, o null si no hay con qué calcularlo. */
function situacionStock_(cantidad, punto) {
  if (cantidad < 0) return 'NEGATIVO';
  if (punto !== null && cantidad <= punto) return 'CRITICO';
  return cantidad === 0 ? 'SIN_STOCK' : 'NORMAL';
}

function validarProducto_(ctx, d) {
  return {
    sku: texto_(d.sku, 'SKU', { max: 40 }),
    nombre: texto_(d.nombre, 'Nombre', { obligatorio: true, max: 120 }),
    descripcion: texto_(d.descripcion, 'Descripción', { max: 500 }),
    marca: texto_(d.marca, 'Marca', { max: 60 }),
    categoriaId: d.categoriaId ? (ctx.db.porId('Categorias', d.categoriaId) || fallo_('Categoría inexistente.')).categoriaId : null,
    unidadBase: elegir_(ctx, 'unidades', d.unidadBase, 'Unidad base').id,
    costo: numero_(d.costo, 'Costo', { min: 0, decimales: 4 }),
    precio: numero_(d.precio, 'Precio', { mayorQue: 0 }),
    stockMinimo: numero_(d.stockMinimo, 'Stock mínimo', { min: 0, decimales: 3 }),
    proveedorId: d.proveedorId ? (ctx.db.porId('Proveedores', d.proveedorId) || fallo_('Proveedor inexistente.')).proveedorId : null,
    kgPorUnidad: numero_(d.kgPorUnidad, 'Peso por unidad', { mayorQue: 0, decimales: 3 }),
    controlaVencimiento: d.controlaVencimiento === true ? true : null,
    revisar: texto_(d.revisar, 'A revisar', { max: 300 }),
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
  if (datos.codigoNuevo) vincular_(ctx, { codigo: datos.codigoNuevo, productoId });
  guardarPresentaciones_(ctx, productoId, lista_(datos.presentaciones || [], 'Presentaciones', 30));
  if (!ctx.tx.auditorias) fallo_('No hay cambios para guardar.');
  return { productoId };
}

/** Mismo proveedor para varios productos a la vez; sin proveedorId, los deja sin asignar. */
function asignarProveedor_(ctx, datos) {
  const prv = datos.proveedorId ? ctx.db.porId('Proveedores', datos.proveedorId) : null;
  if (datos.proveedorId && (!prv || prv.estado !== 'ACTIVO')) fallo_('El proveedor no existe o está inactivo.');
  const nuevo = prv ? prv.proveedorId : null;
  const antes = {};
  lista_(datos.productoIds, 'Productos', 300).forEach((id) => {
    const p = ctx.db.porId('Productos', id) || fallo_('Producto inexistente.');
    if (p.proveedorId === nuevo) return;
    const previo = p.proveedorId || 'sin proveedor';
    (antes[previo] = antes[previo] || []).push(p.productoId);
    ctx.tx.actualizar('Productos', p.productoId, { proveedorId: nuevo, version: p.version + 1, modificadoEn: ctx.ahora });
  });
  const cambiados = Object.keys(antes).reduce((a, k) => a + antes[k].length, 0);
  if (!cambiados) fallo_('No hay cambios para guardar.');
  ctx.tx.auditar('PROVEEDOR_ASIGNADO', 'Proveedor', nuevo || '-', antes, { proveedor: prv ? prv.nombre : null, productos: cambiados });
  return { cambiados };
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
 * m: { producto, tipo, cantidad, unidad, factor, cantidadBase (con signo), refTipo, refId, motivo, costoUnitario,
 *      sinLotes: el llamador ya resolvió los lotes }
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
  if (m.cantidadBase < 0 && m.producto.controlaVencimiento && !m.sinLotes) consumirLotes_(ctx, m.producto, -m.cantidadBase, m.refTipo, m.refId);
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

/** Unidad alternativa: vender o ingresar por pieza lo que se lleva por kg, y viceversa. El peso puede indicarse en cada operación. */
const ALTERNATIVA = 'alt';

/** Sin presentación = unidad base. */
function presentacionDe_(ctx, producto, presentacionId, pesoUnidad) {
  if (presentacionId === ALTERNATIVA) {
    const factor = equivalencia_(producto.unidadBase, numero_(pesoUnidad, 'Peso por unidad de ' + producto.nombre, { mayorQue: 0, decimales: 3 }) || producto.kgPorUnidad);
    if (!factor) fallo_('Indicá cuántos kg pesa cada unidad de ' + producto.nombre + '.');
    return {
      presentacionId: ALTERNATIVA, nombre: producto.unidadBase === 'kg' ? 'Unidad' : 'Kg', factor,
      precio: producto.precio === null ? null : redondear_(producto.precio * factor, 2)
    };
  }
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
  const dir = directorio_();
  dir.usuarios.filter(esPlataforma_).forEach((u) => { r[u.usuarioId] = NOMBRE_SUPER; });
  dir.membresias.filter((m) => m.empresaId === ctx.empresaId).forEach((m) => { r[m.usuarioId] = m.nombre; });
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

/** Celda "A revisar" con un guion: borra la nota. */
const BORRAR_NOTA = '-';

/**
 * Sin `actualizar`, lo que ya está cargado (mismo nombre y marca) se saltea. Con `actualizar`, se compara y se informa cada cambio;
 * una celda vacía conserva el valor vigente. "Nuevo nombre" y "Nueva marca" corrigen sin crear otro producto.
 */
function revisarImportacion_(ctx, datos) {
  const actualizar = datos.actualizar === true;
  const skus = {}, cargados = {}, codigos = {}, usados = {}, finales = {};
  const clave = (nombre, marca) => normalizar_(String(nombre || '').trim() + '|' + String(marca || '').trim());
  ctx.db.filas('Productos').forEach((p) => {
    if (p.sku) skus[normalizar_(p.sku)] = p.productoId;
    const k = clave(p.nombre, p.marca);
    (cargados[k] = cargados[k] || []).push(p);
  });
  ctx.db.filas('CodigosBarras').forEach((c) => { if (c.estado === 'ACTIVO') codigos[c.codigo] = c.productoId; });
  const cats = ctx.db.filas('Categorias');
  return lista_(datos.filas, 'Filas', 300).map((f, i) => {
    const r = { linea: i + 1, errores: [], advertencias: [], producto: null, presentacion: null, categoriaNueva: null, codigo: null, existente: false, productoId: null, version: null, cambios: [] };
    try {
      objeto_(f, 'Fila');
      const renombra = !!(f.nuevoNombre || f.nuevaMarca);
      if (renombra && !actualizar) fallo_('"Nuevo nombre" y "Nueva marca" necesitan la opción de actualizar los ya cargados.');
      const destino = clave(f.nuevoNombre || f.nombre, f.nuevaMarca || f.marca);
      // Repetir un archivo que renombra encuentra el producto por su nombre nuevo.
      const hallados = cargados[clave(f.nombre, f.marca)] || (renombra && cargados[destino]) || [];
      const previo = actualizar ? hallados[0] : null;
      if (actualizar && hallados.length > 1) fallo_('Hay ' + hallados.length + ' productos cargados con ese nombre y marca. Corregilos en Productos.');
      if (renombra && !previo) fallo_('No hay un producto cargado con ese nombre y marca para renombrar.');
      if (previo) {
        if (usados[previo.productoId]) fallo_('Producto repetido en el archivo.');
        usados[previo.productoId] = true;
        r.existente = true; r.productoId = previo.productoId; r.version = previo.version;
        if (f.version !== undefined && f.version !== previo.version) fallo_('Otra persona modificó este producto. Revisá de nuevo.');
      }
      const cat = texto_(f.categoria, 'Categoría', { max: 60 });
      const existente = cat && cats.find((c) => !c.padreId && normalizar_(c.nombre) === normalizar_(cat));
      // Si está en una subcategoría de la indicada, ya cumple: no se la saca de ahí.
      const actual = previo && previo.categoriaId && ctx.db.porId('Categorias', previo.categoriaId);
      const yaEsta = !!(cat && actual && (normalizar_(actual.nombre) === normalizar_(cat) || (existente && actual.padreId === existente.categoriaId)));
      if (cat && !existente && !yaEsta) r.categoriaNueva = cat;
      const unidad = normalizar_(f.unidad || (previo ? previo.unidadBase : 'unidad'));
      const u = ctx.config.unidades.find((x) => x.activo && (normalizar_(x.nombre) === unidad || x.id === unidad));
      if (!u) fallo_('Unidad desconocida: ' + f.unidad + '.');
      const nombrePrv = texto_(f.proveedor, 'Proveedor', { max: 120 });
      const prv = nombrePrv && ctx.db.filas('Proveedores').find((x) => normalizar_(x.nombre) === normalizar_(nombrePrv) && x.estado === 'ACTIVO');
      if (nombrePrv && !prv) fallo_('No hay un proveedor activo llamado ' + nombrePrv + '. Cargalo primero en Proveedores.');
      const dado = (v, k) => (v !== undefined && v !== null && v !== '' ? v : previo ? previo[k] : v);
      r.producto = validarProducto_(ctx, Object.assign({}, previo || {}, {
        sku: dado(f.sku, 'sku'), nombre: previo ? f.nuevoNombre || (renombra ? f.nombre : previo.nombre) : f.nombre, marca: dado(f.nuevaMarca || (previo ? null : f.marca), 'marca'),
        descripcion: dado(f.descripcion, 'descripcion'), unidadBase: u.id, precio: dado(f.precio, 'precio'), costo: dado(f.costo, 'costo'),
        kgPorUnidad: dado(f.kgPorUnidad, 'kgPorUnidad'), stockMinimo: dado(f.stockMinimo, 'stockMinimo'), proveedorId: prv ? prv.proveedorId : previo ? previo.proveedorId : null, revisar: f.revisar === BORRAR_NOTA ? null : dado(f.revisar, 'revisar'),
        categoriaId: existente && !yaEsta ? existente.categoriaId : previo ? previo.categoriaId : null
      }));
      const nombrePres = texto_(f.presentacion, 'Presentación', { max: 60 });
      const presPrevia = previo && nombrePres ? ctx.db.filas('Presentaciones').find((x) => x.productoId === previo.productoId && normalizar_(x.nombre) === normalizar_(nombrePres)) : null;
      if (f.presentacion || f.equivalencia) {
        const vacio = (v) => v === undefined || v === null || v === '';
        r.presentacion = {
          nombre: presPrevia ? presPrevia.nombre : texto_(f.presentacion, 'Presentación', { obligatorio: true, max: 60 }),
          factor: numero_(presPrevia && vacio(f.equivalencia) ? presPrevia.factor : f.equivalencia, 'Equivalencia', { obligatorio: true, mayorQue: 0, decimales: 3 }),
          precio: numero_(presPrevia && vacio(f.precioPresentacion) ? presPrevia.precio : f.precioPresentacion, 'Precio de la presentación', { mayorQue: 0 }),
          estado: presPrevia ? presPrevia.estado : 'ACTIVO'
        };
        if (presPrevia) r.presentacion.presentacionId = presPrevia.presentacionId;
      } else if (f.precioPresentacion) fallo_('Precio de presentación sin presentación ni equivalencia.');
      if (f.codigo) r.codigo = codigoValido_(f.codigo);
      const sku = normalizar_(r.producto.sku);
      const nom = clave(r.producto.nombre, r.producto.marca);
      // Repetir la importación no duplica ni pisa: lo que ya está cargado se saltea.
      if (!actualizar && cargados[nom]) { r.existente = true; return r; }
      if (r.codigo && codigos[r.codigo] && codigos[r.codigo] === r.productoId) r.codigo = null;
      if (r.codigo && codigos[r.codigo]) r.errores.push('Código de barras repetido.');
      if (r.codigo) codigos[r.codigo] = r.productoId || true;
      if (sku && skus[sku] && skus[sku] !== r.productoId) r.errores.push('SKU repetido.');
      if (finales[nom]) r.errores.push('Producto repetido (mismo nombre y marca).');
      else if (previo && (cargados[nom] || []).some((x) => x.productoId !== previo.productoId)) r.errores.push('Ya hay otro producto con el nombre y la marca nuevos.');
      if (sku) skus[sku] = r.productoId || true;
      finales[nom] = true;
      if (previo) compararImportacion_(ctx, r, previo, presPrevia);
      if (r.producto.precio === null && !(r.presentacion && r.presentacion.precio !== null) && !(previo && ctx.db.filas('Presentaciones').some((x) => x.productoId === previo.productoId && x.estado === 'ACTIVO' && x.precio !== null))) {
        r.advertencias.push('Sin precio: no podrá venderse hasta cargarlo.');
      }
    } catch (e) {
      if (!(e instanceof ErrorApp)) throw e;
      r.errores.push(e.message);
    }
    return r;
  });
}

/** Completa r.cambios con lo que se modificaría, para mostrarlo antes de confirmar. */
function compararImportacion_(ctx, r, previo, presPrevia) {
  const p = r.producto;
  const nombreCat = (id) => { const c = id && ctx.db.porId('Categorias', id); return c ? c.nombre : null; };
  const anotar = (campo, antes, despues) => { if (antes !== despues) r.cambios.push({ campo, antes, despues }); };
  if (p.costo !== previo.costo && !ctx.puede('costos.editar')) { p.costo = previo.costo; r.errores.push('No tenés permiso para cambiar costos.'); }
  if (p.unidadBase !== previo.unidadBase && ctx.db.porId('Stock', previo.productoId)) r.errores.push('La unidad base no puede cambiar: el producto ya tiene movimientos.');
  anotar('Nombre', previo.nombre, p.nombre);
  anotar('Marca', previo.marca, p.marca);
  anotar('Categoría', nombreCat(previo.categoriaId), r.categoriaNueva || nombreCat(p.categoriaId));
  anotar('SKU', previo.sku, p.sku);
  anotar('Unidad', previo.unidadBase, p.unidadBase);
  anotar('Precio', previo.precio, p.precio);
  anotar('Costo', previo.costo, p.costo);
  anotar('Kg por unidad', previo.kgPorUnidad, p.kgPorUnidad);
  anotar('Stock mínimo', previo.stockMinimo, p.stockMinimo);
  const nombrePrv = (id) => { const x = id && ctx.db.porId('Proveedores', id); return x ? x.nombre : null; };
  anotar('Proveedor', nombrePrv(previo.proveedorId), nombrePrv(p.proveedorId));
  anotar('Descripción', previo.descripcion, p.descripcion);
  anotar('A revisar', previo.revisar, p.revisar);
  if (r.codigo) anotar('Código de barras', null, r.codigo);
  if (r.presentacion && !presPrevia) anotar('Presentación nueva', null, r.presentacion.nombre + ' (' + r.presentacion.factor + ')');
  if (r.presentacion && presPrevia) anotar('Equivalencia de ' + presPrevia.nombre, presPrevia.factor, r.presentacion.factor);
  if (r.presentacion) anotar('Precio de ' + r.presentacion.nombre, presPrevia ? presPrevia.precio : null, r.presentacion.precio);
}

/** La revisión parte del producto vigente: quien no ve costos no los recibe por acá. */
function sinCostos_(ctx, revision) {
  if (!ctx.puede('costos.ver')) revision.forEach((r) => { if (r.producto && r.existente) delete r.producto.costo; });
  return revision;
}

function importarProductos_(ctx, datos) {
  const revision = revisarImportacion_(ctx, datos);
  const malas = revision.filter((r) => r.errores.length);
  if (!revision.length || malas.length) throw new ErrorApp('DATO_INVALIDO', 'La importación tiene filas con errores. No se importó nada.', sinCostos_(ctx, malas));
  const aCambiar = revision.filter((r) => r.cambios.length);
  // Solo se modifica lo que la persona vio en la revisión: hace falta la versión que se le mostró.
  if (aCambiar.some((r) => datos.filas[r.linea - 1].version === undefined)) fallo_('Revisá los cambios antes de actualizar.');
  const altas = revision.filter((r) => !r.existente);
  if (altas.some((r) => r.producto.precio !== null || (r.presentacion && r.presentacion.precio !== null)) || aCambiar.some((r) => r.cambios.some((c) => /^Precio/.test(c.campo)))) exigir_(ctx, 'precios.editar');
  if (altas.some((r) => r.producto.costo !== null)) exigir_(ctx, 'costos.editar');
  const nuevas = {};
  const aImportar = altas.concat(aCambiar);
  if (!aImportar.length) ctx.tx.auditar('IMPORTACION_SIN_CAMBIOS', 'Producto', '-', null, { yaCargados: revision.length });
  aImportar.forEach((r) => {
    if (r.categoriaNueva) {
      const k = normalizar_(r.categoriaNueva);
      if (!nuevas[k]) {
        nuevas[k] = nuevoId_('cat');
        ctx.tx.insertar('Categorias', { categoriaId: nuevas[k], nombre: r.categoriaNueva, estado: 'ACTIVO', creadoEn: ctx.ahora, modificadoEn: ctx.ahora });
      }
      r.producto.categoriaId = nuevas[k];
    }
    if (r.existente) {
      const previo = ctx.db.porId('Productos', r.productoId);
      const dif = diferencias_(Object.assign({}, previo), r.producto);
      ctx.tx.actualizar('Productos', r.productoId, Object.assign({ version: previo.version + 1, modificadoEn: ctx.ahora }, r.producto));
      if (dif) ctx.tx.auditar('PRODUCTO_MODIFICADO', 'Producto', r.productoId, dif.antes, dif.despues, 'Importación');
      if (r.codigo) vincular_(ctx, { codigo: r.codigo, productoId: r.productoId });
      if (r.presentacion) guardarPresentaciones_(ctx, r.productoId, [r.presentacion]);
      return;
    }
    const productoId = nuevoId_('pro');
    ctx.tx.insertar('Productos', Object.assign({ productoId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, r.producto));
    if (r.presentacion) {
      ctx.tx.insertar('Presentaciones', Object.assign({ presentacionId: nuevoId_('pre'), productoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, r.presentacion));
    }
    if (r.codigo) vincular_(ctx, { codigo: r.codigo, productoId });
    ctx.tx.auditar('PRODUCTO_IMPORTADO', 'Producto', productoId, null, Object.assign({}, r.producto, { presentacion: r.presentacion }));
  });
  return { importados: altas.length, actualizados: aCambiar.length, omitidos: revision.length - aImportar.length, categorias: Object.keys(nuevas).length };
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

// ===== Reposicion.js =====
/**
 * Reposición automática. La persona carga solo el stock mínimo; lo demás se calcula por producto con sus ventas:
 *  1. Ventas confirmadas (también las importadas) agrupadas por semana, hasta 26 semanas y sin contar el día en curso.
 *     Las semanas sin ventas valen cero. Se cuentan desde el primer movimiento del producto, y desde que la empresa registra ventas.
 *  2. Regresión lineal por mínimos cuadrados. La recta da la venta esperada; los residuos, cuánto suele apartarse la realidad.
 *  3. Punto de reposición = venta esperada durante la demora del proveedor + colchón.
 *     Stock objetivo = venta esperada durante la demora y los días que tiene que alcanzar el pedido (3 demoras, con un mínimo) + colchón.
 *     Colchón = lo mayor entre el stock mínimo y el margen estadístico (error de predicción al nivel de confianza elegido).
 *  4. Hasta 60 días corridos después del primer movimiento manda el stock mínimo: se repone al llegar a él y hasta el doble.
 *     Si falta, vale el mínimo general.
 *  5. Demora, cobertura y consumo diario se miden en días hábiles, 5 por semana.
 */
const SEMANAS_MAX = 26;
const SEMANAS_MIN = 8;
const DIAS_HISTORIAL = 60;
const DIAS_HABILES = 5;
const DEMORAS_POR_PEDIDO = 3;
const DIAS_ENTREGA = { min: 0, max: 120, decimales: 0 };
const DIAS_COBERTURA = { min: 1, max: 120, decimales: 0 };
const FACTOR_CONFIANZA = { 90: 1.2816, 95: 1.6449, 98: 2.0537 };

/** Recta ajustada a las ventas semanales y[0..n-1], con n >= 3: nivel medio, pendiente y desvío de los residuos. */
function ajustarVentas_(y) {
  const n = y.length;
  const media = y.reduce((a, v) => a + v, 0) / n;
  const centro = (n - 1) / 2;
  const sxx = (n * (n * n - 1)) / 12;
  const b = y.reduce((a, v, i) => a + (i - centro) * (v - media), 0) / sxx;
  const sse = y.reduce((a, v, i) => a + Math.pow(v - media - b * (i - centro), 2), 0);
  return { n, media: redondear_(media, 4), b: redondear_(b, 5), s: redondear_(Math.sqrt(sse / (n - 2)), 4) };
}

/** Venta esperada en los próximos `dias` hábiles y su desvío, incluida la incertidumbre de la propia recta. Una tendencia en baja se corta en cero. */
function pronosticar_(m, dias) {
  const h = dias / DIAS_HABILES;
  const inicio = m.media + m.b * (m.n / 2); // valor de la recta hoy, al terminar la última semana
  const fin = inicio + m.b * h;
  let total = ((inicio + fin) / 2) * h;
  if (inicio <= 0 && fin <= 0) total = 0;
  else if (fin < 0) total = (inicio * inicio) / (-2 * m.b);
  else if (inicio < 0) total = (fin * fin) / (2 * m.b);
  const lejos = (m.n + h) / 2;
  const sxx = (m.n * (m.n * m.n - 1)) / 12;
  return { venta: total, desvio: m.s * Math.sqrt(h + h * h * (1 / m.n + (lejos * lejos) / sxx)) };
}

/**
 * Punto de reposición y stock objetivo. calc: { venta, margen, ventaTotal, margenTotal } o null si falta historial.
 * Se comparte con el navegador, para probar un stock mínimo antes de guardarlo.
 */
function reposicionDe_(calc, minimo, general, entero) {
  const arriba = (n) => (entero ? Math.ceil(n - 1e-6) : Math.ceil(n * 10 - 1e-6) / 10) || 0;
  if (!calc) {
    const base = minimo !== null ? minimo : general;
    return { punto: base, objetivo: base === null ? null : redondear_(base * 2, 3) };
  }
  const punto = arriba(calc.venta + Math.max(minimo || 0, calc.margen));
  const objetivo = arriba(calc.ventaTotal + Math.max(minimo || 0, calc.margenTotal));
  return punto || minimo !== null ? { punto, objetivo } : { punto: null, objetivo: null };
}

/** Los litros y kilos admiten fracción; el resto se compra entero. */
function seFracciona_(unidadBase) { return unidadBase === 'kg' || unidadBase === 'litro'; }

function claveDemanda_(empresaId) { return 'DEMANDA_' + empresaId; }

/** Recta de cada producto. Cambia una vez por día, así que se guarda en caché; una venta anulada o importada la descarta. */
function demanda_(ctx) {
  if (ctx.demanda) return ctx.demanda;
  const cache = CacheService.getScriptCache();
  const marca = VERSION_APP + '|' + ctx.hoy;
  const guardada = cache.get(claveDemanda_(ctx.empresaId));
  if (guardada) {
    const g = JSON.parse(guardada);
    if (g.marca === marca) return (ctx.demanda = g.productos);
  }
  const ayer = sumarDias_(ctx.hoy, -1);
  const atras = {}, fechas = {};
  let primera = null;
  ctx.db.filas('Ventas').forEach((v) => {
    if (v.estado !== 'CONFIRMADA' || v.fecha > ayer) return;
    fechas[v.ventaId] = v.fecha;
    if (!primera || v.fecha < primera) primera = v.fecha;
    if (!(v.fecha in atras)) atras[v.fecha] = Math.floor(diasEntre_(v.fecha, ayer) / 7);
  });
  const ventas = {}, desde = {};
  ctx.db.filas('VentasDetalle').forEach((d) => {
    const f = fechas[d.ventaId];
    if (!f) return;
    if (!desde[d.productoId] || f < desde[d.productoId]) desde[d.productoId] = f;
    if (atras[f] >= SEMANAS_MAX) return;
    const s = ventas[d.productoId] = ventas[d.productoId] || {};
    s[atras[f]] = (s[atras[f]] || 0) + d.cantidadBase;
  });
  ctx.db.filas('MovStock').forEach((m) => { if (!desde[m.productoId] || m.fecha < desde[m.productoId]) desde[m.productoId] = m.fecha; });
  const productos = {};
  ctx.db.filas('Productos').forEach((p) => {
    if (!desde[p.productoId] || desde[p.productoId] > ayer) return;
    const dias = diasEntre_(desde[p.productoId], ctx.hoy);
    if (dias < DIAS_HISTORIAL || !primera) { productos[p.productoId] = { dias }; return; }
    const inicio = desde[p.productoId] < primera ? primera : desde[p.productoId];
    const n = Math.min(SEMANAS_MAX, Math.floor((diasEntre_(inicio, ayer) + 1) / 7));
    const y = [];
    for (let k = n - 1; k >= 0; k--) y.push((ventas[p.productoId] || {})[k] || 0);
    // Con la empresa recién empezando a registrar ventas, las semanas anteriores no son ventas en cero: son datos que faltan.
    productos[p.productoId] = n < SEMANAS_MIN ? { dias } : Object.assign({ dias }, ajustarVentas_(y));
  });
  const texto = JSON.stringify({ marca, productos });
  if (texto.length < 90000) cache.put(claveDemanda_(ctx.empresaId), texto, 21600);
  return (ctx.demanda = productos);
}

/** Tras confirmar una escritura: si tocó ventas de días anteriores, el historial guardado deja de valer. */
function revisarDemanda_(ctx) {
  const vieja = ctx.tx.altas.some((a) => a.tabla === 'Ventas' && a.fila.fecha < ctx.hoy) || Array.from(ctx.tx.cambios.values()).some((c) => c.tabla === 'Ventas');
  if (vieja) CacheService.getScriptCache().remove(claveDemanda_(ctx.empresaId));
}

/** Días hábiles que tarda un proveedor y para cuántos tiene que alcanzar cada pedido. Un viaje largo se compensa trayendo más. */
function plazos_(ctx, prv) {
  const c = ctx.config.reposicion;
  const propia = prv && prv.diasEntrega !== null && prv.diasEntrega !== undefined ? prv.diasEntrega : c.diasEntrega;
  // El stock se mira una vez por día: aun si se retira en el acto, pasa un día.
  const demora = Math.max(1, propia);
  return { demora, cobertura: Math.max(c.diasCobertura, DEMORAS_POR_PEDIDO * demora) };
}

/** Reposición de un producto: { punto, objetivo, calc, dias (desde el primer movimiento), semanas, diario, tendencia }. */
function reposicion_(ctx, p) {
  const prv = p.proveedorId ? ctx.db.porId('Proveedores', p.proveedorId) : null;
  const m = demanda_(ctx)[p.productoId] || { dias: 0 };
  let calc = null;
  if (m.media !== undefined) {
    const { demora, cobertura } = plazos_(ctx, prv);
    const z = FACTOR_CONFIANZA[ctx.config.reposicion.confianza];
    const corto = pronosticar_(m, demora), largo = pronosticar_(m, demora + cobertura);
    calc = { venta: redondear_(corto.venta, 3), margen: redondear_(z * corto.desvio, 3), ventaTotal: redondear_(largo.venta, 3), margenTotal: redondear_(z * largo.desvio, 3) };
  }
  const general = ctx.db.porId('Stock', p.productoId) ? ctx.config.inventario.umbralGeneral : null;
  const r = Object.assign(reposicionDe_(calc, p.stockMinimo, general, !seFracciona_(p.unidadBase)), { calc, dias: m.dias });
  if (calc) { r.semanas = m.n; r.diario = redondear_(m.media / DIAS_HABILES, 2); r.tendencia = redondear_(m.b / DIAS_HABILES, 3); }
  return r;
}

/* ---- Pedidos sugeridos ---- */

const DIAS_PEDIDO_VIGENTE = 30;

/**
 * Mercadería que ya se pidió y no llegó, en unidad base: lo pendiente de recibir en Ingresos y los pedidos sin descartar.
 * Un pedido enviado deja de contar cuando se registra un ingreso posterior con ese producto, o a los 30 días.
 */
function enCamino_(ctx) {
  const r = {};
  const sumar = (id, n) => { if (n > 0) r[id] = redondear_((r[id] || 0) + n, 3); };
  const ingresos = {}, ultimo = {};
  ctx.db.filas('Ingresos').forEach((i) => { if (i.estado === 'CONFIRMADO') ingresos[i.ingresoId] = i; });
  ctx.db.filas('IngresosDetalle').forEach((d) => {
    const i = ingresos[d.ingresoId];
    if (!i) return;
    if (!ultimo[d.productoId] || i.fechaHora > ultimo[d.productoId]) ultimo[d.productoId] = i.fechaHora;
    sumar(d.productoId, d.cantidadBase - d.recibidaBase - (d.canceladaBase || 0));
  });
  const limite = sumarDias_(ctx.hoy, -DIAS_PEDIDO_VIGENTE);
  const pedidos = {};
  ctx.db.filas('Pedidos').forEach((p) => { if (p.estado !== 'DESCARTADO' && !(p.estado === 'ENVIADO' && p.fecha < limite)) pedidos[p.pedidoId] = p; });
  ctx.db.filas('PedidosDetalle').forEach((d) => {
    const p = pedidos[d.pedidoId];
    if (!p || d.estado !== 'ACTIVO' || (p.estado === 'ENVIADO' && ultimo[d.productoId] >= p.enviadoEn)) return;
    sumar(d.productoId, d.cantidad * d.factor);
  });
  return r;
}

/** Cómo se compró la última vez; si nunca se compró, el pack más chico; si no tiene packs, la unidad base. */
function presentacionDeCompra_(ctx) {
  const ultima = {}, chica = {};
  ['PedidosDetalle', 'IngresosDetalle'].forEach((t) => ctx.db.filas(t).forEach((d) => { ultima[d.productoId] = d.presentacionId || ''; }));
  ctx.db.filas('Presentaciones').forEach((x) => {
    if (x.estado === 'ACTIVO' && x.factor > 1 && (!chica[x.productoId] || x.factor < chica[x.productoId].factor)) chica[x.productoId] = x;
  });
  return (p) => {
    const id = ultima[p.productoId];
    if (id === '' || id === ALTERNATIVA) return null;
    const x = id && ctx.db.porId('Presentaciones', id);
    return x && x.estado === 'ACTIVO' ? x : chica[p.productoId] || null;
  };
}

/**
 * Lo que hay que reponer, agrupado por proveedor. No guarda ni envía nada: es el borrador que la persona ajusta.
 * Si hay que ir a un proveedor, se suman sus otros productos que llegarían al punto de reposición antes de la mitad de lo que
 * cubre un pedido: así el viaje no es por un solo artículo ni hay que repetirlo a los pocos días.
 */
function sugerirPedidos_(ctx) {
  const camino = enCamino_(ctx);
  const compra = presentacionDeCompra_(ctx);
  const grupos = {}, sinProveedor = [];
  ctx.db.filas('Productos').filter((p) => p.estado === 'ACTIVO').forEach((p) => {
    const r = reposicion_(ctx, p);
    if (r.punto === null) return;
    const s = ctx.db.porId('Stock', p.productoId);
    // Un stock negativo es un error de registro, no mercadería que falte comprar.
    const disponible = redondear_(Math.max(0, s ? s.cantidad : 0) + (camino[p.productoId] || 0), 3);
    const falta = redondear_(r.objetivo - disponible, 3);
    const cerca = r.calc ? (r.calc.ventaTotal - r.calc.venta) / 2 : 0;
    const completa = disponible > r.punto;
    if (disponible > r.punto + cerca || !(falta > 0)) return;
    const x = compra(p);
    const cantidad = falta / (x ? x.factor : 1);
    const item = {
      productoId: p.productoId, nombre: p.nombre, marca: p.marca, stock: s ? s.cantidad : 0, contado: !!s, camino: camino[p.productoId] || 0, punto: r.punto, objetivo: r.objetivo,
      porVentas: !!r.calc, completa, falta, presentacionId: x ? x.presentacionId : null, cantidad: !x && seFracciona_(p.unidadBase) ? falta : Math.ceil(cantidad - 1e-6)
    };
    const prv = p.proveedorId ? ctx.db.porId('Proveedores', p.proveedorId) : null;
    if (prv && prv.estado === 'ACTIVO') (grupos[prv.proveedorId] = grupos[prv.proveedorId] || []).push(item);
    else if (!completa) sinProveedor.push(item);
  });
  const base = prepararPedido_(ctx);
  return { textos: base.textos, proveedores: base.proveedores.filter((p) => grupos[p.proveedorId] && grupos[p.proveedorId].some((i) => !i.completa))
    .map((p) => Object.assign({ items: grupos[p.proveedorId].sort((a, b) => a.completa - b.completa) }, plazos_(ctx, ctx.db.porId('Proveedores', p.proveedorId)), p)), sinProveedor };
}

// ===== Respaldos.js =====
/**
 * Respaldos. Cada uno es una copia completa de la planilla de la empresa (o de la central), verificada contra el original.
 * Se hacen con el bloqueo tomado, para que ninguna operación quede a mitad de camino en la copia.
 */
function accionesRespaldos_() {
  return {
    'plataforma.respaldos': { ambito: 'plataforma', fn: listarRespaldos_ },
    'plataforma.respaldar': { ambito: 'plataforma', fn: (c, d) => copiar_(c, d.empresaId ? String(d.empresaId) : null) },
    'plataforma.restaurar': { ambito: 'plataforma', escribe: true, base: 'central', fn: restaurar_ }
  };
}

/**
 * Para un activador diario (ver INSTALACION.md). Es pública porque los activadores no admiten funciones privadas; no devuelve nada y
 * hace a lo sumo un respaldo por planilla cada RESPALDO_DIAS (7 si no se define), así que llamarla de más no tiene efecto.
 */
function respaldar() {
  const inicio = Date.now();
  actualizarCentral_();
  const dias = Number(props_().getProperty('RESPALDO_DIAS')) || 7;
  const limite = new Date(inicio - dias * 86400000 + 3600000).toISOString();
  const db = dbCentral_();
  const hechos = db.filas('Respaldos').filter((r) => r.resultado === 'OK' && r.fechaHora > limite);
  const ctx = {
    ahora: new Date(inicio).toISOString(),
    usuario: db.filas('Usuarios').find(esPlataforma_) || { usuarioId: 'sistema', email: 'sistema' }
  };
  [null].concat(db.filas('Empresas').filter((e) => e.estado !== 'CREANDO').map((e) => e.empresaId)).forEach((id) => {
    // Lo que no entre en el tiempo permitido por Google queda para la ejecución siguiente.
    if (Date.now() - inicio > 240000 || hechos.some((r) => r.empresaId === id)) return;
    try { copiar_(ctx, id); } catch (e) { console.error('Respaldo de ' + (id || 'la central') + ': ' + e); }
  });
}

/** Cantidad de filas y huella del contenido de cada hoja. */
function huellaPlanilla_(ss, tablas) {
  const r = {};
  Object.keys(tablas).forEach((t) => {
    const hoja = ss.getSheetByName(t);
    if (!hoja) return; // planilla de una versión anterior, todavía sin esa hoja
    const v = hoja.getDataRange().getValues();
    r[t] = { filas: v.length - 1, huella: sha256_(JSON.stringify(v)) };
  });
  return r;
}

function copiar_(ctx, empresaId) { return conBloqueo_(() => copiarPlanilla_(ctx, empresaId, 'RUNO respaldo')); }

/** Quien llama ya tiene el bloqueo tomado. Deja constancia en Respaldos aunque falle. */
function copiarPlanilla_(ctx, empresaId, titulo) {
  const db = dbCentral_();
  const e = empresaId ? db.porId('Empresas', empresaId) : null;
  if (empresaId && (!e || !e.spreadsheetId)) throw new ErrorApp('NO_ENCONTRADO', 'La empresa no existe.');
  const tablas = e ? TABLAS_EMPRESA : TABLAS_CENTRAL;
  const origen = SpreadsheetApp.openById(e ? e.spreadsheetId : db.spreadsheetId);
  const nombre = titulo + ' · ' + (e ? e.nombre : 'Registro central') + ' · ' + ctx.ahora.slice(0, 16).replace('T', ' ') + ' UTC';
  let copiaId = null, detalle = null, filas = 0;
  try {
    const antes = huellaPlanilla_(origen, tablas);
    const copia = origen.copy(nombre);
    copiaId = copia.getId();
    const despues = huellaPlanilla_(copia, tablas);
    const distintas = Object.keys(antes).filter((t) => !despues[t] || antes[t].huella !== despues[t].huella);
    if (distintas.length) detalle = 'La copia difiere en ' + distintas.join(', ');
    filas = Object.keys(antes).reduce((a, t) => a + antes[t].filas, 0);
  } catch (err) {
    detalle = err instanceof ErrorApp ? err.message : 'No se pudo copiar la planilla.';
    console.error('Respaldo: ' + err);
  }
  const resultado = detalle ? 'ERROR' : 'OK';
  const tx = txSistema_(ctx, db, 'plataforma.respaldar');
  tx.meta.empresaId = empresaId;
  const respaldoId = nuevoId_('res');
  tx.insertar('Respaldos', { respaldoId, empresaId, nombre, spreadsheetId: copiaId, fechaHora: ctx.ahora, resultado, detalle, filas });
  tx.auditar('RESPALDO_' + resultado, 'Respaldo', respaldoId, null, { nombre, filas, detalle });
  tx.confirmar({});
  if (detalle) throw new ErrorApp('RESPALDO_FALLIDO', detalle);
  return { respaldoId, nombre, filas };
}

function listarRespaldos_() {
  const empresas = {};
  directorio_().empresas.forEach((e) => { empresas[e.empresaId] = e.nombre; });
  return dbCentral_().filas('Respaldos').slice(-100).reverse().map((r) => ({
    respaldoId: r.respaldoId, empresaId: r.empresaId, empresa: r.empresaId ? empresas[r.empresaId] : 'Registro central', fechaHora: r.fechaHora, resultado: r.resultado, detalle: r.detalle, filas: r.filas
  }));
}

/**
 * La empresa pasa a usar una copia nueva del respaldo. La planilla que estaba en uso no se toca ni se borra, y su identificador
 * queda en la auditoría: si la restauración fue un error, se puede volver atrás. El respaldo tampoco se modifica.
 */
function restaurar_(ctx, datos) {
  const db = ctx.tx.db;
  const r = db.porId('Respaldos', datos.respaldoId);
  if (!r || r.resultado !== 'OK' || !r.empresaId) throw new ErrorApp('NO_ENCONTRADO', 'Ese respaldo no se puede restaurar desde la aplicación.');
  const e = db.porId('Empresas', r.empresaId);
  const copia = SpreadsheetApp.openById(r.spreadsheetId).copy('RUNO · ' + e.nombre + ' (restaurada ' + ctx.ahora.slice(0, 10) + ')');
  asegurarEsquema_(copia, TABLAS_EMPRESA);
  SpreadsheetApp.flush();
  const problemas = verificarEsquema_(copia, TABLAS_EMPRESA);
  if (problemas.length) throw new ErrorApp('RESPALDO_FALLIDO', 'El respaldo tiene problemas y no se restauró: ' + problemas.slice(0, 5).join('; '));
  const dbCopia = new Db(copia.getId(), TABLAS_EMPRESA);
  const suma = {};
  dbCopia.filas('MovStock').forEach((m) => { suma[m.productoId] = redondear_((suma[m.productoId] || 0) + m.cantidadBase, 3); });
  const descuadres = dbCopia.filas('Stock').filter((s) => s.cantidad !== (suma[s.productoId] || 0)).length;
  const antes = e.spreadsheetId;
  revisarEstructura_(e.empresaId); // el respaldo puede ser de una versión anterior: se migra en la próxima solicitud
  ctx.tx.meta.empresaId = e.empresaId;
  ctx.tx.actualizar('Empresas', e.empresaId, { spreadsheetId: copia.getId(), modificadoEn: ctx.ahora });
  ctx.tx.auditar('EMPRESA_RESTAURADA', 'Empresa', e.empresaId, { spreadsheetId: antes }, { spreadsheetId: copia.getId(), respaldo: r.nombre });
  return { empresaId: e.empresaId, respaldo: r.nombre, descuadres };
}

// ===== Socios.js =====
/** Aportes y retiros de socios. Van aparte de los gastos operativos: no forman parte del resultado del negocio. */
function accionesSocios_() {
  const r = { ambito: 'empresa', permiso: 'retiros.gestionar' };
  const e = { escribe: true };
  return {
    'retiros.listar': Object.assign({}, r, { fn: listarRetiros_ }),
    'retiros.registrar': Object.assign({}, r, e, { fn: registrarRetiro_ }),
    'retiros.anular': Object.assign({}, r, e, { fn: (c, d) => anularEgreso_(c, d, 'Retiros', 'RETIRO') }),
    'aportes.listar': Object.assign({}, r, { fn: listarAportes_ }),
    'aportes.registrar': Object.assign({}, r, e, { fn: registrarAporte_ }),
    'aportes.anular': Object.assign({}, r, e, { fn: anularAporte_ })
  };
}

function registrarRetiro_(ctx, datos) {
  const retiroId = nuevoId_('ret');
  const socio = elegir_(ctx, 'socios', datos.socioId, 'Socio');
  const r = {
    fecha: fechaOperacion_(ctx, datos.fecha), socioId: socio.id, importe: importe_(datos.importe, 'Importe'),
    medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio de pago').id, nota: texto_(datos.nota, 'Nota')
  };
  controlarSaldo_(ctx, datos, [r]);
  ctx.tx.insertar('Retiros', Object.assign({ retiroId, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId }, r));
  moverDinero_(ctx, r.medioId, 'RETIRO', -r.importe, 'RETIRO', retiroId, socio.nombre, r.fecha);
  ctx.tx.auditar('RETIRO_REGISTRADO', 'Retiro', retiroId, null, r);
  return { retiroId };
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

/**
 * División libre: modo PORCENTAJE (suma 100, reparto exacto al centavo) o IMPORTE (suma el total).
 * partes: [{ socioId, valor }]; un socio en 0 no genera registro.
 */
function registrarAporte_(ctx, datos) {
  const total = importe_(datos.importe, 'Importe total');
  const modo = uno_(datos.modo, ['PORCENTAJE', 'IMPORTE'], 'Forma de dividir');
  const vistos = {};
  const partes = lista_(datos.partes, 'Socios', 20).map((p) => {
    const socio = elegir_(ctx, 'socios', objeto_(p, 'Socio').socioId, 'Socio');
    if (vistos[socio.id]) fallo_('Socio repetido: ' + socio.nombre + '.');
    vistos[socio.id] = true;
    return { socio, valor: numero_(p.valor, 'Parte de ' + socio.nombre, { obligatorio: true, min: 0, max: modo === 'PORCENTAJE' ? 100 : undefined }) };
  }).filter((p) => p.valor > 0);
  const suma = partes.reduce((a, p) => a + cent_(p.valor), 0);
  if (suma !== (modo === 'PORCENTAJE' ? 10000 : cent_(total))) {
    fallo_(modo === 'PORCENTAJE' ? 'Los porcentajes suman ' + pesos_(suma) + ' % y deben sumar 100 %.' : 'Las partes suman ' + moneda_(pesos_(suma)) + ' y el aporte es de ' + moneda_(total) + '.');
  }
  const importes = modo === 'IMPORTE' ? partes.map((p) => cent_(p.valor)) : repartir_(cent_(total), partes.map((p) => cent_(p.valor)));
  const grupoId = nuevoId_('apg');
  const comun = {
    grupoId, fecha: fechaOperacion_(ctx, datos.fecha), fechaHora: ctx.ahora, medioId: elegir_(ctx, 'mediosPago', datos.medioId, 'Medio').id,
    nota: texto_(datos.nota, 'Nota'), usuarioId: ctx.usuario.usuarioId, estado: 'CONFIRMADO', opId: ctx.tx.meta.opId
  };
  const detalle = partes.map((p, i) => {
    const importe = pesos_(importes[i]);
    if (!importe) return null;
    ctx.tx.insertar('Aportes', Object.assign({ aporteId: nuevoId_('apo'), socioId: p.socio.id, importe, porcentaje: redondear_((importe / total) * 100, 2) }, comun));
    moverDinero_(ctx, comun.medioId, 'APORTE', importe, 'APORTE', grupoId, p.socio.nombre, comun.fecha);
    return { socioId: p.socio.id, importe };
  }).filter(Boolean);
  ctx.tx.auditar('APORTE_REGISTRADO', 'Aporte', grupoId, null, { total, modo, medioId: comun.medioId, fecha: comun.fecha, partes: detalle }, comun.nota);
  return { grupoId, partes: detalle };
}

/** Anula el aporte completo, con todas sus partes. */
function anularAporte_(ctx, datos) {
  const motivo = texto_(datos.motivo, 'Motivo', { obligatorio: true });
  const filas = ctx.db.filas('Aportes').filter((a) => a.grupoId === datos.id);
  if (!filas.length) throw new ErrorApp('NO_ENCONTRADO', 'El aporte no existe.');
  if (filas.some((a) => a.estado !== 'CONFIRMADO')) throw new ErrorApp('YA_ANULADO', 'El aporte ya estaba anulado.');
  filas.forEach((a) => ctx.tx.actualizar('Aportes', a.aporteId, { estado: 'ANULADO', anuladaEn: ctx.ahora, anuladaPor: ctx.usuario.usuarioId, anulacionMotivo: motivo }));
  revertirDinero_(ctx, 'APORTE', datos.id);
  ctx.tx.auditar('APORTE_ANULADO', 'Aporte', datos.id, { estado: 'CONFIRMADO' }, { estado: 'ANULADO' }, motivo);
  return {};
}

function listarAportes_(ctx, datos) {
  const r = listarEgresos_(ctx, datos, 'Aportes');
  const todos = ctx.db.filas('Aportes');
  const periodo = filtrarFechas_(todos, datos);
  r.socios = ctx.config.socios.filter((s) => s.activo || todos.some((x) => x.socioId === s.id)).map((s) => ({
    socio: s.nombre, periodo: sumarVigentes_(periodo.filter((x) => x.socioId === s.id)), acumulado: sumarVigentes_(todos.filter((x) => x.socioId === s.id))
  }));
  return r;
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

/** Un mismo código puede leerse como UPC-A (12 dígitos) o EAN-13 con cero adelante. Se comparte con el navegador. */
function codigoNormal_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return /^0\d{12}$/.test(s) ? s.slice(1) : s;
}

/**
 * Operar un producto por kg en unidades sueltas, o al revés. kg = peso de una unidad.
 * Devuelve cuántas unidades base representa 1 de la unidad alternativa, o null si no corresponde o falta el peso.
 */
function equivalencia_(unidadBase, kg) {
  if (!(kg > 0)) return null;
  return unidadBase === 'kg' ? kg : unidadBase === 'unidad' ? redondear_(1 / kg, 6) : null;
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
  const tam = datos.todo === true ? 5000 : 50; // todo: exportaciones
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
    const pres = presentacionDe_(ctx, p, it.presentacionId, it.pesoUnidad);
    if (pres.precio === null) fallo_(p.nombre + ' no tiene precio cargado.');
    // Por unidad alternativa se calcula en unidad base: mismo precio por kg, mismas promociones y mismo precio especial.
    const alt = pres.presentacionId === ALTERNATIVA;
    const cantidadBase = redondear_(it.cantidad * pres.factor, 3);
    if (!cantidadBase) fallo_('La cantidad de ' + p.nombre + ' es demasiado chica.');
    const mismo = (x) => x.productoId === p.productoId && x.presentacionId === (alt ? null : pres.presentacionId);
    const especial = especiales.find(mismo);
    lineas.push({
      producto: p, pres, precio: alt ? p.precio : pres.precio, cantidad: alt ? cantidadBase : it.cantidad, cantidadVista: it.cantidad, cantidadBase, combo, manual: it.manual || null,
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
    agregar({ productoId: it.productoId, presentacionId: it.presentacionId, pesoUnidad: it.pesoUnidad, cantidad, manual }, null);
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
    return Object.assign({ producto: l.producto, pres: l.pres, cantidad: l.cantidadVista, cantidadBase: l.cantidadBase }, c);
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
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: 'CONFIRMADA', opId: ctx.tx.meta.opId,
    origen: 'RUNO', estado_fiscal: 'NO_FISCAL', reintentos_fiscales: 0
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
    (!datos.origen || v.origen === datos.origen) && (!q || normalizar_([v.numero, v.clienteNombre, v.comprobante_externo].join(' ')).indexOf(q) >= 0)).reverse();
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
  revertirVenta_(ctx, v, motivo);
  return { ventaId: v.ventaId };
}

/** Compensa stock, lotes, dinero y cuenta corriente. Una venta importada como solo registro no movió nada, así que no hay qué compensar. */
function revertirVenta_(ctx, v, motivo) {
  if (v.solo_registro) return;
  ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).forEach((d) => {
    moverStock_(ctx, {
      producto: ctx.db.porId('Productos', d.productoId), tipo: 'ANULACION_VENTA', cantidad: d.cantidad, unidad: d.presentacionNombre,
      factor: d.factor, cantidadBase: d.cantidadBase, refTipo: 'VENTA', refId: v.ventaId, motivo, costoUnitario: d.costoUnitario
    });
  });
  revertirLotes_(ctx, 'VENTA', v.ventaId);
  revertirDinero_(ctx, 'VENTA', v.ventaId);
  if (v.pendiente) moverCuenta_(ctx, v.clienteId, 'ANULACION_CARGO', -v.pendiente, 'VENTA', v.ventaId);
}

// ===== fiscalAdapter.js =====
/**
 * Preparación para facturación electrónica. HOY NO FACTURA: no tiene direcciones de red, credenciales ni certificados, y ningún
 * comprobante de RUNO es válido como factura. Ver docs/MIGRACION_ARCA.md.
 *
 * FiscalAdapter es el único punto que se reemplaza al contratar un proveedor. El resto del sistema solo conoce estos tres métodos
 * y las columnas fiscales de Ventas. Es un objeto y no funciones sueltas para que Apps Script no lo exponga al navegador.
 */
const ESTADOS_FISCALES = ['NO_FISCAL', 'PENDIENTE_ARCA', 'FACTURADO', 'RECHAZADO', 'OBSERVADO'];

const FiscalAdapter = {
  /**
   * Arma los datos neutros de una venta, sin formato de ningún proveedor, y lista lo que falta para poder facturarla.
   * No escribe ni envía nada. Rechaza las ventas de otros sistemas: ya se facturaron, o no, en su origen.
   */
  prepararComprobante(ctx, ventaId) {
    const v = ctx.db.porId('Ventas', ventaId);
    if (!v) throw new ErrorApp('NO_ENCONTRADO', 'La venta no existe.');
    if (v.origen !== 'RUNO') throw new ErrorApp('NO_FACTURABLE', 'La venta viene de otro sistema: facturarla desde RUNO la duplicaría.');
    if (v.estado !== 'CONFIRMADA') throw new ErrorApp('NO_FACTURABLE', 'La venta está anulada.');
    if (v.estado_fiscal === 'FACTURADO') throw new ErrorApp('NO_FACTURABLE', 'La venta ya está facturada.');
    const f = ctx.db.porId('Config_Fiscal_Futura', ctx.empresaId) || {};
    const faltantes = ['cuit_empresa', 'punto_venta_previsto', 'condicion_iva_prevista'].filter((k) => !f[k])
      // Datos que RUNO todavía no pide: se agregan al activar (ver la guía).
      .concat(['tipo_comprobante', 'condicion_iva_receptor', 'documento_receptor', 'alicuota_iva_por_producto']);
    return {
      ventaId: v.ventaId, idempotencia: 'RUNO-' + v.ventaId, fecha: v.fecha, moneda: ctx.config.regional.moneda, total: v.total,
      emisor: { cuit: f.cuit_empresa || null, puntoVenta: f.punto_venta_previsto || null, condicionIva: f.condicion_iva_prevista || null },
      receptor: { nombre: v.clienteNombre, documento: null, condicionIva: null },
      lineas: ctx.db.filas('VentasDetalle').filter((d) => d.ventaId === v.ventaId).map((d) => ({ descripcion: d.productoNombre, cantidad: d.cantidad, unidad: d.presentacionNombre, importe: d.neto, alicuotaIva: null })),
      listo: false, faltantes
    };
  },

  /** Punto de conexión con el intermediario. Sin proveedor configurado, siempre se niega y no cambia ningún estado. */
  enviarAProveedorFiscal() {
    throw new ErrorApp('FISCAL_NO_ACTIVO', 'La facturación electrónica no está activada. Los comprobantes de RUNO son internos y no válidos como factura.');
  },

  /** Estado guardado en RUNO. Con un proveedor activo, además lo consultaría afuera antes de responder. */
  consultarEstado(ctx, ventaId) {
    const v = ctx.db.porId('Ventas', ventaId);
    if (!v) throw new ErrorApp('NO_ENCONTRADO', 'La venta no existe.');
    return { estado: v.estado_fiscal, comprobante: v.cae_o_comprobante_fiscal, fecha: v.fecha_sync_fiscal, error: v.error_fiscal, reintentos: v.reintentos_fiscales };
  }
};

/* ---- Datos previstos: se guardan desde ahora, no activan nada ---- */

function accionesFiscal_() {
  const e = { ambito: 'empresa', permiso: 'config.administrar' };
  return { 'fiscal.leer': Object.assign({}, e, { fn: leerFiscal_ }), 'fiscal.guardar': Object.assign({ escribe: true }, e, { fn: guardarFiscal_ }) };
}

function leerFiscal_(ctx) { return ctx.db.porId('Config_Fiscal_Futura', ctx.empresaId) || { empresa_id: ctx.empresaId, modo_actual: 'SOLO_INTERNO' }; }

/** Dígito verificador de CUIT. */
function cuitValido_(c) {
  if (!/^\d{11}$/.test(c)) return false;
  const suma = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((a, p, i) => a + p * Number(c[i]), 0);
  return (11 - (suma % 11)) % 11 === Number(c[10]);
}

function guardarFiscal_(ctx, datos) {
  if (datos.modo_actual === 'API_ARCA_FUTURA') fallo_('La facturación por API todavía no está disponible.');
  const cuit = (texto_(datos.cuit_empresa, 'CUIT', { max: 20 }) || '').replace(/[\s.-]/g, '') || null;
  if (cuit && !cuitValido_(cuit)) fallo_('CUIT: el número no es válido.');
  const n = {
    modo_actual: uno_(datos.modo_actual, ['SOLO_INTERNO', 'IMPORTACION_CSV'], 'Modo actual'), cuit_empresa: cuit,
    punto_venta_previsto: numero_(datos.punto_venta_previsto, 'Punto de venta', { min: 1, max: 99998, decimales: 0 }),
    condicion_iva_prevista: datos.condicion_iva_prevista ? uno_(datos.condicion_iva_prevista, ['RESPONSABLE_INSCRIPTO', 'MONOTRIBUTO', 'EXENTO'], 'Condición frente al IVA') : null,
    notas_migracion: texto_(datos.notas_migracion, 'Notas', { max: 1000 })
  };
  const previo = ctx.db.porId('Config_Fiscal_Futura', ctx.empresaId);
  const dif = diferencias_(previo || {}, n) || fallo_('No hay cambios para guardar.');
  const fila = Object.assign({ actualizado_en: ctx.ahora }, n);
  if (previo) ctx.tx.actualizar('Config_Fiscal_Futura', ctx.empresaId, fila);
  else ctx.tx.insertar('Config_Fiscal_Futura', Object.assign({ empresa_id: ctx.empresaId }, fila));
  ctx.tx.auditar('CONFIG_FISCAL_MODIFICADA', 'Config', 'fiscal', dif.antes, dif.despues);
  return fila;
}
