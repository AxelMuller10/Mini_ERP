# Esquema de datos (versión 3)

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

Maestro. `costo` y `precio` son por unidad base; vacío = pendiente de cargar. `kgPorUnidad` permite operar por pieza lo que se lleva por kg y al revés. `revisar` = motivo por el que falta validarlo. `codigoBarras` quedó de la 0.3.0: hoy se usa CodigosBarras.

`productoId` · `sku` · `nombre` · `descripcion` · `marca` · `categoriaId` · `unidadBase` · `costo` · `precio` · `stockMinimo` · `stockSeguridad` · `puntoReposicion` · `stockObjetivo` · `codigoBarras` · `ubicacion` · `estado` · `version` · `creadoEn` · `modificadoEn` · `kgPorUnidad` · `controlaVencimiento` · `revisar`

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

Proveedores registrados.

`proveedorId` · `nombre` · `cuit` · `telefono` · `email` · `direccion` · `observaciones` · `estado` · `version` · `creadoEn` · `modificadoEn`

### MovProveedores

Cuenta de cada proveedor; positivo aumenta lo que se le debe.

`movProveedorId` · `fecha` · `fechaHora` · `proveedorId` · `tipo` · `importe` · `refTipo` · `refId` · `detalle` · `usuarioId` · `opId`

### Ingresos

Cabecera de compra. `recepcion`: PENDIENTE, PARCIAL, COMPLETA o CERRADA (con faltantes).

`ingresoId` · `numero` · `fecha` · `fechaHora` · `usuarioId` · `usuarioNombre` · `proveedorId` · `proveedorNombre` · `comprobante` · `subtotal` · `descuento` · `adicionales` · `adicionalesDetalle` · `distribucion` · `total` · `pagado` · `pendiente` · `recepcion` · `observaciones` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### IngresosDetalle

Líneas. `costoFinalBase` = (importe − descuento + adicional) ÷ cantidad en unidad base.

`detalleId` · `ingresoId` · `linea` · `productoId` · `productoNombre` · `presentacionId` · `presentacionNombre` · `factor` · `cantidad` · `cantidadBase` · `recibidaBase` · `canceladaBase` · `costoUnitario` · `importe` · `descuento` · `adicional` · `costoFinalBase`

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

Cabecera. `cobrado` y `pendiente` son los del momento de la venta. Las columnas `comprobanteExternoId` a `sincError` están reservadas para facturación externa.

`ventaId` · `numero` · `fecha` · `fechaHora` · `usuarioId` · `usuarioNombre` · `canalId` · `entrega` · `direccionEntrega` · `clienteId` · `clienteNombre` · `bruto` · `descuentoLineas` · `descuentoGlobalPorc` · `descuentoGlobal` · `total` · `cobrado` · `pendiente` · `descuentoAutorizadoPor` · `observaciones` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `comprobanteExternoId` · `sistemaExterno` · `sincEstado` · `sincFecha` · `sincError` · `opId`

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

Gastos operativos.

`gastoId` · `fecha` · `fechaHora` · `categoriaId` · `concepto` · `importe` · `medioId` · `observaciones` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### Retiros

Retiros de socios, separados de los gastos.

`retiroId` · `fecha` · `fechaHora` · `socioId` · `importe` · `medioId` · `nota` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### Aportes

Una fila por socio; `grupoId` une las partes de un mismo aporte.

`aporteId` · `grupoId` · `fecha` · `fechaHora` · `socioId` · `importe` · `porcentaje` · `medioId` · `nota` · `usuarioId` · `estado` · `anuladaEn` · `anuladaPor` · `anulacionMotivo` · `opId`

### Operaciones

Marca de idempotencia: una fila por escritura confirmada, con su resultado.

`opId` · `accion` · `usuarioId` · `huella` · `resultado` · `fechaHora`

### Auditoria

Quién hizo qué, con valores anteriores y posteriores. La escribe solo el servidor.

`auditoriaId` · `fechaHora` · `empresaId` · `usuarioId` · `usuarioEmail` · `accion` · `entidad` · `entidadId` · `antes` · `despues` · `motivo` · `resultado` · `opId`

### Esquema

Versión de la estructura.

`clave` · `valor` · `modificadoEn`
