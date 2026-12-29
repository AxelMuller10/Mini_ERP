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
  const codigos = {};
  ctx.db.filas('CodigosBarras').filter((c) => c.estado === 'ACTIVO').forEach((c) => {
    (codigos[c.productoId] = codigos[c.productoId] || []).push({ codigoId: c.codigoId, codigo: String(c.codigo), presentacionId: c.presentacionId, cantidad: c.cantidad, origen: c.origen });
  });
  const verCostos = ctx.puede('costos.ver');
  return {
    categorias: ctx.db.filas('Categorias'),
    promociones: ctx.db.filas('Promociones').filter((p) => promocionVigente_(ctx, p)).map(promocionPublica_),
    productos: ctx.db.filas('Productos').map((p) => {
      const s = ctx.db.porId('Stock', p.productoId);
      const r = Object.assign({}, p, {
        stock: s ? s.cantidad : 0, contado: !!s, situacion: situacionStock_(p, s ? s.cantidad : 0, s ? ctx.config.inventario.umbralGeneral : null), codigos: codigos[p.productoId] || [],
        presentaciones: presentaciones[p.productoId] || []
      });
      if (!verCostos) delete r.costo;
      return r;
    })
  };
}

/** Umbral de alerta: punto de reposición; si falta, stock mínimo; si falta, el general de la empresa (solo productos ya contados). */
function situacionStock_(p, cantidad, general) {
  const umbral = p.puntoReposicion !== null ? p.puntoReposicion : p.stockMinimo !== null ? p.stockMinimo : general === undefined ? null : general;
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

function revisarImportacion_(ctx, filas) {
  const skus = {}, nombres = {}, cargados = {}, codigos = {};
  ctx.db.filas('Productos').forEach((p) => {
    if (p.sku) skus[normalizar_(p.sku)] = true;
    cargados[normalizar_(p.nombre + '|' + (p.marca || ''))] = true;
  });
  ctx.db.filas('CodigosBarras').forEach((c) => { if (c.estado === 'ACTIVO') codigos[c.codigo] = true; });
  const cats = ctx.db.filas('Categorias');
  return lista_(filas, 'Filas', 300).map((f, i) => {
    const r = { linea: i + 1, errores: [], advertencias: [], producto: null, presentacion: null, categoriaNueva: null, codigo: null, existente: false };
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
        kgPorUnidad: f.kgPorUnidad, revisar: f.revisar,
        categoriaId: existente ? existente.categoriaId : null
      });
      if (f.presentacion || f.equivalencia) {
        r.presentacion = {
          nombre: texto_(f.presentacion, 'Presentación', { obligatorio: true, max: 60 }),
          factor: numero_(f.equivalencia, 'Equivalencia', { obligatorio: true, mayorQue: 0, decimales: 3 }),
          precio: numero_(f.precioPresentacion, 'Precio de la presentación', { mayorQue: 0 }), estado: 'ACTIVO'
        };
      } else if (f.precioPresentacion) fallo_('Precio de presentación sin presentación ni equivalencia.');
      if (f.codigo) r.codigo = codigoValido_(f.codigo);
      const sku = normalizar_(r.producto.sku);
      const nom = normalizar_(r.producto.nombre + '|' + (r.producto.marca || ''));
      // Repetir la importación no duplica ni pisa: lo que ya está cargado se saltea.
      if (cargados[nom]) { r.existente = true; return r; }
      if (r.codigo && codigos[r.codigo]) r.errores.push('Código de barras repetido.');
      if (r.codigo) codigos[r.codigo] = true;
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
  const aImportar = revision.filter((r) => !r.existente);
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
    const productoId = nuevoId_('pro');
    ctx.tx.insertar('Productos', Object.assign({ productoId, version: 1, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, r.producto));
    if (r.presentacion) {
      ctx.tx.insertar('Presentaciones', Object.assign({ presentacionId: nuevoId_('pre'), productoId, creadoEn: ctx.ahora, modificadoEn: ctx.ahora }, r.presentacion));
    }
    if (r.codigo) vincular_(ctx, { codigo: r.codigo, productoId });
    ctx.tx.auditar('PRODUCTO_IMPORTADO', 'Producto', productoId, null, Object.assign({}, r.producto, { presentacion: r.presentacion }));
  });
  return { importados: aImportar.length, omitidos: revision.length - aImportar.length, categorias: Object.keys(nuevas).length };
}
