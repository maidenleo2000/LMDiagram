# LM Diagram

Editor básico de **diagramas de flujo** con estilo "dibujado a mano", inspirado en
[Excalidraw](https://excalidraw.com/). Funciona 100 % local en el navegador y
**abre y guarda archivos `.excalidraw`**, así que lo que hagas aquí se puede abrir
en excalidraw.com y al revés.

Es una app propia: no usa el paquete `@excalidraw/excalidraw` ni su marca, logo o
fuentes. Solo comparte el formato público de archivo. El trazo a mano lo dibuja
[Rough.js](https://roughjs.com/) (licencia MIT).

## Usarla (versión final)

Doble clic en **`LM Diagram.bat`**.

- Levanta un servidor local en `http://localhost:5178` (solo accesible desde tu PC)
  en una ventana minimizada, y abre la app en una **ventana propia de Microsoft Edge**
  (modo aplicación, sin barra de direcciones). Es la "versión de escritorio".
- **`LM Diagram (navegador).bat`** hace lo mismo pero abre una pestaña en tu
  navegador predeterminado.
- Para cerrar el servidor, cierra la ventana minimizada "LM Diagram - servidor".
- Si la app ya está abierta, volver a ejecutar el `.bat` solo abre otra ventana.
- **Sin Node.js** también funciona: abre `dist\index.html` directamente (el `.bat`
  lo hace solo si no encuentra Node).

> El guardado automático vive en el navegador y depende de la dirección. Por eso el
> puerto es fijo (5178): si abres `dist\index.html` como archivo, ese guardado
> automático es distinto del de `http://localhost:5178`. (Las versiones anteriores
> usaban `http://127.0.0.1:5178`; la primera vez que abras la nueva dirección, el
> dibujo guardado allí se trae solo).

**Instalarla como app (PWA):** con la app abierta en Edge o Chrome, el ícono de
instalar en la barra de direcciones, o menú `⋯` → *Aplicaciones* → *Instalar LM
Diagram*. Queda en el menú Inicio con su ícono, abre en su propia ventana y funciona
sin conexión. Instalada desde Vercel (ver abajo) no necesita el `.bat`. Una vez
instalada, Windows ofrece abrir los `.excalidraw` con LM Diagram (doble clic en el
archivo, o *Abrir con*).

## Publicarla en Vercel

El proyecto está listo para Vercel (`vercel.json`): build `npm run build`, carpeta
`dist`. Pasos:

1. Sube la carpeta a un repositorio de GitHub. `node_modules/`, `dist/` y los
   archivos `.env` ya están excluidos en `.gitignore`.
2. En Vercel: *Add New → Project* → importa el repositorio. Detecta Vite solo; no
   hace falta cambiar nada.
3. Cuando esté la nube (Supabase), carga sus variables en *Settings → Environment
   Variables* (ver `.env.example`).
4. Si usas Google Drive, agrega la dirección de Vercel (por ejemplo
   `https://lm-diagram.vercel.app`) en **Orígenes de JavaScript autorizados** de tu ID
   de cliente de Google, junto a `http://localhost:5178`.

Desde la dirección de Vercel se puede usar e instalar en cualquier PC (Windows, macOS,
Linux) con Chrome o Edge, y en Android. En iPhone/iPad: Safari → Compartir →
*Agregar a pantalla de inicio*. El guardado automático del navegador es por equipo:
para tener los mismos dibujos en todos lados hace falta la nube (Drive, o la cuenta
de Supabase cuando esté).

## Instalar y compilar desde el código

Requisitos: Node.js 20 o superior (probado con Node 24).

```bash
npm install
```

```bash
npm run build
```

Genera `dist\index.html`: un único archivo con todo el JS y CSS incrustado.

Otros comandos:

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Servidor de desarrollo con recarga automática (Vite). |
| `npm test` | Pruebas de importación/exportación `.excalidraw` y flechas vinculadas. |
| `npm start` | Igual que el `.bat`: sirve `dist` y abre la app. |
| `node serve.mjs --port 5179` | Servir en otro puerto si el 5178 está ocupado. |

## Cómo se usa

### Herramientas (barra superior)

| Herramienta | Tecla |
| --- | --- |
| Mano (mover el lienzo) | `H` |
| Seleccionar / mover / redimensionar | `V` o `1` |
| Rectángulo | `R` o `2` |
| Rombo | `D` o `3` |
| Elipse | `O` o `4` |
| Flecha | `A` o `5` |
| Línea | `L` o `6` |
| Lápiz (trazo libre) | `P` o `7` |
| Texto | `T` o `8` |
| Borrador | `E` o `0` |

### Hacer un diagrama de flujo

1. Dibuja las formas arrastrando (con `Mayús`, proporciones fijas).
2. **Texto dentro de una forma:** doble clic sobre ella (o selecciónala y pulsa
   `Enter`) y escribe. El texto se centra y ajusta solo; la forma crece si hace falta.
   `Esc` o un clic fuera terminan la edición.
3. **Flechas conectadas:** con la herramienta Flecha, arrastra desde una forma hasta
   otra. La forma de destino se resalta: al soltar, la flecha queda vinculada en ambos
   extremos y **sigue a las formas cuando las mueves o cambias de tamaño**.
   **Clic a clic** (como en Excalidraw): haz *clic* (sin arrastrar) donde empieza la
   flecha; la flecha sigue al mouse y cada clic agrega un punto (curvo si el tipo es
   *Curva*, en ángulo si es *Recta*). Termina al hacer clic sobre otra forma (queda
   conectada), con doble clic, `Esc` o `Enter`. También sirve para líneas.
4. **Etiqueta en una flecha** ("Sí", "No"…): doble clic sobre la flecha.
5. **Elegir dónde se conecta:** al empezar o terminar la flecha (o después,
   arrastrando la punta de una flecha seleccionada), suéltala **cerca del borde, en
   el lugar que quieras**: aparece un punto violeta y la flecha queda anclada ahí,
   aunque muevas la forma. Si la sueltas en el **centro** de la forma, se acomoda sola
   apuntando a la otra punta. Arrastrando una punta a otra forma se reconecta; si
   mueves la flecha sola, se suelta de las formas.
6. **Tipo de flecha** (panel izquierdo, con la herramienta Flecha o una flecha
   seleccionada): **Recta**, **Curva** o **Codo**. En **Codo** la flecha va solo con
   tramos horizontales y verticales: sale del lado de la forma que mira al destino y
   entra por el lado que mira al origen, y se vuelve a acomodar sola al mover las
   formas (como las flechas "elbow" de Excalidraw). Se puede cambiar el tipo de una
   flecha ya dibujada.
7. **Curvar una flecha o línea:** selecciónala y arrastra el punto pequeño (violeta)
   que aparece en el medio de cada tramo. Se agrega un punto y la flecha se curva
   pasando por él; puedes repetirlo para curvas en S. Arrastra los puntos blancos
   para ajustar la curva y haz **doble clic** en un punto intermedio para quitarlo.
   Con *Bordes* en "rectas" el quiebre queda en ángulo en vez de curvo. Una flecha
   curva sigue conectada: al mover las formas, sus extremos se reajustan.

### Edición

- Panel izquierdo (aparece al seleccionar o elegir herramienta): color de trazo y de
  fondo, relleno (rayado, cuadriculado, sólido), grosor, trazo continuo/discontinuo/
  punteado, nivel de "dibujado a mano", esquinas, puntas de flecha, tamaño, fuente y
  alineación del texto, opacidad, capas, duplicar y borrar.
- `Ctrl+Z` deshacer · `Ctrl+Y` o `Ctrl+Mayús+Z` rehacer
- `Ctrl+D` duplicar · `Supr` borrar · `Ctrl+A` seleccionar todo
- `Ctrl+C` / `Ctrl+X` / `Ctrl+V` copiar, cortar, pegar (el portapapeles usa el formato
  de Excalidraw: puedes pegar en excalidraw.com y viceversa)
- `Ctrl+G` agrupar · `Ctrl+Mayús+G` desagrupar
- Flechas del teclado: mover 1 px (con `Mayús`, 10 px)
- `Mayús` + clic: agregar o quitar de la selección; arrastrar en vacío: selección por área

### Vista

- Rueda: desplazar · `Ctrl` + rueda: zoom · `Espacio` + arrastrar o botón central: mover el lienzo
- `Ctrl` `+` / `-` / `0`: zoom · `Mayús+1`: ajustar al contenido · `?`: ayuda

### Archivos (menú ☰)

- **Guardado automático:** todo cambio se guarda en el navegador; al volver a abrir
  la app sigue donde la dejaste.
- **Abrir…** (`Ctrl+O`) o arrastrar un `.excalidraw` a la ventana.
- **Guardar** (`Ctrl+S`) / **Guardar como…** (`Ctrl+Mayús+S`): archivo `.excalidraw`.
  En Edge/Chrome se guarda sobre el mismo archivo; en otros navegadores, se descarga.
- **Exportar PNG** (resolución ×2) y **Exportar SVG**.
- **Exportar draw.io**: archivo `.drawio` para abrir y seguir editando en
  [draw.io / diagrams.net](https://app.diagrams.net) (*Archivo → Abrir desde → Este
  dispositivo*, o arrastrarlo a la ventana). Las formas, textos, colores, flechas
  conectadas (con sus puntos de conexión), curvas y flechas en codo pasan como
  elementos editables, con el modo boceto de draw.io para el estilo a mano. El trazo
  libre y las imágenes pasan como imágenes.
- **Nuevo dibujo** vacía el lienzo (`Ctrl+Z` lo recupera).

## Nube: tu cuenta con carpetas (Supabase)

Botón de carpeta (arriba a la izquierda) → pestaña **☁ Mi cuenta** →
**Iniciar sesión o crear cuenta** (email y contraseña).

- **Árbol de carpetas y subcarpetas** propio de cada usuario. Al pasar el mouse por
  una carpeta: **+📄** diagrama nuevo, **+📁** subcarpeta, **⤒** guardar ahí el dibujo
  actual, **✎** renombrar, **🗑** papelera. En un diagrama: **✎**, **⬇** descargar
  `.excalidraw`, **🗑**. **Arrastra** diagramas y carpetas para moverlos (soltando sobre
  "Mi cuenta" van a la carpeta principal).
- **Un clic abre un diagrama.** Se guarda solo en tu cuenta un segundo después de
  cada cambio (indicador "Nube ✓").
- **Sincronizado entre equipos:** si tienes el mismo diagrama abierto en dos equipos,
  los cambios de uno aparecen en el otro. Si los dos editan a la vez, se combinan
  elemento por elemento (si los dos tocaron el mismo elemento, gana el último cambio).
- **Sin conexión** se sigue dibujando: los cambios quedan en el navegador y se suben
  al volver la conexión.
- **Papelera:** lo borrado se puede restaurar (↺) o borrar para siempre (✕).
- La sesión queda abierta en cada equipo hasta que pulses **Salir**.
- Cada usuario ve solo lo suyo (reglas de seguridad de la base de datos).

### Configuración de Supabase (una sola vez)

1. **Tablas:** en Supabase → **SQL Editor** → *New query* → pega todo
   `supabase/schema.sql` → **Run**. Se puede volver a ejecutar sin perder datos.
2. **Direcciones permitidas:** **Authentication → URL Configuration**:
   - **Site URL**: la dirección de Vercel (por ejemplo `https://lm-diagram.vercel.app`).
   - **Redirect URLs**: agrega `http://localhost:5178/**` y
     `https://lm-diagram.vercel.app/**` (con tu dirección real). Son las direcciones a
     las que vuelven los emails de confirmación y de cambio de contraseña.
3. **Confirmación de email** (*Authentication → Sign In / Providers → Email →
   Confirm email*): si está activa, al crear la cuenta llega un email para
   confirmarla. El correo incluido en Supabase manda pocos emails por hora; para uso
   personal puedes desactivarla, o configurar un SMTP propio.
4. **Variables:** `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` (la clave pública
   *anon* o *publishable*). En tu PC van en `.env.local` (no se sube a Git); en Vercel,
   en *Settings → Environment Variables*, y después *Redeploy*. Nunca uses la clave
   secreta (*service_role* / *secret*).

**Límites del plan gratis de Supabase** (aprox., verificar en su web): 500 MB de base
de datos y el proyecto se pausa tras una semana sin uso (se reactiva desde su panel
sin perder nada). Los diagramas con imágenes ocupan bastante más que los de solo
formas y texto.

## Biblioteca: carpetas de la PC

Botón de carpeta (arriba a la izquierda, junto al menú) → **Abrir carpeta de la PC**.

- Muestra el **árbol de carpetas y subcarpetas** con sus dibujos `.excalidraw`
  (las carpetas ocultas y `node_modules` se saltean). Clic en una carpeta para
  abrirla o cerrarla; **un clic en un dibujo lo abre**.
- El dibujo abierto **se guarda solo en su archivo** (indicador "PC ✓" junto al
  nombre); antes de pasar a otro se guarda el actual. `Ctrl+S` guarda al instante.
  No se sube nada a internet.
- **+ Dibujo** y **+ Carpeta** crean un dibujo o una carpeta en la carpeta principal;
  al pasar el mouse por una carpeta aparecen **+📄** y **+📁** para crearlos dentro de
  ella. Renombrar, mover o borrar se hace desde el explorador de archivos (después,
  ⟳ actualiza el árbol).
- Si el archivo se modificó fuera de LM Diagram (otro programa, o una carpeta
  sincronizada con OneDrive/Dropbox), pregunta antes de sobrescribirlo.
- La app recuerda la carpeta. Al volver a abrirla, el navegador puede pedir permiso
  otra vez: botón **Permitir acceso**.
- Necesita **Chrome o Edge de escritorio** (Windows, macOS o Linux). En Firefox,
  Safari y celulares no existe esta función del navegador; ahí se abren y descargan
  archivos sueltos desde el menú ☰.

## Google Drive

Puedes guardar los dibujos en una carpeta de tu Google Drive y pasar de uno a otro
con un clic.

- Botón de Drive (arriba a la derecha) o menú ☰ → **Google Drive…** abre el panel.
- **Iniciar sesión con Google** → elige la carpeta (o crea una). El panel lista
  **todos los `.excalidraw` de esa carpeta**, del más reciente al más viejo, con
  buscador. Un clic en uno lo abre.
- El dibujo abierto desde Drive **se guarda solo en Drive** 1,5 s después de cada
  cambio (indicador "Drive ✓" junto al nombre). Antes de pasar a otro dibujo se
  guarda el actual. `Ctrl+S` guarda en Drive al instante; `Ctrl+Mayús+S` baja una
  copia local.
- **+ Nuevo** crea un dibujo vacío en la carpeta; **Guardar este dibujo en Drive**
  sube el dibujo local actual.
- Los dibujos con imágenes, frames o embebidos se editan y guardan normalmente: esos
  elementos se muestran y se conservan (ver *Compatibilidad*). Solo si un archivo
  trae entradas ilegibles se abre en **solo lectura**, para no borrarlas de Drive.
- La sesión dura una hora y no se guarda en el equipo: al volver a abrir la app,
  pulsa *Iniciar sesión* (si ya diste permiso, la ventana de Google se cierra sola).
  Si hubo cambios sin subir, se suben al reconectar.
- Requiere abrir la app con el `.bat` (`http://localhost:5178`); abriendo
  `dist\index.html` como archivo, Drive no está disponible.
- No hay detección de conflictos: si editas el mismo dibujo en dos equipos a la vez,
  gana el último guardado.

### Configuración (una sola vez): crear tu ID de cliente de Google

Google exige que cada app tenga su propio "ID de cliente". Es gratis y es solo tuyo.

1. Entra a <https://console.cloud.google.com/> con tu cuenta de Google y crea un
   proyecto (por ejemplo, "LM Diagram").
2. **APIs y servicios → Biblioteca** → busca **Google Drive API** → **Habilitar**.
3. **Google Auth Platform** (o *Pantalla de consentimiento de OAuth*) → **Comenzar**:
   nombre de la app "LM Diagram", tu email como asistencia y contacto, público
   **Externo**. Luego, en **Público** → **Usuarios de prueba**, agrega tu propia
   dirección de Gmail. Deja la app en modo **Prueba** (no hace falta publicarla).
4. **Clientes** (o *Credenciales → Crear credenciales → ID de cliente de OAuth*) →
   tipo **Aplicación web** → en **Orígenes de JavaScript autorizados** agrega
   `http://localhost:5178` → **Crear**. No hacen falta URIs de redirección.
5. Copia el **ID de cliente** (termina en `.apps.googleusercontent.com`; no necesitas
   el "secreto").
6. En LM Diagram: panel de Drive → pega el ID → **Guardar** → **Iniciar sesión con
   Google**.

Al iniciar sesión, Google mostrará **"Google no verificó esta app"**: es normal
porque la app es tuya y está en modo prueba. Pulsa *Continuar* y marca la casilla
de acceso a Drive.

**Permisos:** LM Diagram pide acceso completo a Drive
(`https://www.googleapis.com/auth/drive`) para poder ver y editar todos los
`.excalidraw` de la carpeta elegida, incluidos los que subas desde la web de Drive.
La app solo busca carpetas (para que elijas una) y lee y escribe archivos en la
carpeta elegida; el acceso se hace directamente desde tu navegador
a Google (sin servidores intermedios) y el permiso se puede revocar en
<https://myaccount.google.com/permissions>.

## Compatibilidad con Excalidraw

Al **importar** se respetan posiciones, tamaños, ángulos, colores, rellenos, estilos de
trazo, opacidad, grupos, texto (también dentro de contenedores y como etiqueta de
flecha), `boundElements`, `containerId`, y los `startBinding`/`endBinding` de las
flechas. Los campos que LM Diagram no usa se conservan tal cual, así que guardar un
archivo importado no los pierde.

- **Tipos editables:** `rectangle`, `diamond`, `ellipse`, `arrow`, `line`,
  `freedraw`, `text`.
- **Tipos que se muestran y se conservan** (todos los demás): las **imágenes** se
  ven (con recorte y volteo) y sus datos (`files`) se guardan; los **frames** se ven
  como marco con su nombre y al moverlos se mueve su contenido; los **embebidos**
  (`embeddable`, `iframe`…) se ven como un recuadro con su enlace. Se pueden
  seleccionar, mover, cambiar de tamaño, duplicar, borrar, cambiar su opacidad y
  conectarles flechas, pero no editar su contenido. Al abrir, el aviso dice cuántos hay.
- Los elementos borrados del archivo (`isDeleted`) no se cargan y las referencias
  rotas se limpian.

Al **guardar** se escribe el mismo formato (`type: "excalidraw"`, `version: 2`,
`elements`, `appState`, `files`). El campo `index` (orden fraccional) no se escribe:
el orden de la lista es el que vale y Excalidraw lo regenera al abrir.

Diferencias conocidas:

- No incluye las fuentes de Excalidraw: usa fuentes del sistema parecidas
  (Segoe Print para "a mano", Segoe UI y Cascadia Code/Consolas). El texto importado
  puede verse un poco más ancho o angosto, pero conserva su posición.
- Las flechas vinculadas se recalculan apuntando al centro de la forma. Las flechas
  "elbow" (en ángulo recto) de Excalidraw se muestran con sus puntos pero, al mover
  sus formas, solo se ajustan los extremos.
- No hay herramienta de rotación (los elementos rotados importados se ven y se
  mueven bien, pero no muestran asas de tamaño).

`ejemplos\flujo-ejemplo.excalidraw` es un diagrama de ejemplo con flechas
vinculadas, texto en contenedores, etiquetas en flechas y tres elementos no
soportados (imagen, frame y embeddable) para probar el aviso.

## Estructura

```
LM Diagram/
├─ LM Diagram.bat              lanzador (ventana de app de Edge)
├─ LM Diagram (navegador).bat  lanzador (navegador predeterminado)
├─ serve.mjs                   servidor local mínimo, sin dependencias
├─ dist/                       versión final compilada (index.html autocontenido)
├─ ejemplos/                   archivo .excalidraw de ejemplo
├─ src/
│  ├─ types.ts                 modelo de elementos (formato .excalidraw)
│  ├─ scene.ts                 geometría, vínculos de flechas, texto en contenedores
│  ├─ excalidraw.ts            importar/exportar .excalidraw
│  ├─ render.ts                dibujo con Rough.js y exportación PNG/SVG
│  ├─ text.ts                  medición y ajuste de texto
│  ├─ app.ts                   interacción, herramientas, atajos, archivos
│  ├─ drive.ts                 inicio de sesión con Google y API de Drive
│  ├─ drive-ui.ts              panel de Drive, carpeta y guardado automático
│  ├─ library-ui.ts            biblioteca: pestañas y árbol de una carpeta de la PC
│  ├─ cloud.ts                 nube (Supabase): cuentas, carpetas, diagramas, tiempo real
│  ├─ cloud-ui.ts              "Mi cuenta": árbol en la nube, sincronización, inicio de sesión
│  ├─ merge.ts                 combinación de cambios hechos en dos equipos
│  ├─ main.ts                  arranque, service worker (PWA), abrir archivos del sistema
│  └─ style.css
├─ public/                     íconos, manifest y service worker (sw.js) de la PWA
├─ supabase/schema.sql         tablas y reglas de seguridad para pegar en Supabase
├─ vercel.json                 configuración para publicar en Vercel
├─ .env.example                variables de la nube (Supabase), para .env.local y Vercel
└─ tests/excalidraw.test.ts
```

## Licencias

- LM Diagram: código propio.
- [Rough.js](https://github.com/rough-stuff/rough) © Preet Shihn, licencia MIT
  (el aviso se distribuye en `dist\LICENCIAS-TERCEROS.txt`).
- El formato `.excalidraw` es el formato público de Excalidraw (licencia MIT); no se
  copió código de Excalidraw.
