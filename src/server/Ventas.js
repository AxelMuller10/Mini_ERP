/**
 * Ventas. Reglas de precio:
 *  1. El precio base sale siempre del maestro en el servidor (presentación con precio propio, o precio base × equivalencia).
 *  2. Cada línea admite un solo descuento (porcentaje o importe).
 *  3. Luego se aplica un descuento global porcentual, repartido entre líneas en proporción a su neto; la suma es exacta al centavo.
 *  4. El descuento total de cada línea contra su precio base no puede superar el máximo configurado sin permiso especial.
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

function calcularLineas_(ctx, items, globalPorc) {
  const lineas = lista_(items, 'Productos', 100).map((it) => {
    const p = ctx.db.porId('Productos', objeto_(it, 'Línea').productoId);
    if (!p || p.estado !== 'ACTIVO') fallo_('Hay un producto inexistente o inactivo.');
    const pres = presentacionDe_(ctx, p, it.presentacionId);
    if (pres.precio === null) fallo_(p.nombre + ' no tiene precio cargado.');
    const cantidad = numero_(it.cantidad, 'Cantidad de ' + p.nombre, { obligatorio: true, mayorQue: 0, decimales: 3, max: 1e6 });
    const bruto = Math.round(redondear_(cent_(pres.precio) * cantidad, 4));
    if (!bruto) fallo_('El importe de ' + p.nombre + ' es cero.');
    let dto = 0;
    const tipo = it.descuentoTipo ? uno_(it.descuentoTipo, ['PORCENTAJE', 'IMPORTE'], 'Tipo de descuento') : null;
    const valor = tipo ? numero_(it.descuentoValor, 'Descuento de ' + p.nombre, { obligatorio: true, min: 0 }) : null;
    if (tipo === 'PORCENTAJE') {
      if (valor > 100) fallo_('El descuento de ' + p.nombre + ' supera el 100 %.');
      dto = Math.round((bruto * valor) / 100);
    } else if (tipo === 'IMPORTE') {
      dto = cent_(valor);
      if (dto > bruto) fallo_('El descuento de ' + p.nombre + ' supera su importe.');
    }
    return { producto: p, pres, cantidad, cantidadBase: redondear_(cantidad * pres.factor, 3), bruto, tipo: dto ? tipo : null, valor: dto ? valor : null, dto };
  });
  if (!lineas.length) fallo_('Agregá al menos un producto.');
  const netos = lineas.map((l) => l.bruto - l.dto);
  const global = Math.round((netos.reduce((a, b) => a + b, 0) * globalPorc) / 100);
  repartir_(global, netos).forEach((g, i) => { lineas[i].global = g; lineas[i].neto = netos[i] - g; });
  return lineas;
}

function confirmarVenta_(ctx, datos) {
  const canal = elegir_(ctx, 'canales', datos.canalId, 'Canal de venta');
  const entrega = uno_(datos.entrega, ['RETIRO', 'REPARTO'], 'Modalidad de entrega');
  const cliente = datos.clienteId ? ctx.db.porId('Clientes', datos.clienteId) : null;
  if (datos.clienteId && (!cliente || cliente.estado !== 'ACTIVO')) fallo_('El cliente no existe o está inactivo.');
  const direccion = texto_(datos.direccionEntrega, 'Dirección de entrega') || (entrega === 'REPARTO' && cliente ? cliente.direccion : null);
  if (entrega === 'REPARTO' && !direccion) fallo_('Indicá la dirección de entrega.');

  const globalPorc = numero_(datos.descuentoGlobalPorc, 'Descuento global', { min: 0, max: 100 }) || 0;
  const lineas = calcularLineas_(ctx, datos.items, globalPorc);
  const suma = (k) => lineas.reduce((a, l) => a + l[k], 0);
  const total = suma('neto');

  // Se compara en centavos con un centavo de tolerancia por línea, por el redondeo del reparto.
  const max = ctx.config.ventas.descuentoMaxPorc;
  const excede = lineas.some((l) => l.dto + l.global > Math.ceil((l.bruto * max) / 100) + (max ? 1 : 0));
  if (excede && !ctx.puede('ventas.descuentoExtra')) {
    throw new ErrorApp('DESCUENTO_NO_AUTORIZADO', 'El descuento supera el máximo permitido (' + max + ' %).');
  }
  if (datos.totalEsperado !== pesos_(total)) {
    throw new ErrorApp('PRECIO_CAMBIADO', 'El total cambió a ' + moneda_(pesos_(total)) + ' porque se actualizaron precios. Revisá la venta.', { total: pesos_(total) });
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
  ctx.tx.insertar('Ventas', {
    ventaId, numero, fecha: ctx.hoy, fechaHora: ctx.ahora, usuarioId: ctx.usuario.usuarioId, usuarioNombre: nombre, canalId: canal.id,
    entrega, direccionEntrega: entrega === 'REPARTO' ? direccion : null, clienteId: cliente ? cliente.clienteId : null,
    clienteNombre: cliente ? cliente.nombre : texto_(datos.clienteNombre, 'Nombre del cliente', { max: 120 }) || 'Consumidor ocasional',
    bruto: pesos_(suma('bruto')), descuentoLineas: pesos_(suma('dto')), descuentoGlobalPorc: globalPorc, descuentoGlobal: pesos_(suma('global')),
    total: pesos_(total), cobrado: pesos_(cobrado), pendiente: pesos_(pendiente), descuentoAutorizadoPor: hayDescuento ? ctx.usuario.usuarioId : null,
    observaciones: texto_(datos.observaciones, 'Observaciones', { max: 500 }), estado: 'CONFIRMADA', sincEstado: 'NO_APLICA', opId: ctx.tx.meta.opId
  });
  lineas.forEach((l, i) => {
    ctx.tx.insertar('VentasDetalle', {
      detalleId: nuevoId_('vde'), ventaId, linea: i + 1, productoId: l.producto.productoId, sku: l.producto.sku, productoNombre: l.producto.nombre,
      presentacionId: l.pres.presentacionId, presentacionNombre: l.pres.nombre, factor: l.pres.factor, cantidad: l.cantidad,
      cantidadBase: l.cantidadBase, precioBase: l.pres.precio, descuentoTipo: l.tipo, descuentoValor: l.valor, descuentoLinea: pesos_(l.dto),
      descuentoGlobal: pesos_(l.global), neto: pesos_(l.neto), precioFinal: redondear_(pesos_(l.neto) / l.cantidad, 4), costoUnitario: l.producto.costo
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
      lineas: pesos_(suma('dto')), global: pesos_(suma('global')), porcentajeGlobal: globalPorc, fueraDeLimite: excede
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
