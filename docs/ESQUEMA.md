# Esquema de datos (versión 6)

Generado con `npm run esquema`. La primera columna de cada hoja es su identificador.

Convenciones: fechas comerciales `AAAA-MM-DD` en la zona de la empresa; `fechaHora` en ISO UTC; importes en pesos con hasta 2 decimales (se calculan en centavos); cantidades con hasta 3 decimales. Celda vacía = dato no informado, nunca cero.

No ordenar, filtrar destructivamente ni editar a mano las hojas: el sistema valida saldos y numeraciones que una edición manual rompería.

## Planilla central

### Empresas

Comercios registrados y la planilla de cada uno. `estado`: CREANDO, ACTIVA, INACTIVA.

`empresaId` · `slug` · `nombre` · `spreadsheetId` · `estado` · `creadoEn` · `modificadoEn`

### Usuarios

Personas. `googleSub` es el identificador permanente de su cuenta de Google.

`usuarioId` · `email` · `googleSub` · `estado` · `creadoEn` · `modificadoEn`

### Membresias

Qué usuario accede a qué empresa, con qué rol y qué permisos sumados o quitados.

`membresiaId` · `usuarioId` · `empresaId` · `nombre` · `rol` · `permisosExtra` · `permisosQuitados` · `estado` · `creadoEn` · `modificadoEn`

### Sesiones

Sesiones emitidas. `sesionId` es el hash del token; el token nunca se guarda.

`sesionId` · `usuarioId` · `creadoEn` · `venceEn` · `revocadaEn`

### Respaldos

Copias hechas, con su verificación.

`respaldoId` · `empresaId` · `nombre` · `spreadsheetId` · `fechaHora` · `resultado` · `detalle` · `filas`

### Operaciones

Marca de idempotencia: una fila por escritura confirmada, con su resultado.

`opId` · `accion` · `usuarioId` · `huella` · `resultado` · `fechaHora`

### Auditoria

Quién hizo qué, con valores anteriores y posteriores. La escribe solo el servidor.

`auditoriaId` · `fechaHora` · `empresaId` · `usuarioId` · `usuarioEmail` · `accion` · `entidad` · `entidadId` · `antes` · `despues` · `motivo` · `resultado` · `opId`

### Esquema

Versión de la estructura.

`clave` · `valor` · `modificadoEn`

## Planilla de cada empresa

### Config

Parámetros de la empresa en JSON.

`clave` · `valor` · `modificadoEn` · `modificadoPor`

### Contadores

Última numeración de ventas, cobros, ingresos y códigos internos.

`contadorId` · `valor`

### Categorias

Categorías y subcategorías (`padreId`, un nivel).

`categoriaId` · `nombre` · `padreId` · `estado` · `creadoEn` · `modificadoEn`

### Productos

Maestro. `costo` y `precio` son por unidad base; vacío = pendiente de cargar. `kgPorUnidad` permite operar por pieza lo que se lleva por kg y al revés. `revisar` = motivo por el que falta validarlo. `codigoBarras` quedó de la 0.3.0: hoy se usa CodigosBarras. Las planillas anteriores a la 2.4.0 conservan `stockSeguridad`, `puntoReposicion` y `stockObjetivo`, sin uso: se calculan.

`productoId` · `sku` · `nombre` · `descripcion` · `marca` · `categoriaId` · `unidadBase` · `costo` · `precio` · `stockMinimo` · `codigoBarras` · `ubicacion` · `estado` · `version` · `creadoEn` · `modificadoEn` · `kgPorUnidad` · `controlaVencimiento` · `revisar` · `proveedorId`

### CodigosBarras

Uno a muchos por producto. Cada lectura suma `cantidad` × factor de la presentación. `origen`: FABRICANTE o INTERNO.

`codigoId` · `codigo` · `productoId` · `presentacionId` · `cantidad` · `origen` · `estado` · `creadoEn` · `modificadoEn`

### Presentaciones

Packs, cajas y bultos. `factor` = unidades base que contiene. `precio` vacío = precio base × factor.

`presentacionId` · `productoId` · `nombre` · `factor` · `precio` · `estado` · `creadoEn` · `modificadoEn`

### Stock

Saldo por producto, en unidad base. Siempre igual a la suma de MovStock.

`productoId` · `cantidad` · `modificadoEn`

### MovStock

Movimientos. `cantidadBase` lleva signo. No se modifica ni borra.

`movStockId` · `fecha` · `fechaHora` · `productoId` · `tipo` · `cantidad` · `unidad` · `factor` · `cantidadBase` · `stockPosterior` · `costoUnitario` · `refTipo` · `refId` · `motivo` · `usuarioId` · `opId`

### Lotes

Solo de productos con control de vencimiento. `saldo` en unidad base.

`loteId` · `productoId` · `codigo` · `vencimiento` · `cantidadInicial` · `saldo` · `ingresoId` · `creadoEn` · `modificadoEn`

### MovLotes

Entradas y salidas de cada lote, con signo.

`movLoteId` · `loteId` · `productoId` · `cantidad` · `refTipo` · `refId` · `fechaHora` · `opId`

### Proveedores

Proveedores registrados. `diasEntrega`: días hábiles de reposición; vacío = el valor general.

`proveedorId` · `nombre` · `cuit` · `telefono` · `email` · `direccion` · `observaciones` · `estado` · `version` · `creadoEn` · `modificadoEn` · `diasEntrega`

### MovProveedores

Cuenta de cada proveedor; positivo aumenta lo que se le debe.

`movProveedorId` · `fecha` · `fechaHora` · `proveedorId` · `tipo` · `importe` · `refTipo` · `refId` · `detalle` · `usuarioId` · `opId`

### Ingresos

Cabecera de compra. `recepcion`: PENDIENTE, PARCIAL, COMPLETA o CERRADA (con faltantes).

`ingresoId` · `numero` · `fecha` · `fechaHora` · `usuarioId` · `usuarioNombre` · `proveedorId` · `proveedorNombre` · `comprobante` · `subtotal` · `descuento` · `adicionales` · `adicionalesDetalle` · `total` · `pagado` · `pendiente` · `recepcion` · `observaciones` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### IngresosDetalle

Líneas. `costoFinalBase` = (importe − descuento) ÷ cantidad en unidad base.

`detalleId` · `ingresoId` · `linea` · `productoId` · `productoNombre` · `presentacionId` · `presentacionNombre` · `factor` · `cantidad` · `cantidadBase` · `recibidaBase` · `canceladaBase` · `costoUnitario` · `importe` · `descuento` · `costoFinalBase`

### Pedidos

Pedido a un proveedor. No mueve stock ni dinero. `estado`: PENDIENTE, CONFIRMADO (WhatsApp, falta enviarlo), ENVIANDO (correo con resultado incierto), ERROR, ENVIADO o DESCARTADO. `destino`, `asunto` y `mensaje`: lo que confirmó el dueño.

`pedidoId` · `numero` · `fecha` · `fechaHora` · `usuarioId` · `usuarioNombre` · `proveedorId` · `proveedorNombre` · `canal` · `introduccion` · `retiro` · `cierre` · `estado` · `error` · `destino` · `asunto` · `mensaje` · `confirmadoPor` · `confirmadoPorNombre` · `confirmadoEn` · `enviadoEn` · `version` · `modificadoEn` · `opId`

### PedidosDetalle

Productos del pedido. `estado`: ACTIVO o REEMPLAZADO (corregido antes de confirmar).

`detalleId` · `pedidoId` · `linea` · `productoId` · `productoNombre` · `marca` · `presentacionId` · `presentacionNombre` · `factor` · `cantidad` · `estado`

### Recepciones

Cada llegada de mercadería, con su lote.

`recepcionId` · `ingresoId` · `detalleId` · `productoId` · `cantidadBase` · `loteId` · `fecha` · `fechaHora` · `usuarioId` · `opId`

### Clientes

Clientes registrados. `limiteCredito` vacío = sin límite.

`clienteId` · `nombre` · `telefono` · `email` · `direccion` · `observaciones` · `limiteCredito` · `estado` · `version` · `creadoEn` · `modificadoEn`

### SaldosClientes

Saldo de cuenta corriente; positivo = debe.

`clienteId` · `saldo` · `modificadoEn`

### MovCuentaCorriente

Cargos y pagos con signo y saldo posterior.

`movCcId` · `fecha` · `fechaHora` · `clienteId` · `tipo` · `importe` · `saldoPosterior` · `refTipo` · `refId` · `usuarioId` · `opId`

### Ventas

Cabecera. `cobrado` y `pendiente` son los del momento de la venta. `origen`: RUNO, EXTERNO_CSV o API_EXTERNA. `estado_fiscal`: NO_FISCAL, PENDIENTE_ARCA, FACTURADO, RECHAZADO u OBSERVADO. `solo_registro`: importada sin mover stock ni dinero.

`ventaId` · `numero` · `fecha` · `fechaHora` · `usuarioId` · `usuarioNombre` · `canalId` · `entrega` · `direccionEntrega` · `clienteId` · `clienteNombre` · `bruto` · `descuentoLineas` · `descuentoGlobalPorc` · `descuentoGlobal` · `total` · `cobrado` · `pendiente` · `descuentoAutorizadoPor` · `observaciones` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId` · `origen` · `comprobante_externo` · `sistema_origen` · `hash_importacion` · `lote_importacion_id` · `estado_fiscal` · `cae_o_comprobante_fiscal` · `fecha_sync_fiscal` · `error_fiscal` · `reintentos_fiscales` · `solo_registro`

### VentasDetalle

Líneas con precio, descuentos y costo congelados. `neto` ya descuenta el global repartido.

`detalleId` · `ventaId` · `linea` · `productoId` · `sku` · `productoNombre` · `presentacionId` · `presentacionNombre` · `factor` · `cantidad` · `cantidadBase` · `precioBase` · `descuentoTipo` · `descuentoValor` · `descuentoLinea` · `descuentoGlobal` · `neto` · `precioFinal` · `costoUnitario` · `promocionId` · `descuentoNombre`

### Promociones

Por cantidad, segunda unidad y combos. `componentes`: JSON con los productos del combo.

`promocionId` · `nombre` · `tipo` · `productoId` · `presentacionId` · `cantidadMinima` · `porcentaje` · `componentes` · `precioCombo` · `desde` · `hasta` · `estado` · `version` · `creadoEn` · `modificadoEn`

### PreciosCliente

Precio especial por cliente, producto y presentación.

`precioClienteId` · `clienteId` · `productoId` · `presentacionId` · `precio` · `estado` · `creadoEn` · `modificadoEn`

### Cobros

Cobros de cuenta corriente.

`cobroId` · `numero` · `fecha` · `fechaHora` · `clienteId` · `total` · `observaciones` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### Pagos

Un registro por medio de pago de cada venta o cobro.

`pagoId` · `refTipo` · `refId` · `medioId` · `importe` · `fecha` · `fechaHora`

### MovDinero

Ingresos y egresos con signo, por medio de pago y con referencia a su origen.

`movDineroId` · `fecha` · `fechaHora` · `medioId` · `tipo` · `importe` · `refTipo` · `refId` · `detalle` · `usuarioId` · `opId`

### Arqueos

Comparación entre saldo esperado y contado, por medio.

`arqueoId` · `fecha` · `fechaHora` · `medioId` · `esperado` · `contado` · `diferencia` · `ajustado` · `observaciones` · `usuarioId` · `opId`

### Gastos

Gastos operativos. Con `refTipo` INGRESO es el flete u otro adicional de una compra: ya salió de la caja con ella.

`gastoId` · `fecha` · `fechaHora` · `categoriaId` · `concepto` · `importe` · `medioId` · `observaciones` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId` · `refTipo` · `refId`

### Retiros

Retiros de socios, separados de los gastos.

`retiroId` · `fecha` · `fechaHora` · `socioId` · `importe` · `medioId` · `nota` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### Aportes

Una fila por socio; `grupoId` une las partes de un mismo aporte.

`aporteId` · `grupoId` · `fecha` · `fechaHora` · `socioId` · `importe` · `porcentaje` · `medioId` · `nota` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### Importaciones_Ventas

Un lote por archivo. `total_filas` cuenta filas; `importadas`, `omitidas_duplicadas` y `con_error`, comprobantes. `estado`: PREVISUALIZADA, APLICADA, PARCIAL o ANULADA. `detalle_filas`: JSON con lo que no se importó y por qué.

`lote_id` · `empresa_id` · `fecha_hora` · `usuario` · `nombre_archivo` · `hash_archivo` · `total_filas` · `importadas` · `omitidas_duplicadas` · `con_error` · `estado` · `observaciones` · `sistema_origen` · `solo_registro` · `importe_total` · `detalle_filas` · `anulada_en` · `anulada_por` · `anulacion_motivo`

### Alias_Productos_Externos

Código o nombre de otro sistema y el producto que le corresponde. `factor_conversion` = unidades base por cada `unidad_externa`.

`alias_id` · `empresa_id` · `sistema_origen` · `codigo_o_nombre_externo` · `producto_id` · `factor_conversion` · `unidad_objetivo` · `actualizado_en` · `unidad_externa`

### Config_Fiscal_Futura

Datos previstos para facturar. No activan nada. `proveedor_api_fiscal` está vacío hasta contratar uno.

`empresa_id` · `modo_actual` · `cuit_empresa` · `punto_venta_previsto` · `condicion_iva_prevista` · `proveedor_api_fiscal` · `notas_migracion` · `actualizado_en`

### Operaciones

Marca de idempotencia: una fila por escritura confirmada, con su resultado.

`opId` · `accion` · `usuarioId` · `huella` · `resultado` · `fechaHora`

### Auditoria

Quién hizo qué, con valores anteriores y posteriores. La escribe solo el servidor.

`auditoriaId` · `fechaHora` · `empresaId` · `usuarioId` · `usuarioEmail` · `accion` · `entidad` · `entidadId` · `antes` · `despues` · `motivo` · `resultado` · `opId`

### Esquema

Versión de la estructura.

`clave` · `valor` · `modificadoEn`
