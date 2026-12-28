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
