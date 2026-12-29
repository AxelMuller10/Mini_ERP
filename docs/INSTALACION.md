# Instalación

¿Ya tenés una versión anterior? Andá directo a [Actualizar](#actualizar).

Tiempo: una sola vez. Hacelo con la cuenta de Google que será **dueña de la plataforma**: todas las planillas quedan en su Drive.

## 1. Crear el proyecto

1. En <https://script.google.com>, **Nuevo proyecto**. Tiene que ser independiente, no creado desde una planilla: Google solo permite la redirección del ingreso en proyectos independientes.
2. **Configuración del proyecto** (engranaje): marcá *Mostrar el archivo de manifiesto "appsscript.json"*.
3. En el editor, reemplazá el contenido:
   - `Código.gs` por `dist/Codigo.gs`
   - `appsscript.json` por `dist/appsscript.json`
   - **+ → HTML**, nombre `index`, y pegá `dist/index.html`

Con clasp: copiá `.clasp.json.example` a `.clasp.json`, completá el id y ejecutá `clasp push`.

## 2. Inicializar

Elegí la función `instalar` y **Ejecutar**. Google pide autorización y avisa que la app no está verificada: es tu propio proyecto (*Configuración avanzada → Ir a…*). Crea la planilla del registro central. Se puede repetir sin duplicar nada.

Permisos que pide:

| Permiso | Para qué |
|---|---|
| `spreadsheets` | Crear y escribir las planillas de datos |
| `script.external_request` | Confirmar el ingreso con Google |
| `userinfo.email` | Reconocer al dueño del script |

## 3. Desplegar

**Implementar → Nueva implementación → Aplicación web**. Ejecutar como: **Yo**. Acceso: **Cualquier usuario con una cuenta de Google**. Copiá la URL que termina en `/exec`.

"Cualquier usuario" permite abrir la pantalla de ingreso; los datos solo se entregan a cuentas autorizadas.

## 4. Habilitar el ingreso con Google

Apps Script no informa quién es el visitante cuando usa una cuenta Gmail común, así que se usa el ingreso oficial de Google.

1. En <https://console.cloud.google.com> creá un proyecto.
2. **Google Auth Platform** (pantalla de consentimiento): tipo **Externo**, nombre de la app y correo de contacto. Permisos: solo `openid` y `email`. Después **Publicar app**.
3. **Clientes → Crear cliente → Aplicación web**. En *URI de redireccionamiento autorizados* pegá la URL `/exec` exacta.
4. En Apps Script, **Configuración del proyecto → Propiedades de la secuencia de comandos**, agregá:

| Propiedad | Valor |
|---|---|
| `WEBAPP_URL` | la URL `/exec` |
| `OAUTH_CLIENT_ID` | id de cliente |
| `OAUTH_CLIENT_SECRET` | secreto de cliente |

El secreto se carga solo ahí: nunca en el código, el repositorio ni un chat. Ejecutá `estadoInstalacion` para ver si falta algo.

## 5. Crear una empresa

1. Abrí la URL `/exec` con la cuenta dueña: aparecen **Plataforma** y **Auditoría**, que solo ve el Super Admin. Es la cuenta de la propiedad `PLATAFORMA_EMAIL`; `instalar` la completa con la tuya.
2. **Nueva empresa**: nombre, identificador (`los-millers`), y nombre y cuenta de Google del dueño.
3. Esa persona ingresa con su cuenta y desde **Usuarios** autoriza a otros dueños y a los operadores.

Para otro comercio, repetí este paso. Si el alta se corta, repetila con el mismo identificador: completa lo que falte. **Verificar y reparar** revisa la estructura sin tocar datos.

## 6. Puesta en marcha del comercio

1. **Configuración**: nombre de los socios, logo, colores, descuento máximo.
2. **Productos → Importar**: pegá la tabla ya revisada.
3. **Inventarios → Recuento**: cargá el conteo físico.
4. **Caja → Mover dinero**: cargá el saldo inicial de cada medio, para que el arqueo compare contra un número real.
5. **Productos**, filtro *A revisar*: validá los precios importados y vaciá ese campo en cada uno. Si son muchos, corregilos en un CSV e importalo con *Actualizar también los productos ya cargados*.

## 7. Verificar antes de usar datos reales

Con una empresa de prueba, y anotando el resultado de cada punto:

- [ ] Ingresar con una cuenta Gmail **distinta** de la dueña
- [ ] Una cuenta no autorizada recibe el rechazo
- [ ] Registrar una venta y ver las filas en la planilla
- [ ] Confirmar dos ventas a la vez desde dos dispositivos: numeración y stock correctos
- [ ] Imprimir un comprobante desde celular y computadora
- [ ] Escanear un código con el celular en Ventas y en Ingresos
- [ ] Imprimir una etiqueta y volver a leerla
- [ ] Un operador no ve Recuento, Auditoría ni Plataforma
- [ ] Hacer un respaldo desde Plataforma y ver la copia en Drive
- [ ] Cortar la conexión al confirmar, volver y reintentar: una sola venta

## Cámara, ícono y respaldo automático (opcional, una vez)

**Cámara.** Google no deja usar la cámara dentro de una página de Apps Script. RUNO la abre en una página auxiliar propia (`publico/escaner.html`), que solo lee códigos y no guarda ni conoce datos del comercio. Sin este paso, igual se puede sacar una foto del código, escribirlo o usar un lector USB.

1. En GitHub, repositorio **Settings → Pages**: *Deploy from a branch*, la rama donde está `publico/`, carpeta `/ (root)`. Con cuenta gratuita, Pages exige que el repositorio sea público.
2. En Apps Script, **Propiedades de la secuencia de comandos**, agregá `RECURSOS_URL` = `https://TU-USUARIO.github.io/TU-REPOSITORIO/publico/`, con la barra final. También activa el ícono de la pestaña.

**Respaldo automático.** En Apps Script, **Activadores → Añadir activador**: función `respaldar`, basado en tiempo, temporizador diario, de madrugada. Copia cada planilla cada 7 días; se cambia con la propiedad `RESPALDO_DIAS`. Las copias quedan en tu Drive y no se borran solas.

## Actualizar

Se puede pasar a la 2.2.0 desde cualquier versión anterior y conserva todos los datos. Antes de tocar la planilla de cada empresa, RUNO la copia en tu Drive (*RUNO antes de la 2.2.0 · …*) y la compara con el original. Si la copia falla, no modifica nada y lo avisa. De la 2.1.0 a la 2.2.0 no cambia la estructura: alcanza con los pasos 1 y 3.

1. Reemplazá el contenido de `Código.gs`, `index.html` y `appsscript.json` por los de `dist/`.
2. Ejecutá `instalar`: completa la central y todas las empresas, convierte los datos que haga falta y muestra qué cambió, empezando por el respaldo previo. Repetirla no tiene efecto. Si te olvidás, la aplicación se completa sola la primera vez que alguien entra, y esa carga tarda más.
3. **Implementar → Administrar implementaciones → Editar → Nueva versión**. No crees otra implementación: cambiaría la URL y dejaría de funcionar el ingreso.

## Mantenimiento

- **No compartas las planillas** con empleados: quien las abre se saltea permisos y auditoría.
- No las edites ni ordenes a mano.
- Errores: en Apps Script, **Ejecuciones**. El usuario ve un código corto que aparece ahí.
- **Respaldo manual**: Plataforma → *Respaldar*. Cada copia se compara hoja por hoja con el original.
- **Restaurar una empresa**: Plataforma → Respaldos → *Restaurar*. Pone en uso una copia del respaldo, comprueba su estructura y que el stock coincida con los movimientos, y conserva la planilla anterior (su id queda en Auditoría).
- **Restaurar la central**: no se hace desde la aplicación. Abrí la copia en Drive y poné su id en la propiedad `CENTRAL_ID`.
