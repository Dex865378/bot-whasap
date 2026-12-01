# Exportar stickers (con audio) de una web a WhatsApp

**Fecha de consulta:** 2026-12-01 · **Estado:** cerrada con límite oficial

## Pregunta

¿Cómo puede un sitio web entregar un sticker con audio a la app de WhatsApp del usuario, sin que lo haga un bot?

## Respuesta corta

1. **Hoy no existe forma oficial de importar un sticker con audio desde una web.** La API de packs de terceros sigue siendo solo WebP, sin audio (confirmado por WhatsApp en su repo oficial, issue #1163, 2026-11-24: *"This API isn't available yet for third party stickers, but it's on our roadmap"*).
2. **La vía que sí funciona:** la web exporta un **video corto 512×512 con su audio**; el usuario lo convierte dentro de WhatsApp con **Crear sticker** (teclado de stickers → Crear sticker → elegir video). WhatsApp conserva el audio original y permite añadir/reemplazar sonido desde el editor.
3. **Extensiones de navegador** que meten packs en WhatsApp Web existen para stickers normales, pero no hay evidencia primaria de que soporten audio; usan APIs internas no documentadas y se rompen con cada update. No es una base seria.
4. **App Android compañera** con el intent oficial (`com.whatsapp.intent.action.ENABLE_STICKER_PACK`) tampoco sirve para audio todavía: el contrato oficial es WebP y no tiene campo de sonido.
5. Conclusión de producto: el sitio puede hacer el 80% (recorte, formato, audio), y el último paso (crear el sticker) lo hace WhatsApp. No hay atajo.

## Evidencia

### La función existe y así se crea

> "Tap Create sticker, pick a video from your gallery, and WhatsApp turns it into an animated sticker automatically. A new audio button at the top of the editor then lets you add a sound. You can keep the original audio from the video…"
> — GSMArena, 2026-11-25 (rollout 2.26.47.1): https://www.gsmarena.com/whatsapp_starts_rolling_out_stickers_with_sound_heres_how_they_work-news-75640.php

> "Sound stickers are muted by default… the recipient can tap the icon to play the audio, which loops three times and then stops. Both the sticker and its audio track are end-to-end encrypted."
> — misma fuente.

Creación **solo desde la app** (editor de stickers). No hay endpoint público de creación.

### La API de terceros no soporta audio (fuente primaria)

> "Thanks for your interest. This API isn't available yet for third party stickers, but it's on our roadmap. We'll post an update here with details and requirements once it's ready."
> — omerfarukozturk (WhatsApp), issue oficial #1163, 2026-11-24: https://github.com/WhatsApp/stickers/issues/1163

El repo oficial de packs ([WhatsApp/stickers](https://github.com/WhatsApp/stickers)) define: WebP de 512×512, packs de 3 a 30, estático o animado (nunca mezclados), y el intent Android `com.whatsapp.intent.action.ENABLE_STICKER_PACK` vía `ContentProvider`. **No existe campo de audio en ese contrato.**

### Sobre las extensiones que viste

- No encontré documentación oficial ni repositorio de referencia que añada **audio** a packs desde el navegador.
- Las extensiones que agregan stickers a WhatsApp Web lo hacen sobre APIs internas (`window.Store`), que WhatsApp cambia sin aviso; además, la creación de sound stickers está en la app móvil, no en Web.
- Sin evidencia primaria, no se puede afirmar que funcionen ni que sean seguras. Quedan como **no confirmado**.

## Flujo recomendado para el sitio

1. El usuario sube el video en la web.
2. La web recorta a **512×512**, duración corta (2–3 s), y exporta **MP4 (H.264) o WebM con audio** (no WebP: el editor de WhatsApp parte de un video).
3. Botón **Compartir** con `navigator.share({ files: [video] })` para mandarlo a WhatsApp/galería, o descarga directa.
4. El usuario abre WhatsApp → teclado de stickers → **Crear sticker** → elige el video → toca el ícono de sonido si quiere ajustar el audio.

En Android, si el archivo cae en *Descargas* y no aparece en el selector, hay que moverlo a *Pictures* con la app Archivos; conviene documentarlo en el sitio.

## Qué no se pudo confirmar

- Límites exactos del audio del sticker (duración máxima, bitrate, tamaño) — WhatsApp no los publica.
- Si el editor acepta video desde Descargas en todas las versiones de Android.
- Si existe alguna extensión de Chrome con soporte real de audio: no hay fuente primaria.

## Fuentes

- WhatsApp/stickers (oficial): https://github.com/WhatsApp/stickers · issue #1163 (2026-11-24)
- WhatsApp Help Center — *How to use stickers*: https://faq.whatsapp.com/26000227 (2026-12-01)
- GSMArena — *WhatsApp starts rolling out stickers with sound*: https://www.gsmarena.com/whatsapp_starts_rolling_out_stickers_with_sound_heres_how_they_work-news-75640.php (2026-11-25)
- Engadget — *WhatsApp is testing stickers with sound*: https://www.engadget.com/2327763/whatsapp-is-testing-stickers-with-sound/ (2026-11-25)
- WABetaInfo — *WhatsApp is testing a new sound sticker format on Android*: https://wabetainfo.com/whatsapp-is-testing-a-new-sound-sticker-format-on-android/ (2026-10-13)
