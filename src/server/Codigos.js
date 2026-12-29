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
