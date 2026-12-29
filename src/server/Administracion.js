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
