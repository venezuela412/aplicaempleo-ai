# Contribuir a AplicaEmpleo AI

¡Gracias por tu interés en mejorar **AplicaEmpleo AI**!

## Reglas fundamentales del proyecto

1. **Integridad y 0% AI Slop:** cualquier mejora en prompts o generación de CV debe preservar el 100% de veracidad sobre los datos reales del usuario (nunca fabricar experiencia, fechas ni métricas).
2. **Límites éticos innegociables:** no se aceptan PRs que intenten burlar, resolver automáticamente o evadir CAPTCHAs, Cloudflare Turnstile, hCaptcha, GeeTest u otras protecciones anti-bot. Las mejoras de estabilidad deben basarse en cadencia humana respetuosa, aislamiento por portal y transparencia con el usuario.
3. **Privacidad Local-First:** jamás incluyas datos personales, cookies, bases de datos SQLite (`.db*`), PDFs personales ni claves de API en commits o fixtures de prueba. Usa siempre correos ficticios RFC 2606 (`@example.com`).
4. **Sistema de diseño Meta Astryx:** en `client/`, usa componentes de `@astryxdesign/core` y mantén todos los estilos propios dentro de `@layer app` soportando tanto **Modo Claro** como **Modo Oscuro**.

## Flujo de desarrollo

```bash
# 1. Instalar dependencias y compilar cliente
npm run setup

# 2. Arrancar en modo desarrollo (Vite + servidor)
npm run dev

# 3. Ejecutar la suite completa antes de abrir un PR
npm test
npm run build
```

Verifica que:
- Las **9 suites de `npm test`** pasen al 100%.
- `npm run build` compile sin errores.
- `npx --prefix client astryx doctor --built dist` reporte `fail: 0`.
