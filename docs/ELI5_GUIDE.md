# Guía Fácil de AplicaEmpleo AI (ELI5 — Explicado en 3 minutos)

¿Primera vez usando AplicaEmpleo AI? No necesitas saber programación ni configurar archivos complicados. Aquí tienes todo explicado paso a paso en lenguaje sencillo.

---

## 1. ¿Qué hace exactamente esta aplicación?

Imagina tener un asistente sentado en tu ordenador que:
1. **Busca vacantes nuevas** en LinkedIn, portales remotos y páginas directas de empresas (`/careers`).
2. **Lee cada oferta** y descarta las que no encajan contigo (para no hacerte perder tiempo).
3. **Adapta tu currículum en 1 sola página** resaltando tus logros reales con las palabras que busca esa empresa, en el idioma correcto (inglés o español) y **sin sonar a robot**.
4. **Rellena el formulario y envía la solicitud**, confirmando en pantalla que realmente se envió.
5. **Cuida tus cuentas**: espera tiempos humanos con variación natural en LinkedIn y, si una web pide un CAPTCHA o contraseña, pausa **solo esa web** y sigue trabajando en las demás.

> **Tu privacidad es total:** tu CV, tus contraseñas de aplicación y tus cookies viven únicamente en tu ordenador.

---

## 2. Cómo encenderlo por primera vez

1. Instala **[Node.js](https://nodejs.org/)** (versión 22 o superior) si aún no lo tienes.
2. Abre la carpeta del proyecto en una terminal y ejecuta:
   ```bash
   node run.js
   ```
3. Espera 1 minuto la primera vez (instala todo solo) y se abrirá tu navegador en **`http://localhost:3001`**.

---

## 3. Los 3 pasos para empezar a conseguir entrevistas

En la pantalla **Inicio** verás una barra superior con 3 pasos simples:

### Paso 1 · Sube tu CV (`Mi CV`)
- Haz clic en **Mi CV** en el menú izquierdo.
- Arrastra o elige tu currículum actual en **PDF** (o pega el texto).
- Revisa que tu nombre, correo, experiencia y proyectos estén bien y pulsa **Guardar**.
- El programa genera automáticamente tu **CV ejecutivo de 1 página exacta** y borra los borradores temporales de cada oferta tras enviarlos para no llenar tu disco duro.

### Paso 2 · Elige tu cerebro de IA (`Cerebro IA`)
Tienes dos caminos, ambos pueden ser **gratis**:
- **Opción A — Gratis en tu PC (Ollama):** instala [Ollama](https://ollama.com/download), entra en **Cerebro IA** y pulsa **Instalar** en el modelo marcado como **RECOMENDADO** para tu equipo.
- **Opción B — Nube (rápido y ligero):** elige **OpenRouter**, **Google Gemini**, **Groq** o **Venice**, pega tu API Key y usa la pestaña **GRATIS ($0)** o **Recomendados** para elegir el mejor modelo en 1 clic.

### Paso 3 · Di qué buscas y pulsa el botón (`Inicio`)
- Escribe los puestos que quieres separados por comas (ej. `Marketing Manager, Social Media, Growth`) y dónde (`Remoto, España, Estados Unidos`).
- *(Truco estrella)* ¿Hay una empresa donde sueñas trabajar? Pega su página de empleos en el recuadro **«¿Te gusta una empresa concreta?»** (por ejemplo `https://fal.ai/careers`, escribe `Marketing` y pulsa **Añadir a mi cola**).
- Pulsa **«Buscar y postular por mí»**. ¡Listo! Puedes ver en tiempo real el mosaico con los portales trabajando a la vez.

---

## 4. Opcional (muy recomendado): Conectar LinkedIn y Gmail

Entra en **Cuentas y Gmail**:
- **LinkedIn / GetOnBoard:** pulsa **Iniciar sesión** (o pega tus cookies) para que el asistente use tu propia sesión con pausas humanas seguras.
- **Lector automático de códigos Gmail:** muchas empresas top (como las que usan Greenhouse) envían un código de 8 letras a tu email antes de aceptar tu solicitud.
  1. Entra en [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) con tu Gmail de empleos.
  2. Crea una **Contraseña de aplicación** (son 16 letras).
  3. Pégala en **Cuentas y Gmail** y pulsa **Guardar y Activar**.
  A partir de ahí, el asistente lee los códigos de confirmación solo en segundos.

---

## 5. Preguntas frecuentes

- **¿El robot inventa experiencia en mi CV?**
  Nunca. Solo reformula y ordena tus logros reales para que encajen mejor con el puesto y elimina los clichés típicos de IA.
- **¿Me pueden banear la cuenta de LinkedIn?**
  El **Escudo Anti-Bloqueo** mantiene LinkedIn a 1 pestaña a la vez, con pausas mínimas de 25 segundos + variación aleatoria natural, tope seguro por hora (18/h) y descansos automáticos cada 6 envíos. Si LinkedIn muestra cualquier comprobación, el motor frena solo LinkedIn al instante.
- **¿Por qué dice «En pausa segura» en algún portal?**
  Porque ese sitio mostró un CAPTCHA o Cloudflare. Por respeto y seguridad no saltamos CAPTCHAs: pausamos solo ese sitio y seguimos enviando en los demás portales.
- **¿Cómo cambio entre Modo Claro y Modo Oscuro?**
  Usa el botón **Claro / Oscuro** en la parte inferior izquierda del menú.
