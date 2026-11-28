/**
 * 🛠️ MÓDULO DE CONFIGURACIÓN Y UTILIDADES DE GRUPO
 */
module.exports = {
    name: 'utilities',
    isMultiple: true,
    names: ['!config', '!kick', '!promover', '!broadcast', '!anuncio', '!sorteo'],
    async execute(sock, chatId, msg, args, { start, cmd, txt, sender, isGroup, isAdmin, isGlobalAdmin, db, botState, delay, ADMIN_NUM }) {

        // ==========================================
        //  !kick @usuario — Expulsar del grupo
        // ==========================================
        if (start === '!kick') {
            if (!isAdmin) return sock.sendMessage(chatId, { text: '🚫 Solo *administradores* pueden expulsar miembros.' }, { quoted: msg });
            if (!isGroup) return sock.sendMessage(chatId, { text: '❌ Este comando solo funciona en grupos.' }, { quoted: msg });

            // 1) Menciones reales (siempre van primero)
            const mencionados = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];

            // 2) Tokens de args: pueden ser números sueltos o nombres
            // Un pegado largo llega como un solo arg con saltos de línea o comas:
            // se vuelve a partir para aceptar listas de números pegadas.
            const tokens = (args || [])
                .flatMap(t => String(t || '').split(/[\s,;]+/))
                .map(t => t.trim())
                .filter(Boolean);
            if (mencionados.length === 0 && tokens.length === 0) {
                return sock.sendMessage(chatId, { text: '❌ Menciona al usuario que quieres expulsar.\nEjemplo: *!kick @usuario*' }, { quoted: msg });
            }

            // Metadatos del grupo UNA sola vez (para validar presencia y resolver nombres)
            let meta;
            try {
                meta = await sock.groupMetadata(chatId);
            } catch (e) {
                return sock.sendMessage(chatId, { text: '❌ No pude obtener los miembros del grupo.' }, { quoted: msg });
            }
            const participantes = meta?.participants || [];

            // Resolución de objetivos (utils/kickResolver.js): el grupo puede
            // estar en modo pn o lid, el teléfono real viene en phoneNumber y el
            // número puede venir con/sin código de país, con 0 adelante o con el
            // 9 argentino. Se expulsa SIEMPRE con el id real del grupo.
            const { indiceDe, resolverNumero, resolverNombre, sinDispositivo } = require('../utils/kickResolver');
            const miembros = indiceDe(participantes);
            const porId = new Map();
            for (const m of miembros) for (const id of m.ids) porId.set(id, m);

            const objetivos = [];
            const noEstaban = [];
            const ambiguos = [];
            const agregar = (miembro) => {
                if (miembro && !objetivos.includes(miembro.jid)) objetivos.push(miembro.jid);
            };

            // Menciones reales: se resuelven contra los ids del grupo
            for (const mencion of mencionados) {
                const id = sinDispositivo(mencion);
                const miembro = porId.get(id) || resolverNumero(miembros, id.replace(/\D/g, '')).miembro;
                if (miembro) agregar(miembro);
                else noEstaban.push(id);
            }

            for (const token of tokens) {
                const digitos = token.replace(/\D/g, '');
                const tieneLetras = /\p{L}/u.test(token);
                // Número aunque venga con adornos ("~+58...", "1) 424...", "5842...*").
                const pareceNumero = digitos.length >= 8 && digitos.length <= 15
                    && (!tieneLetras || digitos.length >= 10);
                if (pareceNumero) {
                    const r = resolverNumero(miembros, digitos);
                    if (r.miembro) { agregar(r.miembro); continue; }
                    if (r.ambiguo) { ambiguos.push(token); continue; }
                    // Si además tiene letras puede ser un nombre: se prueba abajo.
                }
                if (tieneLetras) {
                    const r = resolverNombre(miembros, token.replace(/^@/, ''));
                    if (r.miembro) agregar(r.miembro);
                    else if (r.ambiguo) ambiguos.push(token);
                    else noEstaban.push(token);
                } else {
                    noEstaban.push(token);
                }
            }

            // Último recurso: grupos que solo exponen @lid (sin phoneNumber). Se
            // pregunta el mapeo PN→LID de Signal, que el bot ya tiene guardado.
            if (noEstaban.length > 0 && miembros.every(m => !m.p.phoneNumber)) {
                const lidMapping = sock.signalRepository?.lidMapping;
                if (lidMapping && typeof lidMapping.getLIDForPN === 'function') {
                    const resueltos = [];
                    for (const token of [...noEstaban]) {
                        const digitos = String(token).replace(/\D/g, '');
                        if (digitos.length < 8 || digitos.length > 15) continue;
                        try {
                            const lid = await lidMapping.getLIDForPN(`${digitos}@s.whatsapp.net`);
                            const miembro = lid ? porId.get(sinDispositivo(lid)) : null;
                            if (miembro) resueltos.push({ token, miembro });
                        } catch (e) { /* sin mapeo: queda en No estaban */ }
                    }
                    for (const { token, miembro } of resueltos) {
                        agregar(miembro);
                        noEstaban.splice(noEstaban.indexOf(token), 1);
                    }
                }
            }

            // El bot no se expulsa a sí mismo, aunque lo peguen por error
            const propio = sinDispositivo(sock.user?.id || '');
            const aExpulsar = objetivos.filter((jid) => {
                if (jid === propio) { noEstaban.push(jid); return false; }
                return true;
            });
            const pedidos = aExpulsar.length + noEstaban.length + ambiguos.length;

            const expulsados = [];
            const fallaron = [];

            // WhatsApp puede devolver status distinto de 200 (403: no es del
            // grupo, 409: ya se fue) SIN lanzar error. Esos cuentan como fallo.
            const repartir = (respuesta, lote) => {
                const estados = new Map();
                if (Array.isArray(respuesta)) {
                    for (const item of respuesta) {
                        if (item && item.jid) estados.set(item.jid, String(item.status ?? '200'));
                    }
                }
                for (const jid of lote) {
                    if ((estados.get(jid) ?? '200') === '200') expulsados.push(jid);
                    else fallaron.push(jid);
                }
            };

            // 6 y 7) Expulsión en lotes de 10; si un lote falla entero, se reintenta de a uno
            for (let i = 0; i < aExpulsar.length; i += 10) {
                const lote = aExpulsar.slice(i, i + 10);
                try {
                    const respuesta = await sock.groupParticipantsUpdate(chatId, lote, 'remove');
                    repartir(respuesta, lote);
                } catch (e) {
                    for (const jid of lote) {
                        try {
                            const respuesta = await sock.groupParticipantsUpdate(chatId, [jid], 'remove');
                            repartir(respuesta, [jid]);
                        } catch (e2) {
                            fallaron.push(jid);
                        }
                    }
                }
                // Pausa entre lotes (nunca después del último)
                if (i + 10 < aExpulsar.length && typeof delay === 'function') await delay(1500);
            }

            // 8) UN solo mensaje final con el resumen
            let texto = `🧹 *Limpieza del grupo*\n━━━━━━━━━━━━━━\nExpulsados: ${expulsados.length}\nNo estaban: ${noEstaban.length}\nFallaron: ${fallaron.length}`;
            if (ambiguos.length > 0) texto += `\n⚠️ Ambiguos: ${ambiguos.length} (no los toqué, coincidía más de uno)`;
            if (fallaron.length > 0) texto += `\n❌ No pude expulsar a: ${fallaron.map(j => `@${j.split('@')[0]}`).join(', ')}`;

            // Diagnóstico: si algo no matchea, en el log queda de qué tipo son
            // los ids del grupo (pn/lid) y cuántos traen teléfono. Sin números.
            if (noEstaban.length > 0 || ambiguos.length > 0) {
                const dominios = {};
                for (const m of miembros) {
                    const d = m.jid.split('@')[1] || '?';
                    dominios[d] = (dominios[d] || 0) + 1;
                }
                // Muestra enmascarada de lo que no matcheó: alcanza para ver el
                // formato (largo, letras, prefijo) sin llenar el log de números.
                const muestraTokens = noEstaban.slice(0, 4).map((t) => {
                    const s = String(t);
                    return `${s.slice(0, 3)}***${s.slice(-2)}(${s.length}${/\p{L}/u.test(s) ? ',letras' : ''})`;
                });
                console.log(`[KICK-DIAG] addressingMode=${meta?.addressingMode || 'pn'} miembros=${miembros.length} conTelefono=${miembros.filter(m => m.p.phoneNumber).length} conNombre=${miembros.filter(m => m.p.notify || m.p.name || m.p.username).length} dominios=${JSON.stringify(dominios)} sinMatch=${JSON.stringify(muestraTokens)}`);
            }

            // 10) Log para diagnóstico
            console.log(`[KICK] grupo=${chatId} pedidos=${pedidos} expulsados=${expulsados.length} noEstaban=${noEstaban.length} ambiguos=${ambiguos.length} fallaron=${fallaron.length}`);

            return sock.sendMessage(chatId, { text: texto, mentions: fallaron });
        }

        // ==========================================
        //  !promover @usuario — Promover/Degradar admin
        // ==========================================
        if (start === '!promover') {
            if (!isAdmin) return sock.sendMessage(chatId, { text: '🚫 Solo *administradores* pueden hacer esto.' }, { quoted: msg });
            if (!isGroup) return sock.sendMessage(chatId, { text: '❌ Este comando solo funciona en grupos.' }, { quoted: msg });

            const mencionados = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
            if (mencionados.length === 0) {
                return sock.sendMessage(chatId, { text: '👑 Menciona al usuario al que quieres dar/quitar admin.\nEjemplo: *!promover @usuario*\n_Para quitar: !promover @usuario remove_' }, { quoted: msg });
            }

            const action = args[1]?.toLowerCase() === 'remove' ? 'demote' : 'promote';
            const verb = action === 'promote' ? 'promovido a *administrador*' : 'removido de los *administradores*';

            for (const jid of mencionados) {
                try {
                    await sock.groupParticipantsUpdate(chatId, [jid], action);
                    await sock.sendMessage(chatId, {
                        text: `👑 @${jid.split('@')[0]} ha sido ${verb}.`,
                        mentions: [jid]
                    });
                } catch (e) {
                    await sock.sendMessage(chatId, { text: `❌ No pude cambiar el rol de @${jid.split('@')[0]}.`, mentions: [jid] });
                }
            }
            return;
        }

        // ==========================================
        //  !config — Perfil personal + config de grupo (flash)
        // ==========================================
        if (start === '!config') {
            const type = args[0]?.toLowerCase();

            // --- Configuración de grupo: !config flash on/off (solo admins) ---
            if (type === 'flash') {
                if (!isAdmin) return sock.sendMessage(chatId, { text: '🚫 Solo administradores pueden cambiar esto.' }, { quoted: msg });
                const on = args[1]?.toLowerCase() === 'on';
                try { await db.alternarFlash(chatId, on); } catch (e) { /* alternarFlash puede no existir aún */ }
                return sock.sendMessage(chatId, { text: `⚡ Eventos Flash: *${on ? '✅ ACTIVADOS' : '🔴 DESACTIVADOS'}*` }, { quoted: msg });
            }

            // --- Configuración de perfil personal ---
            const MAPPER = {
                'bio': 'descripcion', 'descripcion': 'descripcion',
                'nombre': 'nombre_wa',
                'edad': 'edad',
                'nacimiento': 'nacimiento',
                'altura': 'altura',
                'anime': 'anime_fav',
                'manga': 'manga_fav',
                'power': 'superpoder', 'poder': 'superpoder'
            };

            // Soporte especial: !config fav manga/anime <texto>
            let field = MAPPER[type];
            let val = args.slice(1).join(' ').trim();

            if (!field && type === 'fav') {
                const sub = args[1]?.toLowerCase();
                if (sub === 'manga') { field = 'manga_fav'; val = args.slice(2).join(' ').trim(); }
                else if (sub === 'anime') { field = 'anime_fav'; val = args.slice(2).join(' ').trim(); }
            }

            if (!type || !field || !val) {
                return sock.sendMessage(chatId, {
                    text: `⚙️ *CONFIGURACIÓN DE PERFIL*\n━━━━━━━━━━━━━━\n• *!config bio <texto>*\n• *!config nombre <texto>*\n• *!config edad <número>*\n• *!config nacimiento <fecha>*\n• *!config altura <texto>*\n• *!config anime <texto>*\n• *!config manga <texto>*\n• *!config power <texto>*\n━━━━━━━━━━━━━━\n📡 _Admin:_ !config flash [on/off]`
                }, { quoted: msg });
            }

            let finalVal = val;
            if (field === 'edad') {
                finalVal = parseInt(val);
                if (isNaN(finalVal) || finalVal < 1 || finalVal > 120)
                    return sock.sendMessage(chatId, { text: '❌ La edad debe ser un número válido (1-120).' }, { quoted: msg });
            }

            const ok = await db.actualizarUsuario(sender, { [field]: finalVal });
            if (ok) return sock.sendMessage(chatId, { text: `✅ Tu *${type.toUpperCase()}* fue actualizado correctamente.` }, { quoted: msg });
            else return sock.sendMessage(chatId, { text: '❌ Error al guardar en la base de datos.' }, { quoted: msg });
        }

        // ==========================================
        //  !broadcast / !anuncio <mensaje> — Enviar noticia (solo admin global)
        //  (antes !news, renombrado para liberar !news → noticias anime en media.js)
        // ==========================================
        if (start === '!broadcast' || start === '!anuncio') {
            if (!isGlobalAdmin) return sock.sendMessage(chatId, { text: '🚫 Solo el admin global puede usar esto.' }, { quoted: msg });
            const texto = args.join(' ').trim();
            if (!texto) return sock.sendMessage(chatId, { text: '📰 Uso: *!broadcast <mensaje>*' }, { quoted: msg });

            return sock.sendMessage(chatId, {
                text: `📰 *NOTICIAS DEL BOT* 📰\n━━━━━━━━━━━━━━\n${texto}\n━━━━━━━━━━━━━━\n🤖 _Diky Bot_`
            });
        }

        // ==========================================
        //  !sorteo — Elegir ganador aleatorio del grupo
        // ==========================================
        if (start === '!sorteo') {
            if (!isAdmin) return sock.sendMessage(chatId, { text: '🚫 Solo *administradores* pueden hacer sorteos.' }, { quoted: msg });
            if (!isGroup) return sock.sendMessage(chatId, { text: '❌ Este comando solo funciona en grupos.' }, { quoted: msg });

            try {
                const meta = await sock.groupMetadata(chatId);
                const participantes = meta.participants.filter(p => !p.admin);
                if (participantes.length === 0) return sock.sendMessage(chatId, { text: '❌ No hay participantes para el sorteo.' }, { quoted: msg });

                const ganador = participantes[Math.floor(Math.random() * participantes.length)];
                const num = ganador.id.split('@')[0];

                return sock.sendMessage(chatId, {
                    text: `🎉 *¡SORTEO!* 🎉\n━━━━━━━━━━━━━━\n🎊 El ganador es:\n\n👑 *@${num}* 👑\n━━━━━━━━━━━━━━\n¡Felicidades! 🥳`,
                    mentions: [ganador.id]
                });
            } catch (e) {
                return sock.sendMessage(chatId, { text: '❌ No pude obtener los miembros del grupo.' }, { quoted: msg });
            }
        }
    }
};
